"use client";

import { useEffect, useState } from "react";
import { marketsHref, rankingsHref, rollingMarketsHref, type MarketPeriod } from "@/lib/keyword-lab/market-period";
import { addDays } from "@/lib/dates";
import type { SearchMarkets } from "@/lib/intelligence/search-markets";
import markets from "@/lib/keyword-lab/markets.json";
import { MarketRate, SearchChange } from "./SearchChange";

type App = SearchMarkets & { id: string; name: string };
type Row = SearchMarkets["rows"][number];
const names = new Map(markets.map(m => [m.code, m.name]));
const region = (code: string) => names.get(code) ?? code;
const display = (pair: [number, number]) => pair.map(n => n.toLocaleString("en-US")).join(" → ");
const control = "mt-1 block w-full min-w-0 rounded-lg border border-[var(--chart-grid)] bg-white/70 px-2 py-2 text-base max-[360px]:px-1 max-[360px]:tracking-tight sm:text-sm";
const batch = 6;

function matches(row: Row, pattern: string) {
  const moreImpressions = row.impressions[1] > row.impressions[0];
  const fewerViews = row.views[1] < row.views[0];
  if (!pattern) return true;
  if (pattern === "reach-views") return moreImpressions && fewerViews;
  if (!row.downloads) return false;
  if (pattern === "reach-downloads") return moreImpressions && row.downloads[1] < row.downloads[0];
  if (pattern === "views-down-firsts-up") return fewerViews && row.downloads[1] > row.downloads[0];
  return pattern === "no-downloads" && row.impressions[1] > 0 && row.downloads[1] === 0;
}

function change(row: Row, sort: string) {
  if (sort === "volume") return -row.impressions[1];
  const values = sort === "list" || sort === "product" ? row.pages?.[sort]
    : sort === "impressions" ? row.impressions : sort === "views" ? row.views : row.downloads;
  if (!values) return 0;
  return sort === "gains" ? values[0] - values[1] : values[1] - values[0];
}

