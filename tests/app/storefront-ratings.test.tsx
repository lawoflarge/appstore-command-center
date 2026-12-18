// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { RatingPoint } from "@/lib/store/paths";
import Reviews from "@/app/reviews/page";

const records = new Map<string, unknown>();
const readJson = vi.fn(async (path: string, fallback: unknown) => {
  const saved = records.get(path);
  if (saved instanceof Error) throw saved;
  return saved ?? fallback;
});
vi.mock("@/components/glass/Nav", () => ({ Nav: () => null }));
vi.mock("@/lib/store/store", () => ({ ghBackendFromEnv: () => ({}), makeStore: () => ({ readJson }) }));

const point = (day: string, byCountry: RatingPoint["byCountry"]): RatingPoint => ({
  day, byCountry, count: 999, avg: 3.99,
});
const page = (app?: string | string[]) => Reviews({ searchParams: Promise.resolve({ app, low: "1", view: "unanswered" }) });
const cells = (name: string) => within(screen.getByRole("row", { name: new RegExp(name) })).getAllByRole("cell");
const reads = () => readJson.mock.calls.map(([path]) => path).filter((path) => path.includes("/ratings/"));

beforeEach(() => {
  vi.setSystemTime(new Date("2026-10-31T23:10:00Z")); // November 1 in Berlin
  readJson.mockClear();
  records.clear();
  records.set("data/run-status.json", { perApp: { "100": {}, "200": {}, "300": {} } });
  records.set("data/config.json", { apps: { "300": { hidden: true } } });
  records.set("data/100/reviews.json", [{ id: "a", title: "Slow", createdDate: "2026-10-29", rating: 1, responded: false }]);
});
afterEach(() => vi.useRealTimers());

it("reads no rating files for all apps, a hidden app or a repeated selection", async () => {
  const { rerender } = render(await page());
  expect(screen.queryByText("Storefront ratings")).toBeNull();
  rerender(await page("300"));
  rerender(await page(["100", "200"]));
  expect(screen.queryByText("Storefront ratings")).toBeNull();
  expect(reads()).toEqual([]);
});

it("compares exact days per store across Berlin months, even when the most recent lookup is partial", async () => {
  records.set("data/100/ratings/2026-11.json", [
    point("2026-11-02", { de: { avg: 1, count: 88 } }),
    point("2026-11-01", { de: { avg: 4.5, count: 12 }, fr: { avg: 0, count: 0 } }),
    point("2026-10-25", { de: { avg: 1, count: 88 } }),
  ]);
  records.set("data/100/ratings/2026-10.json", [
    point("2026-10-04", { de: { avg: 5, count: 1 } }),
    point("2026-10-31", { us: { avg: 4, count: 3 } }),
    point("2026-10-25", { de: { avg: 4.25, count: 8 }, us: { avg: 1, count: 88 } }),
    point("2026-10-03", { us: { avg: 3, count: 2 }, gb: { avg: 4, count: 7 } }),
    point("2026-10-02", { nl: { avg: 1, count: 88 } }),
  ]);
  records.set("data/100/ratings/2026-09.json", [
    point("2026-09-05", { gb: { avg: 5, count: 6 } }),
  ]);
  render(await page("100"));
  expect(reads()).toHaveLength(3);
  expect(reads().every((path) => path.startsWith("data/100/ratings/"))).toBe(true);
  const table = screen.getByRole("table", { name: "Storefront ratings" });
  expect(within(table).getAllByRole("rowheader")).toHaveLength(5);
  expect(table).not.toHaveTextContent(/999|88 ratings|0\.00/);
  const [latest, week, month] = cells("Germany");
  expect(latest).toHaveTextContent(/4\.50.*12 ratings.*2026-11-01/);
  expect(week).toHaveTextContent(/4\.25.*2026-10-25/);
  expect(month).toHaveTextContent(/5\.00.*1 rating.*2026-10-04/);
  expect(cells("United States")[0]).toHaveTextContent(/2026-10-31.*1 day old/);
  expect(cells("United States")[1]).toHaveTextContent(/Unavailable.*2026-10-24/);
  expect(cells("United States")[2]).toHaveTextContent(/3\.00.*2026-10-03/);
  expect(cells("United Kingdom")[0]).toHaveTextContent(/2026-10-03.*29 days old/);
  expect(cells("United Kingdom")[2]).toHaveTextContent(/6 ratings.*2026-09-05/);
  expect(cells("France")[0]).toHaveTextContent("0 ratings");
  expect(cells("Netherlands")[0]).toHaveTextContent("Unavailable");
  expect(screen.getByRole("link", { name: "Unanswered (1)" })).toHaveAttribute("aria-current", "page");
});

it("honors the inclusive transfer cutoff and flags a failed ratings sync separately from written reviews", async () => {
  records.set("data/config.json", { apps: { "100": { countFrom: "2026-10-25" } } });
  records.set("data/run-status.json", { perApp: { "100": { ratings: { ok: false } } } });
  records.set("data/100/ratings/2026-10.json", [
    point("2026-10-18", { us: { avg: 5, count: 55 } }),
    point("2026-10-25", { us: { avg: 3, count: 4 } }),
  ]);
  render(await page("100"));
  expect(screen.getByRole("status")).toHaveTextContent("ratings sync failed");
  expect(cells("United States")[0]).toHaveTextContent(/4 ratings.*7 days old/);
  expect(cells("United States")[1]).toHaveTextContent(/Unavailable.*2026-10-18/);
  expect(screen.getByRole("table")).not.toHaveTextContent("55 ratings");
  expect(screen.getByText("Slow")).toBeInTheDocument();
});

it("separates missing history from a store read failure without exposing the error or blocking reviews", async () => {
  const { rerender } = render(await page("100"));
  expect(screen.getByText(/No storefront readings/)).toBeInTheDocument();
  records.set("data/100/ratings/2026-11.json", new Error("backend details"));
  rerender(await page("100"));
  expect(screen.getByRole("status")).toHaveTextContent("could not be loaded");
  expect(screen.queryByText(/backend details/)).toBeNull();
  expect(screen.getByText("Slow")).toBeInTheDocument();
});
