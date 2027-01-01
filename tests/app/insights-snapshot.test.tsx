// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { runIntelligence } from "@/lib/intelligence/engine";
import InsightsPage from "@/app/insights/page";

const { readJson, config } = vi.hoisted(() => ({ readJson: vi.fn(), config: { apps: {} } }));
vi.mock("@/components/glass/Nav", () => ({ Nav: () => null }));
vi.mock("@/lib/store/store", () => ({
  ghBackendFromEnv: () => ({}),
  makeStore: () => ({
    readJson: async (path: string, fallback: unknown) =>
      path === "data/config.json" ? config : readJson(path, fallback),
  }),
}));

afterEach(() => {
  cleanup();
  config.apps = {};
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
  render(await InsightsPage({}));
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
  render(await InsightsPage({}));
  expect(screen.getByText(/Berlin snapshot.*2026-07-01/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "July 2026 forecast" })).toBeTruthy();
  expect(screen.getByText(/1 of 2 apps reporting/)).toBeTruthy();
  expect(screen.getByText("Awaiting report")).toBeTruthy();
});

it("shows no projection until the first Apple report, even if a future row exists", async () => {
  readJson.mockResolvedValue(await runIntelligence({
    day: "2026-07-01", apps: [app("1", "2026-06-30", 29), app("2", "2026-07-02", 50)],
  }));
  render(await InsightsPage({}));
  expect(screen.getByText("Awaiting reports")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "July 2026 forecast" })).toBeNull();
});

it("labels incomplete days and omits the range when reports have gaps", async () => {
  readJson.mockResolvedValue(await runIntelligence({
    day: "2026-07-03", apps: [app("1", "2026-07-03", 3)],
  }));
  render(await InsightsPage({}));
  expect(screen.getByText(/1 of 3 days reported/)).toBeTruthy();
  expect(screen.queryByText(/\(31–31\)/)).toBeNull();
});

it("keeps a confirmed zero separate from a missing report", async () => {
  readJson.mockResolvedValue(await runIntelligence({
    day: "2026-07-01", apps: [app("1", "2026-07-01", 0), app("2", "2026-06-30", 42)],
  }));
  render(await InsightsPage({}));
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
  render(await InsightsPage({}));
  expect(screen.getByText(/Waiting for two complete weeks/).textContent).toContain("App 1");
  expect(screen.getByText(/Waiting for two complete weeks/).textContent).not.toContain("App 2");
  expect(screen.getByText(/2 forecasts use partial months/)).toBeTruthy();
  expect(screen.queryByText("No alerts in this snapshot.")).toBeNull();
});

it("separates reported first downloads from the rounded forecast across different cutoffs", async () => {
  readJson.mockResolvedValue(await runIntelligence({
    day: "2026-07-31", apps: [app("1", "2026-07-29", 29), app("2", "2026-07-22", 11), app("3", "2026-06-30", 123)],
  }));
  render(await InsightsPage({}));
  // 31 + 15.5 projects to 47. The total additional estimate reconciles to 47 - 40.
  expect(screen.getByText("47")).toBeTruthy();
  expect(screen.getByText("40 reported + 7 estimated")).toBeTruthy();
  expect(screen.getByText(/The forecast includes counts for 2 of 51 eligible app-days/)).toBeTruthy();
  expect(screen.getByText(/2026-07-22 to 2026-07-29/)).toBeTruthy();
  expect(screen.getByText(/29 reported · 31 projected/)).toBeTruthy();
  expect(screen.getByText(/11 reported · 16 projected/)).toBeTruthy();
  expect(screen.getByText("Awaiting report")).toBeTruthy();
});

it("respects app transfers and counts a confirmed zero as a reported day", async () => {
  const snapshot = await runIntelligence({
    day: "2026-07-30", apps: [
      { ...app("1", "2026-07-29", 3), countFrom: "2026-07-27" },
      app("2", "2026-07-29", 0),
    ],
  });
  config.apps = { "1": { countFrom: "2026-07-27" } };
  readJson.mockResolvedValue(snapshot);
  render(await InsightsPage({}));
  expect(screen.getByText(/2 of 32 eligible app-days/)).toBeTruthy();
  expect(screen.getByText("3 reported + 2 estimated")).toBeTruthy();
  expect(screen.getByText(/0 reported · 0 projected/)).toBeTruthy();
});

