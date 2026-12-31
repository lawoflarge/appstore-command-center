"use client";
import { Area } from "./Area";
import { MultiLine } from "./MultiLine";
import { StackedArea } from "./StackedArea";
import { Bar } from "./Bar";
import { Funnel } from "./Funnel";
import { SmallMultiples } from "./SmallMultiples";
import { Heatmap } from "./Heatmap";
import type { SeriesData } from "@/lib/dashboards/types";

const placeholders = {
  pending: ["Waiting for matching traffic and downloads", "Apple has only provided part of the reports for this selection."],
  missing: ["No data yet", "No report is available for this selection. Try another date range."],
  zero: ["All reported values are zero", "Periods without a report are excluded."],
  partialZero: ["All matched values are zero", "We excluded apps and dates with incomplete reports."],
  unranked: ["No ranked results", "These keyword checks found no matching app in the sampled search results."],
};

function chartState(d: SeriesData): keyof typeof placeholders | "ready" {
  switch (d.kind) {
    case "area":
    case "bar":
      if (d.points.some(p => p.value !== 0) || d.compare?.some(p => p.value !== 0)) return "ready";
      if (d.points.length || d.compare?.length) return "zero";
      return d.kind === "area" && d.unranked?.length ? "unranked" : "missing";
    case "heatmap":
      if (!d.points.length) return "missing";
      return d.points.some(p => p.value !== 0) ? "ready" : "zero";
    case "multiLine":
    case "stackedArea":
    case "smallMultiples":
      if (d.series.some(s => s.points.some(p => p.value !== 0))) return "ready";
      if (d.series.some(s => s.points.length)) return "zero";
      return d.kind === "multiLine" && d.series.some(s => s.unranked?.length) ? "unranked" : "missing";
    case "funnel":
      // An empty window produces three synthetic zero stages.
      if (d.stages.some(s => s.value !== 0)) return "ready";
      if (d.matchedRows) return d.pendingDays ? "partialZero" : "zero";
      return d.pendingDays ? "pending" : "missing";
  }
}

export function VizRenderer({ data }: { data: SeriesData }) {
  const state = chartState(data);
  if (state !== "ready") {
    const [title, detail] = placeholders[state];
    return (
      <div className="flex h-44 flex-col items-center justify-center gap-1 text-center">
        <div className="text-sm font-medium text-[var(--ink-2)]">{title}</div>
        <div className="max-w-[30ch] text-xs text-[var(--ink-2)] opacity-70">{detail}</div>
      </div>
    );
  }
  switch (data.kind) {
    case "area": return <Area data={data} />;
    case "multiLine": return <MultiLine data={data} />;
    case "stackedArea": return <StackedArea data={data} />;
    case "bar": return <Bar data={data} />;
    case "funnel": return <Funnel data={data} />;
    case "smallMultiples": return <SmallMultiples data={data} />;
    case "heatmap": return <Heatmap data={data} />;
  }
}
