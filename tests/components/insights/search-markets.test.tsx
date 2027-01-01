// @vitest-environment jsdom
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { SearchMarkets } from "@/components/insights/SearchMarkets";
import { runIntelligence } from "@/lib/intelligence/engine";
import type { SearchMarkets as Markets } from "@/lib/intelligence/search-markets";

afterEach(cleanup);

const through = "2026-12-28";
const populated: Markets = {
  through, downloadsComplete: true,
  rows: [
    { country: "ES", impressions: [20, 42], views: [13, 1], downloads: [2, 0] },
    { country: "US", impressions: [101, 80], views: [3, 5], downloads: [1, 4] },
  ],
};

async function snapshot(...groups: (Markets | undefined)[]) {
  return runIntelligence({
    day: "2026-12-31",
    apps: groups.map((searchMarkets, i) => ({
      appId: String(i + 10), name: "App " + (i + 1), downloads: [], keywords: [], releases: [],
      funnelToday: null, funnelBaseline: null, searchMarkets,
    })),
  });
}

test("shows comparable dates, country changes and rankings for the right app and storefront", async () => {
  const view = render(<SearchMarkets insights={await snapshot(populated, undefined)} />);
  expect(view.getByText(/1 of 2 apps/).textContent).toContain("traffic");
  expect(view.container.textContent).toContain("2026-12-21 and 2026-12-28");
  const rows = view.getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect(rows[0].textContent).toContain("Spain");
  expect(rows[0].textContent).toContain("13 → 1");
  expect(rows[0].textContent).toContain("2 → 0");
  expect(within(rows[0]).getByRole("link").getAttribute("href")).toBe("/keyword-lab?appId=10&country=ES&view=rankings&through=2026-12-28&metric=impressions");
  const order = view.getByLabelText("Sort by");
  fireEvent.change(order, { target: { value: "impressions" } });
  expect(view.getAllByRole("listitem")[0].textContent).toContain("United States");
  fireEvent.change(order, { target: { value: "gains" } });
  expect(view.getAllByRole("listitem")[0].textContent).toContain("1 → 4");
  fireEvent.change(view.getByLabelText("Country"), { target: { value: "ES" } });
  expect(view.getAllByRole("listitem")).toHaveLength(1);
});

test("incomplete download coverage cannot display zeros or pass a downloads filter", async () => {
  const pending: Markets = {
    through, downloadsComplete: false,
    rows: [{ country: "US", impressions: [42, 0], views: [3, 0] }],
  };
  const view = render(<SearchMarkets insights={await snapshot(pending, populated)} />);
  const app = view.getByLabelText("App");
  fireEvent.change(app, { target: { value: "10" } });
  expect(view.getByRole("listitem").textContent).toContain("Incomplete");
  expect(view.getByRole("listitem").textContent).toContain("3 → 0");
  fireEvent.change(view.getByLabelText("Sort by"), { target: { value: "downloads" } });
  expect(view.queryByRole("listitem")).toBeNull();
  expect(view.container.textContent).toContain("No matching rows");
  fireEvent.change(app, { target: { value: "11" } });
  expect(view.getAllByRole("listitem")).toHaveLength(2);
});

test("separates quiet weeks from old snapshots and unsupported market codes", async () => {
  const quiet: Markets = { through, downloadsComplete: true, rows: [] };
  const view = render(<SearchMarkets insights={await snapshot(undefined, { ...populated, through: "2026-12-27" })} />);
  expect(view.container.textContent).toBe("");
  view.rerender(<SearchMarkets insights={await snapshot(quiet)} />);
  expect(view.container.textContent).toContain("No country rows to compare");
  view.rerender(<SearchMarkets insights={await snapshot({ ...populated, rows: [{ ...populated.rows[0], country: "ZZ" }] })} />);
  expect(view.getByRole("listitem").textContent).toContain("ZZ");
  expect(view.queryByRole("link")).toBeNull();
});

