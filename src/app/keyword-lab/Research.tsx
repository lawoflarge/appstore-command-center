import { preview } from "@/lib/keyword-lab/audit";
import { rankedChanges } from "@/lib/keyword-lab/locales";
import { useState } from "react";
import type { Draft, Workspace } from "@/lib/keyword-lab/contract";
import { draftComparison } from "@/lib/keyword-lab/release-check";
import DraftChecks from "./DraftChecks";
import {
  blank,
  bytes,
  fold,
  issues,
  optimize,
  plan,
  split,
  type Copy,
  type Listing,
  type Seed,
  type Sample,
} from "@/lib/keyword-lab/engine";
import { berlinTime } from "@/lib/dates";
import { exportCSV, language, Limit, market, MarketOptions, num } from "./common";
import s from "./lab.module.css";

type Plan = ReturnType<typeof plan>;
type ResearchProps = {
  country: string;
  terms: string;
  setTerms: (value: string) => void;
  busy: boolean;
  seeds: Seed[];
  run: (items: { country: string; term: string }[]) => void;
  external: boolean;
  listing?: Listing;
  saveSeeds: (values: Seed[]) => void;
};

function parseTerms(raw: string) {
  const values = new Map<string, Seed>();
  for (const entry of split(raw)) {
    const [term, popularity, ...other] = entry.split("\t").map((s) => s.trim());
    if (
      other.length ||
      (popularity !== undefined && !/^[1-5]$/.test(popularity)) ||
      term.length > 80 ||
      !/[\p{L}\p{N}]/u.test(term) ||
      /\p{Cc}/u.test(term)
    )
      return null;
    values.set(fold(term), { term, ...(popularity ? { popularity: Number(popularity) } : {}) });
  }
  return Array.from(values.values());
}

export function Research({ country, terms, setTerms, busy, seeds, run, external, listing, saveSeeds }: ResearchProps) {
  const [extras, setExtras] = useState<string[]>([]);
  const values = parseTerms(terms);
  const stores = [country, ...extras];
  const count = stores.length * (values?.length ?? 0);
  const tooMany = count > 200;
  return (
    <section className={`glass ${s.panel} ${s.stack}`}>
      <form
        className={s.row}
        onSubmit={(e) => {
          e.preventDefault();
          if (values && !busy && count && !tooMany)
            run(values.flatMap(({ term }) => stores.map((country) => ({ country, term }))));
        }}
      >
        <textarea
          className="flex-1"
          style={{ minWidth: "min(210px, 100%)" }}
          aria-label="Keywords to check"
          disabled={busy}
          rows={terms.includes("\n") ? 4 : 1}
          value={terms}
          placeholder="Enter keywords separated by commas or new lines"
          onChange={(e) => setTerms(e.target.value)}
        />
        <div>
          <select
            aria-label="Add storefront to comparison"
            value=""
            disabled={busy}
            onChange={(e) => {
              const code = e.target.value;
              if (code && !stores.includes(code)) setExtras([...extras, code]);
            }}
          >
            <option value="">+ Compare country</option>
            <MarketOptions />
          </select>
        </div>
        <button className={s.primary} disabled={busy || !count || tooMany}>
          {count > 1 ? `Run ${num(count)} checks` : "Check position"}
        </button>
      </form>
      {extras.length > 0 && (
        <div className={s.list}>
          <span className={s.badge}>{market(country).name}</span>
          {extras.map((code) => (
            <button
              key={code}
              disabled={busy}
              className={s.chip}
              onClick={() => setExtras(extras.filter((c) => c !== code))}
            >
              {market(code).name} ×
            </button>
          ))}
          <button className={s.link} disabled={busy} onClick={() => setExtras([])}>
            Reset comparison
          </button>
        </div>
      )}
      {!values && (
        <p role="alert" className={s.alert}>
          Each keyword needs letters or numbers and up to 80 characters. An optional tab may separate a popularity score
          from 1 to 5.
        </p>
      )}
      {tooMany && (
        <p role="alert" className={s.alert}>
          Choose up to 200 keyword and storefront pairs per run.
        </p>
      )}
      <div className={s.spread}>
        <div className={s.row}>
          {listing?.keywords && (
            <button className={s.chip} disabled={busy} onClick={() => setTerms(listing.keywords)}>
              Use listing keywords
            </button>
          )}
          {seeds.length > 0 && (
            <button
              className={s.chip}
              disabled={busy}
              onClick={() => setTerms(seeds.map((v) => v.term + (v.popularity ? "\t" + v.popularity : "")).join("\n"))}
            >
              Load {country} list ({seeds.length})
            </button>
          )}
          {terms && (
            <button className={s.link} disabled={busy} onClick={() => setTerms("")}>
              Clear
            </button>
          )}
        </div>
        {count > 1 && <small>Sequential checks · Allow at least {Math.ceil((count - 1) * 3.4)} seconds</small>}
      </div>
      {!external && (
        <details>
          <summary>Save a keyword list or import popularity</summary>
          <p className={s.muted}>
            Paste one term per line above. A second tab-separated column can contain Apple Ads popularity from 1 to 5.
            Save to include those scores in {market(country).name} only. Each market has a separate list shared across
            platforms.
          </p>
          <button
            disabled={busy || !values || values.length > 200 || (!values.length && !seeds.length)}
            className={s.btn + " mt-2"}
            onClick={() => {
              if (
                values &&
                (!seeds.length ||
                  window.confirm(`Replace the ${seeds.length} saved terms for ${country} with ${values.length} terms?`))
              )
                saveSeeds(values);
            }}
          >
            {values?.length ? `Save ${values.length} to ${country}` : `Clear ${country} list`}
          </button>
        </details>
      )}
    </section>
  );
}

