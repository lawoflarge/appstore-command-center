import { competitionSummary } from "@/lib/keyword-lab/competitor-summary";
import type { PositionReport } from "@/lib/keyword-lab/release-positions";
import { num } from "./common";
import s from "./lab.module.css";

type Row = PositionReport["rows"][number];

export function TopTenContext({ rows }: { rows: Row[] }) {
  const { compared, rechecked, sustainedExits, soleExit, oneOtherExit, repeatedEntrant: app } = competitionSummary(rows);
  if (!compared) return null;
  return (
    <details className={s.note + " " + s.peerDetails}>
      <summary>Who else moved in the top ten?</summary>
      <p>Identities available for {num(compared)} of {num(rows.length)} filtered searches. {num(rechecked)} had three complete lists.</p>
      {sustainedExits > 0 && <p>
        Only our app left in {num(soleExit)} of {num(sustainedExits)} searches where it stayed out twice.
        {oneOtherExit > 0 && <> In {num(oneOtherExit)} more, one other app also left.</>} This compares the original list with the latest one.
      </p>}
      {app && <p>
        For “<bdi dir="auto">{app.term}</bdi>”, <strong><bdi dir="auto">{app.name}</bdi></strong> entered and stayed in {num(app.markets)} of {num(app.eligible)} storefronts.
        {app.eligibleExits > 0 && <> That includes {num(app.exits)} of {num(app.eligibleExits)} where our app stayed out twice.</>}
        {app.eligibleHeld > 0 && <> The same figure is {num(app.held)} of {num(app.eligibleHeld)} where our app stayed in the top ten.</>}
      </p>}
      <p className={s.muted}>Matches use Apple IDs, even when titles differ by language. The same app must appear on both later checks to count as a repeat entrant. Shared movement cannot prove displacement or explain downloads.</p>
    </details>
  );
}

export function OtherApps({ row }: { row: Row }) {
  const c = row.competition;
  if (!c) return null;
  const kept = <>{c.retained} of {c.original} other apps stayed in the latest top ten</>;
  return <div className={s.peers}>
    <dt className={s.muted}>Other apps</dt>
    <dd>{!c.entrants.length ? kept : (
      <details>
        <summary>{kept}</summary>
        <small>New since the baseline · {c.rechecked ? "prior check → latest check" : "latest check only"}</small>
        {c.entrants.map(app => (
          <p key={app.id}>
            <a href={"https://apps.apple.com/" + row.country.toLowerCase() + "/app/id" + app.id}
              target="_blank" rel="noopener noreferrer"><bdi dir="auto">{app.name}</bdi></a>
            {" "}· {app.priorRank !== null ? "#" + app.priorRank + " → " : c.rechecked ? "Outside top ten → " : ""}#{app.rank}
          </p>
        ))}
      </details>
    )}</dd>
  </div>;
}
