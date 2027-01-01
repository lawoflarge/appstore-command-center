import { useMemo, useState } from "react";
import { addDays } from "@/lib/dates";
import type { App, Results } from "@/lib/keyword-lab/contract";
import { rankingsHref } from "@/lib/keyword-lab/market-period";
import { storefrontChanges, type SearchMeasure } from "@/lib/keyword-lab/storefront-changes";
import { exportCSV, Limit, market, MarketOptions, num, request } from "./common";
import s from "./lab.module.css";

type Report = Results["storefrontContext"];
type Row = ReturnType<typeof storefrontChanges>["rows"][number];
const measures = { downloads: "First downloads", impressions: "Impressions", views: "Product page views" };
const signed = (n: number) => (n > 0 ? "+" : "") + num(n);

function summary({ others, withoutLargest, rose, fell, otherApps }: Row) {
  if (!others) return "No other app had comparable activity.";
  const base = `${rose} up · ${fell} down · ${otherApps - rose - fell} unchanged.`;
  if (withoutLargest === null) return base;
  const gain = others[1] > others[0];
  const held = gain ? withoutLargest > 0 : withoutLargest < 0;
  const change = withoutLargest > 0 ? "gained " + num(withoutLargest) :
    withoutLargest < 0 ? "lost " + num(-withoutLargest) : "were flat";
  return `${base} Without the biggest ${gain ? "gain" : "loss"}, the other apps ${held ? "still " : ""}${change}.`;
}

function breakdown({ pages }: Row) {
  if (!pages) return "Search page split unavailable.";
  const pair = ([a, b]: number[]) => num(a) + " → " + num(b);
  return `Search first downloads · Results list ${pair(pages.list)} · Product page ${pair(pages.product)} · Other ${pair(pages.other)}`;
}

