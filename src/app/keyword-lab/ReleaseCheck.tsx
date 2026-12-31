import { useMemo, useState } from "react";
import { berlinDay, berlinTime } from "@/lib/dates";
import type { Workspace } from "@/lib/keyword-lab/contract";
import { key } from "@/lib/keyword-lab/engine";
import { releaseCheck } from "@/lib/keyword-lab/release-check";
import { exportCSV, language, market, num, type Platform } from "./common";
import s from "./lab.module.css";

export default function ReleaseCheck({ data, platform }: { data: Workspace; platform: Platform }) {
  const report = useMemo(() => releaseCheck(data, platform), [data, platform]);
  const [all, setAll] = useState(false);
  if (!report) return null;
  const { live, staged, state, compared, added, unavailable, ranked, changes } = report;
  const count = changes.length;
  const visible = changes.filter((r) => r.alsoVisibleIn.length).length;
  function download() {
    exportCSV("release-searches-" + data.id + "-" + platform, [
      ["App ID", "Platform", "Live", "Next", "State", "Store", "Query", "Position", "Results", "Berlin day",
        "Checked UTC", "Locale", "Missing words", "Phrase removed from", "Compound lost", "Next keyword bytes",
        "Still visible in"],
      ...changes.flatMap((r) => r.losses.map((l) => [
        data.id, platform, live, staged, state, r.country, r.term, r.rank, r.returned,
        berlinDay(new Date(r.checkedAt)), r.checkedAt, l.locale, l.missing.join(", "), l.lostFrom ?? "",
        l.lostCompound ? "Yes" : "No", l.keywordBytes, r.alsoVisibleIn.join(", "),
      ])),
    ]);
  }
  return (
    <details className={count || unavailable.length ? s.alert : s.note} aria-label="Release wording">
      <summary>
        {live} → {staged} · {count ? num(count) + " ranked " + (count === 1 ? "query" : "queries") + " to review"
          : !ranked ? "No comparable ranked searches" : "No wording losses found in ranked searches"}
        {unavailable.length > 0 && <> · {num(unavailable.length)} {unavailable.length === 1 ? "language" : "languages"} unverified</>}
      </summary>
      <div className={s.stack}>
        <p>
          {staged} is {state.replaceAll("_", " ").toLowerCase()}. Compared {num(compared.length)} shared
          {compared.length === 1 ? " language" : " languages"} across all storefronts using Apple’s name,
          subtitle and keyword fields. Private drafts are excluded.
          {added.length > 0 && <> {num(added.length)} new {added.length === 1 ? "language has" : "languages have"} no live baseline.</>}
          {unavailable.length > 0 && <> Could not verify both versions for {unavailable.join(", ")}.</>}
        </p>
        {!!ranked && <p>
          {num(ranked)} ranked searches checked. Each country and query counts once.
          {visible > 0 && <> {num(visible)} flagged {visible === 1 ? "query remains" : "queries remain"} visible in another language in the same store.</>}
          {" "}A wording change alone cannot predict a rank change. Apple may match related spellings.
        </p>}
        {(all ? changes : changes.slice(0, 5)).map((r) => (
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
          {count > 5 && <button className={s.btn} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : "Show all " + num(count)}
          </button>}
          <button className={s.btn} onClick={download}>Export release comparison</button>
        </div>}
      </div>
    </details>
  );
}
