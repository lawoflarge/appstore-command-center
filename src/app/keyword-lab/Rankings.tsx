import { useMemo, useState } from "react";
import type { Workspace } from "@/lib/keyword-lab/contract";
import type { KeywordRank } from "@/lib/store/paths";
import { key, fold, latest, score, wordOrigins, type Listing } from "@/lib/keyword-lab/engine";
import { berlinTime, addDays, dayRange } from "@/lib/dates";
import { Gauge, Modal, Limit, exportCSV, language, market, num, type Platform } from "./common";
import s from "./lab.module.css";

type Query = Pick<KeywordRank, "term" | "country">;
type Observation = Workspace["history"][number];
type Scope = {
  data: Workspace;
  country: string;
  listing?: Listing;
  listings: Listing[];
  compare: boolean;
};
type Props = Scope & {
  busy: boolean;
  platform: Platform;
  selectApp: (id: string, store?: string) => void;
  setCompare: (on: boolean) => void;
  run: (items: Query[]) => void;
  toggleWatch: (q: Query) => void;
};

function localCopy(code: string, { country, data, listing, listings }: Omit<Scope, "compare">) {
  if (code === country || data.external) return listing;
  return market(code).locales.map((l) => listings.find((x) => x.locale === l)).find(Boolean);
}

function summarize({ data, country, listing, listings, compare }: Scope) {
  const group = new Map<string, Query>();
  const series = new Map<string, Map<string, Observation>>();
  const samples = new Map(latest(data.samples).map((row) => [key(row), row]));
  const watches = new Set(data.watches.map(key));
  const seeds = new Map(data.seeds.map((row) => [key(row), row]));
  const entries: (Query | Observation)[] = [...data.watches, ...data.seeds, ...data.history, ...data.samples];
  for (const entry of entries) {
    const code = entry.country.toUpperCase();
    if ((!compare && code !== country) || !market(code)) continue;
    const id = key(entry);
    group.set(id, { country: code, term: entry.term });
    if ("day" in entry) {
      if (!series.has(id)) series.set(id, new Map());
      const day = series.get(id)!;
      const prev = day.get(entry.day);
      // Full samples follow their history projections and win ties at the same instant.
      if (!prev?.checkedAt || (entry.checkedAt && entry.checkedAt >= prev.checkedAt)) day.set(entry.day, entry);
    }
  }
  return [...group].map(([id, q]) => {
    const sample = samples.get(id);
    const history = Array.from(series.get(id)?.values() ?? []).sort((a, b) => b.day.localeCompare(a.day));
    const [current, prior] = history;
    const change = current?.rank != null && prior?.rank != null ? prior.rank - current.rank : null;
    const exitedFrom =
      current?.rank === null && prior?.rank != null && prior.rank > 0 &&
      current.returned != null && current.returned >= prior.rank
        ? prior.rank
        : null;
    const store = market(q.country);
    const local = localCopy(q.country, { data, country, listing, listings });
    const popularity = seeds.get(id)?.popularity;
    const metrics = sample
      ? score(sample, local ?? { name: "", subtitle: "", keywords: "" }, local?.locale ?? store.locales[0], popularity)
      : undefined;
    return {
      ...q,
      id,
      history,
      sample,
      change,
      exitedFrom,
      watched: watches.has(id),
      popularity,
      locale: local?.locale,
      difficulty: metrics?.difficulty,
      titleRarity: metrics?.titleRarity,
      priority: local ? metrics?.priority : null,
      chance: local ? metrics?.chance : null,
      relevance: local ? metrics?.relevance : null,
      confidence: metrics?.confidence,
      rank: current?.rank,
      empty: current?.returned === 0,
      day: current?.day,
      returned: current?.returned,
      exact: metrics?.exact,
      median: metrics?.median,
    };
  });
}
type Row = ReturnType<typeof summarize>[number];
const columns = {
  term: "Keyword",
  country: "Store",
  rank: "Position",
  priority: "Effectiveness",
  difficulty: "Difficulty",
  titleRarity: "Title rarity %",
  change: "Change",
  chance: "Chance",
  relevance: "Relevance",
  popularity: "Popularity",
  returned: "Results",
  day: "Position date",
};
type Sort = keyof typeof columns;
function position(rank: number | null | undefined, empty = false) {
  if (rank === undefined) return "—";
  if (rank === null) return empty ? "No results" : "Outside sample";
  return "#" + rank;
}

