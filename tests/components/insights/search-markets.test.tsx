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
