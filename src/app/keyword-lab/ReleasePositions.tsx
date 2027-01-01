import { useEffect, useState } from "react";
import { berlinDay, berlinTime } from "@/lib/dates";
import { key } from "@/lib/keyword-lab/engine";
import { fullLists, matchingPositions, recheckSummary, topTenOutcome, topTenSummary } from "@/lib/keyword-lab/position-summary";
import type { PositionReport } from "@/lib/keyword-lab/release-positions";
import { exportCSV, Limit, market, message, num, request } from "./common";
import MarketEvidence from "./MarketEvidence";
import { TopTenContext, OtherApps } from "./TopTenContext";
import s from "./lab.module.css";

type Anchor = { appId: string; version: string; baseline: string; release: string };
type Row = PositionReport["rows"][number];

const labels = {
  left: "Left results", down: "Down", entered: "Entered results", up: "Up", same: "Unchanged",
  shorter: "Inconclusive depth", empty: "Empty results", outside: "Outside both samples",
  missingBefore: "Missing before", missingAfter: "Missing after",
} satisfies Record<Row["status"], string>;

const rechecks = {
  unconfirmed: "Needs another top ten check",
  stayedOut: "Out of top ten twice", backIn: "Back in top ten",
  stayedIn: "Top ten gain held", backOut: "Top ten gain reversed",
  freshExit: "New top ten exit", freshEntry: "New top ten entry",
  held: "Top ten on all three dates", alwaysOutside: "Outside top ten on all three dates",
} satisfies Record<NonNullable<Row["recheck"]>, string>;

function exportPositions(appId: string, report: PositionReport, rows: Row[]) {
  const { baseline, version, days, release, from, through, open, overlap, asOf } = report;
  const bounds = report.boundaries;
  const fields = ["rank", "depth", "days", "checked UTC", "source"];
  const values = (p: Row["before"]) =>
    p ? [p.rank, p.returned, p.observedDays, p.checkedAt, p.source] : fields.map(() => null);
  exportCSV("positions-" + appId + "-" + version + "-" + days + (bounds ? "-between-releases" : ""), [
    [
      "App ID", "Baseline", "Version", "Release UTC", "Window days", "From UTC", "Through UTC", "Window open",
      "Release overlap", "As of UTC", "Storefront", "Query", "Outcome", "Places gained",
      ...fields.map((f) => "Before " + f), ...fields.map((f) => "After " + f),
      "Top ten outcome", "At least ten products on both dates",
      "Scope", "Baseline release UTC", "Next release UTC",
      "Prior post-release rank", "Prior post-release depth", "Prior post-release checked UTC",
      "Prior post-release source", "Top ten recheck",
      "Other apps before", "Other apps still in top ten", "Three complete lists", "New top ten IDs", "New IDs on both later checks",
    ],
    ...rows.map((r) => [
      appId, baseline, version, release, days, from, through, open ? "yes" : "no", overlap ? "yes" : "no", asOf,
      r.country, r.term, labels[r.status], r.change, ...values(r.before), ...values(r.after),
      topTenOutcome(r), r.before && r.after ? (fullLists(r) ? "yes" : "no") : null,
      bounds ? "Between releases" : "Calendar", bounds?.baseline ?? null, bounds?.next ?? null,
      r.previousAfter?.rank ?? null, r.previousAfter?.returned ?? null, r.previousAfter?.checkedAt ?? null,
      r.previousAfter?.source ?? null, r.recheck ? rechecks[r.recheck] : null,
      r.competition?.original ?? null, r.competition?.retained ?? null,
      r.competition ? (r.competition.rechecked ? "yes" : "no") : null,
      r.competition?.entrants.map(a => a.id).join(" ") ?? null,
      r.competition?.rechecked ? r.competition.entrants.filter(a => a.priorRank !== null).map(a => a.id).join(" ") : null,
    ]),
  ]);
}

function rankText(item: NonNullable<Row["before"]>) {
  if (item.rank !== null) return num(item.rank) + " of " + num(item.returned);
  return item.returned ? "Outside first " + num(item.returned) : "No results";
}

