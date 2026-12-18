"use client";
import type { SeriesData } from "@/lib/dashboards/types";

const fmt = (n: number) => n.toLocaleString("en-US");

export function Funnel({ data }: { data: Extract<SeriesData, { kind: "funnel" }> }) {
  const max = Math.max(1, ...data.stages.map((s) => s.value));
  return (
    <div className="flex flex-col gap-2 py-2">
      {data.stages.map((s, i) => {
        const widthPct = (s.value / max) * 100;
        return (
          <div key={s.label} className="space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
              <span>{s.label}</span>
              <span className="num font-semibold">{fmt(s.value)}</span>
              {i > 0 && s.rate != null && (
                <span className="num ml-auto text-[var(--ink-2)]">
                  {(s.rate * 100).toFixed(1)} per 100 {data.stages[i - 1].label.toLowerCase()}
                </span>
              )}
            </div>
            <div aria-hidden className="h-2 overflow-hidden rounded-md bg-[var(--chart-grid)]">
              <div className="h-full rounded-md bg-[var(--accent)]" style={{ width: `${widthPct}%` }} />
            </div>
          </div>
        );
      })}
      <p className="text-xs text-[var(--ink-2)]">
        Downloads can bypass the product page. Apple calculates conversion using unique devices.
        {!!data.pendingDays && ` We excluded incomplete reports on ${data.pendingDays} ${data.pendingDays === 1 ? "day" : "days"} so that traffic and downloads cover the same apps and dates.`}
      </p>
    </div>
  );
}