export function MarketRows({ apps, focus }: {
  apps: App[];
  focus?: MarketPeriod & { appId: string };
}) {
  const [app, setApp] = useState(focus?.appId ?? "");
  const [country, setCountry] = useState("");
  const [pattern, setPattern] = useState("");
  const [sort, setSort] = useState<string>(focus?.metric ?? "views");
  const [limit, setLimit] = useState(batch);
  const [shared, setShared] = useState(false);
  const [rates, setRates] = useState(false);
  // Next preserves this component when a link targets the same URL.
  // A second visit to the current alert should undo any manual filtering.
  useEffect(() => {
    if (!focus) return;
    const href = rollingMarketsHref(focus.appId, focus);
    const reopen = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
          !(event.target instanceof Element) || event.target.closest("a")?.getAttribute("href") !== href) return;
      setApp(focus.appId);
      setSort(focus.metric);
      setCountry("");
      setPattern("");
      setShared(false);
      setLimit(batch);
    };
    document.addEventListener("click", reopen);
    return () => document.removeEventListener("click", reopen);
  }, [focus]);

  const selectedApp = apps.find(a => a.id === app);
  const selected = selectedApp?.id ?? "";
  const paired = shared ? selectedApp?.paired : undefined;
  const scope = paired && selectedApp ? [{ ...selectedApp, rows: paired.rows, downloadsComplete: true }] : apps;
  const countries = [...new Set(scope.flatMap(a => a.rows.map(r => r.country)))];
  if (!countries.length && !apps.some(a => a.paired)) return <p className="mt-3">No country rows to compare for these metrics.</p>;
  const market = countries.includes(country) ? country : "";
  const needPages = sort === "list" || sort === "product";
  const needDownloads = needPages || sort === "downloads" || sort === "gains" || (pattern !== "" && pattern !== "reach-views");
  const rows = scope.flatMap(a => {
    if ((selected && a.id !== selected) || (needDownloads && !a.downloadsComplete)) return [];
    return a.rows.filter(row => (!market || market === row.country) && (!needDownloads || row.downloads) &&
      (!needPages || row.pages) && matches(row, pattern))
      .map(row => ({ ...row, name: a.name, id: a.id, through: a.through, downloads: a.downloadsComplete ? row.downloads : undefined }));
  });
  const matchingApps = new Set(rows.map(row => row.id)).size;
  rows.sort((a, b) => change(a, sort) - change(b, sort) || a.name.localeCompare(b.name, "en") ||
    a.country.localeCompare(b.country, "en"));
  return (
    <>
      <div className="my-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <label className="min-w-0">App
          <select className={control} value={selected} onChange={e => { setApp(e.target.value); if (paired) setCountry(""); setShared(false); setLimit(batch); }}>
            <option value="">All reporting apps</option>
            {[...apps].sort((a, b) => a.name.localeCompare(b.name, "en")).map(a =>
              <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <label className="min-w-0">Country
          <select className={control} value={market} onChange={e => { setCountry(e.target.value); setLimit(batch); }}>
            <option value="">All countries</option>
            {countries.sort((a, b) => region(a).localeCompare(region(b), "en")).map(c =>
              <option key={c} value={c}>{names.has(c) ? `${region(c)} (${c})` : c}</option>)}
          </select>
        </label>
        <label className="min-w-0">Pattern
          <select className={control} value={pattern} onChange={e => { setPattern(e.target.value); setLimit(batch); }}>
            <option value="">All patterns</option>
            <option value="reach-downloads" aria-label="More impressions, fewer downloads">↑ Impressions ↓ Downloads</option>
            <option value="reach-views" aria-label="More impressions, fewer views">↑ Impressions ↓ Views</option>
            <option value="views-down-firsts-up" aria-label="Fewer views, more downloads">↓ Views ↑ Downloads</option>
            <option value="no-downloads">Impressions, 0 downloads</option>
          </select>
        </label>
        <label className="min-w-0">Sort by
          <select className={control} value={sort} onChange={e => { setSort(e.target.value); setLimit(batch); }}>
            <option value="views">Largest view drops</option>
            <option value="impressions">Largest impression drops</option>
            <option value="volume">Most impressions</option>
            <option value="downloads">Largest download drops</option>
            <option value="gains">Largest download gains</option>
            <option value="list">Results list drops</option>
            <option value="product">Product page drops</option>
          </select>
        </label>
      </div>
      {focus && selectedApp && /^[1-9]\d{0,11}$/.test(selectedApp.id) && (
        <a className="inline-flex min-h-11 items-center underline underline-offset-4"
          href={marketsHref(selectedApp.id, { through: selectedApp.through, metric: needDownloads ? "downloads" : "impressions" })}>
          Compare full weeks in Keyword Lab →
        </a>
      )}
      {selectedApp?.paired && (
        <div className="mb-3 rounded-lg border border-[var(--chart-grid)] px-3">
          <label className="flex cursor-pointer items-center gap-2 py-3 font-medium">
            <input type="checkbox" checked={!!paired} onChange={e => {
              setShared(e.target.checked); setCountry(""); setLimit(batch);
            }} />
            Compare only {selectedApp.paired.dates.length} shared {selectedApp.paired.dates.length === 1 ? "weekday" : "weekdays"}
          </label>
          {paired && (
            <div className="pb-3 text-[var(--ink-2)]">
              <p>Every metric below uses these dates only. Missing dates are excluded from both weeks.</p>
              <div className="num mt-1 flex flex-wrap gap-x-4 text-xs">
                {paired.dates.map(day => <span key={day}>{addDays(day, -7)} → {day}</span>)}
              </div>
            </div>
          )}
        </div>
      )}
      <div className="mb-2">
        <button type="button" aria-pressed={rates} onClick={() => setRates(v => !v)}
          className="min-h-11 cursor-pointer text-left font-medium underline underline-offset-4">
          Rates per 1,000 Search impressions {rates ? "−" : "+"}
        </button>
        {rates && (
          <div className="mb-3 rounded-xl border border-[var(--chart-grid)] p-3">
            <p>Country rows now include rates. A dash means no impressions. Small samples can swing sharply.
              These counts can include repeat views and downloads directly from search results.</p>
            {selectedApp ? (
              <SearchChange name={selectedApp.name} rows={paired?.rows ?? selectedApp.rows}
                complete={!!paired || selectedApp.downloadsComplete} />
            ) : <p className="mt-1 font-medium">Choose one app to compare impression volume, country mix and rates.</p>}
          </div>
        )}
      </div>
      {sort === "volume" && <p className="mb-1 text-[var(--ink-2)]">Sorted by Search impressions {paired ? "on the later dates shown" : "in the latest week"}.</p>}
      {needPages && (
        <p className="mb-1 text-[var(--ink-2)]">
          First downloads from the {sort === "list" ? "results list" : "product page"}, largest drop first.
          {rows[0] && change(rows[0], sort) < 0 && (sort === "list"
            ? " Check rankings and impressions before testing the first screenshot."
            : " Check product page views before testing the gallery.")}
        </p>
      )}
      {pattern === "no-downloads" && (
        <p className="mb-1 text-[var(--ink-2)]">
          Shows countries with Search impressions and zero first downloads from Search {paired ? "on the later dates shown" : "in the latest week"}.
        </p>
      )}
      <p aria-live="polite" className="text-xs text-[var(--ink-2)]">
        {rows.length ? `Showing ${Math.min(limit, rows.length)} of ${rows.length}` : "No matching rows"}
        {matchingApps > 0 && ` across ${matchingApps} ${matchingApps === 1 ? "app" : "apps"}`}
        {paired && " · Shared weekdays only"}
        {paired && needPages && !paired.rows.some(r => r.pages) && " · Page types unavailable for these dates"}
        {!paired && needPages && (selectedApp && !selectedApp.rows.some(r => r.pages)
          ? " · Page types unavailable for this app"
          : " · Only apps with 14 days of download page types")}
        {!paired && !needPages && needDownloads && (selectedApp?.downloadsComplete === false
          ? " · This app has incomplete Search download data by country"
          : " · Only apps with complete download breakdowns by country")}
      </p>
      <ul className="divide-y divide-[var(--chart-grid)]">
        {rows.slice(0, limit).map(row => (
          <li key={row.id + "/" + row.country} className="grid gap-2 py-3 lg:grid-cols-[2fr_3fr] lg:items-center">
            <div className="min-w-0 break-words">
              <strong className="font-semibold">{row.name}</strong>
              <div>{region(row.country)}
                {names.has(row.country) && /^[1-9]\d{0,11}$/.test(row.id) &&
                  <a className="ml-3 font-medium underline" href={rankingsHref(row.id, row.country, {
                    through: row.through, metric: needDownloads ? "downloads" : "impressions",
                  }, paired?.dates)}
                    aria-label={`Rankings for ${row.name} in ${region(row.country)}`}>Rankings →</a>}
              </div>
            </div>
            <div className="min-w-0">
              <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <Metric title="Impressions" pair={row.impressions} />
                <Metric title="Product page views" pair={row.views} impressions={rates ? row.impressions : undefined} />
                <Metric title="First downloads" pair={row.downloads} impressions={rates ? row.impressions : undefined} />
              </dl>
              {row.pages && (
                <>
                  <p aria-hidden="true" className="mt-2 border-t border-dashed border-[var(--chart-grid)] pt-2 text-xs font-medium">
                    First downloads by page type
                  </p>
                  <dl aria-label="First downloads by page type" className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <Metric title="Results list" pair={row.pages.list} />
                    <Metric title="Product page" pair={row.pages.product} />
                    <Metric title="Other" pair={row.pages.other} />
                  </dl>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
      {limit < rows.length && <button className="cursor-pointer py-2 font-medium underline" type="button"
        onClick={() => setLimit(n => n + 20)}>Show {Math.min(20, rows.length - limit)} more</button>}
    </>
  );
}

function Metric({ title, pair, impressions }: { title: string; pair?: [number, number]; impressions?: [number, number] }) {
  const delta = pair && pair[1] - pair[0];
  return (
    <div className="flex flex-wrap justify-between gap-x-2 break-words sm:block">
      <dt className="text-[var(--ink-2)]">{title}</dt>
      <dd className="num font-medium">
        {pair ? display(pair) : "Incomplete"}
        {delta ? (
          <span className="ml-1 text-xs text-[var(--ink-2)]">
            ({delta.toLocaleString("en-US", { signDisplay: "always" })})
          </span>
        ) : null}
        {pair && impressions && <MarketRate events={pair} impressions={impressions} />}
      </dd>
    </div>
  );
}
