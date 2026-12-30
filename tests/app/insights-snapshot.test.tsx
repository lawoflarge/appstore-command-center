// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { runIntelligence } from "@/lib/intelligence/engine";
import InsightsPage from "@/app/insights/page";

const { readJson } = vi.hoisted(() => ({ readJson: vi.fn() }));
vi.mock("@/components/glass/Nav", () => ({ Nav: () => null }));
vi.mock("@/lib/store/store", () => ({
  ghBackendFromEnv: () => ({}),
  makeStore: () => ({
    readJson: async (path: string, fallback: unknown) =>
      path === "data/config.json" ? fallback : readJson(path, fallback),
  }),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function app(appId: string, day: string, value: number) {
  const funnel = { impressions: 0, pageViews: 0, downloads: 0 };
  return {
    appId, name: "App " + appId, releases: [], keywords: [],
    downloads: [{ day, value }], funnelToday: funnel, funnelBaseline: funnel,
  };
}

it("labels the saved Berlin snapshot month even just after midnight", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-30T22:30:00Z"));
  readJson.mockResolvedValue(await runIntelligence({
    day: "2026-06-30", apps: [app("1", "2026-06-29", 29)],
  }));
  render(await InsightsPage());
  expect(screen.getByText(/Berlin snapshot.*2026-06-30/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "June 2026 forecast" })).toBeTruthy();
  expect(screen.getByText(/Through 2026-06-29/)).toBeTruthy();
  expect(screen.queryByText(/right now/)).toBeNull();
});

it("converts a legacy timestamp to the correct Berlin date without shifting provider days", async () => {
  const snapshot = await runIntelligence({
    day: "2026-07-01", apps: [app("1", "2026-07-01", 1), app("2", "2026-07-01", 0)],
  });
  for (const app of Object.values(snapshot.apps)) delete app.forecast.reportedThrough;
  readJson.mockResolvedValue({ ...snapshot, generatedAt: "2026-06-30T22:30:00Z" });
  render(await InsightsPage());
  expect(screen.getByText(/Berlin snapshot.*2026-07-01/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "July 2026 forecast" })).toBeTruthy();
  expect(screen.getByText(/1 of 2 apps reporting/)).toBeTruthy();
  expect(screen.getByText("Awaiting report")).toBeTruthy();
});

it("shows no projection until the first Apple report, even if a future row exists", async () => {
  readJson.mockResolvedValue(await runIntelligence({
    day: "2026-07-01", apps: [app("1", "2026-06-30", 29), app("2", "2026-07-02", 50)],
  }));
  render(await InsightsPage());
  expect(screen.getByText("Awaiting reports")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "July 2026 forecast" })).toBeNull();
});

it("labels incomplete days and omits the range when reports have gaps", async () => {
  readJson.mockResolvedValue(await runIntelligence({
    day: "2026-07-03", apps: [app("1", "2026-07-03", 3)],
  }));
  render(await InsightsPage());
  expect(screen.getByText(/1 of 3 days reported/)).toBeTruthy();
  expect(screen.queryByText(/\(31–31\)/)).toBeNull();
});

it("keeps a confirmed zero separate from a missing report", async () => {
  readJson.mockResolvedValue(await runIntelligence({
    day: "2026-07-01", apps: [app("1", "2026-07-01", 0), app("2", "2026-06-30", 42)],
  }));
  render(await InsightsPage());
  expect(screen.getByText(/1 of 2 apps reporting/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "July 2026 forecast" })).toBeTruthy();
  expect(screen.getByText("Awaiting report")).toBeTruthy();
  expect(screen.getByText(/Through 2026-07-01/)).toBeTruthy();
});

it("separates incomplete week coverage from checked apps and flags partial forecast inputs", async () => {
  const waiting = { ...app("1", "2026-07-02", 2), funnelToday: null, funnelBaseline: null };
  readJson.mockResolvedValue(await runIntelligence({
    day: "2026-07-03", apps: [waiting, app("2", "2026-07-03", 4)],
  }));
  render(await InsightsPage());
  expect(screen.getByText(/Waiting for two complete weeks/).textContent).toContain("App 1");
  expect(screen.getByText(/Waiting for two complete weeks/).textContent).not.toContain("App 2");
  expect(screen.getByText(/2 forecasts use partial months/)).toBeTruthy();
  expect(screen.queryByText("No alerts in this snapshot.")).toBeNull();
});