export function Ideas({
  research,
  queued,
  listing,
}: {
  research: Plan;
  queued: (items: string[]) => void;
  listing?: Listing;
}) {
  const [query, filter] = useState("");
  const [source, setSource] = useState("all");
  const [selected, select] = useState<string[]>([]);
  const [shown, show] = useState(25);
  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  const rows = research.suggestions.filter(
    (i) =>
      i.term.includes(fold(query)) &&
      (source === "gap"
        ? i.gap
        : source === "competition"
          ? i.rivals > 0
          : source === "reviews"
            ? i.reviewCount > 0
            : source === "copy"
              ? i.own.length > 0
              : true),
  );
  const size = split(left).length * split(right).length;
  return (
    <section className={`glass ${s.stack} ${s.panel}`}>
      <div className={s.spread}>
        <div>
          <h2>Keyword discovery</h2>
          <p className={s.muted}>
            Gaps contain words missing from the selected title, subtitle and keywords. Review brand terms before using
            suggestions.
          </p>
        </div>
        <button disabled={!selected.length} className={s.primary} onClick={() => queued(selected)}>
          Use selected ({selected.length})
        </button>
      </div>
      <div className={s.row}>
        <input
          className="flex-1"
          value={query}
          type="search"
          aria-label="Filter keyword ideas"
          placeholder="Find wording"
          onChange={(e) => filter(e.target.value)}
        />
        <div>
          <select aria-label="Idea source" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="all">All ideas</option>
            <option value="gap">Metadata gaps</option>
            <option value="competition">Competitor titles</option>
            <option value="reviews">Reviews</option>
            <option value="copy">Listing</option>
          </select>
        </div>
        <button
          className={s.btn}
          disabled={!rows.length}
          onClick={() =>
            exportCSV("keyword-ideas", [
              ["Keyword", "Listing", "Competitors", "Reviews", "Gap"],
              ...rows.map((r) => [r.term, r.own.join(", "), r.rivals, r.reviewCount, r.gap ? "Yes" : "No"]),
            ])
          }
        >
          Export CSV
        </button>
      </div>
      <details>
        <summary>Combine keyword lists</summary>
        <div className={s.split}>
          <label>
            First terms
            <input value={left} placeholder="Words separated by commas" onChange={(e) => setLeft(e.target.value)} />
          </label>
          <label>
            Second terms
            <input value={right} placeholder="Words separated by commas" onChange={(e) => setRight(e.target.value)} />
          </label>
        </div>
        <button
          className={s.btn + " mt-2"}
          disabled={!size || size > 200}
          onClick={() => queued(split(left).flatMap((a) => split(right).map((b) => a + " " + b)))}
        >
          Use {size} combinations (max 200)
        </button>
      </details>
      {!rows.length ? (
        <p className={s.empty}>
          {listing
            ? "No matching ideas. Check more terms to compare competing titles."
            : "Choose a listing or run a keyword check to see suggestions."}
        </p>
      ) : (
        <Limit total={rows.length} shown={shown} more={() => show(shown + 25)}>
          <div className={s.wrap}>
            <table>
              <thead>
                <tr>
                  <th>Keyword</th>
                  <th>Coverage</th>
                  <th>Listing sources</th>
                  <th>Competitors</th>
                  <th>Reviews</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map((r) => (
                  <tr key={r.term}>
                    <td className={s.term}>
                      <button
                        aria-pressed={selected.includes(r.term)}
                        className={s.chip}
                        onClick={() =>
                          select(
                            selected.includes(r.term) ? selected.filter((v) => v !== r.term) : [...selected, r.term],
                          )
                        }
                      >
                        {selected.includes(r.term) ? "✓ " : "+ "}
                        <bdi>{r.term}</bdi>
                      </button>
                    </td>
                    <td>{!listing ? "—" : r.gap ? "Gap" : "Covered"}</td>
                    <td>{r.own.join(", ") || "—"}</td>
                    <td>{r.rivals}</td>
                    <td>{r.reviewCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Limit>
      )}
    </section>
  );
}

export function Competitors({
  samples,
  country,
  selectApp,
  busy,
  appId,
}: {
  samples: Sample[];
  country: string;
  selectApp: (id: string) => void;
  busy: boolean;
  appId: string;
}) {
  const groups = new Map<
    string,
    { name: string; id: string; count: number; ratings: number | null; terms: string[] }
  >();
  for (const sample of samples)
    for (const [index, app] of sample.top.entries()) {
      const row = groups.get(app.id) ?? { name: app.name, id: app.id, count: 0, ratings: app.ratings, terms: [] };
      row.count++;
      row.terms.push(`${sample.term} (#${index + 1})`);
      groups.set(app.id, row);
    }
  const rows = [...groups.values()].sort((a, b) => b.count - a.count);
  return (
    <section className={`glass ${s.stack} ${s.panel}`}>
      <div className={s.spread}>
        <div>
          <h2>Top-ten overlap · {market(country).name}</h2>
          <p className={s.muted}>
            Appearances across {samples.length} sampled keywords. Select an app to research it separately.
          </p>
        </div>
        <button
          className={s.btn}
          disabled={!rows.length}
          onClick={() =>
            exportCSV("competitors-" + country, [
              ["App", "ID", "Top ten", "Terms checked", "Ratings", "Positions"],
              ...rows.map((r) => [r.name, r.id, r.count, samples.length, r.ratings, r.terms.join(", ")]),
            ])
          }
        >
          Export CSV
        </button>
      </div>
      {!rows.length ? (
        <p className={s.empty}>Run keyword checks in Rankings to compare overlapping apps.</p>
      ) : (
        <div className={s.wrap}>
          <table>
            <thead>
              <tr>
                <th>App</th>
                <th>Top ten</th>
                <th>Ratings</th>
                <th>Positions by keyword</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={r.id === appId ? s.selected : ""}>
                  <td className={s.term}>
                    {r.id === appId ? (
                      r.name
                    ) : (
                      <button className={s.link} disabled={busy} onClick={() => selectApp(r.id)}>
                        {r.name}
                      </button>
                    )}
                  </td>
                  <td>
                    {r.count} / {samples.length}
                  </td>
                  <td>{num(r.ratings)}</td>
                  <td style={{ whiteSpace: "normal", minWidth: 180, overflowWrap: "anywhere" }}>
                    {r.terms.join(", ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

type EditProps = {
  data: Workspace;
  platform: string;
  draft: Copy;
  edit: (value: Copy) => void;
  listing?: Listing;
  locale: string;
  research: Plan;
  busy: boolean;
  saved?: Draft;
  canSave: boolean;
  save: () => void;
};
export function Editor({ draft, edit, listing, locale, research, busy, saved, canSave, save, data, platform }: EditProps) {
  const alerts = issues(draft);
  const original = listing ?? blank;
  const check = draftComparison(data, platform, [{ ...draft, locale }]);
  const losses = listing && !data.external && !check?.locales.length ? rankedChanges(listing, draft, data.samples) : [];
  const proposal = optimize(draft, locale, research.candidates);
  const changes = preview(draft, research.ranked, locale).filter((c) => c.before !== c.after);
  const items = research.suggestions
    .filter((i) => i.gap && (i.rivals >= 2 || i.reviewCount >= 2 || i.own.includes("Description")))
    .slice(0, 24);
  return (
    <section className={`glass ${s.stack} ${s.panel}`}>
      <div className={s.spread}>
        <div>
          <h2>{language(locale)} draft</h2>
          <p className={s.muted}>
            {saved ? "Saved " + berlinTime(saved.updated) + " Berlin · " : ""}Drafts are private. Saving never publishes
            to Apple.
          </p>
        </div>
        <div className={s.row}>
          <button
            className={s.btn}
            onClick={() =>
              exportCSV("metadata-" + locale, [
                ["Locale", "Source", "Name", "Subtitle", "Keywords"],
                [locale, "Listing", original.name, original.subtitle, original.keywords],
                [locale, "Draft", draft.name, draft.subtitle, draft.keywords],
              ])
            }
          >
            Export CSV
          </button>
          {canSave && (
            <button className={s.primary} disabled={!!alerts.length || busy} onClick={save}>
              Save draft
            </button>
          )}
        </div>
      </div>
      <div className={s.split}>
        <div className={s.stack}>
          <label>
            Name · {Array.from(draft.name).length}/30
            <input
              disabled={busy}
              dir="auto"
              value={draft.name}
              onChange={(e) => edit({ ...draft, name: e.target.value })}
            />
          </label>
          <label>
            Subtitle · {Array.from(draft.subtitle).length}/30
            <input
              disabled={busy}
              dir="auto"
              value={draft.subtitle}
              onChange={(e) => edit({ ...draft, subtitle: e.target.value })}
            />
          </label>
          <label>
            Keywords · {bytes(draft.keywords)}/100 UTF-8 bytes
            <textarea
              disabled={busy}
              dir="auto"
              rows={4}
              value={draft.keywords}
              onChange={(e) => edit({ ...draft, keywords: e.target.value })}
            />
          </label>
          {alerts.length > 0 && (
            <ul className={s.alert}>
              {alerts.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          <div className={s.row}>
            <button
              className={s.btn}
              disabled={busy}
              onClick={() => edit({ name: original.name, subtitle: original.subtitle, keywords: original.keywords })}
            >
              Restore listing
            </button>
            {saved && (
              <button
                className={s.btn}
                disabled={busy}
                onClick={() => edit({ name: saved.name, subtitle: saved.subtitle, keywords: saved.keywords })}
              >
                Restore saved draft
              </button>
            )}
          </div>
          {listing && (
            <details>
              <summary>Original metadata</summary>
              <p dir="auto">{listing.name}</p>
              <p dir="auto">{listing.subtitle}</p>
              <p className="break-all" dir="auto">
                {listing.keywords}
              </p>
            </details>
          )}
        </div>
        <div className={s.stack}>
          <DraftChecks report={check} />
          {losses.length > 0 && (
            <section aria-label="Ranked searches to review" className={s.alert}>
              <h3>Ranked searches to review</h3>
              <p>
                The draft drops a search word or breaks up a phrase in the name or subtitle.
                Apple does not identify which language drove a position.
              </p>
              {losses.slice(0, 5).map((r) => (
                <p key={r.country + "|" + r.term}>
                  <bdi>{r.term}</bdi> · {r.country} · #{r.rank}
                  {r.missing.length > 0 && <span> · Missing <bdi>{r.missing.join(", ")}</bdi></span>}
                  {r.lostCompound && <span> · Joined spelling lost</span>}
                  {r.lostFrom && <span> · Phrase removed from {r.lostFrom}</span>}
                  {r.after < r.before && <span> · Word coverage {r.before}% → {r.after}%</span>}
                </p>
              ))}
              <button
                className={s.btn}
                onClick={() =>
                  exportCSV("ranked-searches-" + locale, [
                    ["Locale", "Store", "Query", "Position", "Before %", "Draft %", "Checked UTC", "Phrase removed from",
                      "Missing words", "Compound lost"],
                    ...losses.map((r) => [locale, r.country, r.term, r.rank, r.before, r.after, r.checkedAt,
                      r.lostFrom ?? "", r.missing.join(", "), r.lostCompound ? "Yes" : "No"]),
                  ])
                }
              >
                Export affected searches ({losses.length})
              </button>
            </section>
          )}
          {changes.length > 0 && (
            <div>
              <h3>Search terms affected</h3>
              <p className={s.muted}>Word coverage before and after the edit. Rank changes need a new measurement.</p>
              {changes.map((c) => (
                <p key={c.term} className={c.after > c.before ? s.up : s.down}>
                  <bdi>{c.term}</bdi> · {c.before}% → {c.after}%
                </p>
              ))}
            </div>
          )}
          <h3>Proposed keywords</h3>
          <p dir="auto" className="break-all">
            {proposal.keywords || "Enter keywords to start."}
          </p>
          <p className={s.muted}>
            Removes repeats and phrases covered by the title or subtitle. Additions need support in the app description
            and research.
          </p>
          {proposal.removed.length > 0 && <p className={s.down}>Remove · {proposal.removed.join(", ")}</p>}
          {proposal.added.length > 0 && <p className={s.up}>Add · {proposal.added.join(", ")}</p>}
          {proposal.overflow.length > 0 && <p className={s.alert}>Over budget · {proposal.overflow.join(", ")}</p>}
          <button
            className={s.btn}
            disabled={busy || draft.keywords === proposal.keywords}
            onClick={() => edit({ ...draft, keywords: proposal.keywords })}
          >
            Apply to draft
          </button>
          {!!items.length && (
            <>
              <h3>Explore gaps</h3>
              <p className={s.muted}>Check language, relevance and trademarks before adding terms.</p>
              <div className={s.list}>
                {items.map(({ term }) => {
                  const next = optimize(draft, locale, [term]);
                  return (
                    <button
                      key={term}
                      disabled={busy || !next.added.length || bytes([...split(draft.keywords), term].join(",")) > 100}
                      className={s.chip}
                      onClick={() => edit({ ...draft, keywords: [...split(draft.keywords), term].join(",") })}
                    >
                      + {term}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
