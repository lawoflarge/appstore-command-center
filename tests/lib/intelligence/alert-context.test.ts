import { expect, test } from "vitest";
import { addDays } from "@/lib/dates";
import { currentInsights, readInsights } from "@/lib/intelligence/current";
import { buildActionItems } from "@/lib/intelligence/actions";
import { sourceNote } from "@/lib/intelligence/alert-context";
import { diagnoseFunnel, funnelWeeks } from "@/lib/intelligence/funnel";
import type { Insights } from "@/lib/intelligence/engine";
import type { AnalyticsDay } from "@/lib/store/paths";

const snapshot = "2026-07-07";

function traffic(): AnalyticsDay[] {
  return Array.from({ length: 14 }, (_, i) => {
    const initial = i < 7;
    const search = initial ? 95 : 190;
    const referrals = initial ? 8 : 3;
    return {
      day: addDays(snapshot, i - 16), impressions: search + 5, pageViews: 30,
      downloads: referrals + 2, sessions: 0, activeDevices: 0, crashes: 0, deletions: 0,
      bySource: { "App referrer": referrals, "App Store search": 2 },
      trafficBySource: {
        "App Store search": { impressions: search, pageViews: 4 },
        "App Store browse": { impressions: 5, pageViews: 1 },
        "App referrer": { impressions: 0, pageViews: 25 },
      },
    };
  });
}
function report() {
  const { funnelToday, funnelBaseline } = funnelWeeks(traffic(), snapshot);
  return diagnoseFunnel(funnelToday, funnelBaseline, "2026-07-04");
}

test("a referral loss is visible even as search impressions rise", () => {
  const message = sourceNote(traffic(), snapshot, report());
  expect(message).toContain("App referrals 56 → 21");
  expect(message).toContain("Search impressions 665 → 1,330");
  expect(message).toContain("Views 210 → 210");
  expect(message).not.toMatch(/conversion|caused|likely/i);
});

test("omit incomplete breakdowns and do not attach newer data to an older alert", () => {
  const rows = traffic();
  delete rows[0].trafficBySource;
  expect(sourceNote(rows, snapshot, report())).toContain("App referrals");
  expect(sourceNote(rows, snapshot, report())).not.toContain("Search impressions");
  rows[2].bySource = {};
  expect(sourceNote(rows, snapshot, report())).not.toContain("App referrals");
  rows[3].pageViews += 1;
  expect(sourceNote(rows, snapshot, report())).toBeUndefined();
  expect(sourceNote(traffic().slice(1), snapshot, report())).toBeUndefined();
  expect(sourceNote(traffic(), "2026-07-08", report())).toBeUndefined();
});

test("saved alerts get evidence from the right months without changing the saved snapshot", async () => {
  const saved: Insights = { generatedAt: snapshot, apps: { "12": {
    name: "Example", opportunities: [], forecast: { soFar: 42, projected: 60, band: { low: 25, high: 85 } },
    anomaly: { appId: "12", day: "2026-07-01", value: 20, baseline: 46, metric: "downloads",
      direction: "drop", z: -4, nearRelease: false, cause: "No release nearby" },
    funnel: report(),
  } } };
  const lookup = new Map<string, unknown>([
    ["data/insights.json", saved],
    ["data/12/ratings/2026-06.json", [{ day: "2026-06-30", release: { date: "2026-06-30", version: "2.3" } }]],
    ["data/12/ratings/2026-07.json", [{ day: "2026-07-03", release: { date: "2026-07-02", version: "2.4" } }]],
    ["data/12/analytics/2026-06.json", traffic()],
    ["data/12/analytics/2026-07.json", traffic()],
  ]);
  const reader = { readJson: async <T>(key: string, fallback: T) =>
    (lookup.get(key) as T | undefined) ?? fallback };
  const enriched = await readInsights(reader, { apps: {} });
  const actions = buildActionItems(enriched);
  expect(actions[0].detail).toContain("2.3 release");
  expect(actions[0].detail).not.toContain("2.4");
  expect(actions[1].detail).toContain("App referrals 56 → 21");
  expect(saved.apps["12"].funnel.message).not.toContain("App referrals");
  expect(saved.apps["12"].anomaly?.nearRelease).toBe(false);
  const hidden = currentInsights(saved, { apps: { "12": { hidden: true, archived: false, keywords: [] } } });
  expect(hidden.apps).toEqual({});
});

test("zero downloads cannot hide a change to both traffic totals", () => {
  const rows = traffic();
  for (const row of rows.slice(7)) {
    row.downloads = 0;
    row.bySource = {};
  }
  const { funnelToday, funnelBaseline } = funnelWeeks(rows, snapshot);
  const old = diagnoseFunnel(funnelToday, funnelBaseline, "2026-07-04");
  expect(old.leak).toBe("pageView_to_install");
  expect(sourceNote(rows, snapshot, old)).toContain("Views 210 → 210");
  for (const row of rows.slice(7)) {
    row.pageViews *= 2;
    row.impressions *= 2;
  }
  expect(sourceNote(rows, snapshot, old)).toBeUndefined();
  delete old.comparison!.traffic;
  expect(sourceNote(rows, snapshot, old)).toBeUndefined();
});

test("optional read failures and a release before transfer leave the original alert usable", async () => {
  const release = { date: "2026-06-20", version: "3.1" };
  const saved: Insights = { generatedAt: snapshot, apps: { "12": {
    name: "Example", countFrom: "2026-06-21", opportunities: [],
    forecast: { soFar: 42, projected: 60, band: { low: 25, high: 85 } },
    anomaly: { appId: "12", day: "2026-06-21", value: 20, baseline: 46, metric: "downloads",
      direction: "drop", z: -4, nearRelease: true, cause: "A previous release", release },
    funnel: report(),
  } } };
  const reader = { readJson: async <T>(key: string) => {
    if (key === "data/insights.json") return saved as T;
    throw new Error("unavailable");
  } };
  const seen = await readInsights(reader, {
    apps: { "12": { hidden: false, archived: false, keywords: [], countFrom: "2026-06-21" } },
  });
  const app = seen.apps["12"];
  expect(app.anomaly?.nearRelease).toBe(false);
  expect(app.anomaly?.release).toBeUndefined();
  expect(app.funnel).toEqual(saved.apps["12"].funnel);
  expect(buildActionItems(seen)).toHaveLength(2);
});