function Compare({ report, apps }: { report: Report; apps: App[] }) {
  const [metric, measure] = useState<SearchMeasure>("downloads");
  const [country, selectCountry] = useState("");
  const [app, selectApp] = useState("");
  const [opposite, limit] = useState(false);
  const [gains, reverse] = useState(false);
  const [shown, show] = useState(5);
  const { through, visibleIds } = report;
  const { covered, coveredIds, rows } = useMemo(() => storefrontChanges(report, metric), [report, metric]);
  const names = new Map(apps.filter(a => !a.hidden).map(a => [a.id, a.name]));
  if (visibleIds.length !== names.size || visibleIds.some(id => !names.has(id))) {
    return <p role="alert">Your portfolio changed. Reload Keyword Lab to compare the latest apps.</p>;
  }
  const matches = rows.filter(r => (!app || app === r.appId) && (!country || country === r.country) && (!opposite || r.opposite));
  if (gains) matches.reverse();
  const prior = addDays(through, -7);
  function download() {
    exportCSV("storefront-changes-" + through, [
      ["Apple ID", "Storefront", "Search measure", "Prior week ending", "Week ending", "Prior", "Current", "Change",
        "Other apps", "Other prior", "Other current", "Other apps up", "Other apps down",
        "Other change without largest mover", "Opposite after exclusion",
        "Prior list firsts", "Current list firsts", "Prior product firsts", "Current product firsts", "Prior other firsts", "Current other firsts"],
      ...matches.map(r => [r.appId, r.country, measures[metric], prior, through, ...r.counts, r.change,
        r.otherApps, ...(r.others ?? [null, null]), r.rose, r.fell, r.withoutLargest,
        r.withoutLargest === null ? null : r.opposite ? "Yes" : "No",
        ...(r.pages?.list ?? [null, null]), ...(r.pages?.product ?? [null, null]), ...(r.pages?.other ?? [null, null])]),
    ]);
  }
  return <div className={s.stack}>
    <p>App Store Search · Weeks ending {prior} and {through} · {covered} of {visibleIds.length} apps with complete country reports for this measure.</p>
    <div className={s.storeFilters} onChange={() => show(5)}>
      <label>Search measure<select value={metric} onChange={e => measure(e.target.value as SearchMeasure)}>
        {Object.entries(measures).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label>Focus app<select value={app} onChange={e => selectApp(e.target.value)}>
        <option value="">All visible apps</option>
        {[...names].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label>Compare in<select value={country} onChange={e => selectCountry(e.target.value)}>
        <option value="">All storefronts</option><MarketOptions />
      </select></label>
      <label>Order<select value={gains ? "up" : "down"} onChange={e => reverse(e.target.value === "up")}>
        <option value="down">Largest losses first</option>
        <option value="up">Largest gains first</option>
      </select></label>
    </div>
    <label className={s.storeToggle}>
      <input type="checkbox" checked={opposite} onChange={e => { limit(e.target.checked); show(5); }} />
      Only opposite changes that hold after removing any one other app
    </label>
    <p className={s.muted}>Other apps had activity on this measure in the same storefront during either week.
      Selecting an app keeps its comparison group intact. Counts cover all queries. This comparison cannot measure
      overall market demand or explain why a keyword moved.</p>
    <div className={s.spread}>
      <strong role="status">{app && !coveredIds.includes(app) ? names.get(app) + " has incomplete reports for this measure." :
        !covered ? "No apps have complete reports for this measure." :
        matches.length ? num(matches.length) + (matches.length === 1 ? " app and storefront pair" : " app and storefront pairs") : "No matching storefront changes."}</strong>
      <button className={s.btn} disabled={!matches.length} onClick={download}>Export storefront changes</button>
    </div>
    <Limit shown={shown} total={matches.length} more={() => show(shown + 10)}>
      <ul className={s.sourceRows}>
        {matches.slice(0, shown).map(r => {
          const label = market(r.country).name;
          const name = names.get(r.appId);
          const target = rankingsHref(r.appId, r.country, { through, metric: metric === "downloads" ? "downloads" : "impressions" });
          return <li key={r.appId + r.country}>
            <div>
              <strong>{name}</strong>
              <div>{label} · <a href={target} target="_blank" rel="noopener noreferrer"
                aria-label={"Rankings for " + name + " in " + label}>Rankings ↗</a></div>
            </div>
            <dl>
              <div><dt>{measures[metric]}</dt><dd>{num(r.counts[0])} → {num(r.counts[1])}{" "}
                <span className={r.change < 0 ? s.down : r.change > 0 ? s.up : ""}>({signed(r.change)})</span></dd></div>
              <div><dt>Other apps ({r.otherApps})</dt><dd>{r.others ? num(r.others[0]) + " → " + num(r.others[1]) : "—"}</dd></div>
            </dl>
            <div className={s.storeDetail}>
              <p>{summary(r)}</p>
              {metric === "downloads" && <small>{breakdown(r)}</small>}
            </div>
          </li>;
        })}
      </ul>
    </Limit>
  </div>;
}

export default function StorefrontContext({ apps }: { apps: App[] }) {
  const [report, display] = useState<Report>();
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  async function load() {
    setStatus("loading");
    try {
      display(await request("storefrontContext", {}));
      setStatus("idle");
    } catch { setStatus("error"); }
  }
  return <section className={s.stack}>
    <div className={s.spread}>
      <div>
        <h3>Did your other apps move the same way?</h3>
        <p className={s.muted}>Compare each app with the rest of your portfolio in the same country.</p>
      </div>
      {report ? <button className={s.btn} onClick={() => display(undefined)}>Close storefront comparison</button> :
        <button className={s.btn} disabled={status === "loading"} onClick={load}>
          {status === "loading" ? "Reading storefronts…" : "Compare storefronts"}
        </button>}
    </div>
    {status === "error" && <p role="alert">Could not verify the saved Search reports. Try again later.</p>}
    {report && <Compare report={report} apps={apps} />}
  </section>;
}
