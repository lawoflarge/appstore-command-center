// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import KeywordLab from "@/app/keyword-lab/page";
import type { App, Workspace } from "@/lib/keyword-lab/contract";
import { portfolio } from "@/lib/keyword-lab/service";

vi.mock("@/components/glass/Nav", () => ({ Nav: () => null }));
vi.mock("@/lib/keyword-lab/service", () => ({ portfolio: vi.fn() }));
vi.mock("@/app/keyword-lab/lab.module.css", () => ({ default: {} }));

const base: App = {
  id: "42", name: "Primary", tracked: 8, hidden: false,
  search: null, previous: null, through: "", impressions: null,
};
const selected = { ...base, id: "51", name: "Requested", tracked: 1 };
const hidden = { ...base, id: "63", name: "Hidden", hidden: true };
const opened: string[] = [];
const page = (params: Record<string, string | string[]> = {}) =>
  KeywordLab({ searchParams: Promise.resolve(params) });

beforeEach(() => {
  vi.mocked(portfolio).mockResolvedValue([base, selected, hidden]);
  opened.length = 0;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { action, input } = JSON.parse(String(init.body));
    opened.push([action, input.appId, input.scope].filter(Boolean).join("/"));
    if (action === "draft") return Response.json({ data: { ...input, updated: "2026-12-30T12:00:00Z" } });
    const data: Workspace = {
      id: input.appId, name: "Example", external: false, metadataError: false,
      watches: [], history: [], reviews: [], seeds: [], drafts: [], releases: [], samples: [],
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
