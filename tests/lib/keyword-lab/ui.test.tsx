// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import Lab from "@/app/keyword-lab/Lab";
import type { Workspace } from "@/lib/keyword-lab/contract";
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

test("public competitor lookup uses the selected result country", async () => {
  const queries: { appId: string; country: string }[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    queries.push(JSON.parse(String(init.body)).input);
    return Response.json({ data: w });
  });
  const modal = HTMLDialogElement.prototype;
  const { showModal, close } = modal;
  modal.showModal = function () {
    this.open = true;
  };
  modal.close = function () {
    this.open = false;
  };
  try {
    render(<Lab apps={[app]} />);
    fireEvent.click(await screen.findByRole("button", { name: "All markets" }));
    fireEvent.click(screen.getByText("bois"));
    fireEvent.click(screen.getByText("Wood planner"));
    await waitFor(() => expect(queries.at(-1)).toMatchObject({ appId: "1", country: "FR" }));
  } finally {
    cleanup();
    Object.assign(modal, { showModal, close });
  }
});
