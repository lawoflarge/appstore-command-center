import { addDays } from "@/lib/dates";
import type { Insights } from "@/lib/intelligence/engine";
import { weekdayImpact } from "@/lib/intelligence/weekday-impact";

const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const label = (day: string) => date.format(new Date(day));
const dates = (day: string) => `${label(addDays(day, -7))} vs. ${label(day)}`;
const apps = (n: number) => `${n} ${n === 1 ? "app" : "apps"}`;
const counts = (row: { prior: number; current: number }) =>
  `${row.prior.toLocaleString("en-US")} → ${row.current.toLocaleString("en-US")}`;

export function WeekdayImpact({ insights }: { insights: Insights }) {
  const view = weekdayImpact(insights);
  if (!view) return null;
  const total = Object.keys(insights.apps).length;
  return (
    <section className="glass mb-5 px-4 py-4 text-sm" aria-labelledby="weekday-impact">
      <h2 id="weekday-impact" className="mb-1 font-semibold">First downloads on shared weekdays</h2>
      <p className="mb-1 text-[var(--ink-2)]">
        Weeks ending {addDays(view.through, -7)} and {view.through}
      </p>
      <p className="text-[var(--ink-2)]">
        {view.apps} of {apps(total)} · {view.pairs} matched {view.pairs === 1 ? "pair" : "pairs"}.
        Each pair compares the same app seven days apart. Missing download dates stay out of both weeks.
        A traffic report isn’t required.
      </p>
      <div className="num my-2 flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <p className="text-lg font-semibold">{counts(view)} <span className="text-sm font-normal">all sources</span></p>
        {view.search && view.browse ? <>
          <p>Search {counts(view.search)}</p>
          <p>Browse {counts(view.browse)}</p>
        </> : <p>Source split incomplete</p>}
      </div>
      {view.complete && view.complete.apps < view.apps && (
        <p>Complete weeks only · {apps(view.complete.apps)} · {counts(view.complete)}</p>
      )}
      {view.days.map(row => row.flips && row.without && (
        <p key={row.day} className="mt-2 border-l-2 border-current pl-3">
          The direction reverses without {dates(row.day)}. Across {apps(row.without.apps)}, the other days had {counts(row.without)} first downloads.
        </p>
      ))}
      <details className="mt-1">
        <summary className="cursor-pointer py-2 font-medium underline">Check each weekday</summary>
        <p className="mb-2 text-[var(--ink-2)]">
          “Without this day” removes that weekday from both totals. App coverage can vary. This comparison cannot establish a cause.
        </p>
        <ul className="num divide-y divide-[var(--chart-grid)]">
          {view.days.map(row => (
            <li className="grid gap-1 py-2 sm:grid-cols-2 lg:grid-cols-4" key={row.day}>
              <span className="font-medium">{dates(row.day)}</span>
              {row.pairs ? <>
                <span>{apps(row.pairs)} · {counts(row)}</span>
                <span>{row.browse && row.search
                  ? <>Search {counts(row.search)}<br />Browse {counts(row.browse)}</>
                  : "Source split incomplete"}</span>
                <span>{row.without ? `Without this day · ${counts(row.without)} (${apps(row.without.apps)})`
                  : "No other matched dates"}</span>
              </> : <span>No shared reports</span>}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
