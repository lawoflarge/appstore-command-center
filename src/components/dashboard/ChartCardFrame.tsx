"use client";
import { Card } from "@/components/glass/Card";
import { VizRenderer } from "@/components/charts/viz/VizRenderer";
import { buildSeries, chartPeriod, type RawBundle } from "@/lib/aggregate/series";
import type { ChartCard, Range } from "@/lib/dashboards/types";
import { useMemo, useState } from "react";

const RANGES: Range[] = ["7d", "30d", "90d", "mtd", "ytd", "all"];

// These are calendar labels, already assigned to their reporting days.
const periodDate = new Intl.DateTimeFormat("en-US", {
  year: "numeric", month: "short", day: "numeric", timeZone: "UTC",
});

function periodLabel(range: Range, today: string, previous = false) {
  const { from, to } = chartPeriod(range, today, previous);
  if (range === "all") return "Through " + periodDate.format(new Date(to));
  const start = new Date(from), end = new Date(to);
  // Use matching labels during SSR and hydration, including browsers without formatRange.
  return from === to ? periodDate.format(start) : periodDate.format(start) + " – " + periodDate.format(end);
}

export function ChartCardFrame({
  card, raw, onEdit, onDelete, onMoveUp, onMoveDown,
}: {
  card: ChartCard;
  raw: RawBundle;
  onEdit: () => void;
  onDelete: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
}) {
  const [selection, setSelection] = useState<{ card: ChartCard; range: Range }>();
  const range = selection?.card === card ? selection.range : card.range;
  const [compare, setCompare] = useState(card.compare === "prevPeriod");
  const series = useMemo(
    () => buildSeries({ ...card, range, compare: compare ? "prevPeriod" : "none" }, raw),
    [card, raw, range, compare],
  );
  const canCompare = range !== "all" && (series.kind === "area" || series.kind === "bar");
  const grouped = (card.bucket === "month" || card.bucket === "week") && series.kind !== "funnel" && series.kind !== "heatmap";
  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{card.title}</h3>
        <div className="flex items-center gap-1">
          <button aria-label="Move up" onClick={onMoveUp} className="rounded px-1.5 py-0.5 text-xs text-[var(--ink-2)] hover:bg-[var(--chart-grid)]">↑</button>
          <button aria-label="Move down" onClick={onMoveDown} className="rounded px-1.5 py-0.5 text-xs text-[var(--ink-2)] hover:bg-[var(--chart-grid)]">↓</button>
          <button aria-label="Edit" onClick={onEdit} className="rounded px-1.5 py-0.5 text-xs hover:bg-[var(--chart-grid)]">✎</button>
          <button aria-label="Delete" onClick={onDelete} className="rounded px-1.5 py-0.5 text-xs hover:bg-[var(--chart-grid)]">🗑</button>
        </div>
      </div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="flex overflow-hidden rounded-md border border-[var(--chart-grid)] text-xs">
          {RANGES.map((r) => (
            <button
              key={r}
              onClick={() => setSelection({ card, range: r })}
              className={`px-2 py-1 ${range === r ? "bg-[var(--accent)] text-white" : "text-[var(--ink-2)] hover:bg-[var(--chart-grid)]"}`}
            >
              {r.toUpperCase()}
            </button>
          ))}
        </div>
        {canCompare && (
          <label className="flex items-center gap-1.5 text-xs text-[var(--ink-2)]">
            <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} />
            vs. previous period
          </label>
        )}
      </div>
      {(grouped || (canCompare && compare)) && (
        <div className="mb-2 flex flex-wrap gap-x-3 text-xs text-[var(--ink-2)]">
          <span>
            {grouped && (card.bucket === "week" ? "Weeks start Monday · " : "Calendar months · ")}
            {periodLabel(range, raw.today)}
          </span>
          {canCompare && compare && <span>Previous period · {periodLabel(range, raw.today, true)}</span>}
        </div>
      )}
      <VizRenderer data={series} />
    </Card>
  );
}
