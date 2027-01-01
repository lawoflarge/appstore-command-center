import { isCalendarDay } from "@/lib/countFrom";
import { deliveredBy, reportedDownloads } from "@/lib/intelligence/funnel";
import { addDays, dayRange, rowsInMonth, ymd } from "@/lib/dates";
import { reconciledSearchPages, reportedTraffic, sourceTotals } from "@/lib/sources/analytics";
import { analyticsPath, type AnalyticsDay, type RatingPoint } from "@/lib/store/paths";
import type { Store } from "@/lib/store/store";
import { actions, type Version } from "./contract";

type Metrics = { impressions: number | null; downloads: number | null; pages?: AnalyticsDay["searchDownloadPages"] };
type Change = { locale: string; before: string; after: string; reason: string };
export type Entry = {
  version: string;
  baseline: string;
  status: string;
  release: string | null;
  recorded: string;
  changes: Change[];
  caveats: string[];
};
export type Outcome = Omit<Entry, "recorded"> & {
  canComparePositions: boolean;
  windows: {
    days: number;
    before: Metrics;
    after: Metrics;
    through: string | null;
    overlap: boolean;
  }[];
};

const path = (id: string) => "data/" + id + "/keyword-lab/releases.json";
const search = "App Store search";

// A duplicate date cannot establish which delivery to use. The importer resolves revisions upstream.
export function uniqueDays(raw: AnalyticsDay[], cutoff: string, today: string) {
  const rows = new Map<string, AnalyticsDay>();
  const repeated = new Set<string>();
  for (const row of raw) {
    if (!isCalendarDay(row.day) || row.day < cutoff || row.day >= today) continue;
    if (rows.has(row.day)) repeated.add(row.day);
    rows.set(row.day, row);
  }
  for (const day of repeated) rows.delete(day);
  return rows;
}

export function searchTotals(rows: Map<string, AnalyticsDay>, days: string[], today: string): Metrics {
  const values = days.flatMap((day) => rows.get(day) ?? []);
  if (!days.length || days.length !== values.length) return { impressions: null, downloads: null };
  const sources = values.every((row) => reportedDownloads(row, today)) ? sourceTotals(values) : undefined;
  const traffic = values.map((row) => {
    if (!deliveredBy(row.day, row.discoveryProcessed, today)) return;
    return reportedTraffic(row);
  });
  const downloads = sources?.get(search) ?? 0;
  const impressions = traffic.reduce((n, t) => n + (t?.[search]?.impressions ?? 0), 0);
  return {
    downloads: sources && Number.isSafeInteger(downloads) ? downloads : null,
    impressions: traffic.every(Boolean) && Number.isSafeInteger(impressions) ? impressions : null,
  };
}

function releaseTotals(rows: Map<string, AnalyticsDay>, days: string[], today: string): Metrics {
  const totals = searchTotals(rows, days, today);
  if (totals.downloads === null) return totals;
  const pages = { list: 0, product: 0, other: 0 };
  for (const day of days) {
    const row = rows.get(day);
    const split = row && reconciledSearchPages(row);
    if (!split) return totals;
    pages.list += split.list;
    pages.product += split.product;
    pages.other += split.other;
  }
  if (Number.isSafeInteger(totals.downloads) && pages.list + pages.product + pages.other === totals.downloads) {
    return { ...totals, pages };
  }
  return totals;
}

function windows(date: string | null) {
  return [7, 28].map((days) => ({
    days,
    before: date ? dayRange(addDays(date, -days), addDays(date, -1)) : [],
    after: date ? dayRange(addDays(date, 1), addDays(date, days)) : [],
  }));
}

function eligible(e: Entry, cutoff: string, today: string) {
  return (
    isCalendarDay(e.recorded) &&
    e.recorded >= cutoff &&
    (e.release === null || (isCalendarDay(e.release) && e.release >= cutoff && e.release <= today))
  );
}

async function releaseEntries(db: Store, id: string, cutoff: string, today: string) {
  const history = await db.readJson<Entry[]>(path(id), []);
  const entries = history.filter((e) => eligible(e, cutoff, today));
  const excluded = new Set(history.filter((e) => !eligible(e, cutoff, today)).map((e) => e.version));
  const selected = entries
    .filter((e) => e.baseline && !excluded.has(e.baseline))
    .slice(-20)
    .reverse();
  return { entries, selected };
}

function overlaps(entries: Entry[], e: Entry, days: number) {
  if (!e.release) return false;
  const from = addDays(e.release, -days), through = addDays(e.release, days);
  return entries.some((other) =>
    other.version !== e.version && other.release !== null && other.release >= from && other.release <= through,
  );
}

function canComparePositions(entries: Entry[], row: Entry) {
  return row.status === "LIVE" && !!row.release && row.baseline !== row.version &&
    actions.releasePositions.shape.version.safeParse(row.version).success &&
    entries.filter((entry) => entry.version === row.version).length === 1;
}