test("limits the initial results and resets that limit on a filter change", async () => {
  const view = render(<SearchMarkets insights={await snapshot(...Array.from({ length: 10 }, () => populated))} />);
  expect(view.getAllByRole("listitem")).toHaveLength(6);
  fireEvent.click(view.getByRole("button", { name: "Show 14 more" }));
  expect(view.getAllByRole("listitem")).toHaveLength(20);
  fireEvent.change(view.getByLabelText("Country"), { target: { value: "US" } });
  expect(view.getAllByRole("listitem")).toHaveLength(6);
  expect(view.getByRole("button", { name: "Show 4 more" })).toBeTruthy();
});

test("uses the snapshot across a year boundary and discards a stale country selection on refresh", async () => {
  const input = await snapshot(populated);
  const view = render(<SearchMarkets insights={input} />);
  fireEvent.change(view.getByLabelText("Country"), { target: { value: "ES" } });
  const updated = await snapshot({ ...populated, through: "2027-01-02", rows: populated.rows.slice(1) });
  view.rerender(<SearchMarkets insights={{ ...updated, generatedAt: "2027-01-05" }} />);
  expect(view.container.textContent).toContain("2026-12-26 and 2027-01-02");
  expect(view.getByRole("listitem").textContent).toContain("United States");
  expect(view.getByRole("listitem").textContent).not.toContain("Spain");
});

test("missing country splits cannot masquerade as zero Search activity or missing dates", async () => {
  const view = render(<SearchMarkets insights={await snapshot({ through, downloadsComplete: false, rows: [] })} />);
  expect(view.container.textContent).toContain("No country rows to compare");
  expect(view.container.textContent).toContain("0 have complete Search download breakdowns by country");
  expect(view.container.textContent).not.toMatch(/no Search activity|missing download dates/i);
});

test("discards malformed saved detail, mismatched coverage and duplicate countries per app", async () => {
  const first = populated.rows[0];
  const bad = [null, [null], [{ ...first, views: [1, null] }], [{ ...first, downloads: undefined }],
    [{ ...first, country: "USA" }], [first, first], [{ ...first, downloads: [-1, 0] }]];
  const input = await snapshot(populated, ...bad.map(rows => ({ ...populated, rows } as Markets)));
  const view = render(<SearchMarkets insights={input} />);
  expect(view.getByText(/1 of 8 apps/)).toBeTruthy();
  expect(view.getAllByRole("listitem")).toHaveLength(2);
});

test("only sends the intended weekly breakdown fields to the interactive filter", async () => {
  const row = { ...populated.rows[0], unexpected: "server-only" };
  const group = { ...populated, rows: [row], extra: "server-only" };
  const output = SearchMarkets({ insights: await snapshot(group) });
  expect(JSON.stringify(output?.props)).not.toContain("server-only");
});

test("finds rising visibility with fewer downloads and excludes partial or unchanged counts", async () => {
  const view = render(<SearchMarkets insights={await snapshot({
    through, downloadsComplete: false,
    rows: [{ country: "BR", impressions: [8, 41], views: [5, 0] }],
  }, {
    through, downloadsComplete: true,
    rows: [
      { country: "DE", impressions: [96, 118], views: [18, 8], downloads: [8, 5] },
      { country: "BR", impressions: [72, 154], views: [11, 12], downloads: [7, 5] },
      { country: "GB", impressions: [5, 5], views: [2, 1], downloads: [3, 0] },
      { country: "US", impressions: [70, 91], views: [0, 0], downloads: [0, 0] },
    ],
  })} />);
  const filter = view.getByLabelText("Pattern");
  fireEvent.change(filter, { target: { value: "reach-downloads" } });
  expect(view.getAllByRole("listitem")).toHaveLength(2);
  expect(view.getByText(/Showing 2 of 2/).textContent).toContain("1 app");
  expect(view.container.textContent).toContain("complete download breakdowns");
  expect(view.container.textContent).not.toContain("Incomplete");
  fireEvent.change(view.getByLabelText("Sort by"), { target: { value: "volume" } });
  expect(view.getAllByRole("listitem")[0].textContent).toContain("Brazil");
  fireEvent.change(filter, { target: { value: "reach-views" } });
  expect(view.getAllByRole("listitem")).toHaveLength(2);
  expect(view.getByText(/Showing 2 of 2/).textContent).toContain("2 apps");
  expect(view.container.textContent).toContain("Incomplete");
  fireEvent.change(view.getByLabelText("Country"), { target: { value: "BR" } });
  expect(view.getByRole("listitem").textContent).toContain("App 1");
  fireEvent.change(view.getByLabelText("Sort by"), { target: { value: "gains" } });
  expect(view.queryByRole("listitem")).toBeNull();
});

