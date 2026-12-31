// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";

vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) =>
      actual.ResponsiveContainer
        ? <div style={{ width: 400, height: 220 }}><actual.ResponsiveContainer width={400} height={220}>{children}</actual.ResponsiveContainer></div>
        : <div>{children}</div>,
  };
});

import { Area } from "@/components/charts/viz/Area";
import { MultiLine, multiLineRows } from "@/components/charts/viz/MultiLine";
import { StackedArea } from "@/components/charts/viz/StackedArea";
import { Bar } from "@/components/charts/viz/Bar";
import { Funnel } from "@/components/charts/viz/Funnel";
import { SmallMultiples } from "@/components/charts/viz/SmallMultiples";
import { Heatmap } from "@/components/charts/viz/Heatmap";
import { VizRenderer } from "@/components/charts/viz/VizRenderer";
import { buildSeries, comparisonRows, type RawBundle } from "@/lib/aggregate/series";

it("shows a pending state when no day has matching traffic and downloads", () => {
  const { getByText, queryByText } = render(<VizRenderer data={{
    kind: "funnel", pendingDays: 2, stages: [{ label: "First downloads", value: 0 }],
  }} />);
  expect(getByText("Waiting for matching traffic and downloads")).not.toBeNull();
  expect(queryByText("No data yet")).toBeNull();
});

it("distinguishes confirmed zero funnels from missing or incomplete app reports", () => {
  const day = "2026-06-25";
  const row = {
    day, impressions: 0, pageViews: 0, downloads: 0, sessions: 0, activeDevices: 0, deletions: 0, crashes: 0,
    bySource: {}, discoveryReported: true as const, discoveryProcessed: day, downloadsProcessed: day,
  };
  const raw: RawBundle = {
    apps: { "1": { name: "Alpha" }, "2": { name: "Beta" } }, reviews: {}, ratings: {}, sales: {},
    keywords: {}, today: day, analytics: { "1": [{ ...row, day: "2026-06-18" }] },
  };
  const chart = () => buildSeries({
    id: "c", title: "Downloads", metric: "downloads", appIds: "all", viz: "funnel",
    range: "7d", bucket: "day", breakdown: "none", compare: "none",
  }, raw);
  const ui = render(<VizRenderer data={chart()} />);
  expect(ui.getByText("No data yet")).not.toBeNull();
  raw.analytics["1"].push({ ...row, downloadsProcessed: "2026-06-26" });
  ui.rerender(<VizRenderer data={chart()} />);
  expect(ui.getByText("Waiting for matching traffic and downloads")).not.toBeNull();
  raw.analytics["1"] = [row];
  ui.rerender(<VizRenderer data={chart()} />);
  expect(ui.getByText("All reported values are zero")).not.toBeNull();
  raw.analytics["2"] = [{ ...row, impressions: 10, downloadsPending: true }];
  ui.rerender(<VizRenderer data={chart()} />);
  expect(ui.getByText("All matched values are zero")).not.toBeNull();
  expect(ui.getByText(/incomplete reports/i)).not.toBeNull();
});

it("describes confirmed zeros separately from missing periods and empty funnel placeholders", () => {
  const points = [{ day: "2026-06-25", value: 0 }];
  const ui = render(<VizRenderer data={{ kind: "bar", points, compare: points }} />);
  expect(ui.getByText("All reported values are zero")).not.toBeNull();
  ui.rerender(<VizRenderer data={{ kind: "area", points: [] }} />);
  expect(ui.getByText("No data yet")).not.toBeNull();
  expect(ui.queryByText(/next daily collection/i)).toBeNull();
  ui.rerender(<VizRenderer data={{ kind: "funnel", stages: [{ label: "Downloads", value: 0 }] }} />);
  expect(ui.getByText("No data yet")).not.toBeNull();
});

it.each(["area", "multiLine"] as const)("shows unranked watches separately from missing %s reports", (viz) => {
  const day = "2026-08-23";
  const raw: RawBundle = {
    apps: { "1": { name: "Alpha" } }, reviews: {}, ratings: {}, sales: {}, analytics: {}, today: day,
    keywords: { "1": [] },
  };
  const chart = () => buildSeries({
    id: "c", title: "Ranks", metric: "keywordRank", appIds: ["1"], viz,
    range: "7d", bucket: "day", breakdown: "none", compare: "prevPeriod",
  }, raw);
  const ui = render(<VizRenderer data={chart()} />);
  expect(ui.getByText("No data yet")).not.toBeNull();
  for (const country of ["us", "ca"]) {
    raw.keywords["1"].push({ day, term: "game", country, rank: null });
    ui.rerender(<VizRenderer data={chart()} />);
    expect(ui.getByText("No ranked results")).not.toBeNull();
    expect(ui.queryByText(/Apple|zero/i)).toBeNull();
  }
});