function Reading({ label, item }: { label: string; item: Row["before"] }) {
  const utc = item?.checkedAt.slice(0, 10);
  return (
    <div>
      <dt className={s.muted}>{label}</dt>
      {!item ? <dd>No check</dd> : (
        <>
          <dd><strong>{rankText(item)}</strong></dd>
          <dd><small><time dateTime={item.checkedAt}>{berlinTime(item.checkedAt)}</time></small></dd>
          {berlinDay(new Date(item.checkedAt)) !== utc && <dd><small>{utc} UTC</small></dd>}
          <dd><small>
            {item.observedDays === 1 ? "1 day checked" : num(item.observedDays) + " days checked"}
            {item.source === "catalog-position" && " · Imported position only"}
          </small></dd>
        </>
      )}
    </div>
  );
}

function Movement({ row }: { row: Row }) {
  const { status, change, previousAfter: prior, recheck } = row;
  const tone = status === "up" || status === "entered" ? s.up : status === "down" || status === "left" ? s.down : s.muted;
  return (
    <dl className={s.window}>
      <div>
        <dt><strong><bdi dir="auto">{row.term}</bdi></strong> · {row.country}</dt>
        <dd className={tone}>{labels[status]}{change ? " " + num(Math.abs(change)) : ""}</dd>
        {recheck && <dd><strong>{rechecks[recheck]}</strong></dd>}
        {prior && <dd><small>
          Prior check · {rankText(prior)} · <time dateTime={prior.checkedAt}>{berlinTime(prior.checkedAt)}</time>
          {berlinDay(new Date(prior.checkedAt)) !== prior.checkedAt.slice(0, 10) && " · " + prior.checkedAt.slice(0, 10) + " UTC"}
          {prior.source === "catalog-position" && " · Imported position only"}
        </small></dd>}
      </div>
      <Reading label="Before" item={row.before} />
      <Reading label="After" item={row.after} />
      <OtherApps row={row} />
    </dl>
  );
}

function Rechecks({ rows }: { rows: Row[] }) {
  const r = recheckSummary(rows);
  const exits = r.stayedOut + r.backIn;
  const entries = r.stayedIn + r.backOut;
  const recent = r.freshExit + r.freshEntry;
  if (!exits && !entries && !recent && !r.unconfirmed) return null;
  return (
    <div className={s.note}>
      <strong>Did the top ten change hold?</strong>
      <p className={s.muted}>Uses the last date checked before release and the last two dates checked afterward. A repeat requires at least ten results on all three dates.</p>
      {exits > 0 && <p>{num(r.stayedOut)} of {num(exits)} {exits === 1 ? "exit" : "exits"} held · {num(r.backIn)} returned</p>}
      {entries > 0 && <p>{num(r.stayedIn)} of {num(entries)} {entries === 1 ? "entry" : "entries"} held · {num(r.backOut)} dropped back out</p>}
      {recent > 0 && <p>Changed on the latest check · {num(r.freshExit)} left · {num(r.freshEntry)} entered</p>}
      {r.unconfirmed > 0 && <p>Missing a comparable second check for {num(r.unconfirmed)} {r.unconfirmed === 1 ? "change" : "changes"}.</p>}
    </div>
  );
}

function Visibility({ rows }: { rows: Row[] }) {
  const { observed, fullLists: full, largestRepeatedLoss: loss } = topTenSummary(rows);
  if (!rows.length) return null;
  return (
    <div className={s.note}>
      <strong>Top ten visibility</strong>
      <p className={s.muted}>Uses the selected storefront and query before filtering by position change.</p>
      {!observed ? <p>No comparable results on both dates.</p> : (
        <>
          <p>
            {num(observed.before)} → {num(observed.after)} across {num(observed.pairs)} comparable {observed.pairs === 1 ? "pair" : "pairs"}, including short lists.
          </p>
          {full ? (
            <p>
              {num(full.before)} → {num(full.after)} across {num(full.pairs)} {full.pairs === 1 ? "pair" : "pairs"} with at least 10 products on both dates.
              {" "}{num(full.entries)} entered · {num(full.exits)} left
            </p>
          ) : <p>No comparable pair has ten products on both dates.</p>}
          {loss && <p>
            Largest drop for a repeated phrase across full lists · <bdi dir="auto">{loss.term}</bdi>
            {" "}· {num(loss.before)} → {num(loss.after)} in {num(loss.pairs)} storefronts
          </p>}
        </>
      )}
    </div>
  );
}