test("separates fewer views with rising first downloads from zero first downloads", async () => {
  const view = render(<SearchMarkets insights={await snapshot({
    through, downloadsComplete: true,
    rows: [
      { country: "DE", impressions: [311, 577], views: [17, 15], downloads: [13, 25] },
      { country: "FR", impressions: [4, 0], views: [3, 1], downloads: [1, 0] },
      { country: "GB", impressions: [21, 20], views: [2, 0], downloads: [2, 2] },
      { country: "US", impressions: [214, 70], views: [0, 0], downloads: [0, 0] },
    ],
  }, { through, downloadsComplete: false, rows: [
    { country: "JP", impressions: [9, 20], views: [3, 0] },
  ] })} />);
  const filter = view.getByLabelText("Pattern");
  fireEvent.change(filter, { target: { value: "views-down-firsts-up" } });
  expect(view.getByRole("listitem").textContent).toContain("13 → 25");
  fireEvent.change(filter, { target: { value: "no-downloads" } });
  expect(view.getByRole("listitem").textContent).toContain("United States");
  expect(view.container.textContent).toContain("zero first downloads from Search");
  expect(view.container.textContent).not.toContain("Incomplete");
  fireEvent.change(filter, { target: { value: "" } });
  expect(view.getAllByRole("listitem")).toHaveLength(5);
});

test("resets pagination when switching patterns and orders by latest impressions", async () => {
  const view = render(<SearchMarkets insights={await snapshot(...Array.from({ length: 10 }, () => populated))} />);
  fireEvent.change(view.getByLabelText("Sort by"), { target: { value: "volume" } });
  expect(view.getAllByRole("listitem")[0].textContent).toContain("United States");
  fireEvent.click(view.getByRole("button", { name: "Show 14 more" }));
  fireEvent.change(view.getByLabelText("Pattern"), { target: { value: "reach-views" } });
  expect(view.getAllByRole("listitem")).toHaveLength(6);
  expect(view.getByRole("button", { name: "Show 4 more" })).toBeTruthy();
});

test("an incomplete app cannot turn the zero-download filter into a result", async () => {
  const view = render(<SearchMarkets insights={await snapshot({
    through, downloadsComplete: false,
    rows: [{ country: "GB", impressions: [2, 20], views: [1, 0] }],
  }, populated)} />);
  fireEvent.change(view.getByLabelText("App"), { target: { value: "10" } });
  fireEvent.change(view.getByLabelText("Pattern"), { target: { value: "no-downloads" } });
  expect(view.queryByRole("listitem")).toBeNull();
  expect(view.container.textContent).toContain("No matching rows");
  expect(view.container.textContent).toContain("This app has incomplete Search download data");
  expect(view.container.textContent).not.toContain("The latest week had");
  fireEvent.change(view.getByLabelText("App"), { target: { value: "11" } });
  expect(view.getByRole("listitem").textContent).toContain("Spain");
  expect(view.container.textContent).not.toContain("This app has incomplete Search download data");
});

const split: Markets = {
  through, downloadsComplete: true,
  rows: [
    { country: "PK", impressions: [98, 122], views: [5, 6], downloads: [4, 0],
      pages: { list: [4, 0], product: [0, 0], other: [0, 0] } },
    { country: "ES", impressions: [59, 34], views: [13, 1], downloads: [11, 4],
      pages: { list: [6, 3], product: [5, 1], other: [0, 0] } },
    { country: "DE", impressions: [40, 50], views: [5, 5], downloads: [9, 9],
      pages: { list: [7, 1], product: [1, 7], other: [1, 1] } },
  ],
};

