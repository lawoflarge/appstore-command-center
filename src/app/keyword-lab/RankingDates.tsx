import { addDays } from "@/lib/dates";
import type { RankingPeriod } from "@/lib/keyword-lab/market-period";
import type { weekdayPositions } from "@/lib/keyword-lab/service";
import { market } from "./common";
import s from "./lab.module.css";

type Report = Awaited<ReturnType<typeof weekdayPositions>>;
export type RankingContext = { period: RankingPeriod; report: Report | null };

function observation(point: Report["pairs"][number]["before"]) {
  return (
    <span>
      {point.checkedAt.slice(0, 10)} · #{point.rank} of {point.returned}
      {point.source === "catalog-position" && " · Imported"}
    </span>
  );
}

export function RankingDates({ country, period, report }: RankingContext & { country: string }) {
  const { dates, metric, through } = period;
  return (
    <section className={s.note} aria-label="Keyword checks on selected dates">
      <strong>{market(country).name} · Search {metric === "downloads" ? "first downloads" : "impressions"} · UTC</strong>
      {dates.length === 7 ? (
        <p>{addDays(through, -13)} – {addDays(through, -7)} vs. {dates[0]} – {through}</p>
      ) : (
        <div className="flex flex-wrap gap-x-4">
          {dates.map(day => <span key={day}>{addDays(day, -7)} → {day}</span>)}
        </div>
      )}
      {!report ? <p>Keyword checks unavailable for these dates.</p> : (
        <>
          <p>Keywords with a visible rank · {report.earlier} earlier · {report.later} later · {report.matched} on matching weekdays</p>
          {report.matched ? (
            <details>
              <summary>Compare {report.pairs.length} weekday {report.pairs.length === 1 ? "pair" : "pairs"}</summary>
              <ul>
                {report.pairs.map(row => (
                  <li className="grid gap-1 break-words py-2 lg:grid-cols-3" key={row.term + row.after.checkedAt}>
                    <bdi className="min-w-0">{row.term}</bdi>
                    {observation(row.before)}
                    {observation(row.after)}
                  </li>
                ))}
              </ul>
            </details>
          ) : <p>No matching weekday had a visible rank for the same keyword on both dates.</p>}
          {report.unpaired.length > 0 && (
            <details>
              <summary>Last visible rank for each unpaired keyword ({report.unpaired.length})</summary>
              <ul>
                {report.unpaired.map(row => (
                  <li className="flex flex-wrap justify-between gap-x-3 break-words py-1" key={row.term}>
                    <bdi className="min-w-0">{row.term}</bdi>
                    {observation(row)}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      <p className="mt-1 text-sm">Rankings below use the latest checks and can include later dates. Public ranks do not identify which keyword drove a download.</p>
    </section>
  );
}