const labels = { name: "Title", subtitle: "Subtitle", keywords: "Keywords" };
const fieldNames = (keys: (keyof typeof labels)[]) => keys.map((field) => labels[field]).join(", ");

function WordCoverage({ term, listing, titleOnly }: { term: string; listing: Listing; titleOnly: boolean }) {
  const { matched, total, sequence, words } = wordOrigins(term, listing, listing.locale, titleOnly);
  if (!total) return <p className={s.muted}>No searchable words to compare.</p>;
  return (
    <section aria-label="Word coverage" className={s.wordCoverage}>
      <h3>Word coverage · {matched} of {total} {total === 1 ? "word" : "words"}</h3>
      <ul className={s.list}>
        {words.map(({ word, fields, variants }, i) => (
          <li key={i}>
            <strong><bdi>{word}</bdi></strong> · {fieldNames(fields) || "No match"}
            {variants.map(({ field, text }, j) => (
              <span key={j}> · {labels[field]} uses <bdi>{text}</bdi> (scored separately)</span>
            ))}
          </li>
        ))}
      </ul>
      <p className={s.muted}>
        {titleOnly && "Only the public title is available. "}
        {total > 1 && (sequence.length
          ? "Word sequence found in " + fieldNames(sequence) + ". "
          : "No single checked field or keyword contains this sequence. ")}
        This compares spelling. Apple’s search matching may differ.
      </p>
    </section>
  );
}