test("can find lost list or product page downloads even when total first downloads stay flat", async () => {
  const view = render(<SearchMarkets insights={await snapshot(populated, split)} />);
  const order = view.getByLabelText("Sort by");
  fireEvent.change(order, { target: { value: "list" } });
  const rows = view.getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(view.container.textContent).toContain("Check rankings and impressions before testing the first screenshot.");
  expect(rows[0].textContent).toContain("Germany");
  expect(rows[0].textContent).toContain("9 → 9");
  expect(rows[0].textContent).toContain("Results list7 → 1");
  expect(rows[0].textContent).toContain("Product page1 → 7");
  expect(rows[0].textContent).toContain("Other1 → 1");
  expect(rows[1].textContent).toContain("Pakistan");
  expect(rows[1].textContent).toContain("Results list4 → 0");
  fireEvent.change(order, { target: { value: "product" } });
  const top = view.getAllByRole("listitem")[0];
  expect(view.container.textContent).toContain("Check product page views before testing the gallery.");
  expect(top.textContent).toContain("Spain");
  expect(top.textContent).toContain("Product page5 → 1");
  expect(within(top).getByRole("link").getAttribute("href")).toBe("/keyword-lab?appId=11&country=ES&view=rankings&through=2026-12-28&metric=downloads");
  fireEvent.change(view.getByLabelText("Pattern"), { target: { value: "reach-downloads" } });
  expect(view.getByRole("listitem").textContent).toContain("Pakistan");
  expect(view.container.textContent).not.toContain("testing the gallery");
  fireEvent.change(view.getByLabelText("App"), { target: { value: "10" } });
  expect(view.queryByRole("listitem")).toBeNull();
  expect(view.container.textContent).toContain("Page types unavailable for this app");
  fireEvent.change(order, { target: { value: "downloads" } });
  expect(view.getByRole("listitem").textContent).toContain("Spain");
});

test("incomplete or conflicting page types suppress just that app’s split while preserving totals", async () => {
  const pages = split.rows[0].pages!;
  const bad = [null, undefined, {}, { ...pages, list: [4, 1] }, { ...pages, product: [1, 0] },
    { ...pages, other: [0, -1] }, { ...pages, list: [3.5, 0] }, { ...pages, list: [4] }];
  const snapshots = bad.map(p => ({ ...split, rows: [{ ...split.rows[0], pages: p }, ...split.rows.slice(1)] } as Markets));
  const view = render(<SearchMarkets insights={await snapshot(...snapshots, split)} />);
  expect(view.getByText(/Showing 6 of 27/)).toBeTruthy();
  expect(view.queryByText("Results list")).toBeNull();
  expect(view.getAllByRole("listitem")[0].textContent).toContain("11 → 4");
  fireEvent.change(view.getByLabelText("Sort by"), { target: { value: "product" } });
  const rows = view.getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(rows.every(r => r.textContent?.includes("App 9"))).toBe(true);
});

test("strips private fields and refuses page detail without complete downloads", async () => {
  const first = split.rows[0];
  const row = { ...first, pages: { ...first.pages!, sourceInfo: "server-only" } };
  const input = await snapshot({ ...split, rows: [row] }, {
    through, downloadsComplete: false, rows: [{ ...first, downloads: undefined }],
  });
  const output = SearchMarkets({ insights: input });
  expect(JSON.stringify(output?.props)).not.toContain("server-only");
  const view = render(<SearchMarkets insights={input} />);
  fireEvent.change(view.getByLabelText("App"), { target: { value: "11" } });
  expect(view.getByRole("listitem").textContent).toContain("Incomplete");
  expect(view.queryByText("Results list")).toBeNull();
  fireEvent.change(view.getByLabelText("Sort by"), { target: { value: "list" } });
  expect(view.queryByRole("listitem")).toBeNull();
});

async function partialSnapshot() {
  const insights = await snapshot({
    through, downloadsComplete: false,
    rows: [{ country: "US", impressions: [127, 80], views: [13, 11] }],
    paired: {
      dates: ["2026-12-22", "2026-12-25"],
      rows: [
        { country: "JP", impressions: [0, 0], views: [0, 0], downloads: [0, 1],
          pages: { list: [0, 1], product: [0, 0], other: [0, 0] } },
        { country: "US", impressions: [41, 27], views: [8, 2], downloads: [3, 0],
          pages: { list: [2, 0], product: [1, 0], other: [0, 0] } },
      ],
    },
  }, populated);
  const app = insights.apps["10"];
  app.weekdayPairs = [
    { day: "2026-12-22", prior: 2, current: 0, search: { prior: 2, current: 0 } },
    { day: "2026-12-25", prior: 1, current: 1, search: { prior: 1, current: 1 } },
  ];
  app.funnel.comparison = {
    through, downloads: 5, baselineDownloads: 3, coverage: { prior: 2, current: 4 },
    matched: { prior: 3, current: 1, days: 2, search: {
      impressions: { prior: 41, current: 27 }, downloads: { prior: 3, current: 1 },
      pages: { list: { prior: 2, current: 1 }, product: { prior: 1, current: 0 }, other: { prior: 0, current: 0 } },
    } },
  };
  return insights;
}

