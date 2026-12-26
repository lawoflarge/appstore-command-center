import { env } from "@/env";
import { ascGetAllPages } from "@/lib/asc/client";
import { ascKeyFromEnv } from "@/lib/asc/jwt";
import { isCalendarDay, onOrAfter } from "@/lib/countFrom";
import { addDays, dayRange, ymd } from "@/lib/dates";
import { parseLine, parseCount } from "@/lib/sources/analytics";
import { download } from "@/lib/sources/weekly-referrals";
import markets from "./markets.json";

export type TrafficRow = {
  day: string;
  country: string;
  impressions: number | null;
  productViews: number | null;
  downloads: number | null;
  listDownloads: number | null;
};

type Metric = "discovery" | "downloads";
type Granularity = "WEEKLY" | "DAILY";
// Pair totals by territory. Discovery holds impressions and product views.
// Downloads holds first-time downloads and the subset obtained without a page.
type Totals = Map<string, [number, number]>;
type Periods = Map<string, Totals>;
const countries = new Set(markets.map((m) => m.code));

function add(target: Totals, country: string, a: number, b: number) {
  const [x, y] = target.get(country) ?? [0, 0];
  if (!Number.isSafeInteger(a + x) || !Number.isSafeInteger(b + y)) throw Error("Invalid search count");
  target.set(country, [a + x, b + y]);
}

function readSegment(
  text: string,
  appId: string,
  processed: string,
  metric: Metric,
  granularity: Granularity,
  periods: Periods,
  positive: Set<string>,
) {
  const [header, ...lines] = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const { cells: fields, valid: validHeader } = parseLine(header, "\t");
  const kind = metric === "downloads" ? "Download Type" : "Event";
  const cols = ["Date", "App Apple Identifier", "Territory", "Source Type", "Page Type", kind, "Counts"].map((name) =>
    fields.indexOf(name),
  );
  if (!validHeader || cols.includes(-1) || new Set(fields).size !== fields.length)
    throw Error("Invalid search columns");
  for (const line of lines) {
    if (!line) continue;
    const { cells: values, valid } = parseLine(line, "\t");
    const [day, product, country, source, page, type, raw] = cols.map((i) => values[i]);
    const n = parseCount(raw);
    if (
      !valid ||
      !type?.trim() ||
      values.length !== fields.length ||
      product !== appId ||
      !isCalendarDay(day) ||
      day >= processed ||
      n === undefined ||
      (granularity === "WEEKLY" && (new Date(day).getUTCDay() !== 1 || addDays(day, 6) >= processed))
    ) {
      throw Error("Invalid search report");
    }
    // Check for a positive delivery across ALL sources before filtering by country.
    if (metric === "downloads" && type === "First-time download" && n > 0) positive.add(day);
    const totals: Totals = periods.get(day) ?? new Map();
    periods.set(day, totals);
    if (source !== "App Store search" || !countries.has(country)) continue;
    if (metric === "downloads" && type === "First-time download") {
      add(totals, country, n, page === "No page" ? n : 0);
    } else if (metric === "discovery") {
      add(totals, country, type === "Impression" ? n : 0, type === "Page view" && page === "Product page" ? n : 0);
    }
  }
}

type List = (path: string) => ReturnType<typeof ascGetAllPages>;

async function snapshots(
  list: List,
  report: string,
  appId: string,
  metric: Metric,
  granularity: Granularity,
  oldest: string,
  today: string,
) {
  const instances = await list(`analyticsReports/${report}/instances?filter[granularity]=${granularity}&`);
  if (
    instances.some(
      (r) =>
        r.attributes.granularity !== granularity ||
        !isCalendarDay(r.attributes.processingDate) ||
        r.attributes.processingDate > today,
    )
  ) {
    throw Error("Invalid Search processing date");
  }
  const first = addDays(oldest, granularity === "WEEKLY" ? 7 : 1);
  const pending = instances.filter((r) => r.attributes.processingDate >= first);
  if (pending.length > (granularity === "WEEKLY" ? 8 : 35)) throw Error("Unexpected report count");
  const batches: { processed: string; periods: Periods; positive: Set<string> }[] = [];
  // Bound concurrency and validate whole segments before accepting a snapshot.
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (pending.length) {
        const instance = pending.pop()!;
        const segments = await list(`analyticsReportInstances/${instance.id}/segments?`);
        if (
          !segments.length ||
          segments.length > 8 ||
          new Set(segments.map((s) => s.attributes.checksum.toLowerCase())).size !== segments.length
        ) {
          throw Error("Invalid Search segments");
        }
        const processed: string = instance.attributes.processingDate;
        const periods: Periods = new Map();
        const positive = new Set<string>();
        for (const s of segments) {
          readSegment(await download(s.attributes), appId, processed, metric, granularity, periods, positive);
        }
        batches.push({ processed, periods, positive });
      }
    }),
  );
  const latest: Periods = new Map();
  const seen = new Map<string, string>();
  // Match parseAnalyticsGroups. An aged daily report can retain only updates.
  const hasFirsts = new Set(batches.flatMap((b) => [...b.positive]));
  for (const { processed, periods, positive } of batches.sort((a, b) => b.processed.localeCompare(a.processed))) {
    for (const [day, totals] of periods) {
      if (granularity === "DAILY" && hasFirsts.has(day) && !positive.has(day)) continue;
      if (!seen.has(day)) {
        seen.set(day, processed);
        latest.set(day, totals);
      } else if (seen.get(day) === processed) {
        latest.delete(day); // No ordering available for two revisions processed on the same day.
      }
    }
  }
  return latest;
}

