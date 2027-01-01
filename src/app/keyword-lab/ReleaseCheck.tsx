import { useMemo, useState } from "react";
import { berlinDay, berlinTime } from "@/lib/dates";
import type { Workspace } from "@/lib/keyword-lab/contract";
import { fold, key } from "@/lib/keyword-lab/engine";
import { isRejectedVersion, releaseCheck } from "@/lib/keyword-lab/release-check";
import { exportCSV, language, market, num, type Platform } from "./common";
import s from "./lab.module.css";

type Changes = NonNullable<ReturnType<typeof releaseCheck>>["changes"];

function repeatedWords(changes: Changes) {
  // The report already has one row per storefront and normalized query,
  // with each missing word listed once per edited locale.
  const groups = new Map<string, { id: string; locale: string; word: string; rows: Changes }>();
  for (const row of changes) for (const { locale, missing } of row.losses) {
    for (const word of missing) {
      const id = locale + ":" + word;
      let group = groups.get(id);
      if (!group) {
        group = { id, locale, word, rows: [] };
        groups.set(id, group);
      }
      group.rows.push(row);
    }
  }
  return [...groups.values()].filter((g) => g.rows.length > 1)
    .sort((a, b) => b.rows.length - a.rows.length)
    .map((g) => ({
      ...g, stores: new Set(g.rows.map((r) => r.country)).size,
      phrases: new Set(g.rows.map((r) => fold(r.term))).size,
    }));
}