test("shared weekdays are opt-in for one app and never enter cross-app rankings", async () => {
  const view = render(<SearchMarkets insights={await partialSnapshot()} />);
  const select = (value: string) => fireEvent.change(view.getByLabelText("App"), { target: { value } });
  expect(view.queryByRole("checkbox")).toBeNull();
  expect(view.queryByText("Japan")).toBeNull();
  select("10");
  expect(view.getByRole("listitem").textContent).toContain("Incomplete");
  fireEvent.change(view.getByLabelText("Sort by"), { target: { value: "list" } });
  expect(view.queryByRole("listitem")).toBeNull();
  fireEvent.click(view.getByRole("checkbox", { name: /2 shared weekdays/ }));
  expect(view.container.textContent).toContain("2026-12-15 → 2026-12-22");
  expect(view.container.textContent).toContain("2026-12-18 → 2026-12-25");
  expect(view.container.textContent).not.toContain("Only apps with 14 days");
  const rows = view.getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect(rows[0].textContent).toContain("41 → 27");
  expect(rows[0].textContent).toContain("3 → 0");
  expect(rows[1].textContent).toContain("Japan");
  expect(rows[1].textContent).toContain("0 → 1");
  expect(within(rows[1]).getByRole("link").getAttribute("href")).toBe("/keyword-lab?appId=10&country=JP&view=rankings&through=2026-12-28&metric=downloads&dates=2026-12-22%2C2026-12-25");
  fireEvent.change(view.getByLabelText("Country"), { target: { value: "JP" } });
  expect(view.getAllByRole("listitem")).toHaveLength(1);
  select("");
  expect(view.queryByRole("checkbox")).toBeNull();
  expect(view.queryByRole("listitem")).toBeNull();
  select("10");
  expect((view.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
});

test("stale, invalid or unreconciled paired market data cannot replace weekly traffic", async () => {
  const insights = await partialSnapshot();
  const app = insights.apps["10"];
  const view = render(<SearchMarkets insights={insights} />);
  fireEvent.change(view.getByLabelText("App"), { target: { value: "10" } });
  const paired = app.searchMarkets!.paired!;
  for (const dates of [[], ["2026-12-23", "2026-12-25"], ["2026-12-22", "2026-12-22"]]) {
    app.searchMarkets!.paired = { ...paired, dates };
    view.rerender(<SearchMarkets insights={insights} />);
    expect(view.queryByRole("checkbox")).toBeNull();
    expect(view.getByRole("listitem").textContent).toContain("127 → 80");
  }
  app.searchMarkets!.paired = paired;
  app.funnel.comparison!.coverage = { prior: 7, current: 7 };
  view.rerender(<SearchMarkets insights={insights} />);
  expect(view.queryByRole("checkbox")).toBeNull();
  app.funnel.comparison!.coverage = { prior: 2, current: 4 };
  paired.rows[0].downloads = [0, 8];
  view.rerender(<SearchMarkets insights={insights} />);
  expect(view.queryByRole("checkbox")).toBeNull();
  paired.rows[0].downloads = [0, 1];
  paired.rows[0].pages!.list = [0, 8];
  view.rerender(<SearchMarkets insights={insights} />);
  fireEvent.click(view.getByRole("checkbox"));
  expect(view.queryByText("Results list")).toBeNull();
  expect(view.getAllByRole("listitem")).toHaveLength(2);
});

test("paired markets reject contradictory weekday and full-week reports independently", async () => {
  const clean = await partialSnapshot();
  const view = render(<SearchMarkets insights={clean} />);
  fireEvent.change(view.getByLabelText("App"), { target: { value: "10" } });
  for (const defect of ["count", "search", "negative", "views", "impressions", "weekly", "browse", "matched", "onetime"]) {
    const next = structuredClone(clean);
    const app = next.apps["10"];
    const first = app.weekdayPairs![0];
    const { rows, paired } = app.searchMarkets!;
    switch (defect) {
      case "count": first.prior = 5; break;
      case "search": first.search!.prior = 0; break;
      case "negative": first.search!.current = -1; app.weekdayPairs![1].search!.current = 2; break;
      case "views": paired!.rows[1].views[0] = 14; break;
      case "impressions": paired!.rows[0].impressions[1] = 1; paired!.rows[1].impressions[1]--; break;
      case "weekly": app.funnel.comparison!.baselineDownloads = 2; break;
      case "browse": first.browse = { prior: 1, current: 0 }; break;
      case "matched": app.funnel.comparison!.matched!.current = 0; break;
      case "onetime": paired!.rows[0].views[1] = 1; break;
    }
    view.rerender(<SearchMarkets insights={next} />);
    expect(view.queryByRole("checkbox"), defect).toBeNull();
    expect(view.getByRole("listitem").textContent).toContain(rows[0].impressions.join(" → "));
  }
});

test("selects just the linked app and its exact reporting dates before sorting by losses", async () => {
  const insights = await snapshot(populated, populated);
  const selection = { appId: "11", through, metric: "downloads" };
  const view = render(<SearchMarkets insights={insights} query={selection} />);
  expect((view.getByLabelText("App") as HTMLSelectElement).value).toBe("11");
  expect((view.getByLabelText("Sort by") as HTMLSelectElement).value).toBe("downloads");
  expect(view.getAllByRole("listitem")).toHaveLength(2);
  expect(view.getAllByRole("listitem")[0].textContent).toContain("Spain");
  expect(view.getByRole("link", { name: /full weeks/i }).getAttribute("href")).toBe(
    "/keyword-lab?appId=11&view=markets&through=2026-12-28&metric=downloads",
  );
  fireEvent.change(view.getByLabelText("Country"), { target: { value: "ES" } });
  view.rerender(<SearchMarkets insights={insights} query={{ ...selection, appId: "10", metric: "impressions" }} />);
  expect((view.getByLabelText("App") as HTMLSelectElement).value).toBe("10");
  expect((view.getByLabelText("Country") as HTMLSelectElement).value).toBe("");
  expect(view.getAllByRole("listitem")[0].textContent).toContain("United States");
  expect(view.getByRole("link", { name: /full weeks/i }).getAttribute("href")).toContain("appId=10&");
});

test("never presents a later week or another app as the alert comparison", async () => {
  const insights = await snapshot(populated);
  const selection = { appId: "10", through: "2026-12-25", metric: "downloads" };
  const view = render(<SearchMarkets insights={insights} query={selection} />);
  expect(view.getByText(/link is for/i).textContent).toContain("2026-12-25");
  expect((view.getByLabelText("App") as HTMLSelectElement).value).toBe("");
  expect(view.queryByRole("link", { name: /full weeks/i })).toBeNull();
  view.rerender(<SearchMarkets insights={insights} query={{ ...selection, through, appId: "11" }} />);
  expect(view.getByText(/country breakdown is unavailable/i)).toBeTruthy();
  expect((view.getByLabelText("App") as HTMLSelectElement).value).toBe("");
  view.rerender(<SearchMarkets insights={await snapshot(undefined)} query={{ ...selection, through }} />);
  expect(view.getByText(/country breakdown is unavailable/i)).toBeTruthy();
  expect(view.queryByRole("listitem")).toBeNull();
});

test("a link cannot force invented dates, repeated parameters, or a fabricated download order", async () => {
  const insights = await snapshot(populated);
  const valid = { appId: "10", through, metric: "downloads" };
  for (const q of [{ appId: ["10", "10"] }, { appId: "10&country=US" }, { metric: ["downloads"] },
    { metric: "unavailable" }, { through: "2026-02-31" }, { through: [through] }, { metric: undefined }]) {
    const view = render(<SearchMarkets insights={insights} query={{ ...valid, ...q }} />);
    expect((view.getByLabelText("App") as HTMLSelectElement).value).toBe("");
    expect((view.getByLabelText("Sort by") as HTMLSelectElement).value).toBe("views");
    expect(view.queryByRole("link", { name: /full weeks/i })).toBeNull();
    view.unmount();
  }
});

test("reopening the same alert restores its app and metric after a manual selection", async () => {
  const insights = await snapshot(populated, populated);
  const query = { appId: "10", through, metric: "downloads" };
  const view = render(<>
    <a href={"/insights?appId=10&through=" + through + "&metric=downloads#search-markets"}
      onClick={event => event.preventDefault()}><span>Open comparison</span></a>
    <SearchMarkets insights={insights} query={query} />
  </>);
  const select = (name: string) => view.getByLabelText(name) as HTMLSelectElement;
  for (const [label, value] of [["App", "11"], ["Country", "US"], ["Sort by", "views"], ["Pattern", "no-downloads"]]) {
    fireEvent.change(select(label), { target: { value } });
  }
  const link = () => view.getByRole("link", { name: /full weeks/i }).getAttribute("href");
  expect(link()).toContain("appId=11&");
  fireEvent.click(view.getByText("Open comparison"), { metaKey: true });
  expect(select("App").value).toBe("11");
  fireEvent.click(view.getByText("Open comparison"));
  expect(["App", "Country", "Sort by", "Pattern"].map(label => select(label).value)).toEqual(["10", "", "downloads", ""]);
  expect(link()).toBe("/keyword-lab?appId=10&view=markets&through=2026-12-28&metric=downloads");
  expect(view.getAllByRole("listitem")).toHaveLength(2);
});

test("compares country rates without applying a country filter to the app-wide change", async () => {
  const view = render(<SearchMarkets insights={await snapshot(populated)} />);
  const button = view.getByRole("button", { name: /Rates per 1,000/ });
  expect(button.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(button);
  expect(view.queryByRole("region", { name: /Search change for/ })).toBeNull();
  expect(view.getByText("650 → 23.8")).toBeTruthy();
  expect(view.getByText("100 → 0")).toBeTruthy();
  fireEvent.change(view.getByLabelText("App"), { target: { value: "10" } });
  const result = () => within(view.getByRole("region", { name: "Search change for App 1" }));
  expect(result().getByText("16 → 6")).toBeTruthy();
  expect(result().getByText("3 → 4")).toBeTruthy();
  fireEvent.change(view.getByLabelText("Country"), { target: { value: "US" } });
  expect(result().getByText("16 → 6")).toBeTruthy();
  expect(view.queryByText("650 → 23.8")).toBeNull();
  fireEvent.click(button);
  expect(view.queryByText("16 → 6")).toBeNull();
});

test("uses the chosen weekdays and keeps zero exposure distinct from zero firsts", async () => {
  const view = render(<SearchMarkets insights={await partialSnapshot()} />);
  fireEvent.change(view.getByLabelText("App"), { target: { value: "10" } });
  fireEvent.click(view.getByRole("button", { name: /Rates per 1,000/ }));
  const result = () => within(view.getByRole("region", { name: "Search change for App 1" }));
  expect(result().getByText("13 → 11")).toBeTruthy();
  expect(result().queryByText("3 → 1")).toBeNull();
  fireEvent.click(view.getByRole("checkbox"));
  expect(result().queryByText("13 → 11")).toBeNull();
  expect(result().getByText("3 → 1")).toBeTruthy();
  expect(result().getByText("+1")).toBeTruthy();
  const jp = view.getAllByRole("listitem").find(r => r.textContent?.includes("Japan"))!;
  expect(within(jp).getAllByText("— → —")).toHaveLength(2);
  expect(jp.textContent).toContain("0 → 1");
});

test("keeps a small nonzero rate visible with no comparable countries", async () => {
  const view = render(<SearchMarkets insights={await snapshot({
    through, downloadsComplete: false, rows: [{ country: "US", impressions: [30000, 0], views: [1, 0] }],
  })} />);
  fireEvent.change(view.getByLabelText("App"), { target: { value: "10" } });
  fireEvent.click(view.getByRole("button", { name: /Rates per 1,000/ }));
  expect(view.getByText("<0.1 → —")).toBeTruthy();
  expect(view.getByText(/No country had Search impressions in both periods/)).toBeTruthy();
});
