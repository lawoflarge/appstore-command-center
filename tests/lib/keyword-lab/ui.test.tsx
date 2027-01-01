// @vitest-environment jsdom
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { act, cleanup, render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import Lab from "@/app/keyword-lab/Lab";
import ReleaseCheck from "@/app/keyword-lab/ReleaseCheck";
import { Markets, Portfolio } from "@/app/keyword-lab/Overview";
import * as common from "@/app/keyword-lab/common";
import type { TrafficRow, Workspace } from "@/lib/keyword-lab/contract";
vi.mock("@/app/keyword-lab/lab.module.css", () => ({ default: {} }));

const app = {
  id: "42",
  name: "Workshop",
  tracked: 0,
  hidden: false,
  search: null,
  previous: null,
  through: "",
  impressions: null,
};
test("complete Search weeks keep dates, gaps, and prior impressions together in the table and export", () => {
  const output = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  onTestFinished(() => output.mockRestore());
  const found = {
    ...app, through: "2026-01-15", search: 47, previous: 13,
    completeWeeks: { through: "2026-01-14", search: 12, previous: 12, impressions: 649, previousImpressions: 976 },
  };
  const gap = { ...app, id: "43", name: "Other", through: "2026-01-15", search: 29, completeWeeks: null };
  render(<Portfolio apps={[gap, found]} busy={false} selectApp={() => {}} />);
  expect(screen.getByText("47")).toBeTruthy();
  const choose = screen.getByLabelText("Reporting window");
  fireEvent.change(choose, { target: { value: "complete" } });
  expect(screen.getByText("2026-01-14")).toBeTruthy();
  expect(screen.getByText("649")).toBeTruthy();
  expect(screen.getByText("976")).toBeTruthy();
  expect(screen.getByText("-327")).toBeTruthy();
  expect(screen.queryByText("29")).toBeNull();
  expect(screen.queryByText("2026-01-15")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
  const [name, rows] = output.mock.calls[0];
  expect(name).toBe("portfolio-search-complete");
  expect(rows[1]).toEqual(["42", "Workshop", "2026-01-14", 649, 976, 12, 12, 0]);
  expect(rows[2]).toEqual(["43", "Other", "", null, null, null, null, 0]);
  fireEvent.change(choose, { target: { value: "latest" } });
  expect(screen.getByText("47")).toBeTruthy();
  expect(screen.queryByText("976")).toBeNull();
});

const listing = {
  locale: "en-US",
  name: "Workshop",
  subtitle: "Panel planner",
  keywords: "wood,saw",
  description: "Plan cuts in a workshop.",
};
const sample = {
  term: "wood",
  country: "US",
  day: "2026-01-03",
  checkedAt: "2026-01-03T08:00:00Z",
  rank: 10,
  returned: 30,
  top: [
    {
      id: "1",
      name: "Wood planner",
      stars: 4,
      ratings: 20,
      genre: "Utilities",
      price: "Free",
      version: "1",
      updated: "2026-01-01",
    },
  ],
};
const w: Workspace = {
  id: "42",
  name: "Workshop",
  external: false,
  metadataError: false,
  watches: [],
  history: [],
  reviews: [],
  releases: [],
  seeds: [],
  drafts: [],
  versions: [{ id: "v1", platform: "IOS", version: "1.0", state: "READY_FOR_SALE", listings: [listing] }],
  samples: [sample, { ...sample, country: "FR", term: "bois", rank: 20 }],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
test("release wording stays independent of saved drafts, version selection and the selected country", async () => {
  const output = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  onTestFinished(() => output.mockRestore());
  const live = { ...w.versions[0], verifiedLocales: ["en-US"], createdDate: "2025-11-20T08:00:00Z" };
  const staged = {
    ...live, id: "v2", version: "1.1", state: "WAITING_FOR_REVIEW", createdDate: "2026-01-02T09:00:00Z",
    listings: [{ ...listing, keywords: "steel,saw" }],
  };
  const fixture = {
    ...w, versions: [live, staged],
    samples: [{ ...sample, country: "JP", checkedAt: "2026-01-02T23:15:00Z" }],
    drafts: [{ ...listing, versionId: "v2", updated: "2026-01-03T08:00:00Z" }],
  };
  const api = vi.fn(async () => Response.json({ data: fixture }));
  vi.stubGlobal("fetch", api);
  render(<Lab apps={[app]} />);
  const region = within(await screen.findByLabelText("Release wording"));
  fireEvent.click(region.getByText("1.0 → 1.1 · 1 ranked query to review"));
  expect(region.queryByRole("group", { name: "Repeated missing words" })).toBeNull();
  expect(region.getByText(/Japan · #10 of 30/)).toBeTruthy();
  expect(region.getByText(/Missing/).textContent).toContain("Missing wood");
  fireEvent.change(screen.getByLabelText("Version"), { target: { value: "v2" } });
  fireEvent.click(region.getByText("Export release comparison"));
  expect(output).toHaveBeenCalledWith("release-searches-42-IOS", [
    expect.any(Array),
    ["42", "IOS", "1.0", "1.1", "WAITING_FOR_REVIEW", "JP", "wood", 10, 30, "2026-01-03",
      "2026-01-02T23:15:00Z", "en-US", "wood", "", "No", 9, ""],
  ]);
  expect(api).toHaveBeenCalledTimes(1);
});

test("repeated missing words filter unique country queries by edited locale without narrowing the export", () => {
  const output = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  onTestFinished(() => output.mockRestore());
  const locales = ["en-GB", "en-US"];
  const live = {
    ...w.versions[0], verifiedLocales: locales, createdDate: "2025-11-20T08:00:00Z",
    listings: locales.map((locale) => ({ ...listing, locale, name: "Side effect tracker", keywords: "diary" })),
  };
  const staged = {
    ...live, id: "v2", version: "1.1", state: "WAITING_FOR_REVIEW", createdDate: "2026-01-02T09:00:00Z",
    verifiedLocales: [...locales, "en-AU"],
    listings: [
      ...live.listings.map((row) => ({ ...row, name: "Side Effects", subtitle: "Planner for panel", keywords: "tracker,diary" })),
      { ...live.listings[0], locale: "en-AU" },
    ],
  };
  const phrase = { ...sample, term: "side effect tracker" };
  const samples = [
    { ...phrase, country: "GB", term: " SIDE  effect Tracker ", rank: 1, checkedAt: "2026-01-02T23:15:00Z" },
    ...["GB", "AU", "IE", "US"].map((country) => ({ ...phrase, country })),
    ...["GB", "US"].map((country) => ({ ...sample, country, term: "effect diary" })),
    { ...sample, country: "GB", term: "panel planner", rank: 25 },
  ];
  render(<ReleaseCheck data={{ ...w, versions: [live, staged], samples }} platform="IOS" />);
  fireEvent.click(screen.getByText("1.0 → 1.1 · 7 ranked queries to review"));
  const filters = within(screen.getByRole("group", { name: "Repeated missing words" }));
  const british = filters.getByRole("button", { name: "effect · en-GB · 4 checks · 2 phrases · 3 storefronts" });
  const american = filters.getByRole("button", { name: "effect · en-US · 2 checks · 2 phrases · 1 storefront" });
  fireEvent.click(british);
  expect(british).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("Side Effects")).toBeTruthy();
  expect(screen.getByText("tracker,diary")).toBeTruthy();
  expect(screen.getByText(/Still visible in English \(Australia\)/)).toBeTruthy();
  expect(screen.getAllByText(/United Kingdom · #10 of 30/)).toHaveLength(2);
  expect(screen.getAllByText("side effect tracker")).toHaveLength(3);
  expect(screen.queryByText("panel planner")).toBeNull();
  fireEvent.click(american);
  expect(screen.getAllByText(/United States · #10 of 30/)).toHaveLength(2);
  expect(screen.queryByText(/Australia · #/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Export release comparison" }));
  const [, ...rows] = output.mock.calls[0][1];
  expect(rows).toHaveLength(7);
  expect(rows.at(-1)?.slice(11, 15)).toEqual(["en-GB", "", "subtitle", "No"]);
  fireEvent.click(filters.getByRole("button", { name: "All 7 queries" }));
  fireEvent.click(screen.getByRole("button", { name: "Show all 7" }));
  expect(screen.getByText("panel planner")).toBeTruthy();
  expect(screen.getByText(/Phrase removed from subtitle/)).toBeTruthy();
});

test("one normalized phrase can flag several words across storefronts without multiplying the total", () => {
  const original = { ...listing, locale: "en-GB", keywords: "cut,list,wood,board,layout" };
  const live = {
    ...w.versions[0], verifiedLocales: ["en-GB"], createdDate: "2025-11-20T08:00:00Z", listings: [original],
  };
  const staged = {
    ...live, id: "v2", version: "1.1", state: "WAITING_FOR_REVIEW", createdDate: "2026-01-02T09:00:00Z",
    listings: [{ ...original, keywords: "steel" }],
  };
  const samples = ["GB", "IE", "AU", "MT", "ZA", "NL"].map((country, i) => ({
    ...sample, country, rank: i + 1, term: i ? "cut list wood board layout" : "Cut  list wood board layout",
  }));
  const data = { ...w, versions: [live, staged], samples };
  const { rerender } = render(<ReleaseCheck data={data} platform="IOS" />);
  fireEvent.click(screen.getByText("1.0 → 1.1 · 6 ranked queries to review"));
  const filters = within(screen.getByRole("group", { name: "Repeated missing words" }));
  fireEvent.click(filters.getByRole("button", { name: /^board ·/ }));
  // A new check moves layout ahead of board, pushing the selection into fifth place.
  const updated = { ...data, samples: [...samples, { ...sample, country: "GB", term: "layout", rank: 1 }] };
  rerender(<ReleaseCheck data={updated} platform="IOS" />);
  expect(filters.getByRole("button", { name: /^board ·/, pressed: true })).toBeVisible();
  expect(filters.getByRole("button", { name: "All 7 queries" })).toBeTruthy();
  expect(screen.getByText("Show all 6")).toBeTruthy();
  fireEvent.click(filters.getByRole("button", { name: "More words (1 left)" }));
  fireEvent.click(filters.getByRole("button", { name: "wood · en-GB · 6 checks · 1 phrase · 6 storefronts" }));
  expect(screen.queryByText(/Netherlands · #6 of 30/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show all 6" }));
  expect(screen.getByText(/Netherlands · #6 of 30/)).toBeTruthy();
  expect(screen.getAllByText(/3 Jan, 09:00/)).toHaveLength(6);
});

test("incomplete coverage is visible before expanding the release comparison", async () => {
  const live = { ...w.versions[0], verifiedLocales: ["en-US"], createdDate: "2025-11-20T08:00:00Z" };
  const staged = {
    ...live, id: "v2", version: "1.1", state: "WAITING_FOR_REVIEW", createdDate: "2026-01-02T09:00:00Z",
    verifiedLocales: [],
  };
  vi.stubGlobal("fetch", async () => Response.json({ data: { ...w, versions: [live, staged] } }));
  render(<Lab apps={[app]} />);
  const region = await screen.findByLabelText("Release wording");
  expect(region.querySelector("summary")?.textContent).toContain("1 language unverified");
});

test("a portfolio refresh drops the selected archived app without a public lookup", async () => {
  const opened: string[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const { action, input } = JSON.parse(String(init.body));
    if (action === "workspace") opened.push(input.appId);
    return Response.json({ data: action === "workspace" ? w : [] });
  });
  const { rerender } = render(<Lab apps={[app]} />);
  await screen.findByRole("table", { name: "Keyword rankings" });
  rerender(<Lab apps={[]} />);
  expect(screen.queryByRole("table", { name: "Keyword rankings" })).toBeNull();
  expect(screen.queryByText("Workshop")).toBeNull();
  expect(opened).toEqual(["42"]);
});

test("archiving in another tab lets the editor recover unsaved copy without saving or refetching", async () => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    calls.push(JSON.parse(String(init.body)).action);
    return Response.json({ data: w });
  });
  const { rerender } = render(<Lab apps={[app]} />);
  fireEvent.click(await screen.findByRole("button", { name: "Optimize" }));
  fireEvent.change(screen.getByLabelText(/Keywords ·/), { target: { value: "cut,shop" } });
  rerender(<Lab apps={[]} />);
  expect(screen.getByLabelText("Unsaved listing")).toHaveValue("Workshop\nPanel planner\ncut,shop");
  expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Discard edits" }));
  expect(screen.queryByLabelText("Unsaved listing")).toBeNull();
  expect(calls).toEqual(["workspace"]);
});

test("a late save from an archived app cannot clear the next app's unsaved edits", async () => {
  let finish!: (value: Response) => void;
  const delayed = new Promise<Response>((resolve) => { finish = resolve; });
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const { action, input } = JSON.parse(String(init.body));
    if (action === "draft") return delayed;
    return Response.json({ data: { ...w, id: input.appId } });
  });
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const edit = async (value: string) => {
    fireEvent.click(await screen.findByRole("button", { name: "Optimize" }));
    fireEvent.change(screen.getByLabelText(/Keywords ·/), { target: { value } });
  };
  const { rerender } = render(<Lab apps={[app]} />);
  await edit("old");
  click("Save draft");
  rerender(<Lab apps={[{ ...app, id: "43", name: "Studio" }]} />);
  click("Discard edits");
  await edit("keep,this");
  await act(async () => {
    finish(Response.json({ data: { versionId: "v1", locale: "en-US", keywords: "old" } }));
    await delayed;
  });
  rerender(<Lab apps={[]} />);
  expect(screen.getByLabelText("Unsaved listing")).toHaveValue("Workshop\nPanel planner\nkeep,this");
});

test("market scope, comparison, new query, private draft, and country drilldown", async () => {
  const calls: { action: string; input: Record<string, string> }[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const call = JSON.parse(String(init.body));
    calls.push(call);
    return Response.json({
      data:
        call.action === "workspace"
          ? w
          : call.action === "traffic"
            ? []
            : call.action === "draft"
              ? { ...call.input, updated: "2026-01-03T10:00:00Z" }
              : { ...sample, term: call.input.term },
    });
  });
  render(<Lab apps={[app]} />);
  const table = within(await screen.findByRole("table", { name: "Keyword rankings" }));
  expect(table.getByText("#10")).toBeTruthy();
  expect(table.queryByText("bois")).toBeNull();
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("All markets");
  expect(table.getByText("bois")).toBeTruthy();
  click("Difficulty");
  click("Effectiveness");
  click("Title rarity %");
  expect(table.getByText(/^0% \(1\/1 match\)$/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Keywords to check"), { target: { value: "woodworking" } });
  click("Check position");
  expect(await table.findByText("woodworking")).toBeTruthy();
  expect(calls.at(-1)).toMatchObject({ action: "search", input: { country: "US", appId: "42", term: "woodworking" } });
  click("Optimize");
  fireEvent.change(screen.getByLabelText(/Keywords ·/), { target: { value: "saw,cut" } });
  expect(screen.getByText("Search terms affected")).toBeTruthy();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const a = document.createElement("a");
  a.href = "/aso";
  document.body.append(a);
  expect(fireEvent.click(a)).toBe(false);
  expect(confirm).toHaveBeenCalledOnce();
  confirm.mockRestore();
  a.remove();
  click("Save draft");
  await waitFor(() =>
    expect(calls.at(-1)).toMatchObject({
      action: "draft",
      input: { appId: "42", keywords: "saw,cut", versionId: "v1", locale: "en-US" },
    }),
  );
  await screen.findByText(/Private draft saved/);
  click("Markets");
  expect(screen.getByText(/of 50 locales configured/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Export all locale pairs" })).toBeEnabled();
  click("Load four weeks");
  expect(await screen.findByText(/No weekly Search reports/)).toBeTruthy();
  click("Portfolio");
  expect(screen.getByText("Portfolio search performance")).toBeTruthy();
});

test("failed metadata stays unknown even if traffic is available", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ data: { ...w, versions: [], metadataError: true } }));
  render(<Lab apps={[app]} />);
  fireEvent.click(await screen.findByRole("button", { name: "Markets" }));
  expect(screen.getByRole("button", { name: "Missing languages" })).toBeDisabled();
  expect(screen.queryByText("Export all locale pairs")).toBeNull();
  expect(screen.getAllByText("Unknown").length).toBeGreaterThan(0);
  expect(screen.queryByText("Covered")).toBeNull();
});

test("editing a listing flags lost word coverage across its other storefronts", async () => {
  const samples = [
    sample,
    { ...sample, country: "JP", term: "wood saw", rank: 3 },
    { ...sample, country: "DE", term: "wood saw", rank: 2 },
  ];
  vi.stubGlobal("fetch", async () => Response.json({ data: { ...w, samples } }));
  render(<Lab apps={[app]} />);
  await screen.findByRole("table", { name: "Keyword rankings" });
  fireEvent.click(screen.getByRole("button", { name: "Optimize" }));
  const keywords = screen.getByLabelText(/Keywords ·/);
  fireEvent.change(keywords, { target: { value: "wood" } });
  const warning = within(screen.getByRole("region", { name: "Ranked searches to review" }));
  expect(warning.getByText("wood saw")).toBeTruthy();
  expect(warning.getByText(/JP · #3/)).toBeTruthy();
  expect(warning.queryByText(/DE · #2/)).toBeNull();
  fireEvent.change(keywords, { target: { value: "wood,saw" } });
  expect(screen.queryByRole("region", { name: "Ranked searches to review" })).toBeNull();
});

test("a split phrase is flagged even if the draft keeps every word", async () => {
  const samples = [{ ...sample, country: "JP", term: "panel planner", rank: 4 }];
  vi.stubGlobal("fetch", async () => Response.json({ data: { ...w, samples } }));
  render(<Lab apps={[app]} />);
  await screen.findByRole("table", { name: "Keyword rankings" });
  fireEvent.click(screen.getByRole("button", { name: "Optimize" }));
  fireEvent.change(screen.getByLabelText(/Subtitle ·/), { target: { value: "Planner for every panel" } });
  const warning = within(screen.getByRole("region", { name: "Ranked searches to review" }));
  expect(warning.getByText("panel planner")).toBeTruthy();
  expect(warning.getByText(/JP · #4/)).toBeTruthy();
  expect(warning.getByText(/Phrase removed from subtitle/)).toBeTruthy();
  expect(warning.queryByText(/100% → 100%/)).toBeNull();
  const exportRows = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  onTestFinished(() => exportRows.mockRestore());
  fireEvent.click(warning.getByRole("button", { name: /Export affected searches/ }));
  expect(exportRows).toHaveBeenCalledWith("ranked-searches-en-US", [
    ["Locale", "Store", "Query", "Position", "Before %", "Draft %", "Checked UTC", "Phrase removed from", "Missing words", "Compound lost"],
    ["en-US", "JP", "panel planner", 4, 100, 100, sample.checkedAt, "subtitle", "", "No"],
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Restore listing" }));
  expect(screen.queryByRole("region", { name: "Ranked searches to review" })).toBeNull();
});

function mockDialog() {
  const modal = HTMLDialogElement.prototype;
  const { showModal, close } = modal;
  modal.showModal = function () {
    this.open = true;
  };
  modal.close = function () {
    this.open = false;
  };
  onTestFinished(() => {
    Object.assign(modal, { showModal, close });
  });
}

test("a zero-result catalog response is distinct from an app missing in returned results", async () => {
  mockDialog();
  const samples = [
    { ...sample, term: "empty", rank: null, returned: 0, top: [] },
    { ...sample, term: "unranked", rank: null },
    { ...sample, term: "later", rank: null, returned: 0, top: [] },
  ];
  const history = [
    { country: "US", term: "later", rank: 6, returned: 48, day: "2026-01-04" },
    { country: "US", term: "empty", rank: null, returned: 0, day: "2026-01-02" },
  ];
  vi.stubGlobal("fetch", async () => Response.json({ data: { ...w, samples, history } }));
  render(<Lab apps={[app]} />);
  const table = within(await screen.findByRole("table", { name: "Keyword rankings" }));
  expect(table.getByText("No results")).toBeTruthy();
  expect(table.getByText("Outside sample")).toBeTruthy();
  expect(table.getByText("#6")).toBeTruthy();
  expect(table.getByText("48")).toBeTruthy();
  fireEvent.click(table.getByText("later"));
  expect(screen.getByText(/0 results returned/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.change(screen.getByLabelText("Filter by opportunity"), { target: { value: "empty" } });
  expect(table.getByText("empty")).toBeTruthy();
  expect(table.queryByText("unranked")).toBeNull();
  expect(table.queryByText("later")).toBeNull();
  fireEvent.click(table.getByText("empty"));
  expect(screen.getByText(/2 observed days/)).toBeTruthy();
  expect(screen.getAllByText("No results").length).toBeGreaterThan(1);
  expect(screen.queryByText("Outside sample")).toBeNull();
});

test("public competitor lookup uses the selected result country", async () => {
  const queries: { appId: string; country: string }[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    queries.push(JSON.parse(String(init.body)).input);
    return Response.json({ data: w });
  });
  mockDialog();
  render(<Lab apps={[app]} />);
  fireEvent.click(await screen.findByRole("button", { name: "All markets" }));
  fireEvent.click(screen.getByText("bois"));
  fireEvent.click(screen.getByText("Wood planner"));
  await waitFor(() => expect(queries.at(-1)).toMatchObject({ appId: "1", country: "FR" }));
});

// Search traffic is weekly and can include one metric without the other.
function trafficRow(day: string, country: string, impressions: number | null, downloads: number | null): TrafficRow {
  return {
    day, country, impressions, downloads, productViews: null, listDownloads: null, productDownloads: null, otherDownloads: null,
    discoverySource: impressions === null ? null : "weekly", downloadSource: downloads === null ? null : "weekly",
  };
}

test("a Monday alert selects the prior complete week and exports all filtered markets with numeric deltas", () => {
  const report = [
    trafficRow("2026-12-28", "GB", 510, 25),
    trafficRow("2026-12-21", "GB", 30, 2), trafficRow("2026-12-14", "GB", 48, 9),
    trafficRow("2026-12-21", "US", 0, 7), trafficRow("2026-12-14", "US", 96, 7),
    trafficRow("2026-12-21", "DE", null, 80), trafficRow("2026-12-14", "DE", null, 81),
  ];
  const output = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  onTestFinished(() => output.mockRestore());
  render(<Markets data={w} busy={false} country="US" traffic={report} changeCountry={vi.fn()} load={vi.fn()}
    period={{ through: "2026-12-28", metric: "impressions" }} />);
  expect(screen.getByLabelText("Week")).toHaveValue("2026-12-21");
  expect(screen.getByText(/Showing 2026-12-21/)).toHaveTextContent("2026-12-14 – 2026-12-20");
  const order = () => screen.getAllByRole("row").slice(1, 4).map(r => within(r).getByRole("button").textContent);
  expect(order()).toEqual(["United States", "United Kingdom", "Germany"]);
  fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
  const rows = output.mock.calls[0][1];
  expect(rows.length).toBeGreaterThan(26);
  expect(rows[1].slice(3, 14)).toEqual(["2026-12-21", 0, null, 7, null, 7, "2026-12-14", 96, -96, 0, "2026-12-28"]);
  expect(rows[3].slice(10, 14)).toEqual([null, null, -1, "2026-12-28"]);
  fireEvent.change(screen.getByLabelText("Market order"), { target: { value: "downloads" } });
  expect(order()).toEqual(["United Kingdom", "Germany", "United States"]);
  fireEvent.change(screen.getByLabelText("Filter markets"), { target: { value: "Germany" } });
  fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
  expect(output.mock.calls[1][1].slice(1).map(row => row[1])).toEqual(["DE"]);
});

test("the market comparison and export identify both metrics' sources for each week", () => {
  const report: TrafficRow[] = [
    { ...trafficRow("2026-12-21", "US", 56, null), discoverySource: "daily" },
    { ...trafficRow("2026-12-14", "US", 39, 2), downloadSource: "daily" },
  ];
  const output = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  onTestFinished(() => output.mockRestore());
  render(<Markets data={w} busy={false} country="US" traffic={report} changeCountry={vi.fn()} load={vi.fn()} />);
  const status = screen.getByRole("status");
  expect(status).toHaveTextContent("Selected week · Discovery 7-day sum · Downloads unavailable");
  expect(status).toHaveTextContent("Previous week · Discovery weekly report · Downloads 7-day sum");
  fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
  const rows = output.mock.calls[0][1];
  expect(rows[0].slice(14, 18)).toEqual([
    "Discovery source", "Download source", "Previous week Discovery source", "Previous week download source",
  ]);
  expect(rows.find((row) => row[1] === "US")?.slice(14, 18)).toEqual(["daily", null, "weekly", "daily"]);
});

test("no newer or skipped week substitutes for the requested or prior week", () => {
  const props = { data: w, busy: false, country: "US", changeCountry: vi.fn(), load: vi.fn() };
  const report = [trafficRow("2026-12-28", "US", 5, 1), trafficRow("2026-12-14", "US", 99, 14)];
  render(<Markets {...props} traffic={report} period={{ through: "2026-12-27", metric: "downloads" }} />);
  expect(screen.getByLabelText("Week")).toHaveValue("");
  expect(screen.getByText(/Choose another week/)).toBeTruthy();
  expect(screen.queryByText("99")).toBeNull();
  fireEvent.change(screen.getByLabelText("Week"), { target: { value: "2026-12-28" } });
  expect(screen.getByText(/Changes are unavailable/)).toHaveTextContent("2026-12-21 – 2026-12-27");
  const cells = within(screen.getAllByRole("row")[1]).getAllByRole("cell").map(r => r.textContent);
  expect(cells.slice(1, 7)).toEqual(["—", "5", "—", "—", "1", "—"]);
  expect(screen.queryByText("-94")).toBeNull();
});

test("compare first downloads from lists and product pages by country, preserving unknowns in the export", () => {
  const prior = "2026-12-14", now = "2026-12-21";
  const report: TrafficRow[] = [
    { ...trafficRow(now, "GB", null, 9), listDownloads: 3, productDownloads: 5, otherDownloads: 1 },
    { ...trafficRow(prior, "GB", null, 9), listDownloads: 7, productDownloads: 2, otherDownloads: 0 },
    { ...trafficRow(now, "US", 220, 14), listDownloads: 8, productDownloads: 6, otherDownloads: 0 },
    { ...trafficRow(prior, "US", 195, 16), listDownloads: 8, productDownloads: 8, otherDownloads: 0 },
    trafficRow(now, "DE", 180, 90), trafficRow(prior, "DE", 220, 55),
  ];
  const output = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  onTestFinished(() => output.mockRestore());
  render(<Markets data={w} busy={false} country="US" traffic={report} changeCountry={vi.fn()} load={vi.fn()} />);
  const button = screen.getByRole("button", { name: "Downloads by page" });
  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-pressed", "true");
  const sort = screen.getByLabelText("Market order");
  const first = () => within(screen.getAllByRole("row")[1]);
  fireEvent.change(sort, { target: { value: "listDownloads" } });
  expect(first().getByRole("button")).toHaveTextContent("United Kingdom");
  expect(first().getByText("7 → 3")).toBeTruthy();
  expect(first().getByText("2 → 5")).toBeTruthy();
  expect(first().getByText("0 → 1")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
  const rows = output.mock.calls[0][1];
  expect(rows[1].slice(18)).toEqual([5, 1, 7, 2, 0, -4, 3, 1]);
  expect(rows.find(r => r[1] === "DE")?.slice(18)).toEqual(Array(8).fill(null));
  expect(rows.every(row => row.length === rows[0].length)).toBe(true);
  fireEvent.change(sort, { target: { value: "productDownloads" } });
  expect(first().getByRole("button")).toHaveTextContent("United States");
  expect(first().getByText("8 → 6")).toBeTruthy();
  fireEvent.click(button);
  expect(screen.getByText("Impression change")).toBeTruthy();
  expect(sort).toHaveValue("current");
});

test("portfolio report links target the visible app and leave the current draft open", () => {
  render(<Portfolio apps={[app, { ...app, id: "77", name: "Private", hidden: true }]} busy={false} selectApp={() => {}} />);
  const google = screen.getByRole("link", { name: "Google & AI for Workshop in a new tab" });
  expect(google.getAttribute("href")).toBe("/keyword-lab?appId=42&view=google");
  expect(google.getAttribute("target")).toBe("_blank");
  const outcomes = screen.getByRole("link", { name: "Outcomes for Workshop in a new tab" });
  expect(outcomes.getAttribute("href")).toBe("/keyword-lab?appId=42&view=outcomes");
  expect(screen.queryByRole("link", { name: /Private/ })).toBeNull();
});

test("portfolio source comparison keeps the two date ranges, missing cells and destinations distinct", async () => {
  const csv = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  onTestFinished(() => csv.mockRestore());
  const mock = vi.fn(async () => Response.json({ data: {
    apps: 1, visibleIds: ["42"],
    apple: { checkedApps: 1, eligibleWeeks: 4, downloadWeeks: 1, viewWeeks: 3, namedDownloads: 1, namedViews: 0, viewTies: 0, downloadTies: 0,
      from: "2026-03-02", through: "2026-03-29", firstCheck: "2026-04-04T10:00:00Z", lastCheck: "2026-04-04T11:00:00Z",
      disclosures: [{ appId: "42", from: "2026-03-02", source: "chatGPT", label: "ChatGPT app", downloads: 5, views: null,
        weekly: [{ week: "2026-03-02", downloads: 5, views: null }, { week: "2026-03-09", downloads: null, views: null }] }],
    },
    google: { appsWithPages: 1, from: "2026-03-05", through: "2026-04-01", property: "lawoflarge.app",
      exportedAt: "2026-04-04T13:00:00Z",
      pages: [{ appId: "42", path: "/en/apps/example", web: { clicks: 0, impressions: 9, position: 7 }, ai: null, queries: 3 }],
    },
  } }));
  vi.stubGlobal("fetch", mock);
  render(<Portfolio apps={[app]} busy={false} selectApp={() => {}} />);
  expect(mock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Compare referral sources" }));
  expect(await screen.findByText("ChatGPT app")).toBeTruthy();
  fireEvent.click(screen.getByText("Weekly counts"));
  expect(screen.getByText(/Week of 2026-03-02 · First downloads 5 · Views —/)).toBeTruthy();
  expect(screen.getByText(/1 of 4 app weeks for first downloads/)).toBeTruthy();
  expect(screen.getByText(/Tracked sources appeared in 1 app week for downloads and 0 app weeks for page views/)).toBeTruthy();
  expect(screen.getByText(/2026-03-02 to 2026-03-29/)).toBeTruthy();
  expect(screen.getByText(/2026-03-05 to 2026-04-01/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Workshop weekly referrals" }).getAttribute("href"))
    .toBe("/app/42?referrals=1#weekly-referrals");
  expect(screen.getByRole("link", { name: "/en/apps/example" }).getAttribute("href"))
    .toBe("/keyword-lab?appId=42&view=google");
  fireEvent.click(screen.getByRole("button", { name: "Export source evidence" }));
  const [, [header, apple, nextWeek, google]] = csv.mock.calls[0];
  expect(apple[header.indexOf("Through")]).toBe("2026-03-08");
  expect(nextWeek[header.indexOf("From")]).toBe("2026-03-09");
  expect(nextWeek[header.indexOf("Disclosed first downloads")]).toBeNull();
  expect(apple[header.indexOf("Disclosed first downloads")]).toBe(5);
  expect(apple[header.indexOf("Disclosed Apple page views")]).toBeNull();
  expect(google[header.indexOf("Disclosed first downloads")]).toBeNull();
  expect(google[header.indexOf("Web clicks")]).toBe(0);
  expect(google[header.indexOf("AI clicks")]).toBeNull();
  expect(mock).toHaveBeenCalledTimes(1);
});

test("checking portfolio sources can be retried after an unavailable snapshot", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ error: "Try again later" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ data: { apps: 1, visibleIds: ["42"], apple: null, google: null } }));
  vi.stubGlobal("fetch", fetcher);
  render(<Portfolio apps={[app]} busy={false} selectApp={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Compare referral sources" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry source comparison" }));
  expect(await screen.findByText(/No eligible Apple referral snapshot/)).toBeTruthy();
  expect(screen.getByText(/No eligible Google snapshot/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Export source evidence" })).toBeNull();
});

test("portfolio never describes missing files as a measured absence of referral names", async () => {
  const apple = {
    from: "2026-03-02", through: "2026-03-29", firstCheck: "2026-04-04T10:00:00Z", lastCheck: "2026-04-04T11:00:00Z",
    checkedApps: 1, eligibleWeeks: 4, downloadWeeks: 0, viewWeeks: 0, downloadTies: 1, viewTies: 0, disclosures: [],
  };
  vi.stubGlobal("fetch", async () => Response.json({ data: { apps: 1, visibleIds: ["42"], apple, google: null } }));
  render(<Portfolio apps={[app]} busy={false} selectApp={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Compare referral sources" }));
  expect(await screen.findByText("No weekly reports were verified for these dates.")).toBeTruthy();
  expect(screen.queryByText(/Apple disclosed no/)).toBeNull();
});

test("portfolio rejects stale source totals when an app with no rows is replaced", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ data: {
    apps: 2, visibleIds: ["42", "43"], apple: null, google: null,
  } }));
  render(<Portfolio apps={[app, { ...app, id: "44", name: "Replacement" }]} busy={false} selectApp={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Compare referral sources" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Your portfolio changed");
  expect(screen.queryByText(/No eligible Apple/)).toBeNull();
});

test("storefront comparison holds other apps fixed when filtering and links to the same dates", async () => {
  const csv = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  onTestFinished(() => csv.mockRestore());
  const group = (appId: string, a: number, b: number) => ({
    appId, downloadsComplete: true,
    rows: [{ country: "ES", impressions: [10, 9], views: [1, 0], downloads: [a, b] }],
  });
  const mock = vi.fn(async () => Response.json({ data: {
    through: "2026-03-19", visibleIds: ["42", "43", "44"],
    groups: [group("42", 11, 4), group("43", 1, 6), group("44", 2, 4)],
  } }));
  vi.stubGlobal("fetch", mock);
  const apps = [app, { ...app, id: "43", name: "Timer" }, { ...app, id: "44", name: "Cash" }];
  render(<Portfolio apps={apps} busy={false} selectApp={() => {}} />);
  expect(mock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Compare storefronts" }));
  const filter = await screen.findByRole("combobox", { name: "Focus app" });
  fireEvent.change(filter, { target: { value: "42" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /Only opposite/ }));
  const link = screen.getByRole("link", { name: "Rankings for Workshop in Spain" });
  expect(link.getAttribute("href")).toBe("/keyword-lab?appId=42&country=ES&view=rankings&through=2026-03-19&metric=downloads");
  expect(screen.getByText(/Without the biggest gain, the other apps still gained 2/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Export storefront changes" }));
  const [, [header, first]] = csv.mock.calls[0];
  expect(first[header.indexOf("Change")]).toBe(-7);
  expect(first[header.indexOf("Other apps")]).toBe(2);
  expect(first[header.indexOf("Other change without largest mover")]).toBe(2);
  fireEvent.change(screen.getByRole("combobox", { name: "Search measure" }), { target: { value: "impressions" } });
  expect(screen.getByText(/No matching storefront changes/)).toBeTruthy();
  expect(mock).toHaveBeenCalledTimes(1);
});

test("storefront comparison refuses to show aggregate changes for a different visible portfolio", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ data: { through: "2026-03-19", visibleIds: ["99"], groups: [] } }));
  render(<Portfolio apps={[app]} busy={false} selectApp={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Compare storefronts" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Your portfolio changed");
  expect(screen.queryByRole("button", { name: "Export storefront changes" })).toBeNull();
});

test("distinguishes an incomplete focus app from one with no activity in the storefront", async () => {
  const mock = vi.fn(async () => Response.json({ data: {
    through: "2026-03-19", visibleIds: ["42", "43"], groups: [
      { appId: "42", downloadsComplete: false, rows: [] },
      { appId: "43", downloadsComplete: true, rows: [] },
    ],
  } }));
  vi.stubGlobal("fetch", mock);
  render(<Portfolio apps={[app, { ...app, id: "43", name: "Timer" }]} busy={false} selectApp={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Compare storefronts" }));
  const filter = await screen.findByRole("combobox", { name: "Focus app" });
  fireEvent.change(filter, { target: { value: "42" } });
  expect(screen.getByText("Workshop has incomplete reports for this measure.")).toBeTruthy();
  fireEvent.change(filter, { target: { value: "43" } });
  expect(screen.getByText("No matching storefront changes.")).toBeTruthy();
});

test("nearby dates read only the chosen storefront on demand and flag a revised baseline", async () => {
  const through = "2026-01-01";
  const group = { appId: "42", downloadsComplete: true,
    rows: [{ country: "ES", impressions: [10, 9], views: [1, 0], downloads: [11, 4] }] };
  const mock = vi.fn()
    .mockResolvedValueOnce(Response.json({ data: { through, visibleIds: ["42"], groups: [group] } }))
    .mockResolvedValueOnce(Response.json({ data: { through, appId: "42", country: "ES", windows: [
      { through, downloads: { counts: [11, 5], change: -6, held: false, withoutPair: [-7, 0] }, views: null, impressions: null, pages: null },
    ] } }));
  vi.stubGlobal("fetch", mock);
  render(<Portfolio apps={[app]} busy={false} selectApp={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Compare storefronts" }));
  const check = await screen.findByRole("button", { name: /Check nearby dates/ });
  expect(mock).toHaveBeenCalledTimes(1);
  fireEvent.click(check);
  expect((await screen.findByRole("alert")).textContent).toContain("daily reports differ");
  expect(JSON.parse(mock.mock.calls[1][1].body)).toEqual({
    action: "storefrontWindows", input: { appId: "42", country: "ES", through },
  });
  expect(screen.getByText(/A weekday pair can erase/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Search measure"), { target: { value: "views" } });
  expect(screen.queryByText(/daily reports differ/)).toBeNull();
  expect(mock).toHaveBeenCalledTimes(2);
});

test.each([
  { pages: null },
  { pages: { list: [6, 1], product: [5, 3], other: [0, 0] } },
])("detects page corrections even with the same weekly first downloads", async ({ pages }) => {
  const through = "2026-01-01";
  const group = { appId: "42", downloadsComplete: true,
    rows: [{ country: "ES", impressions: [10, 9], views: [1, 0], downloads: [11, 4], pages: { list: [6, 3], product: [5, 1], other: [0, 0] } }] };
  const mock = vi.fn()
    .mockResolvedValueOnce(Response.json({ data: { through, visibleIds: ["42"], groups: [group] } }))
    .mockResolvedValueOnce(Response.json({ data: { through, appId: "42", country: "ES", windows: [
      { through, downloads: { counts: [11, 4], change: -7, held: false, withoutPair: [-7, 0] }, views: null, impressions: null, pages },
    ] } }));
  vi.stubGlobal("fetch", mock);
  render(<Portfolio apps={[app]} busy={false} selectApp={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Compare storefronts" }));
  const check = await screen.findByRole("button", { name: /Check nearby dates/ });
  expect(mock).toHaveBeenCalledTimes(1);
  fireEvent.click(check);
  expect((await screen.findByRole("alert")).textContent).toContain("daily reports differ");
});

test("rejection comparisons identify blocked wording in the collapsed view and export", () => {
  const output = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  onTestFinished(() => output.mockRestore());
  const live = { ...w.versions[0], verifiedLocales: ["en-US"], createdDate: "2025-11-20T08:00:00Z" };
  const rejected = {
    ...live, id: "v2", version: "1.1", state: "REJECTED", createdDate: "2026-01-02T09:00:00Z",
    listings: [{ ...listing, keywords: "steel,saw" }],
  };
  render(<ReleaseCheck data={{ ...w, versions: [live, rejected] }} platform="IOS" />);
  fireEvent.click(screen.getByText(/Rejected 1.1/));
  expect(screen.getByText(/cannot establish why Apple rejected/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Export rejected wording" }));
  const [filename, [labels, first]] = output.mock.calls[0];
  expect(filename).toContain("rejected");
  expect(labels[3]).toBe("Rejected version");
  expect(first.slice(2, 5)).toEqual(["1.0", "1.1", "REJECTED"]);
});

test("the selected search shows word sources and a hyphenated spelling separately", async () => {
  mockDialog();
  const versions = [{ ...w.versions[0], listings: [{ ...listing, name: "Workshop Wi-Fi" }] }];
  const samples = [{ ...sample, term: "wood wifi" }];
  vi.stubGlobal("fetch", async () => Response.json({ data: { ...w, samples, versions } }));
  render(<Lab apps={[app]} />);
  fireEvent.click(await screen.findByText("wood wifi"));
  const info = within(await screen.findByLabelText("Word coverage"));
  expect(info.getByText(/1 of 2 words/)).toBeTruthy();
  expect(info.getByText("wood").closest("li")?.textContent).toContain("Keywords");
  expect(info.getByText("wifi").closest("li")?.textContent).toContain("No match");
  expect(info.getByText("wi-fi").closest("li")?.textContent).toContain("Title");
});

test("editing an incoming release catches a live loss and shows when both versions are covered", async () => {
  const output = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  onTestFinished(() => output.mockRestore());
  const live = { ...w.versions[0], verifiedLocales: ["en-US"], createdDate: "2025-11-02T00:00:00Z" };
  const staged = {
    ...live, id: "v2", version: "1.1", state: "WAITING_FOR_REVIEW", createdDate: "2026-01-02T00:00:00Z",
    listings: [{ ...listing, keywords: "steel,saw" }],
  };
  vi.stubGlobal("fetch", async () => Response.json({ data: { ...w, versions: [live, staged],
    samples: [{ ...sample, checkedAt: "2026-01-03T09:00:00+01:00" }],
  } }));
  render(<Lab apps={[app]} />);
  fireEvent.change(await screen.findByLabelText("Version"), { target: { value: "v2" } });
  fireEvent.click(screen.getByRole("button", { name: "Optimize" }));
  const report = within(await screen.findByRole("region", { name: "Compare draft with both versions" }));
  expect(report.getByText(/Wording missing for 1 search/)).toBeTruthy();
  expect(report.getByText("wood")).toBeTruthy();
  expect(report.getByText(/100% → 0% → 0%/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Keywords ·/), { target: { value: "steel,saw,wood" } });
  expect(report.getByText(/Wording restored for 1 search/)).toBeTruthy();
  expect(report.getByText(/100% → 0% → 100%/)).toBeTruthy();
  fireEvent.click(report.getByRole("button", { name: "Export wording check" }));
  expect(output.mock.calls[0][1][1]).toEqual(expect.arrayContaining(["en-US", "wood", "1.0", "1.1", 10, "2026-01-03T08:00:00.000Z"]));
});
