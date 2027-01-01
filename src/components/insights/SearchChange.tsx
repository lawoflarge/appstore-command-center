import type { SearchMarkets } from "@/lib/intelligence/search-markets";
import { searchChange } from "@/lib/intelligence/search-change";

type Pair = [number, number];
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const components = [
  ["volume", "Impression volume"],
  ["mix", "Country mix"],
  ["rate", "Rates within countries"],
  ["unmatched", "Other countries"],
] as const;

function signed(value: number) {
  if (Math.abs(value) < 1e-9) return "0";
  const sign = value > 0 ? "+" : "−";
  return sign + (Math.abs(value) < 0.05 ? "<0.1" : number.format(Math.abs(value)));
}

export function MarketRate({ events, impressions }: { events: Pair; impressions: Pair }) {
  const values = events.map((count, i) => {
    if (!impressions[i]) return "—";
    const rate = count * 1000 / impressions[i];
    return rate > 0 && rate < 0.05 ? "<0.1" : number.format(rate);
  });
  return (
    <div className="num mt-1 text-xs text-[var(--ink-2)]">
      <span>{values.join(" → ")}</span> per 1,000
    </div>
  );
}

export function SearchChange({ name, rows, complete }: {
  name: string;
  rows: SearchMarkets["rows"];
  complete: boolean;
}) {
  const views = searchChange(rows, "views");
  const firsts = complete ? searchChange(rows, "downloads") : undefined;
  if (!views) return <p>No country had Search impressions in both periods.</p>;
  return (
    <section aria-label={`Search change for ${name}`} className="mt-3 border-t border-[var(--chart-grid)] pt-3">
      <h3 className="break-words font-semibold">{name} · All countries</h3>
      <p className="mt-1 text-xs text-[var(--ink-2)]">
        Filters below the app level only affect the country rows. The estimates use the {views.comparable === 1
          ? "one country" : `${views.comparable} countries`} with impressions in both periods.
      </p>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        {([["Product page views", views], ["First downloads", firsts]] as const).map(([label, change]) =>
          <div key={label} className="min-w-0 rounded-lg bg-white/50 px-3 py-2">
            <h4 className="flex flex-wrap justify-between gap-x-2 font-semibold">
              {label}
              {change && <span className="num">{number.format(change.before)} → {number.format(change.after)}</span>}
            </h4>
            {change ? (
              <dl className="mt-1 space-y-1">
                {components.map(([key, title]) =>
                  <div key={key} className="flex flex-wrap justify-between gap-x-2">
                    <dt>{title}</dt>
                    <dd className="num">{signed(change[key])}</dd>
                  </div>
                )}
              </dl>
            ) : <p className="mt-1">Incomplete download data for these dates.</p>}
          </div>
        )}
      </div>
      <p className="mt-2 text-xs text-[var(--ink-2)]">
        Each row estimates part of the change in event counts. First we hold the earlier overall rate fixed,
        then each country’s earlier rate. The rest reflects changes in those rates. Other countries contribute
        their actual change. Rounding can affect totals.
      </p>
    </section>
  );
}
