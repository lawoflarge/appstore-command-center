// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import DashboardError from "@/app/error";
import { RefreshButton } from "@/components/RefreshButton";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

afterEach(() => {
  cleanup();
  router.refresh.mockClear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each([
  ["2026-11-19 12:00:00 UTC", /19 Nov 2026.*13:00/],
  ["2026-06-30 22:30:00 UTC", /1 Jul 2026.*00:30/],
  ["2026-12-31T23:15:25Z", /1 Jan 2027.*00:15/],
])("displays the GitHub deadline %s on the Berlin calendar", async (tokenExpiresAt, label) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    json: async () => ({ repo: "demo", tokenExpiresAt, hint: "Check access" }),
  }));
  render(<DashboardError error={new Error("unavailable")} reset={vi.fn()} />);
  const line = await screen.findByText(/token expires/);
  expect(line.textContent).toMatch(label);
  expect(line.textContent).not.toContain("UTC");
});

it.each([
  ["2026-12-31", "2026-12-31T22:59:59Z"],
  ["2026-06-30", "2026-06-30T21:59:59Z"],
  ["2026-03-29", "2026-03-29T21:59:59Z"],
  ["2026-10-25", "2026-10-25T22:59:59Z"],
])("refreshes the view once after %s at Berlin midnight without running a collection", (asOf, utc) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(utc));
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const view = render(<RefreshButton asOf={asOf} />);
  act(() => vi.advanceTimersByTime(999));
  expect(router.refresh).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(router.refresh).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event("pageshow"));
  document.dispatchEvent(new Event("visibilitychange"));
  expect(router.refresh).toHaveBeenCalledOnce();
  expect(fetcher).not.toHaveBeenCalled();
  view.unmount();
  vi.setSystemTime(new Date("2027-01-03T08:00:00Z"));
  window.dispatchEvent(new Event("pageshow"));
  act(() => vi.advanceTimersByTime(3600000));
  expect(router.refresh).toHaveBeenCalledOnce();
});

it("does not interpret an ambiguous local deadline in the browser's own time zone", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    json: async () => ({ repo: "demo", tokenExpiresAt: "2026-11-19 10:00:00", hint: "Check access" }),
  }));
  render(<DashboardError error={new Error("unavailable")} reset={vi.fn()} />);
  const line = await screen.findByText(/repo demo/);
  expect(line.textContent).not.toContain("token expires");
});

it("waits for visibility and refreshes once across multiple missed midnights", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-03T08:00:00Z"));
  const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  render(<RefreshButton asOf="2026-12-31" />);
  expect(router.refresh).not.toHaveBeenCalled();
  state.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("pageshow"));
  expect(router.refresh).toHaveBeenCalledOnce();
});
