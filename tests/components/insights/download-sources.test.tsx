// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { DownloadSources } from "@/components/insights/DownloadSources";
import { dayRange } from "@/lib/dates";
import { runIntelligence } from "@/lib/intelligence/engine";
import { funnelWeeks } from "@/lib/intelligence/funnel";

afterEach(cleanup);
const day = "2027-01-01", through = "2026-12-29";

function rows() {
  return dayRange("2026-12-16", through).map((date, i) => {
    const current = i >= 7;
    return {
      day: date, impressions: 120, pageViews: 30, downloads: current ? 12 : 11,
      downloadsProcessed: day, discoveryProcessed: day, discoveryReported: true,
      bySource: {
        "App Store search": current ? 3 : 6, "App Store browse": 1,
        "App referrer": current ? 5 : 1, "Web referrer": 2, "Unavailable": 1,
      },
      searchDownloadPages: { list: current ? 1 : 3, product: 2, other: current ? 0 : 1 },
      trafficBySource: { "App Store search": { impressions: 120, pageViews: 30 } },
    };
  });
}

async function snapshot(dates: Parameters<typeof funnelWeeks>[0] = rows()) {
  return runIntelligence({ day, apps: [{
    appId: "123", name: "One", keywords: [], downloads: [], releases: [],
    ...funnelWeeks(dates, day),
    searchMarkets: { through, downloadsComplete: true, rows: [
      { country: "US", impressions: [840, 840], views: [210, 210], downloads: [42, 21] },
    ] },
  }] });
}

test("complete reports retain all channels and reveal a Search decline even when total first downloads rise", async () => {
  const ui = render(<DownloadSources insights={await snapshot(rows().reverse())} />);
  expect(ui.getByText(/Weeks ending 2026-12-22 and 2026-12-29/)).toBeTruthy();
  expect(ui.getByText(/offset the Search decline/)).toBeTruthy();
  for (const [label, pair] of [
    ["First downloads", "77 → 84"], ["Search", "42 → 21"], ["Results list", "21 → 7"],
    ["Product page", "14 → 14"], ["Other Search pages", "7 → 0"], ["Browse", "7 → 7"],
    ["App referrals", "7 → 35"], ["Web referrals", "14 → 14"], ["Other sources", "7 → 7"],
  ]) expect(ui.getByText(label).nextElementSibling?.textContent).toBe(pair);
  expect(ui.getByText("Search by country").getAttribute("href"))
    .toBe("/insights?appId=123&through=2026-12-29&metric=downloads#search-markets");
  expect(ui.getByText("Weekly referrals").getAttribute("href")).toBe("/app/123?referrals=1#weekly-referrals");
});

test("incomplete dates, legacy rows and irreconcilable downloads do not make a complete comparison", async () => {
  const [first, ...rest] = rows();
  for (const dates of [
    rest, [first, ...rest, first], [{ ...first, downloadsProcessed: undefined }, ...rest],
    [{ ...first, bySource: undefined }, ...rest], [{ ...first, downloads: 10 }, ...rest],
    [{ ...first, downloads: 0, downloadsPending: true, downloadsProcessed: undefined }, ...rest],
  ]) {
    const ui = render(<DownloadSources insights={await snapshot(dates)} />);
    expect(ui.container).toBeEmptyDOMElement();
    ui.unmount();
  }
});

test("a missing or corrupt page split and a mismatched country report preserve valid totals only", async () => {
  const [first, ...rest] = rows();
  for (const s of [await snapshot([{ ...first, searchDownloadPages: undefined }, ...rest]), await snapshot()]) {
    const app = s.apps["123"];
    const pages = app.funnel.comparison!.matched!.search!.pages;
    if (pages) pages.product.current++;
    app.searchMarkets!.rows[0].downloads![1]++;
    const ui = render(<DownloadSources insights={s} />);
    expect(ui.getByText("42 → 21")).toBeTruthy();
    expect(ui.getByText("Search page breakdown unavailable")).toBeTruthy();
    expect(ui.queryByText("Search by country")).toBeNull();
    ui.unmount();
  }
});

test("a stale or contradictory saved week never produces a referral comparison", async () => {
  const s = await snapshot();
  const c = s.apps["123"].funnel.comparison!;
  for (const invalid of [
    { ...c, matched: undefined }, { ...c, through: "2026-12-28" }, { ...c, downloads: c.downloads + 1 },
    { ...c, coverage: { prior: 6, current: 7 } }, { ...c, matched: { ...c.matched!, days: 6 } },
  ]) {
    s.apps["123"].funnel.comparison = invalid;
    expect(render(<DownloadSources insights={s} />).container).toBeEmptyDOMElement();
  }
  s.apps["123"].funnel.comparison = c;
  c.matched!.otherSources!.app.prior++;
  expect(render(<DownloadSources insights={s} />).container).toBeEmptyDOMElement();
});

test("a missing Discovery day cannot hide two full weeks of Downloads", async () => {
  const [first, ...rest] = rows();
  const s = await snapshot([{
    ...first, discoveryReported: false, discoveryProcessed: undefined, trafficBySource: undefined,
    impressions: 0, pageViews: 0,
  }, ...rest]);
  const app = s.apps["123"];
  expect(app.funnel.comparison).toBeUndefined();
  const ui = render(<DownloadSources insights={s} />);
  expect(ui.getByText("77 → 84")).toBeTruthy();
  expect(ui.getByText("21 → 7")).toBeTruthy();
  delete app.downloadWindow!.matched;
  ui.rerender(<DownloadSources insights={s} />);
  expect(ui.container).toBeEmptyDOMElement();
});

test("rejects ineligible, missing and contradictory daily evidence for a complete window", async () => {
  const s = await snapshot();
  const app = s.apps["123"], pairs = app.weekdayPairs!;
  const bad = [
    { countFrom: "2026-12-17" }, { countFrom: "bad" }, { weekdayPairs: undefined },
    { weekdayPairs: pairs.slice(0, 6) }, { weekdayPairs: [pairs[1], ...pairs.slice(1)] },
    { weekdayPairs: [{ ...pairs[0], search: { prior: 5, current: 3 } }, ...pairs.slice(1)] },
    { weekdayPairs: [{ ...pairs[0], browse: undefined }, ...pairs.slice(1)] },
  ];
  for (const fields of bad) {
    const invalid = { ...s, apps: { "123": { ...app, ...fields } } };
    expect(render(<DownloadSources insights={invalid} />).container).toBeEmptyDOMElement();
  }
});

test("a future Discovery delivery contributes no impressions to the Downloads-only snapshot", async () => {
  const [first, ...rest] = rows();
  const s = await snapshot([{ ...first, discoveryProcessed: "2027-01-02" }, ...rest]);
  const search = s.apps["123"].downloadWindow?.matched?.search;
  expect(search?.downloads).toEqual({ prior: 42, current: 21 });
  expect(search?.impressions).toBeUndefined();
  expect(render(<DownloadSources insights={s} />).getByText("77 → 84")).toBeTruthy();
});
