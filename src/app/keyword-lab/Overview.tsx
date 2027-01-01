import { useState } from "react";
import type { App, TrafficRow, Version, Workspace } from "@/lib/keyword-lab/contract";
import { fold, markets } from "@/lib/keyword-lab/engine";
import { marketMonday, type MarketPeriod } from "@/lib/keyword-lab/market-period";
import { localePlan } from "@/lib/keyword-lab/locales";
import { addDays } from "@/lib/dates";
import { exportCSV, language, Limit, market, num } from "./common";
import s from "./lab.module.css";
import SourceCoverage from "./SourceCoverage";
import StorefrontContext from "./StorefrontContext";

type MarketsProps = {
  busy: boolean;
  country: string;
  version?: Version;
  data: Workspace;
  traffic?: TrafficRow[];
  period?: MarketPeriod;
  load: () => void;
  changeCountry: (country: string) => void;
};

function delta(current: number | null, previous?: number | null) {
  if (current == null || previous == null) return "—";
  const n = current - previous;
  return (
    <span className={n < 0 ? s.down : n > 0 ? s.up : ""}>
      {n > 0 ? "+" : ""}
      {num(n)}
    </span>
  );
}

function difference(current?: number | null, previous?: number | null) {
  return current == null || previous == null ? null : current - previous;
}

function reportSources(row?: TrafficRow) {
  const label = (source?: TrafficRow["discoverySource"]) =>
    source === "weekly" ? "weekly report" : source === "daily" ? "7-day sum" : "unavailable";
  return `Discovery ${label(row?.discoverySource)} · Downloads ${label(row?.downloadSource)}`;
}

