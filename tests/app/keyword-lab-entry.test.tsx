// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import KeywordLab from "@/app/keyword-lab/page";
import type { App, Workspace } from "@/lib/keyword-lab/contract";
import { portfolio, weekdayPositions } from "@/lib/keyword-lab/service";

vi.mock("@/components/glass/Nav", () => ({ Nav: () => null }));
vi.mock("@/lib/keyword-lab/service", () => ({ portfolio: vi.fn(), weekdayPositions: vi.fn() }));
vi.mock("@/app/keyword-lab/lab.module.css", () => ({ default: {} }));

const base: App = {
  id: "42", name: "Primary", tracked: 8, hidden: false,
  search: null, previous: null, through: "", impressions: null,
};
const selected = { ...base, id: "51", name: "Requested", tracked: 1 };
const hidden = { ...base, id: "63", name: "Hidden", hidden: true };
const opened: string[] = [];
const germanRank = { country: "DE", term: "Rätsel", day: "2026-12-30", rank: 7 };
const sample: Workspace["samples"][number] = {
  country: "US", term: "crossword", day: "2026-12-30", checkedAt: "2026-12-30T12:00:00Z",
  rank: null, returned: 0, top: [],
};
let rankings: Pick<Workspace, "history" | "samples">;
const page = (params: Record<string, string | string[]> = {}) =>
  KeywordLab({ searchParams: Promise.resolve(params) });

