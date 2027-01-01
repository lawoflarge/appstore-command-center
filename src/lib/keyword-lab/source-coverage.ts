import { z } from "zod";
import type { Store } from "@/lib/store/store";
import { addDays } from "@/lib/dates";
import { referralSources, type ReferralSource } from "@/lib/intelligence/referral-sources";
import { appId } from "./contract";
import { readGoogleSnapshot } from "./google-search";

const channels = z.enum(referralSources.map(([key]) => key));
const counts = z.partialRecord(channels, z.int().positive().max(1_000_000_000));
// Missing week = no file. Null = conflicting snapshots. Empty counts = no disclosed name.
const weeks = z.record(z.iso.date(), counts.nullable()).nullable();
const snapshot = z.strictObject({
  starts: z.array(z.iso.date()).length(4),
  apps: z.array(z.strictObject({
    id: appId, at: z.iso.datetime(), data: z.strictObject({ downloads: weeks, views: weeks }),
  })).max(500),
});

export function parseReferralSnapshot(value: unknown) {
  const validated = snapshot.safeParse(value);
  if (!validated.success) throw Error("Invalid referral evidence");
  const { starts, apps } = validated.data;
  if (new Date(starts[0]).getUTCDay() !== 1 || !starts.every((s, i) => s === addDays(starts[0], i * 7))
    || new Set(apps.map(a => a.id)).size !== apps.length) throw Error("Invalid referral evidence");
  const closed = Date.parse(addDays(starts[3], 7));
  for (const app of apps) {
    const read = Date.parse(app.at);
    if (!Number.isFinite(read) || read < closed || read > Date.now()) throw Error("Invalid referral evidence");
    for (const metric of [app.data.downloads, app.data.views]) {
      if (metric && Object.keys(metric).some(day => !starts.includes(day))) throw Error("Invalid referral evidence");
    }
  }
  return validated.data;
}

type Visibility = Map<string, string>;
type Metric = z.output<typeof weeks>;

function disclosed(metric: Metric, days: string[], key: ReferralSource) {
  const values = days.flatMap(day => metric?.[day]?.[key] ?? []);
  return values.length ? values.reduce((a, b) => a + b) : null;
}

function appleCoverage(raw: unknown, visible: Visibility) {
  if (raw === null) return null;
  const { starts, apps } = parseReferralSnapshot(raw);
  const checks: number[] = [];
  let eligibleWeeks = 0, downloadWeeks = 0, viewWeeks = 0, downloadTies = 0, viewTies = 0;
  let namedDownloads = 0, namedViews = 0;
  let from = starts[3];
  const disclosures = apps.flatMap(({ id, at, data }) => {
    const cutoff = visible.get(id);
    if (cutoff === undefined) return [];
    const days = starts.filter(day => day >= cutoff);
    if (!days.length) return [];
    if (days[0] < from) from = days[0];
    checks.push(Date.parse(at));
    eligibleWeeks += days.length;
    for (const day of days) {
      if (data.downloads?.[day]) downloadWeeks++;
      if (Object.keys(data.downloads?.[day] ?? {}).length) namedDownloads++;
      if (Object.keys(data.views?.[day] ?? {}).length) namedViews++;
      if (data.views?.[day]) viewWeeks++;
      if (data.downloads?.[day] === null) downloadTies++;
      if (data.views?.[day] === null) viewTies++;
    }
    return referralSources.flatMap(([source, label]) => {
      const downloads = disclosed(data.downloads, days, source);
      const views = disclosed(data.views, days, source);
      if (downloads === null && views === null) return [];
      const weekly = days.map(week => ({
        week, downloads: data.downloads?.[week]?.[source] ?? null, views: data.views?.[week]?.[source] ?? null,
      }));
      return [{ appId: id, source, label, from: days[0], downloads, views, weekly }];
    });
  });
  if (!checks.length) return null;
  return {
    from, through: addDays(starts[3], 6),
    firstCheck: new Date(Math.min(...checks)).toISOString(), lastCheck: new Date(Math.max(...checks)).toISOString(),
    checkedApps: checks.length, eligibleWeeks, downloadWeeks, viewWeeks, namedDownloads, namedViews, downloadTies, viewTies,
    disclosures: disclosures.sort((a, b) => (b.downloads ?? 0) - (a.downloads ?? 0) || (b.views ?? 0) - (a.views ?? 0)),
  };
}

async function googleCoverage(db: Store, visible: Visibility) {
  const evidence = await readGoogleSnapshot(db);
  if (!evidence) return null;
  const { current, exportedAt, property } = evidence;
  const from = current.web[0].day;
  const pages = current.pages.flatMap(({ appId, path, web, ai, detail }) => {
    const cutoff = visible.get(appId);
    if (cutoff === undefined || from < cutoff) return [];
    return [{ appId, path, web, ai, queries: detail?.queries.length ?? null }];
  });
  // Each page stands on its own. Google may count a property only once for multiple URLs.
  pages.sort((a, b) => (b.ai?.clicks ?? 0) - (a.ai?.clicks ?? 0) ||
    (b.web?.impressions ?? 0) - (a.web?.impressions ?? 0) || a.path.localeCompare(b.path));
  return {
    from, through: current.web[27].day, property, exportedAt,
    appsWithPages: new Set(pages.map(p => p.appId)).size, pages,
  };
}

export async function sourceCoverage(db: Store, visible: Visibility) {
  const [apple, google] = await Promise.all([
    db.readJson<unknown>("data/keyword-lab/apple-referrals.json", null).then(raw => appleCoverage(raw, visible)),
    googleCoverage(db, visible),
  ]);
  return { apps: visible.size, visibleIds: [...visible.keys()].sort(), apple, google };
}
