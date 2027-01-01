// @vitest-environment jsdom
import { test, expect } from "vitest";
import { render } from "@testing-library/react";
import { ActionCard } from "@/components/insights/ActionCard";
import type { ActionItem } from "@/lib/intelligence/actions";

const item: ActionItem = {
  appId: "1", appName: "Alpha", kind: "anomaly_drop", severity: "critical",
  title: "Downloads dropped sharply", detail: "10 vs 100.",
  recommendation: "Diff the recent release.", score: 1032,
};

test("keyword links retain only the alert's validated storefront and never its private query", () => {
  const target = { ...item, destination: "rankings" as const, kind: "keyword_declining" as const };
  const { getByRole, rerender } = render(<ActionCard item={{ ...target, storefront: "de" }} />);
  expect(getByRole("link").getAttribute("href")).toBe("/keyword-lab?appId=1&country=DE");
  rerender(<ActionCard item={{ ...target, storefront: "de&query=copy" }} />);
  expect(getByRole("link").getAttribute("href")).toBe("/keyword-lab?appId=1");
});

test("full variant shows title, detail and recommendation", () => {
  const { getByText } = render(<ActionCard item={item} />);
  expect(getByText("Downloads dropped sharply")).toBeTruthy();
  expect(getByText("10 vs 100.")).toBeTruthy();
  expect(getByText("Diff the recent release.")).toBeTruthy();
  expect(getByText(/Alpha/)).toBeTruthy();
});

test("compact variant shows the title and app name", () => {
  const { getByText, queryByText } = render(<ActionCard item={item} variant="compact" />);
  expect(getByText(/Downloads dropped sharply/)).toBeTruthy();
  expect(getByText(/Needs attention:/)).toBeTruthy();
  // recommendation is hidden in compact mode
  expect(queryByText("Diff the recent release.")).toBeNull();
});

test.each(["full", "compact"] as const)("links from %s download and funnel alerts to the open referral panel", variant => {
  const { getByRole, queryByRole, rerender } = render(<ActionCard item={item} variant={variant} />);
  for (const kind of ["anomaly_drop", "anomaly_spike", "funnel_pvd", "funnel_ipv"] as const) {
    rerender(<ActionCard item={{ ...item, kind }} variant={variant} />);
    expect(getByRole("link", { name: "Referrals for Alpha" }).getAttribute("href"))
      .toBe("/app/1?referrals=1#weekly-referrals");
  }
  rerender(<ActionCard item={{ ...item, kind: "keyword_declining" }} variant={variant} />);
  expect(queryByRole("link")).toBeNull();
  rerender(<ActionCard item={{ ...item, appId: "1/evil" }} variant={variant} />);
  expect(queryByRole("link")).toBeNull();
});

test.each(["full", "compact"] as const)("links from %s Search alerts to this app's markets only", variant => {
  const { getByRole, queryByRole, rerender } = render(
    <ActionCard item={{ ...item, destination: "markets", kind: "funnel_pvd" }} variant={variant} />,
  );
  expect(getByRole("link", { name: "Search markets for Alpha" }).getAttribute("href"))
    .toBe("/keyword-lab?appId=1&view=markets");
  expect(queryByRole("link", { name: "Referrals for Alpha" })).toBeNull();
  rerender(<ActionCard item={{ ...item, destination: "markets", appId: "3&view=other" }} variant={variant} />);
  expect(queryByRole("link")).toBeNull();
});

test.each(["full", "compact"] as const)("validates the market period on %s links", variant => {
  const update = { ...item, destination: "markets" as const, period: { through: "2026-12-28", metric: "impressions" as const } };
  const { getByRole, rerender } = render(<ActionCard item={update} variant={variant} />);
  expect(getByRole("link").getAttribute("href")).toBe(
    "/insights?appId=1&through=2026-12-28&metric=impressions#search-markets",
  );
  rerender(<ActionCard item={{ ...update, period: { ...update.period, through: "2026-12-28&view=other" } }} variant={variant} />);
  expect(getByRole("link").getAttribute("href")).toBe("/keyword-lab?appId=1&view=markets");
});

test.each(["full", "compact"] as const)("opens the exact rolling period for %s Search first downloads", variant => {
  const update = { ...item, kind: "search_downloads" as const, destination: "markets" as const,
    period: { through: "2026-12-29", metric: "downloads" as const } };
  const { getByRole } = render(<ActionCard item={update} variant={variant} />);
  expect(getByRole("link", { name: "Search markets for Alpha" }).getAttribute("href"))
    .toBe("/insights?appId=1&through=2026-12-29&metric=downloads#search-markets");
});
