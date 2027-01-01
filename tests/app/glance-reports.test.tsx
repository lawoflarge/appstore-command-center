import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { analyticsPath, appMetaPath, runStatusPath } from "@/lib/store/paths";
import Glance from "@/app/page";
import Portfolio from "@/app/portfolio/page";

const { records, cards } = vi.hoisted(() => ({ records: new Map<string, unknown>(), cards: [] as unknown[] }));
vi.mock("@/lib/store/store", () => ({
  ghBackendFromEnv: () => ({}),
  makeStore: () => ({ readJson: async (path: string, fallback: unknown) => records.get(path) ?? fallback }),
}));
vi.mock("@/lib/aggregate/api", () => ({
  visibleAppIds: async () => ["100", "200", "300"],
  buildGlance: async () => ({ apps: cards, blendedRating: { count: 0 } }),
}));
vi.mock("@/components/glass/Nav", () => ({ Nav: () => null }));
vi.mock("@/components/dashboard/ConfigurableDashboard", () => ({ ConfigurableDashboard: () => null }));

afterEach(() => {
  vi.useRealTimers();
  records.clear();
  cards.length = 0;
});

it("keeps sync health, late reports and partial totals distinct when active apps have disjoint dates", async () => {
  const at = "2026-12-28T10:00:00Z";
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(at) });
  records.set(runStatusPath(), {
    lastRun: at, activeAppIds: ["100", "200"],
    perApp: {
      "100": { analytics: { ok: true, at }, reviews: { ok: false, at, error: "ASC 429 private error" } },
      "200": { analytics: { ok: true, at } },
    },
  });
  records.set(appMetaPath("100"), { name: "One" });
  records.set(appMetaPath("200"), { name: "Two" });
  const first = { day: "2026-12-21", downloads: 4 };
  const last = { day: "2026-12-26", downloads: 7 };
  records.set(analyticsPath("100", first.day), [first]);
  records.set(analyticsPath("200", last.day), [last]);
  records.set(analyticsPath("300", last.day), [{ ...last, downloads: 99 }]);
  const html = renderToStaticMarkup(await Glance());
  expect(html).toContain("2 of 2 active apps");
  expect(html).toContain("Reviews (Apple rate limit)");
  expect(html).not.toContain("private error");
  expect(html).toContain("Partial downloads on 26 Dec");
  expect(html).toContain("7 first-time downloads from 1 of 2 reporting apps");
  expect(html).toContain("One");
  expect(html).not.toContain("Waiting for a shared reporting date");

  records.set(analyticsPath("200", first.day), [first, last]);
  const shared = renderToStaticMarkup(await Glance());
  expect(shared).toContain("Downloads on 21 Dec");
  expect(shared).toContain("7 first-time downloads from 1 of 2 reporting apps");
  expect(shared).not.toContain("Partial downloads on 26 Dec");
});

it("watch items keep their count and leave portfolio priority to the urgent drop", async () => {
  const app = { today: 0, total: 25, anomaly: { direction: "drop", metric: "downloads", day: "2026-12-29" } };
  cards.push(
    { ...app, appId: "100", name: "Regular", anomaly: null },
    { ...app, appId: "200", name: "Small", anomaly: { ...app.anomaly, watchOnly: true } },
    { ...app, appId: "300", name: "Urgent" },
  );
  const glance = renderToStaticMarkup(await Glance());
  expect(glance).toContain("Watch downloads · One more first download on 29 Dec");
  const portfolio = renderToStaticMarkup(await Portfolio());
  expect(portfolio).toContain("Watch downloads");
  const links = Array.from(portfolio.matchAll(/href="\/app\/(\d+)"/g), match => match[1]);
  expect(links).toEqual(["300", "100", "200"]);
  for (const html of [glance, portfolio]) expect(html.match(/▼ downloads/g)).toHaveLength(1);
});