export function Markets({ traffic, busy, country, version, data, changeCountry, load, period }: MarketsProps) {
  const listings = version?.listings;
  const coverage = version && localePlan(version, data);
  const [query, filter] = useState("");
  const [selected, select] = useState("");
  const [missing, onlyMissing] = useState(false);
  const [byPage, showPages] = useState(false);
  const [shown, show] = useState(25);
  const dates = Array.from(new Set(traffic?.map((r) => r.day)))
    .sort()
    .reverse();
  const target = period && marketMonday(period.through);
  const [sort, setSort] = useState<string>(period?.metric ?? "current");
  const defaultWeek = target && traffic ? (dates.includes(target) ? target : "") : dates[0];
  const day = dates.includes(selected) ? selected : defaultWeek;
  const previous = day ? addDays(day, -7) : "";
  const configured = new Set(listings?.map((r) => r.locale));
  const rows = markets
    .map((m) => ({
      ...m,
      current: traffic?.find((r) => r.country === m.code && r.day === day),
      previous: traffic?.find((r) => r.country === m.code && r.day === previous),
      gaps: listings ? m.locales.filter((l) => !configured.has(l)) : null,
    }))
    .filter(
      (m) =>
        fold(m.name + " " + m.code + " " + m.locales.map(language).join(" ")).includes(fold(query)) &&
        (!missing || !m.gaps || m.gaps.length),
    )
    .sort((a, b) => {
      if (sort === "impressions" || sort === "downloads" || sort === "listDownloads" ||
          sort === "productDownloads" || sort === "otherDownloads") {
        const first = difference(a.current?.[sort], a.previous?.[sort]);
        const second = difference(b.current?.[sort], b.previous?.[sort]);
        if (first !== second) return (first ?? Infinity) - (second ?? Infinity);
      }
      return (b.current?.downloads ?? -1) - (a.current?.downloads ?? -1) ||
        (b.current?.impressions ?? -1) - (a.current?.impressions ?? -1);
    });
  return (
    <section className={`glass ${s.panel} ${s.stack}`}>
      <div className={s.spread}>
        <div>
          <h2>Storefront coverage</h2>
          <p className={s.muted}>
            Apple Search totals across platforms for this app. Each week runs Monday to Sunday on Apple’s UTC calendar.
          </p>
        </div>
        <button className={s.primary} disabled={busy} onClick={load}>
          {busy ? "Working…" : traffic ? "Refresh weeks" : "Load four weeks"}
        </button>
      </div>
      {period && target && (
        <div className={s.muted}>
          <p>Insights period · {addDays(period.through, -6)} – {period.through}.</p>
          {period.through !== addDays(target, 6) && (
            <p>The latest full storefront week ending by that date runs {target} – {addDays(target, 6)}. Its dates differ from Insights.</p>
          )}
          {traffic && dates.length > 0 && !dates.includes(target) && (
            <p className={s.alert}>The report for {target} – {addDays(target, 6)} is unavailable.
              {!day && " Choose another week to see traffic."}</p>
          )}
        </div>
      )}
      {traffic && !dates.length && <p className={s.alert}>No weekly Search reports available for this period.</p>}
      {coverage && version && (
        <div className={s.row}>
          <div className="flex-1" style={{ minWidth: "min(245px, 100%)" }}>
            <strong>
              {coverage.filter((r) => r.configured).length} of {coverage.length} locales configured
            </strong>
            <p className={s.muted}>
              {coverage.filter((r) => !r.configured && r.sampledCountries.length > 0).length} missing locales serve
              markets with saved searches. A country sample cannot establish the searcher’s language.
            </p>
          </div>
          <button
            className={s.btn}
            onClick={() =>
              exportCSV("locales-" + data.id + "-" + version.platform + "-" + version.version, [
                [
                  "App ID",
                  "Platform",
                  "Version",
                  "State",
                  "Locale",
                  "Language",
                  "Storefront",
                  "Role",
                  "Configured",
                  "Keyword bytes",
                  "Field warnings",
                  "Saved country sample",
                ],
                ...coverage.flatMap((r) =>
                  r.countries.map((code) => [
                    data.id,
                    version.platform,
                    version.version,
                    version.state,
                    r.locale,
                    language(r.locale),
                    code,
                    r.primary.includes(code) ? "Default" : "Additional",
                    r.configured ? "Yes" : "No",
                    r.keywordBytes,
                    r.warnings.join(" "),
                    r.sampledCountries.includes(code) ? "Yes" : "No",
                  ]),
                ),
              ])
            }
          >
            Export all locale pairs
          </button>
        </div>
      )}
      <div className={s.row}>
        <input
          type="search"
          className="flex-1"
          style={{ minWidth: 150 }}
          aria-label="Filter markets"
          placeholder="Country or language"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        {dates.length > 0 && (
          <div>
            <select aria-label="Week" value={day} onChange={(e) => select(e.target.value)}>
              {!day && <option value="" disabled>Choose a week</option>}
              {dates.map((d) => (
                <option key={d} value={d}>
                  {d} – {addDays(d, 6)}
                </option>
              ))}
            </select>
          </div>
        )}
        {day && (
          <select aria-label="Market order" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="current">Most downloads</option>
            {!byPage && <option value="impressions">Impression change · lowest first</option>}
            <option value="downloads">Download change · lowest first</option>
            {byPage && <>
              <option value="listDownloads">List change · lowest first</option>
              <option value="productDownloads">Product page change · lowest first</option>
              <option value="otherDownloads">Other pages change · lowest first</option>
            </>}
          </select>
        )}
        {day && (
          <button className={s.chip} aria-pressed={byPage} onClick={() => {
            showPages(!byPage);
            setSort(byPage ? period?.metric ?? "current" : "current");
          }}>
            Downloads by page
          </button>
        )}
        <button
          className={s.chip}
          disabled={!listings}
          aria-pressed={!!listings && missing}
          onClick={() => onlyMissing(!missing)}
        >
          Missing languages
        </button>
        <button
          className={s.btn}
          disabled={!rows.length}
          onClick={() =>
            exportCSV("markets-" + (day || "coverage"), [
              [
                "Storefront",
                "Code",
                "Missing locales",
                "Week starting",
                "Search impressions",
                "Product views",
                "First downloads",
                "No page",
                "Previous week first downloads",
                "Previous week starting",
                "Previous week Search impressions",
                "Search impression change",
                "First download change",
                "Insights week ending",
                "Discovery source",
                "Download source",
                "Previous week Discovery source",
                "Previous week download source",
                "Product page first downloads",
                "Other page first downloads",
                "Previous week list first downloads",
                "Previous week product page first downloads",
                "Previous week other page first downloads",
                "List first download change",
                "Product page first download change",
                "Other page first download change",
              ],
              ...rows.map((m) => [
                m.name,
                m.code,
                m.gaps?.join(", ") ?? "Unknown",
                day ?? null,
                m.current?.impressions ?? null,
                m.current?.productViews ?? null,
                m.current?.downloads ?? null,
                m.current?.listDownloads ?? null,
                m.previous?.downloads ?? null,
                previous || null,
                m.previous?.impressions ?? null,
                difference(m.current?.impressions, m.previous?.impressions),
                difference(m.current?.downloads, m.previous?.downloads),
                period?.through ?? null,
                m.current?.discoverySource ?? null,
                m.current?.downloadSource ?? null,
                m.previous?.discoverySource ?? null,
                m.previous?.downloadSource ?? null,
                m.current?.productDownloads ?? null,
                m.current?.otherDownloads ?? null,
                m.previous?.listDownloads ?? null,
                m.previous?.productDownloads ?? null,
                m.previous?.otherDownloads ?? null,
                difference(m.current?.listDownloads, m.previous?.listDownloads),
                difference(m.current?.productDownloads, m.previous?.productDownloads),
                difference(m.current?.otherDownloads, m.previous?.otherDownloads),
              ]),
            ])
          }
        >
          Export CSV
        </button>
      </div>
      {day && (
        <p className={s.muted} role="status">
          Showing {day} – {addDays(day, 6)} against {previous} – {addDays(previous, 6)}.
          {!dates.includes(previous) && " No report for the preceding week. Changes are unavailable."}
          <br />
          Selected week · {reportSources(traffic?.find((r) => r.day === day))}
          {dates.includes(previous) && (
            <><br />Previous week · {reportSources(traffic?.find((r) => r.day === previous))}</>
          )}
        </p>
      )}
      <p className={s.muted}>
        {byPage && day
          ? "Search first downloads, previous week → selected week. Apple labels list downloads “No page.” Other pages include store sheets. A missing page type leaves the split unknown."
          : "Discovery covers Search impressions and product page views. No page counts first downloads from a list."}
        {" "}A dash means unavailable. Apple does not identify individual organic keywords in these totals.
      </p>
      {!rows.length ? (
        <p>No matching markets.</p>
      ) : (
        <Limit total={rows.length} shown={shown} more={() => show(shown + 25)}>
          <div className={s.wrap}>
            <table>
              <thead>
                <tr>
                  <th>Market</th>
                  {byPage && day ? <>
                    <th>First downloads</th>
                    <th>List</th>
                    <th>Product page</th>
                    <th>Other pages</th>
                  </> : <>
                    <th>Prior impressions</th>
                    <th>Impressions</th>
                    <th>Impression change</th>
                    <th>Product views</th>
                    <th>First downloads</th>
                    <th>Download change</th>
                    <th>No page</th>
                    <th>Missing languages</th>
                  </>}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map((m) => (
                  <tr key={m.code} className={country === m.code ? s.selected : ""}>
                    <td className={s.term}>
                      <button
                        className={s.link}
                        disabled={busy || country === m.code}
                        onClick={() => changeCountry(m.code)}
                      >
                        {m.name}
                      </button>
                    </td>
                    {byPage && day ? (
                      (["downloads", "listDownloads", "productDownloads", "otherDownloads"] as const).map(field => (
                        <td key={field}>{num(m.previous?.[field])} → {num(m.current?.[field])}</td>
                      ))
                    ) : <>
                      <td>{num(m.previous?.impressions)}</td>
                      <td>{num(m.current?.impressions)}</td>
                      <td>{delta(m.current?.impressions ?? null, m.previous?.impressions)}</td>
                      <td>{num(m.current?.productViews)}</td>
                      <td>{num(m.current?.downloads)}</td>
                      <td>{delta(m.current?.downloads ?? null, m.previous?.downloads)}</td>
                      <td>{num(m.current?.listDownloads)}</td>
                      <td style={{ whiteSpace: "normal", minWidth: 160 }}>
                        {m.gaps ? m.gaps.map(language).join(", ") || "Covered" : "Unknown"}
                      </td>
                    </>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Limit>
      )}
      <p className={s.muted}>
        Selected market · {market(country).name}. Coverage reflects the languages configured for the selected version.
      </p>
    </section>
  );
}

export function Portfolio({ apps, busy, selectApp }: { apps: App[]; busy: boolean; selectApp: (id: string) => void }) {
  const [query, filter] = useState("");
  const [sort, setSort] = useState("decline");
  const [complete, setComplete] = useState(false);
  const rows = apps
    .filter((a) => fold(a.name + " " + a.id).includes(fold(query)))
    .map((app) => {
      const { id, name, tracked, completeWeeks } = app;
      const source = complete ? completeWeeks : app;
      const search = source?.search ?? null;
      const previous = source?.previous ?? null;
      const impressions = source?.impressions ?? null;
      const previousImpressions = completeWeeks?.previousImpressions ?? null;
      return {
        id, name, hidden: app.hidden, tracked, search, previous, impressions, previousImpressions,
        through: source?.through ?? "",
        loss: search !== null && previous !== null ? previous - search : null,
        impressionLoss: complete && impressions !== null && previousImpressions !== null
          ? previousImpressions - impressions
          : null,
      };
    })
    .sort((a, b) =>
      sort === "name"
        ? a.name.localeCompare(b.name)
        : sort === "search"
          ? (b.search ?? -1) - (a.search ?? -1)
          : sort === "impressions"
            ? (b.impressionLoss ?? -Infinity) - (a.impressionLoss ?? -Infinity)
          : sort === "tracked"
            ? b.tracked - a.tracked
            : (b.loss ?? -Infinity) - (a.loss ?? -Infinity),
    );
  return (
    <section className={`glass ${s.panel} ${s.stack}`}>
      <div className={s.spread}>
        <h2>Portfolio search performance</h2>
        <button
          className={s.btn}
          disabled={!rows.length}
          onClick={() =>
            exportCSV(complete ? "portfolio-search-complete" : "portfolio-search", [
              ["App ID", "App", "Through", "Search impressions", ...(complete ? ["Prior Search impressions"] : []),
                "Search first downloads", complete ? "Prior Search first downloads" : "Previous week", "Tracked"],
              ...rows.map((a) => [a.id, a.name, a.through, a.impressions,
                ...(complete ? [a.previousImpressions] : []), a.search, a.previous, a.tracked]),
            ])
          }
        >
          Export CSV
        </button>
      </div>
      <StorefrontContext apps={apps} />
      <SourceCoverage apps={apps} />
      <p className={s.muted}>
        {complete
          ? "Each app compares two consecutive weeks with complete Search impressions and first downloads. The end date can move back up to seven days while reports arrive."
          : "Each comparison ends on the latest reported download date and covers seven calendar days against the prior seven. Apple may report impressions later."}
        {" "}Dates can differ by app. A dash means incomplete data. A day with zero total first downloads needs a dated Downloads report.
      </p>
      <div className={s.row}>
        <input
          className="flex-1"
          type="search"
          aria-label="Filter portfolio apps"
          placeholder="App name or Apple ID"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        <select
          aria-label="Reporting window"
          value={complete ? "complete" : "latest"}
          onChange={(e) => {
            setComplete(e.target.value === "complete");
            if (sort === "impressions") setSort("decline");
          }}
        >
          <option value="latest">Latest downloads</option>
          <option value="complete">Complete weeks</option>
        </select>
        <div>
          <select aria-label="Sort apps" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="decline">Largest download drop</option>
            {complete && <option value="impressions">Largest impression drop</option>}
            <option value="search">Most downloads</option>
            <option value="tracked">Most tracked</option>
            <option value="name">Name</option>
          </select>
        </div>
      </div>
      {!rows.length ? (
        <p>No matching apps.</p>
      ) : (
        <div className={s.wrap}>
          <table>
            <thead>
              <tr>
                <th>App</th>
                <th>Through</th>
                <th>Impressions</th>
                {complete && <th>Prior impressions</th>}
                {complete && <th>Impression change</th>}
                <th>First downloads</th>
                <th>Prior downloads</th>
                <th>Download change</th>
                <th>Tracked</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td className={s.term}>
                    <button className={s.link} disabled={busy} onClick={() => selectApp(a.id)}>
                      {a.name}
                    </button>
                    {!a.hidden && <div className={s.reportLinks}>
                      <a href={"/keyword-lab?appId=" + a.id + "&view=outcomes"} target="_blank" rel="noopener noreferrer"
                        aria-label={"Outcomes for " + a.name + " in a new tab"}>Outcomes</a>
                      <a href={"/keyword-lab?appId=" + a.id + "&view=google"} target="_blank" rel="noopener noreferrer"
                        aria-label={"Google & AI for " + a.name + " in a new tab"}>Google & AI</a>
                    </div>}
                  </td>
                  <td>{a.through || "—"}</td>
                  <td>{num(a.impressions)}</td>
                  {complete && <td>{num(a.previousImpressions)}</td>}
                  {complete && <td>{delta(a.impressions, a.previousImpressions)}</td>}
                  <td>{num(a.search)}</td>
                  <td>{num(a.previous)}</td>
                  <td>{delta(a.search, a.previous)}</td>
                  <td>{a.tracked}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
