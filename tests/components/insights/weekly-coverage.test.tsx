// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import { WeeklyCoverage } from "@/components/insights/WeeklyCoverage";
import { buildActionItems } from "@/lib/intelligence/actions";
import { diagnoseFunnel, pendingFunnel } from "@/lib/intelligence/funnel";

const row = { impressions: 120, pageViews: 23, downloads: 0, downloadDays: 0 };
const last = { ...row, impressions: 275, pageViews: 35, downloads: 8, downloadDays: 6 };
const example = (name: string, searchImpressions?: number) => ({
  name, opportunities: [], forecast: { soFar: 8, projected: 20, band: { low: 8, high: 32 } }, anomaly: null,
  funnel: diagnoseFunnel({ ...row, searchImpressions }, { ...last, searchImpressions: 250 }, "2027-01-03"),
});

test("incomplete weeks keep coverage distinct from zero and surface full traffic evidence", () => {
  const { getByText, getByRole, getAllByRole, queryByText } = render(<WeeklyCoverage entries={[
    ["1", example("Less loss", 110)],
    ["2", example("Missing")],
    ["3", example("Most loss", 35)],
    ["4", { ...example("Awaiting"), funnel: pendingFunnel() }],
  ]} />);
  getByText(/3 apps have complete traffic/).click();
  expect(getAllByRole("listitem").map(i => i.querySelector("a")?.getAttribute("href"))).toEqual([
    "/keyword-lab?appId=3&view=markets&through=2027-01-03&metric=impressions",
    "/keyword-lab?appId=1&view=markets&through=2027-01-03&metric=impressions",
    "/app/2",
  ]);
  expect(getByRole("link", { name: "App details for Missing" })).toBeTruthy();
  expect(getByText("Search impressions unavailable")).toBeTruthy();
  expect(getByText("Search impressions 250 → 35")).toBeTruthy();
  expect(getAllByRole("listitem")[0].textContent).toContain("2026-12-27 · 8 on 6 of 7 days");
  expect(getAllByRole("listitem")[0].textContent).toContain("2027-01-03 · No dates reported");
  expect(queryByText(/0 on 0/)).toBeNull();
  expect(getByText(/reports for Awaiting/)).toBeTruthy();
});

test("only shows a matched total on shared weekdays and preserves old snapshots", () => {
  const shared = example("Overlap");
  const apart = example("Separate dates");
  Object.assign(shared.funnel.comparison!, {
    coverage: { prior: 5, current: 3 }, downloads: 3,
    matched: { days: 2, prior: 4, current: 0 },
  });
  apart.funnel.comparison!.matched = { days: 0, prior: 0, current: 0 };
  const { getByText, getAllByRole } = render(<WeeklyCoverage entries={[
    ["1", shared], ["2", apart], ["3", example("Legacy")],
  ]} />);
  getByText(/3 apps have complete traffic/).click();
  const values = getAllByRole("listitem").map(i => i.textContent);
  expect(values.find(v => v?.includes("Overlap"))).toContain("2 shared weekdays · 4 → 0 first downloads");
  expect(values.find(v => v?.includes("Separate dates"))).toContain("No weekdays reported in both weeks");
  expect(values.find(v => v?.includes("Separate dates"))).not.toContain("0 → 0 first downloads");
  expect(values.find(v => v?.includes("Legacy"))).not.toContain("weekdays");
});

test("an independent daily spike on a partial week leads to daily details", () => {
  const app = { ...example("Example", 20), anomaly: {
    appId: "5", day: "2027-01-04", value: 9, baseline: 1, metric: "downloads",
    direction: "spike" as const, z: 4, nearRelease: false, cause: "Unverified",
  } };
  const actions = buildActionItems({ generatedAt: "2027-01-06", apps: { "5": app } });
  expect(actions).toHaveLength(1);
  expect(actions[0]).toMatchObject({ kind: "anomaly_spike", destination: "app" });
});
