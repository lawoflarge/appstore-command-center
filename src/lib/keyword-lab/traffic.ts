import { env } from "@/env";
import { ascGetAllPages } from "@/lib/asc/client";
import { ascKeyFromEnv } from "@/lib/asc/jwt";
import { isCalendarDay, onOrAfter } from "@/lib/countFrom";
import { addDays, dayRange, ymd } from "@/lib/dates";
import { DOWNLOAD_TYPES, parseLine, parseCount } from "@/lib/sources/analytics";
import { download } from "@/lib/sources/weekly-referrals";
import markets from "./markets.json";

export type TrafficRow = {
  day: string;
  country: string;
  impressions: number | null;
  productViews: number | null;
  downloads: number | null;
  listDownloads: number | null;
  productDownloads: number | null;
  otherDownloads: number | null;
  discoverySource: Week["source"] | null;
  downloadSource: Week["source"] | null;
};

type Metric = "discovery" | "downloads";
type Granularity = "WEEKLY" | "DAILY";
// Discovery counts impressions and product views. Downloads counts firsts,
// the product-page subset and the list subset. Never infer a product-page
// download by subtracting list downloads. Store sheets are a separate route.
// Keep unassigned traffic under undefined through revision selection and daily aggregation.
type Totals = Map<string | undefined, [total: number, product: number | null, list: number | null]>;
// A null snapshot was observed, but contains no eligible counters.
type Periods = Map<string, Totals | null>;
type Week = { totals: Totals; source: "weekly" | "daily" };
const countries = new Set(markets.map((m) => m.code));
const territories = new Map(markets.map((m) => [m.territory, m.code]));

function add(target: Totals, country: string | undefined, total: number, product: number | null, list: number | null = 0) {
  const [a, b, c] = target.get(country) ?? [0, 0, 0];
  const pages = product === null || b === null ? null : product + b;
  const lists = list === null || c === null ? null : list + c;
  if (!Number.isSafeInteger(total + a) || (pages !== null && !Number.isSafeInteger(pages)) ||
      (lists !== null && !Number.isSafeInteger(lists))) throw Error("Invalid search count");
  target.set(country, [total + a, pages, lists]);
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
  if (!validHeader || cols.some((index, i) => index < 0 && i !== 4) || new Set(fields).size !== fields.length)
    throw Error("Invalid search columns");
  for (const line of lines) {
    if (!line) continue;
    const { cells: values, valid } = parseLine(line, "\t");
    const [day, product, territory, source, page, event, raw] = cols.map((i) => values[i]);
    const type = event?.trim();
    const n = parseCount(raw);
    if (
      !valid ||
      !type ||
      values.length !== fields.length ||
      product !== appId ||
      !isCalendarDay(day) ||
      day >= processed ||
      n === undefined ||
      (granularity === "WEEKLY" && (new Date(day).getUTCDay() !== 1 || addDays(day, 6) >= processed))
    ) {
      throw Error("Invalid search report");
    }
    // Coverage and age-out checks span all sources and markets. A Get tap
    // alone does not establish that Discovery reported either counter.
    if (metric === "downloads") {
      // As in the daily collector, an unknown type invalidates this date.
      // An update can confirm zero first downloads only if it actually occurred.
      if (!DOWNLOAD_TYPES.has(type)) {
        positive.delete(day);
        periods.set(day, null);
        continue;
      }
      if (periods.get(day) === null || (type !== "First-time download" && n === 0)) continue;
    }
    if (metric === "discovery" && type !== "Impression" && type !== "Page view") {
      // Retain the date for revision conflicts and weekly precedence.
      if (!periods.has(day)) periods.set(day, null);
      continue;
    }
    if (n > 0 && (metric === "discovery" || type === "First-time download")) positive.add(day);
    const totals: Totals = periods.get(day) ?? new Map();
    periods.set(day, totals);
    if (source.trim() !== "App Store search" || n === 0) continue;
    const country = countries.has(territory) ? territory : territories.get(territory);
    const pageType = page?.trim();
    if (metric === "downloads" && type === "First-time download") {
      if (!pageType) add(totals, country, n, null, null);
      else add(totals, country, n, pageType === "Product page" ? n : 0, pageType === "No page" ? n : 0);
    } else if (metric === "discovery") {
      if (type === "Impression") add(totals, country, n, 0);
      else add(totals, country, 0, !pageType ? null : pageType === "Product page" ? n : 0);
    }
  }
}

type List = (path: string) => ReturnType<typeof ascGetAllPages>;
type Reader = { list: List; checkDeadline: () => void };