it("omits a totals comparison when older forecasts lack eligible-day evidence", async () => {
  const snapshot = await runIntelligence({ day: "2026-07-30", apps: [app("1", "2026-07-29", 29)] });
  delete snapshot.apps["1"].forecast.eligibleDays;
  readJson.mockResolvedValue(snapshot);
  render(await InsightsPage({}));
  expect(screen.getByText(/1 of 1 app reporting/)).toBeTruthy();
  expect(screen.queryByText(/eligible app-days|reported \+|undefined/)).toBeNull();
});

it("does not add coverage across months or display a negative estimate", async () => {
  const snapshot = await runIntelligence({ day: "2026-07-30", apps: [app("1", "2026-07-29", 29)] });
  snapshot.apps["1"].forecast.reportedThrough = "2026-06-29";
  snapshot.apps["1"].forecast.projected = 7;
  readJson.mockResolvedValue(snapshot);
  render(await InsightsPage({}));
  expect(screen.queryByText(/eligible app-days|reported \+|reported ·/)).toBeNull();
});

it("retains the last calendar month during the January reporting delay and filters hidden apps", async () => {
  const snapshot = await runIntelligence({
    day: "2027-01-01", apps: [app("1", "2026-12-30", 40), app("2", "2026-12-31", 60), app("3", "2026-12-31", 0)],
  });
  for (const [id, insight] of Object.entries(snapshot.apps)) {
    const downloads = id === "1" ? 40 : id === "2" ? 60 : 0;
    insight.previousMonth = {
      end: "2026-12-31", through: id === "1" ? "2026-12-30" : "2026-12-31", downloads, reported: 1, days: 31,
      sources: { search: downloads, browse: 0, app: 0, web: 0, other: 0 },
    };
  }
  config.apps = { "2": { hidden: true } };
  readJson.mockResolvedValue(snapshot);
  render(await InsightsPage({}));
  expect(screen.getByText("Awaiting reports")).toBeTruthy();
  const previous = screen.getByText(/December 2026 · 40 first downloads reported/).closest("details")!;
  expect(previous.textContent).toContain("2 of 62");
  expect(previous.textContent).toContain("Search 40");
  expect(previous.textContent).toContain("App 3");
  expect(previous.textContent).not.toContain("App 2");
  expect(previous.textContent).not.toContain("projected");
});

it("hides stale previous-month figures and preserves the current forecast", async () => {
  const snapshot = await runIntelligence({ day: "2027-01-05", apps: [app("1", "2027-01-04", 5)] });
  snapshot.apps["1"].previousMonth = {
    end: "2026-11-30", through: "2026-11-30", downloads: 999, days: 30, reported: 1, sources: null,
  };
  readJson.mockResolvedValue(snapshot);
  render(await InsightsPage({}));
  expect(screen.queryByText(/first downloads reported/)).toBeNull();
  expect(screen.getByText(/5 reported · 39 projected/)).toBeTruthy();
});

// A recent collection time alone does not mean every app was refreshed.
it("shows checked apps and flags stale or failed data without exposing service errors", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-01T04:30:00Z"));
  const at = "2027-01-01T04:00:00Z";
  const ok = { ok: true, at };
  const failed = { ok: false, at, error: "private details from the provider" };
  const snapshot = await runIntelligence({
    day: "2027-01-01", apps: ["1", "2", "3", "4", "5", "6", "7"].map(id => app(id, "2026-12-30", 2)),
  });
  config.apps = { "5": { hidden: true } };
  const status = {
    lastRun: at, activeAppIds: ["1", "2", "3", "4", "5", "7"],
    cronAttempts: { "2": at },
    perApp: {
      "1": { analytics: ok, reviews: failed },
      "2": { analytics: { ok: true, at: "2026-12-31T04:29:59Z" } },
      "3": { analytics: failed },
      "4": { analytics: { ok: true, at: "2026-12-31T04:30:00Z" }, intelligence: failed },
      "5": { analytics: failed },
      "6": { intelligence: failed },
      "7": { analytics: { ok: true, at: "2027-01-01T05:30:00Z" } },
    },
  };
  readJson.mockImplementation(async (path: string) => path === "data/run-status.json" ? status : snapshot);
  render(await InsightsPage({}));
  expect(screen.getByText(/2 of 5 apps checked in the last 24 hours/)).toBeTruthy();
  const details = screen.getByText(/Check data for 4 apps/).closest("details")!;
  expect(details.textContent).toContain("App 2");
  expect(details.textContent).toMatch(/App 3.*Analytics check failed/);
  expect(details.textContent).toMatch(/App 4.*Insights update incomplete/);
  expect(details.textContent).toContain("App 7");
  expect(details.textContent).not.toMatch(/App [156]|private details|2027-01-01T05:30/);
  expect(details.textContent).toMatch(/31 Dec.*05:29.*CET/);
  expect(document.body.textContent).not.toContain("private details");
});

