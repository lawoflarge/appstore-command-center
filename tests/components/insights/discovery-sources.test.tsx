// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { DiscoverySources } from "@/components/insights/DiscoverySources";
import { runIntelligence } from "@/lib/intelligence/engine";
import type { FunnelStage } from "@/lib/intelligence/funnel";

afterEach(cleanup);

function week(si: number, sv: number, bi: number, bv: number, app: number, web: number, extra = 0): FunnelStage {
  return {
    downloads: 0, downloadDays: 0, impressions: si + bi + extra, pageViews: sv + bv + app + web,
    searchImpressions: si,
    trafficSources: {
      "App Store search": { impressions: si, pageViews: sv },
      "App Store browse": { impressions: bi, pageViews: bv },
      "App referrer": { impressions: extra, pageViews: app },
      "Web referrer": { impressions: 0, pageViews: web },
    },
  };
}

function snapshot(
  funnelBaseline = week(1381, 45, 348, 64, 272, 16),
  funnelToday = week(1119, 31, 288, 49, 280, 15),
) {
  return runIntelligence({ day: "2027-01-01", apps: [{
    appId: "123", name: "One", downloads: [], keywords: [], releases: [],
    funnelToday, funnelBaseline,
    searchMarkets: { through: "2026-12-29", downloadsComplete: false, rows: [
      { country: "US", impressions: [1381, 1119], views: [45, 31] },
    ] },
  }] });
}

test("shows opposite trends for all pages and Search plus Browse even with pending Downloads", async () => {
  const ui = render(<DiscoverySources insights={await snapshot()} />);
  expect(ui.getByText(/Weeks ending 2026-12-22 and 2026-12-29/)).toBeTruthy();
  expect(ui.getByText(/Opposite trends/)).toBeTruthy();
  for (const pair of ["22.96 → 26.65", "6.30 → 5.69", "45 → 31", "64 → 49", "272 → 280", "16 → 15"]) {
    expect(ui.getByText(pair)).toBeTruthy();
  }
  expect(ui.container.querySelector("a")?.getAttribute("href"))
    .toBe("/insights?appId=123&through=2026-12-29&metric=impressions#search-markets");
});

test("uses source-specific impressions and never invents a rate without a denominator", async () => {
  const prior = week(100, 4, 0, 0, 1, 0, 100);
  const current = week(0, 0, 0, 0, 0, 1);
  current.pageViews += 3;
  current.trafficSources!.Unavailable = { pageViews: 3, impressions: 0 };
  const ui = render(<DiscoverySources insights={await snapshot(prior, current)} />);
  expect(ui.getByText("4.00 → —")).toBeTruthy();
  expect(ui.getByText("2.50 → —")).toBeTruthy();
  expect(ui.getByText("0 → 3")).toBeTruthy();
  expect(ui.queryByText(/Opposite trends/)).toBeNull();
});

test("does not show missing, stale or inconsistent snapshot details", async () => {
  const data = await snapshot();
  const comparison = data.apps["123"].funnel.comparison!;
  const traffic = comparison.traffic!;
  const sources = traffic.sources!;
  const view = () => render(<DiscoverySources insights={data} />).container.childElementCount;
  comparison.through = "2026-12-28";
  expect(view()).toBe(0);
  comparison.through = "2026-12-29";
  traffic.sources = undefined;
  expect(view()).toBe(0);
  traffic.sources = sources;
  traffic.search!.current++;
  expect(view()).toBe(0);
  traffic.search!.current--;
  sources.prior["App referrer"].pageViews++;
  expect(view()).toBe(0);
  sources.prior["App referrer"].pageViews--;
  sources.current["Unrecognized"] = { pageViews: 0, impressions: 0 };
  expect(view()).toBe(0);
});