export default function ReleaseCheck({ data, platform }: { data: Workspace; platform: Platform }) {
  const report = useMemo(() => releaseCheck(data, platform) ?? releaseCheck(data, platform, "rejected"), [data, platform]);
  const groups = useMemo(() => repeatedWords(report?.changes ?? []), [report]);
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(4);
  const [all, setAll] = useState(false);
  if (!report) return null;
  const { live, staged, state, compared, added, unavailable, ranked, changes } = report;
  const rejected = isRejectedVersion(state);
  const count = changes.length;
  const visible = changes.filter((r) => r.alsoVisibleIn.length).length;
  const selected = groups.find((g) => g.id === filter);
  const shown = groups.slice(0, limit);
  // A new check can move the active word below the display limit.
  if (selected && !shown.includes(selected)) shown[limit - 1] = selected;
  const rows = selected?.rows ?? changes;
  const copy = selected && data.versions.find((v) => v.platform === platform && v.state === state && v.version === staged)
    ?.listings.find((l) => l.locale === selected.locale);
  function choose(id: string) {
    setFilter(id);
    setAll(false);
  }
  function download() {
    exportCSV((rejected ? "rejected-wording-" : "release-searches-") + data.id + "-" + platform, [
      ["App ID", "Platform", "Live", rejected ? "Rejected version" : "Next", "State", "Store", "Query", "Position", "Results", "Berlin day",
        "Checked UTC", "Locale", "Missing words", "Phrase removed from", "Compound lost", rejected ? "Rejected keyword bytes" : "Next keyword bytes",
        "Still visible in"],
      ...changes.flatMap((r) => r.losses.map((l) => [
        data.id, platform, live, staged, state, r.country, r.term, r.rank, r.returned,
        berlinDay(new Date(r.checkedAt)), r.checkedAt, l.locale, l.missing.join(", "), l.lostFrom ?? "",
        l.lostCompound ? "Yes" : "No", l.keywordBytes, r.alsoVisibleIn.join(", "),
      ])),
    ]);
  }
  return (
    <details className={rejected || count || unavailable.length ? s.alert : s.note} aria-label="Release wording">
      <summary>
        {rejected ? "Rejected " + staged + " vs live " + live : live + " → " + staged} · {count ? num(count) + " ranked " + (count === 1 ? "query" : "queries") + " to review"
          : !ranked ? "No comparable ranked searches" : "No wording losses found in ranked searches"}
        {unavailable.length > 0 && <> · {num(unavailable.length)} {unavailable.length === 1 ? "language" : "languages"} unverified</>}
      </summary>
      <div className={s.stack}>
        <p>
          {rejected ? "This wording check cannot establish why Apple rejected the version or whether a correction is ready." :
            staged + " is " + state.replaceAll("_", " ").toLowerCase() + "."} Compared {num(compared.length)} shared
          {compared.length === 1 ? " language" : " languages"} across all storefronts using Apple’s name,
          subtitle and keyword fields. Private drafts are excluded.
          {added.length > 0 && <> {num(added.length)} new {added.length === 1 ? "language has" : "languages have"} no live baseline.</>}
          {unavailable.length > 0 && <> Could not verify both versions for {unavailable.join(", ")}.</>}
        </p>
        {!!ranked && <p>
          {num(ranked)} ranked searches checked. Each country and query counts once.
          {visible > 0 && <> {num(visible)} flagged {visible === 1 ? "query remains" : "queries remain"} visible in another language in the same store.</>}
          {" "}These literal checks do not measure traffic or predict rank changes. Check plurals, other word forms
          and local wording before editing.
        </p>}
        {groups.length > 0 && <div role="group" aria-label="Repeated missing words" className={s.row}>
          <strong>Repeated missing words</strong>
          <button type="button" className={s.chip} aria-pressed={!selected} onClick={() => choose("")}>
            All {num(count)} queries
          </button>
          {shown.map((g) => (
            <button type="button" key={g.id} className={s.chip} aria-pressed={g === selected} onClick={() => choose(g.id)}>
              <bdi>{g.word}</bdi> · {g.locale} · {num(g.rows.length)} checks
              {" · "}{num(g.phrases)} {g.phrases === 1 ? "phrase" : "phrases"}
              {" · "}{num(g.stores)} {g.stores === 1 ? "storefront" : "storefronts"}
            </button>
          ))}
          {groups.length > limit && <button type="button" className={s.link} onClick={() => setLimit(limit + 4)}>
            More words ({num(groups.length - limit)} left)
          </button>}
          {groups.length > 1 && <small>A query can appear in more than one group.</small>}
        </div>}
        {copy && <div className="[overflow-wrap:anywhere]" role="status">
          <strong>{staged} · {language(copy.locale)}</strong> · <bdi>{copy.name}</bdi>
          {copy.subtitle && <> · <bdi>{copy.subtitle}</bdi></>}
          <p>Keywords · <bdi>{copy.keywords || "None"}</bdi></p>
        </div>}
        {(all ? rows : rows.slice(0, 5)).map((r) => (
          <div className="break-words" key={key(r)}>
            <strong><bdi>{r.term}</bdi> · {market(r.country).name} · #{r.rank} of {r.returned}</strong>
            <small> · {berlinTime(r.checkedAt)}</small>
            {r.losses.map((l) => (
              <p key={l.locale}>
                {language(l.locale)}
                {l.missing.length > 0 && <> · Missing <bdi>{l.missing.join(", ")}</bdi></>}
                {l.lostFrom && <> · Phrase removed from {l.lostFrom}</>}
                {l.lostCompound && <> · Joined spelling lost</>}
                {" · "}{l.keywordBytes}/100 keyword bytes
              </p>
            ))}
            {r.alsoVisibleIn.length > 0 && <p>Still visible in {r.alsoVisibleIn.map(language).join(", ")}.</p>}
          </div>
        ))}
        {count > 0 && <div className={s.row}>
          {rows.length > 5 && <button className={s.btn} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : "Show all " + num(rows.length)}
          </button>}
          <button className={s.btn} onClick={download}>{rejected ? "Export rejected wording" : "Export release comparison"}</button>
          {selected && rows.length < count && <small>Export includes all {num(count)} queries.</small>}
        </div>}
      </div>
    </details>
  );
}
