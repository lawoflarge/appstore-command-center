// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import Lab from "@/app/keyword-lab/Lab";
import type { Outcome } from "@/lib/keyword-lab/outcomes";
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
const workspace = {
  id: app.id,
  name: app.name,
  external: false,
  metadataError: false,
  watches: [],
  history: [],
  reviews: [],
  releases: [],
  seeds: [],
  drafts: [],
  versions: [],
  samples: [],
};
const outcome: Outcome = {
  version: "1.1",
  baseline: "1.0",
  status: "READY_FOR_SALE",
  release: "2026-03-08",
  changes: [{ locale: "en-US", before: "wood,saw", after: "wood,panels", reason: "Test panel planning." }],
  windows: [
    {
      days: 7,
      through: "2026-03-15",
      before: { impressions: 0, downloads: 0 },
      after: { impressions: null, downloads: 3 },
      overlap: true,
    },
  ],
  caveats: ["Another change shipped."],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("loads global outcomes on demand, distinguishes unknown from zero and highlights changed terms", async () => {
  const calls: unknown[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const call = JSON.parse(String(init.body));
    calls.push(call);
    return Response.json({ data: call.action === "workspace" ? workspace : [outcome] });
  });
  render(<Lab apps={[app]} />);
  const button = await screen.findByRole("button", { name: "Outcomes" });
  expect(calls).toHaveLength(1);
  fireEvent.click(button);
  expect(await screen.findByText("+3")).toBeTruthy();
  expect(calls.at(-1)).toEqual({ action: "outcomes", input: { appId: app.id } });
  expect(screen.getByText("—")).toBeTruthy();
  expect(screen.getByText(/overlaps/)).toBeTruthy();
  expect(screen.getByText("Another change shipped.")).toBeTruthy();
  fireEvent.click(screen.getByText(/Keyword changes/));
  expect(screen.getByText("saw").tagName).toBe("DEL");
  expect(screen.getByText("panels").tagName).toBe("INS");
  expect(screen.getByText("Test panel planning.")).toBeTruthy();
});

test("retries after an error and cancels pending requests when switching to Mac", async () => {
  let signal: AbortSignal | undefined;
  let count = 0;
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    if (JSON.parse(String(init.body)).action === "workspace") return Response.json({ data: workspace });
    if (++count === 1) return Response.json({ error: "Reports unavailable" }, { status: 503 });
    signal = init.signal ?? undefined;
    return new Promise(() => {});
  });
  render(<Lab apps={[app]} />);
  fireEvent.click(await screen.findByRole("button", { name: "Outcomes" }));
  expect(await screen.findByText("Reports unavailable")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(signal?.aborted).toBe(false));
  expect(screen.queryByText("Reports unavailable")).toBeNull();
  fireEvent.change(screen.getByLabelText(/Platform/), { target: { value: "MAC_OS" } });
  await screen.findByRole("button", { name: "Rankings" });
  expect(signal?.aborted).toBe(true);
  expect(screen.queryByRole("button", { name: "Outcomes" })).toBeNull();
});

test("hides private outcomes for external listings", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ data: { ...workspace, external: true } }));
  render(<Lab apps={[app]} />);
  await screen.findByRole("button", { name: "Rankings" });
  expect(screen.queryByRole("button", { name: "Outcomes" })).toBeNull();
});