it("keeps the saved forecast when refresh status is unavailable", async () => {
  const snapshot = await runIntelligence({ day: "2027-01-02", apps: [app("1", "2027-01-01", 4)] });
  readJson.mockImplementation(async (path: string) => {
    if (path === "data/run-status.json") throw Error("untrusted provider text");
    return snapshot;
  });
  render(await InsightsPage({}));
  expect(screen.getByText(/Analytics check times unavailable/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "January 2027 forecast" })).toBeTruthy();
  expect(document.body.textContent).not.toContain("untrusted provider text");
});

it("avoids a refresh warning for a successful check awaiting Apple reports", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-01T04:30:00Z"));
  const ok = { ok: true, at: "2027-01-01T04:00:00Z" };
  const snapshot = await runIntelligence({ day: "2027-01-01", apps: [app("1", "2026-12-30", 2)] });
  readJson.mockImplementation(async (path: string) => path === "data/run-status.json"
    ? { perApp: { "1": { analytics: ok, intelligence: ok } } } : snapshot);
  render(await InsightsPage({}));
  expect(screen.getByText(/1 of 1 app checked in the last 24 hours/)).toBeTruthy();
  expect(screen.getByText("Awaiting reports")).toBeTruthy();
  expect(screen.queryByText(/Check data for/)).toBeNull();
  expect(document.body.textContent).not.toContain("every four hours");
});

it("keeps the forecast if the saved active-app list is malformed", async () => {
  const snapshot = await runIntelligence({ day: "2027-01-02", apps: [app("1", "2027-01-01", 4)] });
  readJson.mockImplementation(async (path: string) => path === "data/run-status.json"
    ? { perApp: {}, activeAppIds: {} } : snapshot);
  render(await InsightsPage({}));
  expect(screen.getByText(/Analytics check times unavailable/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "January 2027 forecast" })).toBeTruthy();
});

it("applies the app and rolling week from an alert without an extra Apple report", async () => {
  const snapshot = await runIntelligence({ day: "2027-01-01", apps: [app("1", "2026-12-30", 2)] });
  snapshot.apps["1"].searchMarkets = {
    through: "2026-12-29", downloadsComplete: true,
    rows: [{ country: "PK", impressions: [31, 12], views: [4, 2], downloads: [6, 0] }],
  };
  readJson.mockImplementation(async (path: string) => path === "data/insights.json" ? snapshot : null);
  const searchParams = Promise.resolve({ appId: "1", through: "2026-12-29", metric: "downloads" });
  render(await InsightsPage({ searchParams }));
  expect((screen.getByLabelText("App") as HTMLSelectElement).value).toBe("1");
  expect((screen.getByLabelText("Sort by") as HTMLSelectElement).value).toBe("downloads");
  expect(screen.getByText("Weeks ending 2026-12-22 and 2026-12-29")).toBeTruthy();
  expect(screen.getByRole("link", { name: /Rankings for App 1 in Pakistan/ }).getAttribute("href"))
    .toBe("/keyword-lab?appId=1&country=PK&view=rankings&through=2026-12-29&metric=downloads");
});

it("keeps a verified low-volume change visible with an app link below urgent alerts", async () => {
  const downloads = ["11-03", "11-17", "12-01", "12-08", "12-22", "12-29"]
    .map((date, i) => ({ day: "2026-" + date, value: [1, 1, 1, 1, 2, 0][i] }));
  const snapshot = await runIntelligence({
    day: "2026-12-31", apps: [{ ...app("1", "2026-12-29", 0), downloads }],
  });
  const rows = downloads.map(({ day, value }) => ({ day, downloadsProcessed: day, downloads: value }));
  readJson.mockImplementation((p: string, fallback: unknown) =>
    p === "data/insights.json" ? snapshot : p.includes("/analytics/") ? rows : fallback);
  render(await InsightsPage({}));
  expect(screen.getAllByText("Needs attention")[0].nextElementSibling?.textContent).toBe("0");
  expect(screen.getAllByText("Opportunities")[0].nextElementSibling?.textContent).toBe("1");
  expect(screen.getByText("Watch daily downloads")).toBeTruthy();
  expect(screen.getByText(/One more first download/)).toBeTruthy();
  expect(screen.getByRole("link", { name: /App details/ }).getAttribute("href")).toBe("/app/1");
});
