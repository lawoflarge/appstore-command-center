import { z } from "zod";
import type { Store } from "@/lib/store/store";
import { appId } from "./contract";

// Google reports calendar dates in Pacific time. Keep dates as supplied, including across DST.
const timeZone = "America/Los_Angeles";
const date = new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
const count = z.int().min(0).max(1_000_000_000);
const counts = z.strictObject({ impressions: count, clicks: count });
const web = counts.extend({ position: z.number().positive().nullable() });
const query = web.extend({
  term: z.string().min(1).max(150).regex(/^[^\p{Cc}\p{Cf}]+$/u).refine(t => t.trim() === t),
});
const path = z.string().max(128).regex(/^\/en\/(?:apps|guides|tools)\/[a-z0-9]+(?:-[a-z0-9]+)*$/);
const daily = z.array(counts.extend({ day: z.iso.date() })).length(28);
type Counts = z.infer<typeof counts>;
type Dates = z.infer<typeof daily>;
const sum = (rows: Counts[]) => rows.reduce(
  (a, b) => ({ clicks: a.clicks + b.clicks, impressions: a.impressions + b.impressions }),
  { clicks: 0, impressions: 0 },
);
const fits = (a: Counts, b: Counts) => a.clicks <= b.clicks && a.impressions <= b.impressions;
const same = (a: Counts, b: Counts) => a.clicks === b.clicks && a.impressions === b.impressions;
const unique = (values: string[]) => new Set(values).size === values.length;

// Queries are present only for a separate, exact-URL-filtered Web export.
// Property-wide terms and AI search prompts cannot be assigned to an app.
const page = z.strictObject({
  appId, path, web: web.nullable(), ai: counts.nullable(),
  detail: z.strictObject({ path, dates: daily, queries: z.array(query).max(100) }).nullable(),
}).refine(({ path, web, ai, detail }) => {
  if (!web) return !detail && !!ai;
  if (ai && !fits(ai, web)) return false;
  return !detail || (detail.path === path && same(sum(detail.dates), web)
    && fits(sum(detail.queries), web) && unique(detail.queries.map(q => q.term)));
});

// ISO date-only strings parse at UTC midnight, even across a daylight saving change.
// Invalid dates yield NaN. Zod may still run these refinements for invalid strings or lengths.
const follows = (day: string, prior: string) => Date.parse(day) - Date.parse(prior) === 86_400_000;

const period = z.strictObject({
  web: daily, ai: daily.nullable(), pages: z.array(page).max(500),
}).refine(({ web, ai, pages }) => {
  if (web.length !== 28 || !unique(pages.map(p => p.path))) return false;
  const webTotals = sum(web), aiTotals = ai && sum(ai);
  const aligned = (days: Dates) => days.length === web.length && days.every((r, i) => r.day === web[i].day && fits(r, web[i]));
  return web.every((r, i) => i === 0 || follows(r.day, web[i - 1].day))
    && (!ai || aligned(ai))
    && pages.every(p => (!p.web || fits(p.web, webTotals))
      && (!p.ai || (!!aiTotals && fits(p.ai, aiTotals))) && (!p.detail || aligned(p.detail.dates)));
});

export const googleSnapshot = z.strictObject({
  property: z.literal("lawoflarge.app"),
  exportedAt: z.iso.datetime(), previous: period.nullable(), current: period,
}).refine(({ current, previous, exportedAt }) => {
  const timestamp = Date.parse(exportedAt);
  if (current.web.length !== 28 || !Number.isFinite(timestamp) || current.web[27].day >= date.format(timestamp)) return false;
  if (!previous) return true;
  if (previous.web.length !== 28 || !follows(current.web[0].day, previous.web[27].day)) return false;
  const ids = new Map(previous.pages.map(p => [p.path, p.appId]));
  return current.pages.every(p => !ids.has(p.path) || ids.get(p.path) === p.appId);
});

function summarize(p: z.infer<typeof period>, id: string) {
  // Google can credit multiple URLs in one result, while the property gets one impression.
  return {
    from: p.web[0].day, through: p.web[27].day,
    web: sum(p.web), ai: p.ai && sum(p.ai),
    pages: p.pages.filter(row => row.appId === id).map(row => ({
      path: row.path, web: row.web, ai: row.ai, queries: row.detail?.queries ?? null,
    })),
  };
}

// A sensitivity check only. Always keep the original totals and remove matching
// weekdays from both windows. Choose the first pair on ties.
function busiestPair(before: Dates, after: Dates) {
  let index = 0, previousRemoved = 0;
  for (let i = 0; i < before.length - 1; i++) {
    const n = before[i].impressions + before[i + 1].impressions;
    if (n > previousRemoved) { index = i; previousRemoved = n; }
  }
  if (!previousRemoved) return null;
  const currentRemoved = after[index].impressions + after[index + 1].impressions;
  return {
    from: before[index].day, through: before[index + 1].day,
    matchedFrom: after[index].day, matchedThrough: after[index + 1].day,
    previousRemoved, currentRemoved,
    previousRemaining: sum(before).impressions - previousRemoved,
    currentRemaining: sum(after).impressions - currentRemoved,
  };
}

export async function readGoogleSnapshot(db: Store) {
  const value = await db.readJson<unknown>("data/keyword-lab/google-search.json", null);
  if (value === null) return null;
  const snapshot = googleSnapshot.safeParse(value);
  if (!snapshot.success || Date.parse(snapshot.data.exportedAt) > Date.now()) throw Error("Invalid search evidence");
  return snapshot.data;
}

export async function googleSearch(db: Store, id: string, cutoff = "") {
  const snapshot = await readGoogleSnapshot(db);
  if (!snapshot) return null;
  const { property, exportedAt, current } = snapshot;
  if (current.web[0].day < cutoff) return null;
  const prior = snapshot.previous;
  const previous = prior && prior.web[0].day >= cutoff ? prior : null;
  const latest = summarize(current, id);
  const candidate = latest.pages.flatMap(p => (p.queries ?? []).map(q => ({ ...q, path: p.path })))
    .filter(q => q.impressions >= 10 && q.clicks === 0 && q.position !== null && q.position <= 10)
    .sort((a, b) => b.impressions - a.impressions)[0] ?? null;
  return {
    appId: id, property, exportedAt, timeZone, candidate,
    previous: previous && summarize(previous, id), current: latest,
    sensitivity: previous && busiestPair(previous.web, current.web),
  };
}