it("keeps a previous-only bucket visible and distinguishes a zero from a gap", () => {
  const data = {
    kind: "bar" as const, points: [{ day: "2026-06-29", value: 0 }],
    compare: [{ day: "2026-06-25", value: 4 }],
  };
  const { container } = render(<VizRenderer data={data} />);
  expect(container.querySelectorAll(".recharts-bar")).toHaveLength(2);
  expect(comparisonRows(data)).toEqual([
    { day: "2026-06-25", value: null, compare: 4 },
    { day: "2026-06-29", value: 0, compare: null },
  ]);
});

it("keeps a single keyword's unranked closing week as a gap in both chart types", () => {
  const check = (day: string, rank: number | null) => ({ day, term: "game", country: "us", rank });
  const raw: RawBundle = {
    apps: { "1": { name: "Alpha" } }, reviews: {}, ratings: {}, sales: {}, analytics: {}, today: "2026-08-23",
    keywords: { "1": [
      check("2026-08-09", 4), check("2026-08-10", 6), check("2026-08-16", null), check("2026-08-23", 8),
    ] },
  };
  for (const viz of ["area", "multiLine"] as const) {
    const data = buildSeries({
      id: "c1", title: "Game rank", metric: "keywordRank", appIds: ["1"], viz, range: "30d",
      bucket: "week", breakdown: "none", compare: "none",
    }, raw);
    if (data.kind === "area") {
      expect(comparisonRows(data).map(row => row.value)).toEqual([4, null, 8]);
    } else if (data.kind === "multiLine") {
      expect(multiLineRows(data.series).map(row => row[data.series[0].key])).toEqual([4, null, 8]);
    } else throw new Error("Expected a time series");
    const { container } = render(<VizRenderer data={data} />);
    expect(container.querySelectorAll(".recharts-dot")).toHaveLength(2);
  }
});

it("retains a prior-only unranked week and distinguishes a zero from no observation", () => {
  const check = (day: string, rank: number | null) => ({ day, term: "game", country: "us", rank });
  const raw: RawBundle = {
    apps: { "1": { name: "Alpha" } }, reviews: {}, ratings: {}, sales: {}, analytics: {}, today: "2026-08-23",
    keywords: { "1": [
      check("2026-07-04", 5), check("2026-07-11", null), check("2026-07-18", 6), check("2026-08-23", 0),
    ] },
  };
  const data = buildSeries({
    id: "c1", title: "Game rank", metric: "keywordRank", appIds: ["1"], viz: "area", range: "30d",
    bucket: "week", breakdown: "none", compare: "prevPeriod",
  }, raw);
  if (data.kind !== "area") throw new Error("Expected area chart");
  expect(comparisonRows(data)).toEqual([
    { day: "2026-08-03", value: null, compare: 5 },
    { day: "2026-08-10", value: null, compare: null },
    { day: "2026-08-17", value: 0, compare: 6 },
  ]);
});

it("shows only isolated observations in a sparse area comparison", () => {
  const { container } = render(<Area data={{
    kind: "area",
    points: [{ day: "2026-03-01", value: 5 }, { day: "2026-04-01", value: 6 }, { day: "2026-06-01", value: 9 }],
    compare: [{ day: "2026-03-01", value: 8 }, { day: "2026-05-01", value: 7 }],
  }} />);
  expect(container.querySelectorAll(".recharts-dot")).toHaveLength(3);
});

it("shows each isolated point in lines with alternating monthly data", () => {
  const series = [
    { key: "x", label: "Alpha", points: [{ day: "2026-03-01", value: 8 }, { day: "2026-05-01", value: 12 }] },
    { key: "y", label: "Beta", points: [{ day: "2026-04-01", value: 5 }, { day: "2026-06-01", value: 9 }] },
  ];
  const { container } = render(<MultiLine data={{ kind: "multiLine", series }} />);
  expect(container.querySelectorAll(".recharts-dot")).toHaveLength(4);
});

it("keeps a single monthly point visible when other lines cover different months", () => {
  const series = [
    { key: "x", label: "Alpha", points: [{ day: "2026-07-01", value: 42 }] },
    { key: "y", label: "Beta", points: [{ day: "2026-06-01", value: 8 }] },
  ];
  const { container } = render(<MultiLine data={{ kind: "multiLine", series }} />);
  expect(container.querySelectorAll(".recharts-dot")).toHaveLength(2);
});