function Matches({ appId, report, loading, failed, load }: {
  appId: string; report: PositionReport; loading: boolean; failed: boolean; load: () => void;
}) {
  const [query, search] = useState("");
  const [exact, setExact] = useState(false);
  const [country, select] = useState("");
  const [status, filter] = useState("");
  const [shown, show] = useState(10);
  const stores = [...new Set(report.rows.map((r) => r.country))].sort();
  const rows = matchingPositions(report.rows, country, { term: query, exact });
  function matches(r: Row, value: string) {
    if (value === "tenEntry") return fullLists(r) && topTenOutcome(r) === "Entry";
    if (value === "tenExit") return fullLists(r) && topTenOutcome(r) === "Exit";
    return r.status === value || r.recheck === value;
  }
  const matching = status ? rows.filter((r) => matches(r, status)) : rows;
  const count = (value: string) => rows.filter((r) => matches(r, value)).length;
  const compared = count("up") + count("down") + count("same") + count("entered") + count("left");
  return (
    <>
      <div className={s.row}>
        <label>
          Storefront for positions
          <select value={country} onChange={(e) => { select(e.target.value); show(10); }}>
            <option value="">All storefronts</option>
            {stores.map((c) => <option key={c} value={c}>{c} · {market(c).name}</option>)}
          </select>
        </label>
        <label>
          Filter queries
          <input type="search" dir="auto" value={query} onChange={(e) => { search(e.target.value); show(10); }} />
        </label>
        <label>
          Query match
          <select value={exact ? "exact" : "contains"} onChange={(e) => { setExact(e.target.value === "exact"); show(10); }}>
            <option value="contains">Contains</option>
            <option value="exact">Exact phrase</option>
          </select>
        </label>
        <label>
          Position change
          <select value={status} onChange={(e) => { filter(e.target.value); show(10); }}>
            <option value="">All ({num(rows.length)})</option>
            <option value="tenExit">Left top ten · full lists ({num(count("tenExit"))})</option>
            <option value="tenEntry">Entered top ten · full lists ({num(count("tenEntry"))})</option>
            <optgroup label="Top ten rechecks">
              {Object.entries(rechecks).map(([id, name]) =>
                <option key={id} value={id}>{name} ({num(count(id))})</option>)}
            </optgroup>
            {Object.entries(labels).map(([id, name]) =>
              <option key={id} value={id}>{name} ({num(count(id))})</option>)}
          </select>
        </label>
      </div>
      {rows.length > 0 && (
        <div className={s.note}>
          <strong>
            {num(compared)} of {num(rows.length)} {rows.length === 1 ? "search" : "searches"} with a measurable position
          </strong>
          <p>{num(count("up"))} rose · {num(count("down"))} fell · {num(count("same"))} held · {num(count("entered"))} entered · {num(count("left"))} left</p>
        </div>
      )}
      <Visibility rows={rows} />
      <Rechecks rows={rows} />
      <TopTenContext rows={matching} />
      {report.recentSearch === undefined && matching.length > 0 ? (
        <div className={s.row}>
          {failed && <p role="alert" className={s.alert}>Could not connect to load country data.</p>}
          <button className={s.btn} disabled={loading} onClick={load}>
            {loading ? "Loading recent Search…" : failed ? "Retry country data" : "Compare recent Search by country"}
          </button>
        </div>
      ) : <MarketEvidence
        appId={appId} report={report} matching={matching}
        choose={(value) => { select(value); show(10); }}
      />}
      <div className={s.spread}>
        <p role="status">{matching.length
          ? num(Math.min(shown, matching.length)) + " of " + num(matching.length) + " shown"
          : "No matching searches."}</p>
        <button className={s.btn} disabled={!matching.length} onClick={() => exportPositions(appId, report, matching)}>
          Export {num(matching.length)} {matching.length === 1 ? "search" : "searches"}
        </button>
      </div>
      <Limit total={matching.length} shown={shown} more={() => show((n) => n + 20)}>
        {matching.slice(0, shown).map((r) => <Movement row={r} key={key(r)} />)}
      </Limit>
    </>
  );
}

