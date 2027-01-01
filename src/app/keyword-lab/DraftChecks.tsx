import { draftComparison, isRejectedVersion } from "@/lib/keyword-lab/release-check";
import { exportCSV, num } from "./common";
import s from "./lab.module.css";

type Report = NonNullable<ReturnType<typeof draftComparison>>;
type Loss = Report["locales"][number]["changes"][number]["vsLive"];

function describe(loss: Loss) {
  if (!loss) return "";
  return [
    loss.missing.length ? "Missing " + loss.missing.join(", ") : "",
    loss.lostFrom ? "Phrase removed from " + loss.lostFrom : "",
    loss.lostCompound ? "Joined spelling lost" : "",
  ].filter(Boolean).join(" · ");
}

const count = (n: number) => num(n) + (n === 1 ? " search" : " searches");

export default function DraftChecks({ report }: { report: Report | null }) {
  if (!report) return null;
  const { live, incoming, state, locales } = report;
  if (!locales.length) return <p className={s.muted}>Comparison unavailable. This language needs verified copy on both versions.</p>;
  const { locale, ranked, changes } = locales[0];
  const other = isRejectedVersion(state) ? "Rejected" : "Next";
  const atRisk = changes.filter((r) => r.vsLive || r.vsIncoming).length;
  const restored = changes.length - atRisk;
  const summary = !ranked ? "No ranked searches to compare" : !changes.length ? "No wording losses found" :
    [atRisk && "Wording missing for " + count(atRisk), restored && "Wording restored for " + count(restored)]
      .filter(Boolean).join(" · ");
  function download() {
    exportCSV("draft-versions-" + locale, [
      ["Locale", "Live version", other + " version", "State", "Store", "Query", "Rank", "Returned", "Checked UTC",
        "Live %", other + " %", "Draft %", other + " vs live", "Draft vs live", "Draft vs " + other.toLowerCase()],
      ...changes.map((r) => [
        locale, live, incoming, state, r.country, r.term, r.rank, r.returned, new Date(r.checkedAt).toISOString(),
        r.live, r.incoming, r.proposed, describe(r.incomingLoss), describe(r.vsLive), describe(r.vsIncoming),
      ]),
    ]);
  }
  return (
    <section className={atRisk ? s.alert : s.note} aria-label="Compare draft with both versions">
      <h3>{summary}</h3>
      <p>Live {live} → {other} {incoming} → Draft · {num(ranked)} ranked {ranked === 1 ? "query" : "queries"} checked</p>
      {changes.slice(0, 5).map((r) => (
        <div className="[overflow-wrap:anywhere] mt-2" key={r.country + "|" + r.term}>
          <strong><bdi>{r.term}</bdi></strong> · {r.country} · #{r.rank} · {r.live}% → {r.incoming}% → {r.proposed}%
          {r.vsLive && <p>Against live · <bdi>{describe(r.vsLive)}</bdi></p>}
          {r.vsIncoming && <p>Against {other.toLowerCase()} · <bdi>{describe(r.vsIncoming)}</bdi></p>}
          {!r.vsLive && !r.vsIncoming && <p>Draft restores wording · {incoming} · <bdi>{describe(r.incomingLoss)}</bdi></p>}
        </div>
      ))}
      {changes.length > 0 && (
        <>
          <p className="my-2">Percentages show word coverage using current workspace samples. A country rank cannot identify the language or predict downloads.</p>
          {changes.length > 5 && <p>Showing 5 of {num(changes.length)} changes.</p>}
          <button className={s.btn} onClick={download}>Export wording check</button>
        </>
      )}
    </section>
  );
}