describe("Area viz", () => {
  it("renders without throwing", () => {
    const { container } = render(
      <Area data={{ kind: "area", points: [{ day: "2026-05-22", value: 10 }] }} />
    );
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("renders compare overlay when provided", () => {
    const { container } = render(
      <Area data={{
        kind: "area",
        points: [{ day: "2026-05-21", value: 8 }, { day: "2026-05-22", value: 10 }],
        compare: [{ day: "2026-05-21", value: 4 }, { day: "2026-05-22", value: 5 }],
      }} />
    );
    expect(container.querySelectorAll("path").length).toBeGreaterThan(1);
  });
});

describe("MultiLine viz", () => {
  it("renders one line per series", () => {
    const { container } = render(<MultiLine data={{
      kind: "multiLine",
      series: [
        { key: "a", label: "Alpha", points: [{ day: "2026-05-21", value: 1 }, { day: "2026-05-22", value: 2 }] },
        { key: "b", label: "Beta",  points: [{ day: "2026-05-21", value: 3 }, { day: "2026-05-22", value: 4 }] },
      ],
    }} />);
    expect(container.querySelectorAll(".recharts-line").length).toBe(2);
  });

  it("aligns rows with null (a gap), not 0, for a day a series lacks — no false cliff to zero", () => {
    const rows = multiLineRows([
      { key: "a", label: "Alpha", points: [{ day: "2026-06-05", value: 3 }, { day: "2026-06-06", value: 2 }] },
      { key: "b", label: "Beta",  points: [{ day: "2026-06-05", value: 4 }] }, // no 2026-06-06 row
    ]);
    const jun6 = rows.find((r) => r.day === "2026-06-06")!;
    expect(jun6.a).toBe(2);
    expect(jun6.b).toBeNull(); // NOT 0 — a missing day must be a gap, not a plunge to zero
  });
});

describe("StackedArea viz", () => {
  it("renders", () => {
    const { container } = render(<StackedArea data={{
      kind: "stackedArea",
      series: [{ key: "x", label: "X", points: [{ day: "2026-05-21", value: 1 }, { day: "2026-05-22", value: 2 }] }],
    }} />);
    expect(container.querySelector("svg")).not.toBeNull();
  });
});

describe("Bar viz", () => {
  it("renders", () => {
    const { container } = render(<Bar data={{
      kind: "bar",
      points: [{ day: "2026-05-21", value: 1 }, { day: "2026-05-22", value: 2 }],
    }} />);
    expect(container.querySelector("svg")).not.toBeNull();
  });
});

describe("Funnel viz", () => {
  it("labels event ratios without implying a user conversion percentage", () => {
    const { getByText, queryByText } = render(<Funnel data={{
      kind: "funnel", pendingDays: 2,
      stages: [
        { label: "Impressions", value: 100 },
        { label: "Page views", value: 2, rate: 0.02 },
        { label: "First downloads", value: 4, rate: 2 },
      ],
    }} />);
    expect(getByText("200.0 per 100 page views")).not.toBeNull();
    expect(getByText(/incomplete reports on 2 days/)).not.toBeNull();
    expect(queryByText(/200.0%/)).toBeNull();
  });

  it("renders each stage label and value", () => {
    const { getByText } = render(<Funnel data={{
      kind: "funnel",
      stages: [
        { label: "Impressions", value: 1000 },
        { label: "Page views",  value: 200, rate: 0.2 },
        { label: "Sessions",    value: 60,  rate: 0.3 },
        { label: "Downloads",   value: 30,  rate: 0.5 },
      ],
    }} />);
    expect(getByText("Impressions")).not.toBeNull();
    expect(getByText("Downloads")).not.toBeNull();
    expect(getByText("1,000")).not.toBeNull();
  });
});

describe("SmallMultiples viz", () => {
  it("renders one tile per series", () => {
    const { container } = render(<SmallMultiples data={{
      kind: "smallMultiples",
      series: [
        { key: "a", label: "Alpha", points: [{ day: "2026-05-21", value: 1 }, { day: "2026-05-22", value: 2 }] },
        { key: "b", label: "Beta",  points: [{ day: "2026-05-21", value: 3 }, { day: "2026-05-22", value: 4 }] },
      ],
    }} />);
    expect(container.querySelectorAll("[data-mini-tile]").length).toBe(2);
  });
});

describe("Heatmap viz", () => {
  it("renders a cell per day", () => {
    const points = Array.from({ length: 21 }, (_, i) => ({
      day: `2026-05-${String(i + 1).padStart(2, "0")}`, value: i,
    }));
    const { container } = render(<Heatmap data={{ kind: "heatmap", points }} />);
    expect(container.querySelectorAll("[data-heatmap-cell]").length).toBe(21);
  });
});
