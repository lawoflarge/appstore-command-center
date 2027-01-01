import { useEffect, useState } from "react";
import { BERLIN_TIME_ZONE } from "@/lib/dates";
import DraftChecks from "./DraftChecks";
import { draftComparison } from "@/lib/keyword-lab/release-check";
import type { Results, Workspace } from "@/lib/keyword-lab/contract";
import type { Proposal } from "@/lib/keyword-lab/proposals";
import { exportCSV, language, message, num, request } from "./common";
import s from "./lab.module.css";

const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: BERLIN_TIME_ZONE, month: "short", day: "numeric", year: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const stamp = (iso: string) => clock.format(new Date(iso));

function download(p: Proposal) {
  const values: (string | number | null)[][] = [[
    "Apple ID", "Proposed version", "Build", "Revision", "Saved UTC", "Locale", "Store copy checked UTC", "Prior version", "Prior name",
    "Prior subtitle", "Prior keywords", "Proposed name", "Proposed subtitle", "Proposed keywords",
    "Country", "Query", "Query checked UTC", "Catalog rank", "Results", "Difficulty", "Estimated priority", "Confidence",
  ]];
  for (const { locale, before, proposed, queries } of p.rows) {
    for (const q of queries.length ? queries : [null]) {
      values.push([
        p.appId, p.version, p.build, p.revision, p.recorded, locale, p.checkedAt, p.baseline, before?.name ?? null,
        before?.subtitle ?? null, before?.keywords ?? null, proposed.name, proposed.subtitle, proposed.keywords,
        q?.country ?? null, q?.term ?? null, q?.checkedAt ?? null, q?.rank ?? null, q?.returned ?? null,
        q?.difficulty ?? null, q?.priority ?? null, q?.confidence ?? null,
      ]);
    }
  }
  exportCSV("proposal-" + p.appId + "-" + p.revision.slice(0, 10), values);
}

type Props = { data: Workspace; locale: string };

function Snapshot({ data, locale }: Props) {
  const appId = data.id;
  const [revision, choose] = useState<string>();
  const [languageCode, changeLanguage] = useState(locale);
  const [page, setPage] = useState<Results["proposals"]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    request("proposals", { appId, revision }, signal)
      .then((result) => { if (!signal.aborted) setPage(result); })
      .catch((e) => { if (!signal.aborted) setError(message(e)); });
    return () => controller.abort();
  }, [appId, revision]);

  if (error) return <p role="alert" className={s.alert}>{error} Reopen proposals to retry.</p>;
  if (!page) return <p role="status">Loading private proposals…</p>;
  const p = page.selected;
  if (!p) return <p className={s.note}>No saved proposals for this app.</p>;
  const pending = revision !== undefined && p.revision !== revision;
  const row = p.rows.find((r) => r.locale === languageCode) ?? p.rows[0];
  return (
    <article className={`glass ${s.panel} ${s.stack}`}>
      <header className={s.spread}>
        <h3>Private iOS proposal</h3>
        <button className={s.btn} disabled={pending} onClick={() => download(p)}>Export all {p.rows.length} locales</button>
      </header>
      <p className={s.muted}>Saved for comparison. Check Apple’s release status separately. All times are in Berlin.</p>
      <div className={s.filters}>
        <label>Saved revision
          <select value={revision ?? p.revision} onChange={(e) => choose(e.target.value)}>
            {page.revisions.map((r) => <option key={r.revision} value={r.revision}>
              {r.version} ({r.build}) · {stamp(r.recorded)} · {r.revision.slice(0, 8)}
            </option>)}
          </select>
        </label>
        <label>Proposal language
          <select value={row.locale} disabled={pending} onChange={(e) => changeLanguage(e.target.value)}>
            {p.rows.map((r) => <option key={r.locale} value={r.locale}>{language(r.locale)} · {r.locale}</option>)}
          </select>
        </label>
      </div>
      {pending ? <p role="status">Loading saved revision…</p> : <>
        <DraftChecks report={draftComparison(data, "IOS", [{ ...row.proposed, locale: row.locale }])} />
        <Evidence proposal={p} row={row} />
      </>}
    </article>
  );
}

function Evidence({ proposal: p, row }: { proposal: Proposal; row: Proposal["rows"][number] }) {
  const queries = [...row.queries].sort((a, b) =>
    (a.rank ?? Infinity) - (b.rank ?? Infinity) || (b.priority ?? -1) - (a.priority ?? -1),
  );
  return (
    <>
      <dl className={s.keywordPair}>
        {[row.before, row.proposed].map((copy, i) => (
          <div key={i}>
            <dt className={s.muted}>
              {i ? "Proposed copy" : ["Store copy", p.baseline, stamp(p.checkedAt)].filter(Boolean).join(" · ")}
            </dt>
            {copy ? <dd lang={row.locale}>
              <strong dir="auto">{copy.name}</strong>
              <p dir="auto">{copy.subtitle}</p>
              <p dir="auto">{copy.keywords}</p>
            </dd> : <dd>No prior listing</dd>}
          </div>
        ))}
      </dl>
      {queries.length ? (
        <>
          <div className={s.wrap} role="region" aria-label="Saved catalog positions" tabIndex={0}>
            <table>
              <thead><tr>{["Query", "Market", "Catalog rank", "Difficulty", "Priority", "Confidence", "Checked"].map(
                (label) => <th scope="col" key={label}>{label}</th>,
              )}</tr></thead>
              <tbody>{queries.map((q) => (
                <tr key={q.country + "|" + q.term}>
                  <th scope="row" dir="auto">{q.term}</th><td>{q.country}</td>
                  <td>{q.rank ? q.rank + " of " + q.returned : q.returned ? "Outside first " + q.returned : "No results"}</td>
                  <td>{num(q.difficulty)}</td><td>{num(q.priority)}</td><td>{q.confidence ?? "—"}</td><td>{stamp(q.checkedAt)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <p className={s.muted}>Positions come from public samples. Difficulty and priority are estimates from 0 to 100. A dash means unknown.</p>
        </>
      ) : <p className={s.muted}>No saved searches for this language.</p>}
    </>
  );
}

export default function Proposals({ data, locale }: Props) {
  const [open, toggle] = useState(false);
  return (
    <>
      <div><button className={s.btn} aria-expanded={open} onClick={() => toggle(!open)}>
        {open ? "Hide private proposals" : "Show private proposals"}
      </button></div>
      {open && <Snapshot key={data.id} data={data} locale={locale} />}
    </>
  );
}
