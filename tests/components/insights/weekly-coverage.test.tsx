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

test("partial weeks distinguish full traffic from Search on the same reported weekdays", () => {
  const app = example("Same Search total", 110);
  Object.assign(app.funnel.comparison!, {
    matched: {
      days: 2, prior: 4, current: 3,
      search: {
        impressions: { prior: 62, current: 95 },
        downloads: { prior: 3, current: 3 },
        pages: {
          list: { prior: 2, current: 0 },
          product: { prior: 1, current: 2 },
          other: { prior: 0, current: 1 },
        },
      },
    },
  });
  const { getByText, getByRole } = render(<WeeklyCoverage entries={[["12", app]]} />);
  getByText(/1 app has complete traffic/).click();
  expect(getByRole("link", { name: /Search markets for Same Search total.*full weeks/i })).toBeTruthy();
  expect(getByText("Search impressions 250 → 110")).toBeTruthy();
  const matched = getByRole("group", { name: /shared weekdays for Same Search total/i });
  expect(matched.textContent).toContain("2 shared weekdays · 4 → 3 first downloads");
  expect(matched.textContent).toContain("Search impressions 62 → 95");
  expect(matched.textContent).toContain("Search first downloads 3 → 3");
  expect(matched.textContent).toContain("Results list 2 → 0 · Product page 1 → 2 · Other 0 → 1");
  expect(matched.textContent).not.toContain("250");
});

test("incomplete Search detail never creates a zero or an inferred page count", () => {
  const views = example("Traffic only", 110);
  const downloads = example("Downloads only", 120);
  Object.assign(views.funnel.comparison!, { matched: {
    days: 1, prior: 3, current: 0, search: { impressions: { prior: 18, current: 0 } },
  } });
  Object.assign(downloads.funnel.comparison!, { matched: {
    days: 1, prior: 2, current: 1, search: { downloads: { prior: 2, current: 0 } },
  } });
  const { getByText, getByRole, queryByText } = render(<WeeklyCoverage entries={[
    ["1", views], ["2", downloads],
  ]} />);
  getByText(/2 apps have complete traffic/).click();
  const first = getByRole("group", { name: /shared weekdays for Traffic only/i });
  expect(first.textContent).toContain("Search impressions 18 → 0");
  expect(first.textContent).not.toContain("Search first downloads");
  const second = getByRole("group", { name: /shared weekdays for Downloads only/i });
  expect(second.textContent).toContain("Search first downloads 2 → 0");
  expect(second.textContent).not.toContain("Search impressions");
  expect(second.textContent).toContain("Search page breakdown unavailable");
  expect(queryByText(/Results list/)).toBeNull();
});

test("partial weeks show reconciled sources without naming a referring website or app", () => {
  const app = example("Overlap");
  Object.assign(app.funnel.comparison!, {
    matched: {
      days: 2, prior: 6, current: 4, search: { downloads: { prior: 1, current: 1 } },
      otherSources: {
        browse: { prior: 1, current: 0 }, app: { prior: 4, current: 0 },
        web: { prior: 0, current: 2 }, other: { prior: 0, current: 1 },
      },
    },
  });
  const { getByText, getByRole } = render(<WeeklyCoverage entries={[["12", app]]} />);
  getByText(/1 app has complete traffic/).click();
  const group = getByRole("group", { name: /shared weekdays for Overlap/i });
  expect(group.textContent).toContain("Browse 1 → 0");
  expect(group.textContent).toContain("App referrals 4 → 0");
  expect(group.textContent).toContain("Web referrals 0 → 2");
  expect(group.textContent).toContain("Other sources 0 → 1");
  expect(group.textContent).not.toContain("TikTok");
});

test("older or inconsistent channel data cannot imply a referral count", () => {
  const app = example("Broken");
  const pair = { prior: 0, current: 0 };
  Object.assign(app.funnel.comparison!, {
    matched: {
      days: 2, prior: 6, current: 4, search: { downloads: { prior: 1, current: 1 } },
      otherSources: { browse: pair, app: pair, web: pair, other: pair },
    },
  });
  const { getByText, queryByText } = render(<WeeklyCoverage entries={[["12", app]]} />);
  getByText(/1 app has complete traffic/).click();
  expect(getByText("Search first downloads 1 → 1")).toBeTruthy();
  expect(queryByText(/Web referrals/)).toBeNull();
});
