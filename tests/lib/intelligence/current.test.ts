import { expect, test } from "vitest";
import { runIntelligence } from "@/lib/intelligence/engine";
import { currentInsights } from "@/lib/intelligence/current";
import type { Config } from "@/lib/store/paths";

const current = { term: "meter", country: "us" };
const config = (countFrom?: string): Config => ({
  apps: { "1": { hidden: false, archived: false, keywords: [current], countFrom } },
});

async function snapshot(countFrom?: string) {
  const day = "2026-07-17";
  const funnel = { impressions: 0, pageViews: 0, downloads: 0 };
  return runIntelligence({
    day,
    apps: [{
      appId: "1", name: "One", countFrom, releases: [],
      downloads: [{ day, value: 3 }], funnelToday: funnel, funnelBaseline: funnel,
      keywords: [
        { ...current, day, rank: 10 },
        { ...current, country: "ca", day, rank: 11 },
        { ...current, term: "removed", day, rank: 12 },
      ],
    }],
  });
}

test("legacy funnel diagnoses cannot survive without their comparison window", async () => {
  const cached = await snapshot();
  const funnel = cached.apps["1"].funnel;
  delete funnel.comparison;
  funnel.leak = "pageView_to_install";
  funnel.message = "Screenshots/icon/rating likely.";
  const current = currentInsights(cached, config()).apps["1"];
  expect(current.funnel.leak).toBe("none");
  expect(current.funnel.message).toContain("Waiting");
  expect(current.forecast).toEqual(cached.apps["1"].forecast);
  expect(funnel.leak).toBe("pageView_to_install");
});

test("a cached recommendation disappears immediately when a watch changes", async () => {
  const cached = await snapshot();
  const shown = currentInsights(cached, config());
  expect(shown.apps["1"].opportunities).toEqual([{ ...current, day: "2026-07-17", rank: 10, trend: "baseline" }]);
  expect(cached.apps["1"].opportunities).toHaveLength(3);
  expect(currentInsights(cached, { apps: {} }).apps["1"].opportunities).toEqual([]);
});

test("invalid saved watch entries do not break a good watch or undo its transfer cutoff", async () => {
  const cached = await snapshot("2026-07-16");
  const ownership = config("2026-07-16");
  for (const keywords of [{}, [null, 1, { term: 9, country: "us" }], "noise"]) {
    const saved = { ...ownership.apps["1"], keywords };
    const malformed = { apps: { "1": saved } } as unknown as Config;
    expect(currentInsights(cached, malformed).apps["1"].opportunities).toEqual([]);
    expect(currentInsights(await snapshot(), malformed).apps).toEqual({});
  }
  const mixed = config("2026-07-16");
  mixed.apps["1"].keywords = JSON.parse('[null,{"term":"meter","country":"us"},{"term":" ","country":"unlisted"}]');
  expect(currentInsights(cached, mixed).apps["1"].opportunities).toEqual([{ ...current, day: "2026-07-17", rank: 10, trend: "baseline" }]);
});

test("never reuse a snapshot from a different transfer window", async () => {
  const legacy = await snapshot();
  const transferred = await snapshot("2026-07-16");
  const ownership = config("2026-07-16");
  expect(currentInsights(legacy, ownership).apps).toEqual({});
  expect(currentInsights(transferred, config()).apps).toEqual({});
  expect(currentInsights(transferred, config("2026-07-15")).apps).toEqual({});
  expect(currentInsights(transferred, ownership).apps["1"].forecast.projected).toBe(24);
});

test("a cached diagnosis cannot blame a later release or assume there was none", async () => {
  const cached = await snapshot();
  const app = cached.apps["1"];
  for (const cause of ["No release nearby", "Near the 2.0 release (2026-07-18)"]) {
    app.anomaly = {
      appId: "1", day: "2026-07-17", value: 8, baseline: 18, metric: "downloads",
      direction: "drop", z: -3, nearRelease: true, cause,
    };
    const seen = currentInsights(cached, config()).apps["1"].anomaly!;
    expect(seen.cause).not.toMatch(/no release|2\.0/i);
    expect(seen.nearRelease).toBe(false);
    expect(app.anomaly.cause).toBe(cause);
  }
});