beforeEach(() => {
  vi.mocked(portfolio).mockResolvedValue([base, selected, hidden]);
  vi.mocked(weekdayPositions).mockReset();
  opened.length = 0;
  rankings = { history: [], samples: [] };
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { action, input } = JSON.parse(String(init.body));
    if (action === "search") {
      opened.push([action, input.appId, input.country, input.term].join("/"));
      return Response.json({ data: { ...sample, country: input.country, term: input.term } });
    }
    opened.push([action, input.appId, input.scope].filter(Boolean).join("/"));
    if (action === "draft") return Response.json({ data: { ...input, updated: "2026-12-30T12:00:00Z" } });
    const data: Workspace = {
      id: input.appId, name: "Example", external: false, metadataError: false,
      watches: [], reviews: [], seeds: [], drafts: [], releases: [], ...rankings,
      versions: [{ id: "v1", platform: "IOS", version: "1.0", state: "READY_FOR_SALE",
        listings: [{ locale: "en-US", name: "Puzzle", subtitle: "Solve", keywords: "tiles", description: "" }] }],
    };
    return Response.json({ data });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("Insights opens Markets for the requested portfolio app and leaves traffic loading manual", async () => {
  render(await page({ appId: "51", view: "markets" }));
  expect(screen.getByLabelText("App")).toHaveValue("51");
  expect(await screen.findByRole("button", { name: "Load four weeks" })).toBeVisible();
  expect(opened).toEqual(["workspace/51/visible"]);
});

test("rank alerts open the validated storefront and ignore ambiguous routes", async () => {
  const { rerender } = render(await page({ appId: "51", country: "de" }));
  expect(await screen.findByRole("button", { name: "Rankings" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByLabelText("Storefront")).toHaveValue("DE");
  rerender(await page({ appId: "51", country: "FR" }));
  expect(screen.getByLabelText("Storefront")).toHaveValue("FR");
  rerender(await page({ appId: "51", country: ["de", "FR"] }));
  expect(screen.getByLabelText("Storefront")).toHaveValue("US");
  rerender(await page({ appId: "51", country: "ZZ" }));
  expect(screen.getByLabelText("Storefront")).toHaveValue("US");
  rerender(await page({ appId: "63", country: "DE" }));
  expect(screen.getByLabelText("App")).toHaveValue("42");
  expect(screen.getByLabelText("Storefront")).toHaveValue("US");
  expect(opened).toEqual(["workspace/51/visible", "workspace/42/visible"]);
});

test("a country link limits rank-only rows and filtered checks to that storefront", async () => {
  rankings = { history: [germanRank], samples: [sample] };
  render(await page({ appId: "51", country: "de" }));
  expect(await screen.findByText("Rätsel")).toBeVisible();
  expect(screen.queryByText("crossword")).toBeNull();
  expect(screen.getByRole("button", { name: "DE only" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Check filtered (1)" }));
  await screen.findByText("1 of 1 checks complete");
  expect(opened).toEqual(["workspace/51/visible", "search/51/DE/Rätsel"]);
});

test("a same-app country link leaves an empty storefront empty after an opt-in comparison", async () => {
  rankings = { history: [germanRank], samples: [sample] };
  const { rerender } = render(await page({ appId: "51", country: "US" }));
  fireEvent.click(await screen.findByRole("button", { name: "All markets" }));
  expect(screen.getByText("Rätsel")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Filter results"), { target: { value: "crossword" } });
  rerender(await page({ appId: "51", country: "FR" }));
  expect(screen.getByRole("button", { name: "FR only" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByText("crossword")).toBeNull();
  expect(screen.queryByRole("button", { name: /Check filtered/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "All markets" }));
  expect(screen.getByRole("button", { name: "Check filtered (2)" })).toBeEnabled();
  expect(opened).toEqual(["workspace/51/visible"]);
});

test("only an explicit US link narrows the generic comparison without US data", async () => {
  rankings.history = [germanRank];
  const { rerender } = render(await page({ appId: "51" }));
  expect(await screen.findByText("Rätsel")).toBeVisible();
  rerender(await page({ appId: "51", country: "US" }));
  expect(screen.getByRole("button", { name: "US only" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByText("Rätsel")).toBeNull();
  for (const country of ["ZZ", ["US", "DE"]]) {
    rerender(await page({ appId: "51", country }));
    expect(screen.getByRole("button", { name: "All markets" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Rätsel")).toBeVisible();
  }
  expect(opened).toEqual(["workspace/51/visible"]);
});

test("an explicit US entry clears stale generic filters even when the dropdown was already US", async () => {
  rankings = { history: [germanRank], samples: [sample] };
  const { rerender } = render(await page({ appId: "51" }));
  fireEvent.click(await screen.findByRole("button", { name: "All markets" }));
  fireEvent.change(screen.getByLabelText("Filter results"), { target: { value: "Rätsel" } });
  fireEvent.change(screen.getByLabelText("Filter by opportunity"), { target: { value: "unchecked" } });
  expect(screen.queryByText("crossword")).toBeNull();
  rerender(await page({ appId: "51", country: "US" }));
  expect(screen.getByLabelText("Filter results")).toHaveValue("");
  expect(screen.getByLabelText("Filter by opportunity")).toHaveValue("all");
  expect(screen.getByText("crossword")).toBeVisible();
  expect(screen.queryByText("Rätsel")).toBeNull();
  expect(screen.getByRole("button", { name: "Check filtered (1)" })).toBeEnabled();
  expect(opened).toEqual(["workspace/51/visible"]);
});

test("generic tab changes preserve an intentional comparison until a country is requested", async () => {
  rankings = { history: [germanRank], samples: [sample] };
  const { rerender } = render(await page({ appId: "51" }));
  expect(await screen.findByText("crossword")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "All markets" }));
  rerender(await page({ appId: "51", view: "markets" }));
  rerender(await page({ appId: "51" }));
  expect(screen.getByText("Rätsel")).toBeVisible();
  rerender(await page({ appId: "51", view: "markets" }));
  rerender(await page({ appId: "51", country: "US" }));
  expect(screen.queryByText("Rätsel")).toBeNull();
  expect(screen.getByText("crossword")).toBeVisible();
  expect(opened).toEqual(["workspace/51/visible"]);
});

test("opening a different entry restores the requested app and tab", async () => {
  const { rerender } = render(await page({ appId: "51" }));
  expect(screen.getByLabelText("App")).toHaveValue("51");
  expect(await screen.findByRole("button", { name: "Rankings" })).toHaveAttribute("aria-current", "page");
  rerender(await page({ appId: "42", view: "markets" }));
  expect(await screen.findByRole("button", { name: "Load four weeks" })).toBeVisible();
  rerender(await page({ appId: "51", view: ["markets", "markets"] }));
  expect(await screen.findByRole("button", { name: "Rankings" })).toHaveAttribute("aria-current", "page");
  expect(opened).toEqual(["workspace/51/visible", "workspace/42/visible", "workspace/51/visible"]);
});

test.each(["71", "63", "051", "51/evil", ["51", "51"]].map((id) => ({ id })))(
  "unavailable or ambiguous app ID %j opens the usual portfolio default",
  async ({ id }) => {
    render(await page({ appId: id, view: "markets" }));
    expect(await screen.findByRole("button", { name: "Rankings" })).toHaveAttribute("aria-current", "page");
    expect(opened).toEqual(["workspace/42/visible"]);
  },
);

test.each(["archive", "hide"])("refreshing after %s preserves unsaved edits without another request", async (action) => {
  const { rerender } = render(await page({ appId: "51" }));
  fireEvent.click(await screen.findByRole("button", { name: "Optimize" }));
  fireEvent.change(screen.getByLabelText(/Keywords ·/), { target: { value: "tiles,grid" } });
  vi.mocked(portfolio).mockResolvedValue(action === "archive" ? [base] : [base, { ...selected, hidden: true }]);
  rerender(await page({ appId: "51" }));
  expect(screen.getByLabelText("Unsaved listing")).toHaveValue("Puzzle\nSolve\ntiles,grid");
  expect(opened).toEqual(["workspace/51/visible"]);
});

test("changing only the tab does not need another workspace read", async () => {
  const { rerender } = render(await page({ appId: "51" }));
  expect(await screen.findByRole("button", { name: "Rankings" })).toHaveAttribute("aria-current", "page");
  rerender(await page({ appId: "51", view: "markets" }));
  expect(await screen.findByRole("button", { name: "Load four weeks" })).toBeVisible();
  rerender(await page({ appId: "51" }));
  expect(await screen.findByRole("button", { name: "Rankings" })).toHaveAttribute("aria-current", "page");
  expect(opened).toEqual(["workspace/51/visible"]);
});

test("an intentional hidden selection stays private", async () => {
  render(await page());
  await screen.findByRole("button", { name: "Rankings" });
  fireEvent.change(screen.getByLabelText("App"), { target: { value: "63" } });
  await screen.findByRole("button", { name: "Rankings" });
  expect(opened).toEqual(["workspace/42/visible", "workspace/63/portfolio"]);
});

test("a same-path discard only takes effect when the confirmed link opens", async () => {
  const prior = location.href;
  history.replaceState(null, "", "/keyword-lab?appId=51");
  const link = document.createElement("a");
  link.href = "/keyword-lab";
  // Simulate the client-side router handling the link after the capture guard.
  link.onclick = e => e.preventDefault();
  document.body.append(link);
  const allow = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  try {
    const { rerender } = render(await page({ appId: "51" }));
    fireEvent.click(await screen.findByRole("button", { name: "Optimize" }));
    fireEvent.change(screen.getByLabelText(/Keywords ·/), { target: { value: "tiles,grid" } });
    fireEvent.click(link);
    expect(allow).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText(/Keywords ·/)).toHaveValue("tiles,grid");
    fireEvent.click(link);
    expect(allow).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText(/Keywords ·/)).toHaveValue("tiles,grid");
    // The Next app router may commit its history entry after rendering the new props.
    rerender(await page());
    history.replaceState(null, "", "/keyword-lab");
    expect(await screen.findByRole("button", { name: "Rankings" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByLabelText("App")).toHaveValue("42");
    expect(opened).toEqual(["workspace/51/visible", "workspace/42/visible"]);
  } finally {
    allow.mockRestore();
    link.remove();
    history.replaceState(null, "", prior);
  }
});

test("accepting a same-app tab link drops only the unsaved copy", async () => {
  const prior = location.href;
  history.replaceState(null, "", "/keyword-lab?appId=51");
  const link = document.createElement("a");
  link.href = "/keyword-lab?appId=51&view=markets";
  link.onclick = e => e.preventDefault();
  document.body.append(link);
  const allow = vi.spyOn(window, "confirm").mockReturnValue(true);
  try {
    const { rerender } = render(await page({ appId: "51" }));
    fireEvent.click(await screen.findByRole("button", { name: "Optimize" }));
    fireEvent.change(screen.getByLabelText(/Keywords ·/), { target: { value: "tiles,grid" } });
    fireEvent.click(link);
    rerender(await page({ appId: "51", view: "markets" }));
    history.replaceState(null, "", link.href);
    expect(await screen.findByRole("button", { name: "Load four weeks" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Optimize" }));
    expect(screen.getByLabelText(/Keywords ·/)).toHaveValue("tiles");
    expect(opened).toEqual(["workspace/51/visible"]);
  } finally {
    allow.mockRestore();
    link.remove();
    history.replaceState(null, "", prior);
  }
});

test("switching to Markets on the same app preserves a freshly saved draft", async () => {
  const { rerender } = render(await page({ appId: "51" }));
  fireEvent.click(await screen.findByRole("button", { name: "Optimize" }));
  fireEvent.change(screen.getByLabelText(/Keywords ·/), { target: { value: "tiles,grid" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText(/Private draft saved/);
  rerender(await page({ appId: "51", view: "markets" }));
  expect(await screen.findByRole("button", { name: "Load four weeks" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Optimize" }));
  expect(screen.getByLabelText(/Keywords ·/)).toHaveValue("tiles,grid");
  expect(opened).toEqual(["workspace/51/visible", "draft/51"]);
});

test.each([{ id: ["63", "63"] }, { id: "63/evil" }, { id: "63" }])(
  "when all apps are hidden, %j waits for a deliberate selection",
  async ({ id }) => {
    vi.mocked(portfolio).mockResolvedValue([hidden]);
    render(await page({ appId: id, view: "markets" }));
    expect(opened).toEqual([]);
    expect(screen.getByLabelText("App")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("App"), { target: { value: "63" } });
    expect(await screen.findByRole("button", { name: "Rankings" })).toHaveAttribute("aria-current", "page");
    expect(opened).toEqual(["workspace/63/portfolio"]);
  },
);

test("an empty portfolio never auto-opens a public app", async () => {
  const modal = HTMLDialogElement.prototype;
  const { showModal, close } = modal;
  modal.showModal = vi.fn();
  modal.close = vi.fn();
  vi.mocked(portfolio).mockResolvedValue([]);
  try {
    const { unmount } = render(await page({ appId: "51", view: "markets" }));
    expect(screen.queryByRole("button", { name: "Markets" })).toBeNull();
    expect(opened).toEqual([]);
    unmount();
  } finally {
    Object.assign(modal, { showModal, close });
  }
});

test("accepted market dates stay attached to the visible app and update without a fetch", async () => {
  const route = { appId: "51", view: "markets", through: "2026-12-28" };
  const { rerender } = render(await page(route));
  expect(await screen.findByText(/Insights period/)).toHaveTextContent("2026-12-22 – 2026-12-28");
  expect(screen.getByText(/dates differ/)).toHaveTextContent("2026-12-21 – 2026-12-27");
  rerender(await page({ ...route, through: "2026-12-27" }));
  expect(screen.getByText(/Insights period/)).toHaveTextContent("2026-12-21 – 2026-12-27");
  expect(screen.queryByText(/dates differ/)).toBeNull();
  const invalid: Record<string, string | string[]>[] = [
    { through: "2026-02-29" }, { through: [route.through, route.through] },
    { metric: ["downloads", "impressions"] }, { metric: "elsewhere" },
  ];
  for (const bad of invalid) {
    rerender(await page({ ...route, ...bad }));
    expect(screen.queryByText(/Insights period/)).toBeNull();
  }
  expect(opened).toEqual(["workspace/51/visible"]);
  rerender(await page({ ...route, appId: "63" }));
  fireEvent.click(await screen.findByRole("button", { name: "Markets" }));
  expect(screen.queryByText(/Insights period/)).toBeNull();
  expect(opened).toEqual(["workspace/51/visible", "workspace/42/visible"]);
});

test("a confirmed US ranking link cannot discard edits on a generic entry", async () => {
  const prior = location.href;
  history.replaceState(null, "", "/keyword-lab?appId=51&view=markets");
  const link = document.createElement("a");
  link.href = "/keyword-lab?appId=51&country=us";
  link.onclick = e => e.preventDefault();
  document.body.append(link);
  const allow = vi.spyOn(window, "confirm").mockReturnValue(true);
  try {
    const { rerender } = render(await page({ appId: "51", view: "markets" }));
    fireEvent.click(await screen.findByRole("button", { name: "Optimize" }));
    fireEvent.change(screen.getByLabelText(/Keywords ·/), { target: { value: "tiles,grid" } });
    fireEvent.click(link);
    rerender(await page({ appId: "51" }));
    expect(screen.getByLabelText(/Keywords ·/)).toHaveValue("tiles,grid");
    rerender(await page({ appId: "51", country: "US" }));
    expect(screen.getByRole("button", { name: "Rankings" })).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByRole("button", { name: "Optimize" }));
    expect(screen.getByLabelText(/Keywords ·/)).toHaveValue("tiles");
    expect(opened).toEqual(["workspace/51/visible"]);
  } finally {
    allow.mockRestore();
    link.remove();
    history.replaceState(null, "", prior);
  }
});

test("a draft discard belongs only to the confirmed period and metric", async () => {
  const prior = location.href;
  history.replaceState(null, "", "/keyword-lab?appId=51");
  const link = document.createElement("a");
  link.href = "/keyword-lab?appId=51&view=markets&through=2026-12-28&metric=downloads";
  link.onclick = e => e.preventDefault();
  document.body.append(link);
  const allow = vi.spyOn(window, "confirm").mockReturnValue(true);
  try {
    const { rerender } = render(await page({ appId: "51" }));
    fireEvent.click(await screen.findByRole("button", { name: "Optimize" }));
    fireEvent.change(screen.getByLabelText(/Keywords ·/), { target: { value: "tiles,grid" } });
    fireEvent.click(link);
    const route = { appId: "51", view: "markets", through: "2026-12-28", metric: "downloads" };
    rerender(await page({ ...route, metric: "impressions" }));
    expect(screen.getByLabelText(/Keywords ·/)).toHaveValue("tiles,grid");
    rerender(await page({ ...route, through: "2026-12-27" }));
    expect(screen.getByLabelText(/Keywords ·/)).toHaveValue("tiles,grid");
    rerender(await page(route));
    expect(await screen.findByText(/Insights period/)).toHaveTextContent("2026-12-22 – 2026-12-28");
    expect(opened).toEqual(["workspace/51/visible"]);
  } finally {
    allow.mockRestore();
    link.remove();
    history.replaceState(null, "", prior);
  }
});

const datedRanks = { appId: "51", country: "DE", view: "rankings", through: "2026-12-28", metric: "downloads" };
const loneCheck = { term: "word puzzle", rank: 9, returned: 12, checkedAt: "2026-12-25T10:00:00.000Z", source: "sample" as const };
const datedReport = {
  unpaired: [loneCheck],
  earlier: 1, later: 2, matched: 1, pairs: [{
    term: "Rätsel",
    before: { rank: 6, returned: 110, checkedAt: "2026-12-15T23:10:00.000Z", source: "catalog-position" as const },
    after: { rank: 5, returned: 109, checkedAt: "2026-12-22T21:00:00.000Z", source: "sample" as const },
  }],
};

test("dated rankings separate visible weekday pairs from the latest checks, scoped to iOS and the selected app", async () => {
  vi.mocked(weekdayPositions).mockResolvedValue(datedReport);
  const { rerender } = render(await page(datedRanks));
  const terms = await screen.findByRole("region", { name: "Keyword checks on selected dates" });
  expect(terms).toHaveTextContent("Germany");
  expect(terms).toHaveTextContent("Search first downloads");
  expect(terms).toHaveTextContent("2026-12-15 – 2026-12-21");
  expect(terms).toHaveTextContent("2026-12-22 – 2026-12-28");
  expect(terms).toHaveTextContent("Rätsel");
  expect(terms).toHaveTextContent("#6 of 110");
  expect(terms).toHaveTextContent("#5 of 109");
  expect(terms).toHaveTextContent("Imported");
  expect(weekdayPositions).toHaveBeenLastCalledWith("51", "DE", [
    "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28",
  ]);
  const changed = { ...datedRanks, dates: "2026-12-22,2026-12-25", metric: "impressions" };
  vi.mocked(weekdayPositions).mockResolvedValue({ earlier: 0, later: 1, matched: 0, pairs: [], unpaired: [loneCheck] });
  rerender(await page(changed));
  expect(weekdayPositions).toHaveBeenLastCalledWith("51", "DE", ["2026-12-22", "2026-12-25"]);
  expect(screen.getByText(/No matching weekday/)).toBeVisible();
  fireEvent.click(screen.getByText(/Last visible rank/));
  expect(screen.getByText("word puzzle")).toBeVisible();
  expect(screen.getByText("2026-12-25 · #9 of 12")).toBeVisible();
  expect(screen.getByText(/2026-12-15 → 2026-12-22/)).toBeVisible();
  expect(screen.getByText(/2026-12-18 → 2026-12-25/)).toBeVisible();
  expect(screen.queryByText(/2026-12-21 → 2026-12-28/)).toBeNull();
  expect(opened).toEqual(["workspace/51/visible"]);
  fireEvent.change(screen.getByLabelText("Storefront"), { target: { value: "JP" } });
  expect(screen.queryByText(/No matching weekday/)).toBeNull();
  fireEvent.change(screen.getByLabelText("Storefront"), { target: { value: "DE" } });
  expect(screen.getByText(/No matching weekday/)).toBeVisible();
  fireEvent.change(screen.getByLabelText("Platform"), { target: { value: "MAC_OS" } });
  expect(screen.queryByText(/No matching weekday/)).toBeNull();
  rerender(await page({ appId: "42", country: "DE" }));
  expect(screen.queryByText(/No matching weekday/)).toBeNull();
});

test("incomplete or ambiguous ranking links never widen to seven days or read arbitrary histories", async () => {
  const { rerender } = render(await page({ appId: "51", country: "DE" }));
  const cases: Record<string, string | string[]>[] = [
    { country: ["DE", "JP"] }, { appId: "63" }, { appId: "91" }, { metric: ["downloads"] },
    { dates: "2026-12-22,2026-12-22" }, { dates: "2026-12-25,2026-12-22" }, { dates: ["2026-12-22"] },
    { dates: "" }, { dates: "2026-12-21" }, { dates: "2026-12-29" }, { dates: "2026-12-2x" },
    { country: "" }, { view: ["rankings"] }, { through: "2026-12-32" }, { metric: "wrong" },
  ];
  for (const changes of cases) rerender(await page({ ...datedRanks, ...changes }));
  expect(weekdayPositions).not.toHaveBeenCalled();
  vi.mocked(weekdayPositions).mockRejectedValueOnce(Error("private failure"));
  rerender(await page(datedRanks));
  expect(await screen.findByText(/Keyword checks unavailable/)).toBeVisible();
  expect(screen.queryByText(/private failure/)).toBeNull();
  expect(screen.getByRole("button", { name: "Rankings" })).toHaveAttribute("aria-current", "page");
});

test("a confirmed ranking link cannot discard a draft for different weekdays in the same week", async () => {
  const prior = location.href;
  history.replaceState(null, "", "/keyword-lab?appId=51");
  const link = document.createElement("a");
  link.href = "/keyword-lab?appId=51&view=rankings&country=DE&through=2026-12-28&metric=downloads&dates=2026-12-22%2C2026-12-25";
  link.onclick = e => e.preventDefault();
  document.body.append(link);
  const allow = vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.mocked(weekdayPositions).mockResolvedValue(datedReport);
  try {
    const { rerender } = render(await page({ appId: "51" }));
    fireEvent.click(await screen.findByRole("button", { name: "Optimize" }));
    fireEvent.change(screen.getByLabelText(/Keywords ·/), { target: { value: "tiles,grid" } });
    fireEvent.click(link);
    const route = { ...datedRanks, dates: "2026-12-22,2026-12-25" };
    for (const invalid of [datedRanks, { ...route, dates: "2026-12-22" }, { ...route, metric: "impressions" }]) {
      rerender(await page(invalid));
      expect(screen.getByLabelText(/Keywords ·/)).toHaveValue("tiles,grid");
      expect(screen.queryByRole("region", { name: "Keyword checks on selected dates" })).toBeNull();
    }
    rerender(await page(route));
    expect(await screen.findByRole("region", { name: "Keyword checks on selected dates" })).toBeVisible();
    expect(screen.getByLabelText("Storefront")).toHaveValue("DE");
    expect(opened).toEqual(["workspace/51/visible"]);
  } finally {
    allow.mockRestore();
    link.remove();
    history.replaceState(null, "", prior);
  }
});