export default function Rankings({
  data,
  country,
  listing,
  listings,
  compare,
  setCompare,
  busy,
  run,
  toggleWatch,
  selectApp,
  platform,
}: Props) {
  const [sort, setSort] = useState<Sort>("priority");
  const [desc, setDesc] = useState(true);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState("");
  const [shown, show] = useState(30);
  const rows = useMemo(
    () => summarize({ data, country, listing, listings, compare }),
    [data, country, listing, listings, compare],
  );
  const focus = rows.find((row) => row.id === selected);
  const selectedCopy = focus && localCopy(focus.country, { data, country, listing, listings });
  const visible = rows
    .filter(
      (r) =>
        fold(r.term + " " + market(r.country).name + " " + r.country).includes(fold(query)) &&
        (filter === "tracked"
          ? r.watched
          : filter === "easy"
            ? r.difficulty != null && r.difficulty < 40
            : filter === "declining"
              ? (r.change ?? 0) < 0 || r.exitedFrom != null
              : filter === "exits"
                ? r.exitedFrom != null
                : filter === "unchecked"
                  ? !r.sample
                  : filter === "close"
                    ? r.rank != null && r.rank > 10 && r.rank <= 25
                    : filter !== "empty" || r.empty),
    )
    .sort((a, b) => {
      const x = a[sort],
        y = b[sort];
      if (x == null || y == null) return Number(x == null) - Number(y == null);
      return (desc ? -1 : 1) * (typeof x === "number" ? x - Number(y) : x.localeCompare(String(y)));
    });
  const switchSort = (field: Sort) => {
    setDesc(sort === field ? !desc : !["term", "country", "difficulty", "rank"].includes(field));
    setSort(field);
  };
  function download() {
    exportCSV(`rankings-${data.id}-${platform}`, [
      [
        "App ID", "Platform", "Metadata locale", ...Object.values(columns),
        "Coverage", "Score snapshot", "Tracked", "Sample exit from position",
      ],
      ...visible.map((r) => [
        data.id,
        platform,
        r.locale ?? null,
        r.term,
        r.country,
        position(r.rank, r.empty),
        r.priority ?? null,
        r.difficulty ?? null,
        r.titleRarity ?? null,
        r.change,
        r.chance ?? null,
        r.relevance ?? null,
        r.popularity ?? null,
        r.returned ?? null,
        r.day ?? null,
        r.confidence ?? null,
        r.sample?.checkedAt ?? null,
        r.watched ? "Yes" : "No",
        r.exitedFrom,
      ]),
    ]);
  }
  return (
    <section className={`glass ${s.stack} ${s.panel}`}>
      <div className={s.spread}>
        <div>
          <h2>{compare ? "Across storefronts" : market(country).name}</h2>
          <p className={s.muted}>
            {visible.length} keyword and store pairs · {visible.filter((r) => r.sample).length} with competition data
          </p>
        </div>
        <div className={s.row}>
          <button className={s.chip} aria-pressed={!compare} onClick={() => setCompare(false)}>
            {country} only
          </button>
          <button className={s.chip} aria-pressed={compare} onClick={() => setCompare(true)}>
            All markets
          </button>
          <button disabled={!visible.length} className={s.btn} onClick={download}>
            Export CSV
          </button>
        </div>
      </div>
      {rows.length > 0 && (
        <div className={s.row}>
          <input
            type="search"
            aria-label="Filter results"
            className="flex-1"
            style={{ minWidth: 134 }}
            placeholder="Filter keyword or market"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div>
            <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter by opportunity">
              <option value="all">All keywords</option>
              <option value="tracked">Tracked</option>
              <option value="unchecked">Needs research</option>
              <option value="empty">No results</option>
              <option value="close">Positions 11–25</option>
              <option value="declining">Rank drops or exits</option>
              <option value="exits">Sample exits only</option>
              <option value="easy">Difficulty under 40</option>
            </select>
          </div>
          <button className={s.btn} disabled={busy || !visible.length} onClick={() => run(visible)}>
            Check filtered ({visible.length})
          </button>
        </div>
      )}
      {visible.length === 0 ? (
        <p className={s.empty}>
          {rows.length
            ? "No matching keywords. Change the filters."
            : "Check a keyword to see your storefront position, estimated effectiveness, difficulty and the top ten results."}
        </p>
      ) : (
        <Limit total={visible.length} shown={shown} more={() => show(shown + 30)}>
          <div className={s.wrap}>
            <table aria-label="Keyword rankings">
              <thead>
                <tr>
                  {(Object.keys(columns) as Sort[]).map((field) => (
                    <th
                      key={field}
                      className={field === "term" || field === "country" ? "" : s.num}
                      aria-sort={sort === field ? (desc ? "descending" : "ascending") : "none"}
                    >
                      <button onClick={() => switchSort(field)}>
                        {columns[field]}
                        {field === sort ? (desc ? " ↓" : " ↑") : ""}
                      </button>
                    </th>
                  ))}
                  <th>Coverage</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.slice(0, shown).map((r) => (
                  <tr key={r.id}>
                    <td className={s.term}>
                      <button className={s.link} onClick={() => setSelected(r.id)}>
                        <bdi>{r.term}</bdi>
                        {r.watched ? " •" : ""}
                      </button>
                    </td>
                    <td title={market(r.country).name}>{r.country}</td>
                    <td className={s.num}>{position(r.rank, r.empty)}</td>
                    <td className={s.num}>
                      <Gauge value={r.priority ?? null} />
                    </td>
                    <td className={s.num}>
                      <Gauge value={r.difficulty ?? null} inverse />
                    </td>
                    <td className={s.num}>
                      {r.titleRarity == null ? "—" : `${r.titleRarity}% (${r.exact}/${r.sample?.top.length} match)`}
                    </td>
                    <td className={s.num + " " + ((r.change ?? 0) > 0 ? s.up : (r.change ?? 0) < 0 ? s.down : "")}>
                      {r.exitedFrom != null ? (
                        <>
                          Left sample
                          <small className="block">Was #{r.exitedFrom}</small>
                        </>
                      ) : (
                        <>
                          {(r.change ?? 0) > 0 ? "+" : ""}
                          {num(r.change)}
                        </>
                      )}
                    </td>
                    <td className={s.num}>{num(r.chance)}</td>
                    <td className={s.num}>{num(r.relevance)}</td>
                    <td className={s.num}>{num(r.popularity)}</td>
                    <td className={s.num}>{num(r.returned)}</td>
                    <td className={s.num}>{r.day ?? "—"}</td>
                    <td>{r.confidence ?? "—"}</td>
                    <td>
                      <button className={s.chip} disabled={busy} onClick={() => run([r])}>
                        Check
                      </button>{" "}
                      {!data.external && platform === "IOS" && (
                        <button
                          className={s.chip}
                          aria-pressed={r.watched}
                          disabled={busy}
                          onClick={() => toggleWatch(r)}
                        >
                          {r.watched ? "Untrack" : "Track"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Limit>
      )}
      <p className={s.muted}>
        Select a keyword for history and competitors. Positions are Apple catalog samples. Scores are estimates on a
        0–100 scale. A dash means unavailable.
      </p>
      <details>
        <summary>How to read these numbers</summary>
        <ul className="mt-2 grid gap-2 text-sm">
          <li>
            <b>Position</b> shows the latest appearance in up to 200 catalog results. Native App Store placement can
            differ. No results means the catalog returned zero apps. Outside sample means the app was absent from
            the observed positions. A dot marks a tracked term.
          </li>
          <li>
            <b>Change</b> compares the last two observed days. Left sample means the latest results reached the
            previous position without listing the app. Its current position is unknown.
          </li>
          <li>
            <b>Difficulty</b> weighs title matches and median rating count across the top ten. Lower is easier. Coverage
            reflects how many results supplied rating counts.
          </li>
          <li>
            <b>Title rarity</b> is the percentage of sampled titles without the exact phrase, including your own title
            if it appears. The fraction counts matches among up to ten titles. A rare phrase may have little demand.
          </li>
          <li>
            <b>Relevance</b> measures word overlap with your selected title, subtitle and keywords. Other storefronts
            use their first available local listing. Public comparisons use the title only. Select a search to see each word’s source.
          </li>
          <li>
            <b>Chance</b> combines ease, position and relevance. <b>Effectiveness</b> adjusts that index for fit and
            optional imported popularity (1–5, neutral when missing). Higher scores suggest terms to investigate.
            Neither index predicts installs or conversion.
          </li>
          <li>
            Tracked positions can be newer than competition data. Check a term to refresh its scores. Apple may cache
            results. The storefront determines catalog results and the language determines metadata analysis.
          </li>
        </ul>
      </details>
      {focus && (
        <Modal title={focus.term + " · " + focus.country} close={() => setSelected("")}>
          <div className={s.spread}>
            <p>
              {focus.locale ? language(focus.locale) : "No matching metadata"} ·{" "}
              {focus.watched ? "Tracking now" : "On demand"}
            </p>
            <div className={s.row}>
              <button
                className={s.primary}
                disabled={busy}
                onClick={() => {
                  setSelected("");
                  run([focus]);
                }}
              >
                Check position
              </button>
              {!data.external && platform === "IOS" && (
                <button
                  className={s.btn}
                  disabled={busy}
                  onClick={() => {
                    setSelected("");
                    toggleWatch(focus);
                  }}
                >
                  {focus.watched ? "Untrack" : "Track in ASO"}
                </button>
              )}
            </div>
          </div>
          {selectedCopy && <WordCoverage term={focus.sample?.term ?? focus.term} listing={selectedCopy} titleOnly={data.external} />}
          {focus.history.length > 0 && <History row={focus} data={data} platform={platform} />}
          {focus.sample && (
            <>
              <h3>Top results · {berlinTime(focus.sample.checkedAt)} Berlin</h3>
              <p className={s.muted}>
                {num(focus.sample.returned)} results returned · {num(focus.exact)} matching titles in the top ten ·{" "}
                {num(focus.median)} median ratings
              </p>
              <div className={s.wrap}>
                <table>
                  <thead>
                    <tr>
                      <th>Position</th>
                      <th>App</th>
                      <th>Ratings</th>
                      <th>Stars</th>
                      <th>Price</th>
                      <th>Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {focus.sample.top.map((app, i) => (
                      <tr key={app.id} className={app.id === data.id ? s.selected : ""}>
                        <td>#{i + 1}</td>
                        <td className={s.term}>
                          <button
                            disabled={busy || app.id === data.id}
                            className={s.link}
                            onClick={() => {
                              setSelected("");
                              selectApp(app.id, focus.country);
                            }}
                          >
                            {app.name}
                          </button>
                        </td>
                        <td>{num(app.ratings)}</td>
                        <td>{app.stars?.toFixed(1) ?? "—"}</td>
                        <td>{app.price || "—"}</td>
                        <td>{app.updated || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Modal>
      )}
    </section>
  );
}

function observationSource(point: Observation) {
  if (point.source === "catalog-position") return "Imported position only";
  return "top" in point ? "Catalog sample" : "Saved check";
}

function observationDetails(point: Observation) {
  const time = point.checkedAt && berlinTime(point.checkedAt);
  return [
    observationSource(point),
    time && `${time} Berlin`,
    point.returned != null && `${num(point.returned)} ${point.returned === 1 ? "result" : "results"}`,
  ].filter(Boolean).join(" · ");
}

function History({ row, data, platform }: { row: Row; data: Workspace; platform: Platform }) {
  const ranks = new Map(row.history.map((r) => [r.day, r]));
  const imported = row.history.filter((point) => point.source === "catalog-position");
  const freshCheck = !data.external && platform === "IOS" && row.sample &&
    !data.history.some((p) =>
      p.checkedAt === row.sample?.checkedAt && p.day === row.sample?.day && p.returned != null && !p.source && key(p) === row.id
    );
  function downloadHistory() {
    exportCSV(`history-${data.id}-${platform}-${row.country}`, [
      ["App ID", "Platform", "Store", "Keyword", "Day (Berlin)", "Checked at (ISO)", "Rank", "Position", "Results", "Source"],
      ...row.history.map((point) => [
        data.id, platform, row.country, point.term, point.day,
        point.checkedAt && berlinTime(point.checkedAt) ? point.checkedAt : null,
        point.rank, position(point.rank, point.returned === 0), point.returned ?? null, observationSource(point),
      ]),
    ]);
  }
  const dailyPosition = (day: string) => position(ranks.get(day)?.rank, ranks.get(day)?.returned === 0);
  const [current] = row.history;
  const first = row.history[row.history.length - 1].day;
  const dates = dayRange([first, addDays(current.day, -89)].sort()[1], current.day);
  const best = Math.min(...row.history.flatMap((r) => (r.rank == null ? [] : [r.rank])));
  const lowest = Math.max(10, ...row.history.map((r) => r.rank ?? 0));
  return (
    <section>
      <div className={s.spread}>
        <h3>Position history · {row.history.length} observed {row.history.length === 1 ? "day" : "days"}</h3>
        <div className={s.row}>
          <span>{Number.isFinite(best) ? "Best #" + best : position(null, row.history.every((r) => r.returned === 0))}</span>
          <button type="button" className={s.chip} onClick={downloadHistory}>Export history CSV</button>
        </div>
      </div>
      {freshCheck && (
        <p className={s.muted}>Reopen this app in Keyword Lab to include any earlier imported checks before exporting.</p>
      )}
      {imported.length > 0 && (
        <p className={s.muted}>
          {imported.length === 1
            ? dailyPosition(imported[0].day) + " · " + observationDetails(imported[0])
            : `${imported.length} imported checks include positions only. See daily details for times.`}
        </p>
      )}
      <div className="my-2 flex h-20 items-end gap-px border-b border-slate-300" aria-hidden>
        {dates.map((day) => {
          const point = ranks.get(day);
          const rank = point?.rank;
          return (
            <div
              key={day}
              className="flex-1 rounded-t-sm"
              title={point ? day + " · " + dailyPosition(day) + " · " + observationDetails(point) : day + " · No observation"}
              style={{
                height: rank == null ? (rank === null ? "3%" : "0") : 10 + 90 * (1 - (rank - 1) / lowest) + "%",
                background: rank == null ? "#8b91a8" : "#6d5dfb",
              }}
            />
          );
        })}
      </div>
      <div className={s.spread}>
        <small>{dates[0]}</small>
        <small>Higher bar = better position</small>
        <small>{current.day}</small>
      </div>
      <details>
        <summary>Daily positions and releases</summary>
        {dates
          .slice()
          .reverse()
          .map((day) => {
            const point = ranks.get(day);
            return (
              <div key={day} className={s.spread}>
                <span>{day}</span>
                <small>
                  {data.releases
                    .filter((v) => v.date.slice(0, 10) === day)
                    .map((v) => v.version)
                    .join(", ")}
                </small>
                {point && <small>{observationDetails(point)}</small>}
                <span>{dailyPosition(day)}</span>
              </div>
            );
          })}
      </details>
    </section>
  );
}
