// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { SalesDay } from "@/lib/store/paths";

// Page wiring of the countFrom cutoff (app transfer, lib/countFrom.ts): app "200" was transferred
// in on 2026-10-05, app "100" is our own. Each page must drop "200"'s earlier rows and keep "100"
// whole, so these tests fail if a page stops reading the cutoff or stops applying it.
const { records } = vi.hoisted(() => ({ records: new Map<string, unknown>() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/components/glass/Nav", () => ({ Nav: () => <nav>Navigation</nav> }));
vi.mock("@/lib/store/store", () => ({
  ghBackendFromEnv: () => ({}),
  makeStore: () => ({ readJson: async (path: string, fallback: unknown) => records.get(path) ?? fallback }),
}));
vi.mock("@/lib/aggregate/api", () => ({ visibleAppIds: async () => ["100", "200"] }));
vi.mock("@/components/revenue/IapCharts", () => ({
  IapCharts: (props: unknown) => <output data-testid="iap-chart">{JSON.stringify(props)}</output>,
}));
vi.mock("@/components/revenue/RevenueCharts", () => ({ RevenueCharts: () => null }));
vi.mock("@/components/revenue/MonthlyRevenueOverview", () => ({
  MonthlyRevenueOverview: ({ revenue }: { revenue: unknown }) => <output data-testid="monthly">{JSON.stringify(revenue)}</output>,
}));

import RevenuePage from "@/app/revenue/page";
import ReviewsPage from "@/app/reviews/page";
import AsoPage from "@/app/aso/page";

const CUTOFF = "2026-10-05";
function sale(day: string, proceeds: number): SalesDay {
  return {
    day, total: 0, redownloads: 0, byCountry: {}, proceedsUsd: proceeds, proceedsEur: proceeds,
    proceedsByCcy: { EUR: proceeds }, reportAvailable: true, proceedsEurByType: { oneTime: proceeds, subscription: 0, other: 0 },
  };
}
const review = (id: string, title: string, createdDate: string) =>
  ({ id, rating: 5, title, body: "", reviewer: "", territory: "USA", createdDate, responded: false });
const product = (appAppleId: string, appName: string) => ({
  appName, appAppleId, subscriptionName: `${appName} Weekly`, subscriptionAppleId: `${appAppleId}9`, subscriptionGroupId: "1",
  duration: "1 Week", counts: { standardPrice: 1, freeTrial: 0, paidOffer: 0, marketingOptIn: 0, gracePeriod: 0, billingRetry: 0 },
});

beforeEach(() => {
  records.clear();
  vi.setSystemTime(new Date("2026-10-10T19:00:00Z"));
  records.set("data/config.json", { apps: { "200": { hidden: false, archived: false, keywords: [], countFrom: CUTOFF } } });
  records.set("data/100/meta.json", { name: "Own App" });
  records.set("data/200/meta.json", { name: "Transferred App" });
});
afterEach(() => vi.useRealTimers());

it("revenue page counts a transferred app's proceeds and subscription stock only from its countFrom", async () => {
  records.set("data/100/sales/2026-10.json", [sale("2026-10-03", 3)]);
  records.set("data/200/sales/2026-10.json", [sale("2026-10-03", 50), sale("2026-10-06", 7)]);
  records.set("data/subscriptions/latest.json", {
    reportDate: "2026-10-04", collectedAt: "2026-10-05T00:00:00Z", source: "SUBSCRIPTION/SUMMARY 1_3",
    products: [product("100", "Own App"), product("200", "Transferred App")],
  });
  render(await RevenuePage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByText("IAP & subs total", { exact: true }).parentElement).toHaveTextContent("10.00 EUR");
  const iap = JSON.parse(screen.getByTestId("iap-chart").textContent!);
  expect(iap.byApp).toEqual([{ appId: "200", name: "Transferred App", proceeds: 7 }, { appId: "100", name: "Own App", proceeds: 3 }]);
  const monthly = JSON.parse(screen.getByTestId("monthly").textContent!);
  expect(monthly.byApp.map((a: { appId: string; total: number }) => [a.appId, a.total])).toEqual([["200", 7], ["100", 3]]);
  // The stock snapshot predates the cutoff, so the transferred app's subscribers are not shown.
  expect(screen.getByText("Own App Weekly", { exact: false })).toBeInTheDocument();
  expect(screen.queryByText("Transferred App Weekly", { exact: false })).toBeNull();
});

it("filters archived subscriptions without losing hidden or newly reported products", async () => {
  records.set("data/config.json", { apps: {
    "100": { archived: true }, "300": { hidden: true },
  } });
  records.set("data/subscriptions/latest.json", {
    reportDate: "2026-10-04", collectedAt: "2026-10-05T00:00:00Z", source: "SUBSCRIPTION/SUMMARY 1_3",
    products: [product("100", "Retired"), product("300", "Private"), product("400", "New")],
  });
  render(await RevenuePage({}));
  expect(screen.queryByText("Retired Weekly", { exact: false })).toBeNull();
  expect(screen.getByText("Private Weekly", { exact: false })).toBeInTheDocument();
  expect(screen.getByText("New Weekly", { exact: false })).toBeInTheDocument();
});

it("uses the current Berlin month while leaving previous Apple report dates intact", async () => {
  vi.setSystemTime(new Date("2026-10-31T23:10:00Z"));
  records.set("data/100/sales/2026-10.json", [sale("2026-10-31", 3)]);
  render(await RevenuePage({ searchParams: Promise.resolve({}) }));
  const monthly = JSON.parse(screen.getByTestId("monthly").textContent!);
  expect(monthly).toMatchObject({ month: "2026-11", isCurrentMonth: true, byDay: [] });
  expect(screen.getByText("IAP & subs total", { exact: true }).parentElement).toHaveTextContent("3.00 EUR");
  expect(screen.queryByText(/06:00 UTC/)).toBeNull();
});

it("orders reviews by instant and shows the Berlin date even with mixed offsets", async () => {
  records.set("data/100/reviews.json", [
    review("a", "Later", "2026-10-04T23:30:00-07:00"),
    review("b", "Earlier", "2026-10-05T00:00:00+09:00"),
  ]);
  render(await ReviewsPage({}));
  expect(screen.getAllByText(/^(Later|Earlier)$/).map((el) => el.textContent)).toEqual(["Later", "Earlier"]);
  expect(screen.getByText("Later").parentElement).toHaveTextContent("2026-10-05");
  expect(screen.getByText("Earlier").parentElement).toHaveTextContent("2026-10-04");
});

it("keeps a newly appended review when more than 20 older records are stored", async () => {
  const old = Array.from({ length: 20 }, (_, i) =>
    review(String(i), "Old " + i, "2026-10-05T00:00:00+09:00"));
  records.set("data/100/reviews.json", [...old, review("z", "Newest", "2026-10-04T23:30:00-07:00")]);
  render(await ReviewsPage({}));
  expect(screen.getByText("Newest")).toBeInTheDocument();
  expect(screen.getAllByText(/^Old /)).toHaveLength(20);
});

it("reviews page hides a transferred app's reviews from before its countFrom", async () => {
  records.set("data/100/reviews.json", [review("a", "Own old review", "2026-09-01T10:00:00-07:00")]);
  records.set("data/200/reviews.json", [
    review("b", "Previous owner review", "2026-10-04T10:00:00-07:00"),
    review("c", "Post transfer review", "2026-10-05T08:00:00-07:00"),
  ]);
  render(await ReviewsPage({}));
  expect(screen.getByText("Own old review")).toBeInTheDocument();
  expect(screen.getByText("Post transfer review")).toBeInTheDocument();
  expect(screen.queryByText("Previous owner review")).toBeNull();
});

it("keeps keyword watches visible until the first Berlin month sync", async () => {
  vi.setSystemTime(new Date("2026-06-30T22:15:00Z"));
  const keywords = [{ term: "wifi", country: "us" }, { term: "wifi", country: "de" }];
  records.set("data/config.json", { apps: { "100": { keywords } } });
  records.set("data/100/keywords/2026-07.json", [
    { day: "2026-07-01", term: "wifi", country: "us", rank: 6 },
    { day: "2026-07-01", term: "removed", country: "us", rank: 5 },
  ]);
  render(await AsoPage());
  expect(screen.getByText("2 keywords tracked")).toBeInTheDocument();
  expect(screen.getAllByText("wifi")).toHaveLength(2);
  expect(screen.getByText("#6")).toBeInTheDocument();
  expect(screen.queryByText("removed")).toBeNull();
  expect(screen.getByText("Awaiting sync")).toBeInTheDocument();
});

it("ASO page ignores a transferred app's keyword ranks from before its countFrom", async () => {
  const watch = (term: string) => ({ term, country: "us" });
  records.set("data/config.json", { apps: {
    "100": { keywords: [watch("own term")] },
    "200": { countFrom: CUTOFF, keywords: [watch("old owner term"), watch("new term")] },
  } });
  records.set("data/100/keywords/2026-10.json", [{ day: "2026-10-01", term: "own term", country: "us", rank: 4 }]);
  records.set("data/200/keywords/2026-10.json", [
    { day: "2026-10-04", term: "old owner term", country: "us", rank: 1 },
    { day: "2026-10-06", term: "new term", country: "us", rank: 5 },
  ]);
  render(await AsoPage());
  expect(screen.getByText("own term")).toBeInTheDocument();
  expect(screen.getByText("new term")).toBeInTheDocument();
  expect(screen.getByText("old owner term").parentElement).toHaveTextContent("Awaiting sync");
  expect(screen.queryByText("#1")).toBeNull();
});

it("revenue page does not let a transferred app awaiting its first report block the Apple forecast", async () => {
  records.set("data/100/sales/2026-10.json", [sale("2026-10-08", 8)]);
  render(await RevenuePage({ searchParams: Promise.resolve({}) }));
  const monthly = JSON.parse(screen.getByTestId("monthly").textContent!);
  expect(monthly.forecast).toMatchObject({ appleThrough: "2026-10-08", appleDays: 8 });
});

it("identifies each app, keeps its historical reviews separate and escapes feedback", async () => {
  const instant = "2026-10-05T13:00:00Z";
  records.set("data/100/reviews.json", [
    { ...review("1", "<b>Useful</b>", instant), reviewer: "private reviewer" },
    { ...review("2", "No longer listed", instant), archived: true },
  ]);
  records.set("data/200/reviews.json", [review("3", "Fine", instant)]);
  const { container } = render(await ReviewsPage({}));
  expect(screen.getByRole("link", { name: "Own App" })).toHaveAttribute("href", "/app/100");
  expect(screen.getByRole("link", { name: "Transferred App" })).toHaveAttribute("href", "/app/200");
  expect(screen.getByText("<b>Useful</b>")).toBeInTheDocument();
  expect(container.innerHTML).not.toContain("private reviewer");
  expect(screen.queryByText("No longer listed")).toBeNull();
  expect(screen.getByText("All (2)")).toBeInTheDocument();
  expect(screen.getByText("Archived (1)")).toBeInTheDocument();
});

it("combines the app, star and reply filters and flags a failed review sync", async () => {
  const instant = "2026-10-05T13:00:00Z";
  records.set("data/run-status.json", { perApp: { "100": { reviews: { ok: false } } } });
  records.set("data/100/reviews.json", [
    { ...review("1", "Crashes", instant), rating: 1 },
    { ...review("2", "Already answered", instant), rating: 2, responded: true },
    { ...review("3", "Very good", instant), rating: 4 },
  ]);
  records.set("data/200/reviews.json", [{ ...review("4", "Other app", instant), rating: 3 }]);
  render(await ReviewsPage({ searchParams: Promise.resolve({ app: "100", view: "unanswered", low: "1" }) }));
  expect(screen.getByText("Crashes")).toBeInTheDocument();
  expect(screen.queryByText(/Already answered|Very good|Other app/)).toBeNull();
  expect(screen.getByText(/last review sync failed/i)).toBeInTheDocument();
  expect(screen.getByText("Unanswered (1)")).toBeInTheDocument();
  expect(screen.getByText("All (2)")).toBeInTheDocument();
});

it("does not allow a query to expose unlisted apps or prior ownership in the archive", async () => {
  records.set("data/200/reviews.json", [
    { ...review("1", "Prior owner", "2026-10-04T22:00:00Z"), archived: true },
    { ...review("2", "Previously listed", "2026-10-05T08:00:00Z"), archived: true },
  ]);
  records.set("data/300/reviews.json", [{ ...review("3", "Hidden", "2026-10-05T08:00:00Z"), archived: true }]);
  render(await ReviewsPage({ searchParams: Promise.resolve({ app: "300", view: "archived" }) }));
  expect(screen.getByText("Previously listed")).toBeInTheDocument();
  expect(screen.queryByText(/Prior owner|Hidden/)).toBeNull();
});

it("updates both controls when navigating back to the full portfolio", async () => {
  const { rerender } = render(await ReviewsPage({ searchParams: Promise.resolve({ app: "200", low: "1" }) }));
  expect(screen.getByRole("combobox")).toHaveValue("200");
  expect(screen.getByRole("checkbox")).toBeChecked();
  rerender(await ReviewsPage({}));
  expect(screen.getByRole("combobox")).toHaveValue("");
  expect(screen.getByRole("checkbox")).not.toBeChecked();
});

it("ASO keeps the last scheduled check through Berlin New Year and opens the right market", async () => {
  vi.setSystemTime(new Date("2026-12-31T23:15:00Z"));
  const watch = { term: "Sleep Timer", country: "de" };
  records.set("data/config.json", { apps: { "100": { keywords: [watch, { term: "sleep timer", country: "DE" }, { term: "unsupported", country: "ZZ" }] } } });
  records.set("data/100/keywords/2026-12.json", [
    { ...watch, country: "DE", day: "2026-12-31", checkedAt: "2026-12-31T15:00:00Z", rank: 17, returned: 183 },
    { ...watch, day: "2026-12-31", checkedAt: "2026-12-31T06:00:00Z", rank: 19, returned: 180 },
  ]);
  records.set("data/100/keywords/2027-01.json", [
    { ...watch, day: "2027-01-02", rank: 3 },
    { ...watch, day: "2027-01-01", checkedAt: "2027-01-01T22:00:00Z", rank: 1 },
  ]);
  records.set("data/100/keyword-lab/IOS-2027-01.json", [{ ...watch, day: "2027-01-01", rank: 2 }]);
  render(await AsoPage());
  expect(screen.getByText("1 keyword tracked")).toBeInTheDocument();
  expect(screen.queryByText("unsupported")).toBeNull();
  const link = screen.getByRole("link", { name: /sleep timer/i });
  expect(link).toHaveAttribute("href", "/keyword-lab?appId=100&country=DE");
  expect(link).toHaveTextContent("#17");
  expect(link).toHaveTextContent("183 results");
  expect(link).toHaveTextContent("2026-12-31");
  expect(screen.queryByText("#2")).toBeNull();
});

it("ASO distinguishes a missed position, empty list, old and malformed samples, and a pending watch", async () => {
  const keywords = ["absent", "none", "stale", "invalid", "pending", "boundary", "legacy"].map((term) => ({ term, country: "us" }));
  records.set("data/config.json", { apps: { "100": { keywords } } });
  records.set("data/100/keywords/2026-09.json", [
    { ...keywords[2], day: "2026-09-12", rank: 2 },
    { ...keywords[5], day: "2026-09-13", rank: 7 },
  ]);
  records.set("data/100/keywords/2026-10.json", [
    { ...keywords[0], day: "2026-10-08", rank: 3 },
    { ...keywords[0], day: "2026-10-09", rank: null, returned: 185 },
    { ...keywords[1], day: "2026-10-09", rank: null, returned: 0 },
    { ...keywords[3], day: "2026-10-10", rank: 20, returned: 19 },
    { ...keywords[3], day: "2026-10-10", rank: 2, checkedAt: "2026-10-07T22:30:00Z" },
    { ...keywords[3], day: "2026-09-30", rank: 1 },
    { ...keywords[6], day: "2026-10-09", rank: null },
  ]);
  render(await AsoPage());
  const row = (name: string) => screen.getByText(name).parentElement;
  expect(row("absent")).toHaveTextContent("Outside sample");
  expect(row("absent")).toHaveTextContent("185 results");
  expect(row("none")).toHaveTextContent("No results");
  for (const term of ["stale", "invalid", "pending"]) expect(row(term)).toHaveTextContent("Awaiting sync");
  expect(row("boundary")).toHaveTextContent("#7");
  expect(row("legacy")).toHaveTextContent("Unranked");
  expect(screen.queryByText("#3")).toBeNull();
});
