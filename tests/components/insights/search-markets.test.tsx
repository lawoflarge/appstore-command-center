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
  expect(within(rows[0]).getByRole("link").getAttribute("href")).toBe("/keyword-lab?appId=10&country=ES");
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
  expect(within(top).getByRole("link").getAttribute("href")).toBe("/keyword-lab?appId=11&country=ES");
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