async function snapshots(
  { list, checkDeadline }: Reader,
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
  const limit = granularity === "WEEKLY" ? 8 : metric === "discovery" ? 14 : 35;
  if (pending.length > limit) throw Error("Unexpected report count");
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
          checkDeadline();
          readSegment(await download(s.attributes), appId, processed, metric, granularity, periods, positive);
        }
        batches.push({ processed, periods, positive });
      }
    }),
  );
  const latest = new Map<string, Totals>();
  const seen = new Map<string, string>();
  // An aged daily delivery can lose all traffic or retain only updates.
  // Keep the entire newest positive revision, including any conflicting tie.
  batches.sort((a, b) => b.processed.localeCompare(a.processed));
  const newestPositive = new Map<string, string>();
  if (granularity === "DAILY") {
    for (const { processed, positive } of batches) {
      for (const day of positive) if (!newestPositive.has(day)) newestPositive.set(day, processed);
    }
  }
  for (const { processed, periods } of batches) {
    for (const [day, totals] of periods) {
      if (newestPositive.has(day) && newestPositive.get(day) !== processed) continue;
      if (!seen.has(day)) {
        seen.set(day, processed);
        if (totals) latest.set(day, totals);
      } else if (seen.get(day) === processed) {
        latest.delete(day); // No ordering available for two revisions processed on the same day.
      }
    }
  }
  return { latest, seen };
}

async function readWeeks(reader: Reader, id: string, appId: string, metric: Metric, weeks: string[], today: string) {
  const { latest, seen } = await snapshots(reader, id, appId, metric, "WEEKLY", weeks[0], today);
  const result = new Map<string, Week>();
  for (const [day, totals] of latest) result.set(day, { totals, source: "weekly" });

  // Downloads can be daily-only. For Discovery, limit extra reads to the
  // newest completed week. Tied weekly revisions are not a missing report.
  const eligible = metric === "discovery" ? weeks.slice(-1) : weeks;
  const gaps = eligible.filter((day) => !seen.has(day));
  if (!gaps.length) return result;
  const fallback = await snapshots(reader, id, appId, metric, "DAILY", gaps[0], today).catch(() => null);
  if (!fallback) return result;
  const daily = fallback.latest;
  for (const monday of gaps) {
    const days = dayRange(monday, addDays(monday, 6));
    if (!days.every((day) => daily.has(day))) continue;
    const totals: Totals = new Map();
    try {
      for (const day of days) {
        for (const [country, counts] of daily.get(day)!) add(totals, country, ...counts);
      }
      result.set(monday, { totals, source: "daily" });
    } catch {
      // An overflowing sum invalidates only this week.
    }
  }
  return result;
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
  const checkDeadline = () => {
    if (Date.now() >= deadline) throw Error("Report deadline exceeded");
  };
  const list: List = async (path) => {
    checkDeadline();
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
      if (matches.length !== 1) return new Map<string, Week>();
      return readWeeks({ list, checkDeadline }, matches[0].id, appId, metric, weeks, today)
        .catch(() => new Map<string, Week>());
    };
    const [views, downloads] = await Promise.all([
      read("discovery", "App Store Discovery and Engagement Standard"),
      read("downloads", "App Downloads Standard"),
    ]);
    // Absence of a country in a complete snapshot means zero reported Search events.
    // The absence of that snapshot means unknown and must survive the UI and MCP.
    return weeks.flatMap((day) => {
      // Only a fully assigned counter can establish zeros for absent countries.
      // A missing territory on a nonproduct page does not affect product views.
      const discovery = views.get(day);
      const [unassignedImpressions, unassignedViews] = discovery?.totals.get(undefined) ?? [0, 0];
      const v = unassignedImpressions === 0 || unassignedViews === 0 ? discovery : undefined;
      const firsts = downloads.get(day);
      const d = firsts?.totals.has(undefined) ? undefined : firsts;
      if (!v && !d) return [];
      return [...countries].map((country) => {
        const [impressions, productViews] = v ? (v.totals.get(country) ?? [0, 0]) : [null, null];
        const [downloads, productDownloads, listDownloads] = d ? (d.totals.get(country) ?? [0, 0, 0]) : [null, null, null];
        const otherDownloads = downloads === null || productDownloads === null || listDownloads === null
          ? null : downloads - productDownloads - listDownloads;
        return {
          day, country,
          impressions: unassignedImpressions === 0 ? impressions : null,
          productViews: unassignedViews === 0 ? productViews : null,
          downloads, listDownloads, productDownloads, otherDownloads,
          discoverySource: v?.source ?? null,
          downloadSource: d?.source ?? null,
        };
      });
    });
  } catch {
    // Network errors may include a signed segment URL.
    throw Error("Apple search reports unavailable");
  }
}
