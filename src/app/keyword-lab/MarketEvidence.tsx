import { useState } from "react";
import { addDays } from "@/lib/dates";
import { marketEvidence } from "@/lib/keyword-lab/market-evidence";
import type { PositionReport } from "@/lib/keyword-lab/release-positions";
import { exportCSV, Limit, market, num } from "./common";
import s from "./lab.module.css";

type Pair = [number, number];
type Evidence = ReturnType<typeof marketEvidence>;
const format = (p?: Pair) => p ? num(p[0]) + " → " + num(p[1]) : "Unavailable";
const columns = (p?: Pair) => p ?? [null, null];

function exportMarkets(id: string, version: string, group: Evidence) {
  const prior = group.dates.map(day => addDays(day, -7)).join(", ");
  const fields = ["Impressions", "Product page views", "First downloads", "List first downloads",
    "Product page first downloads", "Other first downloads"];
  exportCSV("recent-search-" + id + "-" + group.through, [
    [
      "App ID", "Ranking version", "Country", "Queries", "Rechecked", "Exits held", "Entries held", "Reversals",
      "Scope", "Earlier Apple dates", "Later Apple dates",
      ...fields.flatMap(name => [name + " · earlier", name + " · later"]),
    ],
    ...group.rows.map(r => [
      id, version, r.country, r.queries, r.compared, r.stayedOut, r.stayedIn, r.reversed,
      "All App Store Search terms across platforms", prior, group.dates.join(", "),
      ...columns(r.impressions), ...columns(r.views), ...columns(r.downloads),
      ...columns(r.pages?.list), ...columns(r.pages?.product), ...columns(r.pages?.other),
    ]),
  ]);
}

export default function MarketEvidence({ appId, report, matching, choose }: {
  appId: string; report: PositionReport; matching: PositionReport["rows"]; choose: (country: string) => void;
}) {
  const [shown, show] = useState(5);
  if (!matching.length || report.recentSearch === undefined) return null;
  if (!report.recentSearch) return <p className={s.muted}>Recent Search by country is unavailable for this comparison.</p>;
  const group = marketEvidence(report.recentSearch, matching);
  const { dates, rows, downloadsComplete } = group;
  const prior = dates.map(day => addDays(day, -7));
  const period = (days: string[]) => days.length === 7 ? days[0] + " to " + days[6] : days.join(", ");
  const count = num(rows.length) + (rows.length === 1 ? " country" : " countries");
  return (
    <details open>
      <summary><strong>Recent App Store Search</strong> · {count} · window ending {group.through}</summary>
      <div className={s.stack}>
        <p>These are all Search terms across platforms in the matching countries. The dates are independent of this release.
          Apple does not identify which phrase led to a download.</p>
        <div className={s.muted}>
          <p>{dates.length} of 7 weekdays · earlier {period(prior)} · later {period(dates)} UTC</p>
          <p>{downloadsComplete
            ? "Ordered by change in first downloads, then impressions. The largest declines appear first."
            : "First download coverage is incomplete. Ordered by change in impressions."}</p>
        </div>
        <Limit total={rows.length} shown={shown} more={() => show(n => n + 10)}>
          {rows.slice(0, shown).map(r => (
            <dl key={r.country} className={s.window}>
              <div>
                <dt><strong>{market(r.country).name}</strong> · {r.country}</dt>
                <dd>{num(r.queries)} {r.queries === 1 ? "query" : "queries"} · {num(r.compared)} rechecked</dd>
                {r.compared > 0 && <dd><small>
                  Exits held · {num(r.stayedOut)} · Entries held · {num(r.stayedIn)} · Reversed · {num(r.reversed)}
                </small></dd>}
                {rows.length > 1 && <dd>
                  <button className={s.chip} onClick={() => choose(r.country)}>Show {r.country} queries</button>
                </dd>}
              </div>
              <div>
                <dt className={s.muted}>Impressions</dt><dd><strong>{format(r.impressions)}</strong></dd>
                <dd><small>Product page views · {format(r.views)}</small></dd>
              </div>
              <div>
                <dt className={s.muted}>First downloads</dt><dd><strong>{format(r.downloads)}</strong></dd>
                {r.pages && <>
                  <dd><small>List · {format(r.pages.list)}</small></dd>
                  <dd><small>Product page · {format(r.pages.product)}</small></dd>
                  <dd><small>Other · {format(r.pages.other)}</small></dd>
                </>}
              </div>
            </dl>
          ))}
        </Limit>
        <div><button className={s.btn} onClick={() => exportMarkets(appId, report.version, group)}>Export {count}</button></div>
      </div>
    </details>
  );
}