function Comparison({ appId, version, baseline, release, days, limited }: Anchor & { days: 7 | 28; limited: boolean }) {
  const [report, setReport] = useState<PositionReport>();
  const [recent, include] = useState(false);
  const [error, setError] = useState("");
  const [retry, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    request("releasePositions", {
      appId, version, days, betweenReleases: limited, ...(recent ? { includeRecentSearch: true } : {}),
    }, signal)
      .then((result) => {
        if (signal.aborted) return;
        if (result.days !== days || result.version !== version || result.baseline !== baseline ||
            result.release !== release || !!result.boundaries !== limited)
          throw Error("Release changed. Refresh outcomes to see the current release.");
        setReport(recent && result.recentSearch === undefined ? { ...result, recentSearch: null } : result);
      })
      .catch((e) => {
        if (signal.aborted) return;
        // A transport failure can leave the original comparison usable. An
        // invalidated release or a rejected API call cannot be exported again.
        if (!recent || !(e instanceof TypeError)) setReport(undefined);
        setError(message(e));
      });
    return () => controller.abort();
  }, [appId, version, baseline, release, days, limited, retry, recent]);
  if (error && !report) return (
    <div className={s.row}>
      <p className={s.alert} role="alert">{error}</p>
      <button className={s.btn} onClick={() => { setError(""); refresh((n) => n + 1); }}>Retry comparison</button>
    </div>
  );
  if (!report) return <p role="status">Loading saved searches…</p>;
  return (
    <>
      <div className={s.stack}>
        <p className={s.muted}>
          {report.from} through {report.through} UTC · Excludes {release}. Times shown in Berlin.
          {report.open && " Window still open."}
          {!limited && report.overlap && " This calendar window includes another release."}
        </p>
        {report.boundaries && (
          <p className={s.muted}>
            {report.boundaries.sameDay ? "Two releases share the same UTC date. The versions can’t be separated."
              : !report.boundaries.baseline ? "The previous live version is uncertain. Earlier checks are excluded."
              : report.from === release || report.through === release
                ? "There are no days between releases on one side of this comparison."
                : `Only dates on ${baseline} and ${version} are included. Release days are excluded.`}
          </p>
        )}
        {report.conflicts > 0 && <p className={s.alert}>
          Conflicting observations excluded for {num(report.conflicts)} {report.conflicts === 1
            ? "query on one date" : "query and date combinations"} across all storefronts.
        </p>}
      </div>
      {report.rows.length ? (
        <>
          <details className={s.muted}>
            <summary>How to read these positions</summary>
            Each row compares the latest iPhone catalog check on either side of release for the same query and store.
            To confirm an entry or exit, the other list must reach the observed position.
            Top ten visibility includes comparable searches where both lists omitted the app. It excludes missing,
            empty and inconclusive results. Full lists contain at least ten products on each date.
            Rechecks use distinct UTC dates. A move can reverse between samples. If only one of the last two
            checks is usable, a change on it still needs another check. The recheck summary follows the
            storefront and phrase filters, including when you filter rows by a specific change.
            The same phrase can move in several storefronts together.
            When Berlin and UTC dates differ, both appear. These checks cannot identify which keywords drove downloads.
          </details>
          <Matches
            appId={appId} report={report} loading={recent && !error} failed={!!error}
            load={() => {
              if (error) { setError(""); refresh(n => n + 1); }
              else include(true);
            }}
          />
        </>
      ) : <p className={s.note}>No dated searches for this release window.</p>}
    </>
  );
}

export default function ReleasePositions(anchor: Anchor) {
  const [open, toggle] = useState(false);
  const [days, choose] = useState<7 | 28>(7);
  const [limited, limit] = useState(true);
  return (
    <section className={s.stack} aria-label={"Keyword positions for " + anchor.version}>
      <div className={s.spread}>
        <button className={s.btn} aria-expanded={open} onClick={() => toggle(!open)}>
          {open ? "Hide keyword positions" : "Compare keyword positions"}
        </button>
        {open && <div className={s.row} role="group" aria-label="Days on each side of the release">
          {([7, 28] as const).map((n) => (
            <button key={n} className={s.chip} aria-pressed={days === n} onClick={() => choose(n)}>{n} days</button>
          ))}
        </div>}
      </div>
      {open && <>
        <div className={s.row} role="group" aria-label="Release boundaries">
          <button className={s.chip} aria-pressed={limited} onClick={() => limit(true)}>Between releases</button>
          <button className={s.chip} aria-pressed={!limited} onClick={() => limit(false)}>Full calendar window</button>
        </div>
        <Comparison key={days + "-" + limited} {...anchor} days={days} limited={limited} />
      </>}
    </section>
  );
}