// Only an owned, published version can supply the anchor. A request cannot set a release date.
export async function positionWindow(
  db: Store, id: string, version: string, days: 7 | 28, cutoff: string, today: string, betweenReleases = false,
) {
  const { entries, selected } = await releaseEntries(db, id, cutoff, today);
  const row = selected.find((e) => e.version === version);
  if (!row?.release || !canComparePositions(entries, row)) throw Error("Published release unavailable");
  const release = row.release;
  const start = addDays(release, -days);
  const window = {
    version, days, release, baseline: row.baseline, overlap: overlaps(entries, row, days),
    from: start < cutoff ? cutoff : start, through: addDays(release, days),
  };
  if (!betweenReleases) return window;

  // Clip before choosing the last observation on each side. A later version
  // can otherwise overwrite the only observation of the requested version.
  const neighbors = entries
    .filter((entry): entry is Entry & { release: string } =>
      entry.status === "LIVE" && entry.version !== version && !!entry.release)
    .sort((a, b) => a.release.localeCompare(b.release));
  const sameDay = neighbors.some(e => e.release === release);
  const prior = neighbors.findLast(e => e.release < release);
  const next = neighbors.find(e => e.release > release)?.release ?? null;
  const baseline = !sameDay && prior?.version === row.baseline &&
    neighbors.filter(e => e.release === prior.release || e.version === row.baseline).length === 1
    ? prior.release : null;
  // The anchor is excluded, so a bound equal to release leaves that side empty.
  return {
    ...window, boundaries: { baseline, next, sameDay },
    from: !baseline ? release : baseline >= window.from ? addDays(baseline, 1) : window.from,
    through: sameDay ? release : next && next <= window.through ? addDays(next, -1) : window.through,
  };
}

// Use the public iOS release instant. Submission and review dates are never proxies for exposure.
export async function outcomes(db: Store, id: string, cutoff = "", today = ymd(new Date())): Promise<Outcome[]> {
  const { entries, selected } = await releaseEntries(db, id, cutoff, today);
  const months = new Set(
    selected
      .flatMap((e) => windows(e.release).flatMap((w) => w.before.concat(w.after)))
      .filter((day) => day >= cutoff && day < today)
      .map((day) => day.slice(0, 7)),
  );
  const raw = await Promise.all(
    [...months].map(async (m) => rowsInMonth(await db.readJson<AnalyticsDay[]>(analyticsPath(id, m), []), m)),
  );
  const rows = uniqueDays(raw.flat(), cutoff, today);
  return selected.map((e) => ({
    canComparePositions: canComparePositions(entries, e),
    version: e.version,
    baseline: e.baseline,
    status: e.status,
    release: e.release,
    changes: e.changes.filter((c) => c.before !== c.after),
    caveats: e.caveats,
    windows: windows(e.release).map((w) => ({
      days: w.days,
      through: w.after.at(-1) ?? null,
      before: releaseTotals(rows, w.before, today),
      after: releaseTotals(rows, w.after, today),
      overlap: overlaps(entries, e, w.days),
    })),
  }));
}

// The ratings lookup already observes release dates. Fetch private metadata once per new live version.
export async function captureRelease(
  db: Store,
  id: string,
  rating: RatingPoint,
  cutoff: string | undefined,
  load: () => Promise<Version[]>,
) {
  const date = rating.releaseUTC,
    version = rating.release?.version;
  if (!version || !isCalendarDay(date) || date < (cutoff ?? "") || date > rating.day) return;
  const history = await db.readJson<Entry[]>(path(id), []);
  if (history.some((e) => e.version === version && e.release)) return;
  const live = (await load()).find(
    (v) => v.platform === "IOS" && v.state === "READY_FOR_SALE" && v.version === version,
  );
  if (!live?.listings.length) return;
  await db.writeJson<Entry[]>(path(id), [], "Record published iOS search terms", (previous) => {
    const entries = previous ?? [];
    if (entries.some((e) => e.version === version && e.release)) return entries;
    const allowed = entries.filter((e) => eligible(e, cutoff ?? "", date));
    const plan = allowed.find((e) => e.version === version);
    const blocked = entries.some((e) => e.version === plan?.baseline && !eligible(e, cutoff ?? "", date));
    const prior = allowed
      .slice()
      .reverse()
      .filter((e) => e.release && e.release >= (cutoff ?? "") && e.release <= date)
      .sort((a, b) => b.release!.localeCompare(a.release!))[0];
    const planned = blocked || (prior && prior.version !== plan?.baseline) ? undefined : plan;
    const actual = new Map(live.listings.map((l) => [l.locale, l.keywords]));
    const original = new Map((prior?.changes ?? []).map((c) => [c.locale, c.after]));
    const changes = [
      ...new Set([...actual.keys(), ...original.keys(), ...(planned?.changes ?? []).map((c) => c.locale)]),
    ].map((locale) => {
      const intended = planned?.changes.find((c) => c.locale === locale);
      const after = actual.get(locale) ?? "";
      return {
        locale,
        before: original.get(locale) ?? intended?.before ?? "",
        after,
        reason: intended?.after === after ? intended.reason : "Observed in the published listing.",
      };
    });
    const caveats = [...(planned?.caveats ?? [])];
    if (planned && changes.some((c) => planned.changes.find((x) => x.locale === c.locale)?.after !== c.after))
      caveats.push("Published copy differs from the saved plan.");
    const entry: Entry = {
      version,
      release: date,
      recorded: rating.day,
      status: "LIVE",
      baseline: prior?.version ?? planned?.baseline ?? "",
      changes,
      caveats,
    };
    return [...entries.filter((e) => e.version !== version), entry];
  });
}