async function readWeeks(list: List, id: string, appId: string, metric: Metric, weeks: string[], today: string) {
  const weekly = await snapshots(list, id, appId, metric, "WEEKLY", weeks[0], today);
  // Apple may publish Downloads only at daily granularity. Fill gaps only with
  // seven observed dates. Never add a daily count to a published weekly total.
  const gaps = weeks.filter((day) => !weekly.has(day));
  if (metric === "downloads" && gaps.length) {
    // A failed fallback must not erase the independent weekly totals.
    const daily = await snapshots(list, id, appId, metric, "DAILY", gaps[0], today).catch(() => null);
    if (!daily) return weekly;
    for (const monday of gaps) {
      const days = dayRange(monday, addDays(monday, 6));
      if (!days.every((day) => daily.has(day))) continue;
      const totals: Totals = new Map();
      for (const day of days) {
        for (const [country, [a, b]] of daily.get(day)!) add(totals, country, a, b);
      }
      weekly.set(monday, totals);
    }
  }
  return weekly;
}

export async function traffic(appId: string, cutoff: string | undefined): Promise<TrafficRow[]> {
  if (!/^\d{1,12}$/.test(appId) || (cutoff !== undefined && !isCalendarDay(cutoff))) throw Error("Invalid scope");
  // Apple's event dates are UTC. A transfer mid-week excludes that entire week.
  const now = new Date();
  const today = ymd(now);
  const monday = addDays(today, -((now.getUTCDay() + 6) % 7));
  const weeks = onOrAfter(
    [4, 3, 2, 1].map((i) => ({ day: addDays(monday, -7 * i) })),
    cutoff,
  ).map((w) => w.day);
  if (!weeks.length) return [];
  const key = ascKeyFromEnv(env());
  const deadline = Date.now() + 40000;
  const list: List = async (path) => {
    if (Date.now() >= deadline) throw Error("Report deadline exceeded");
    const rows = await ascGetAllPages(key, "/v1/" + path + "limit=200", { requireTotal: true });
    if (
      new Set(rows.map((r) => r.id)).size !== rows.length ||
      rows.some((r) => typeof r.id !== "string" || !/^[a-z0-9-]+$/i.test(r.id) || !r.attributes)
    ) {
      throw Error("Invalid report list");
    }
    return rows;
  };
  try {
    const requests = (await list(`apps/${appId}/analyticsReportRequests?`)).filter(
      (r) => r.attributes.accessType === "ONGOING" && !r.attributes.stoppedDueToInactivity,
    );
    if (requests.length !== 1) return [];
    const reports = await list(`analyticsReportRequests/${requests[0].id}/reports?`);
    const read = async (metric: Metric, name: string) => {
      const matches = reports.filter((r) => r.attributes.name === name);
      if (matches.length !== 1) return new Map<string, Totals>();
      return readWeeks(list, matches[0].id, appId, metric, weeks, today).catch(() => new Map<string, Totals>());
    };
    const [views, downloads] = await Promise.all([
      read("discovery", "App Store Discovery and Engagement Standard"),
      read("downloads", "App Downloads Standard"),
    ]);
    // Absence of a country in a complete snapshot means zero reported Search events.
    // The absence of that snapshot means unknown and must survive the UI and MCP.
    return weeks.flatMap((day) => {
      const v = views.get(day),
        d = downloads.get(day);
      if (!v && !d) return [];
      return [...countries].map((country) => ({
        day,
        country,
        impressions: v ? (v.get(country)?.[0] ?? 0) : null,
        productViews: v ? (v.get(country)?.[1] ?? 0) : null,
        downloads: d ? (d.get(country)?.[0] ?? 0) : null,
        listDownloads: d ? (d.get(country)?.[1] ?? 0) : null,
      }));
    });
  } catch {
    // Network errors may include a signed segment URL.
    throw Error("Apple search reports unavailable");
  }
}
