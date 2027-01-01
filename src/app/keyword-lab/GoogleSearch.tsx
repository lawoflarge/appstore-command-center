import { useEffect, useState } from "react";
import { berlinTime } from "@/lib/dates";
import type { Results } from "@/lib/keyword-lab/contract";
import { exportCSV, message, num, request } from "./common";
import s from "./lab.module.css";

type Report = NonNullable<Results["googleSearch"]>;
type Period = Report["current"];
type Page = Period["pages"][number];
type Props = { appId: string; name: string; busy: boolean; prepare: (term: string) => void };

function download(report: Report) {
  const values: (string | number | null)[][] = [[
    "App", "Property", "From (PT)", "Through (PT)", "Scope", "Path", "Source", "Web query",
    "Impressions", "Clicks", "Average Web position", "Snapshot (UTC)",
  ]];
  for (const p of [report.previous, report.current]) {
    if (!p) continue;
    const add = (path: string, scope: string, source: string, row: Period["ai"], term = "", position: number | null = null) => {
      if (row) values.push([report.appId, report.property, p.from, p.through, scope, path, source, term,
        row.impressions, row.clicks, position, report.exportedAt]);
    };
    add("", "Property", "Web", p.web);
    add("", "Property", "AI features", p.ai);
    for (const page of p.pages) {
      add(page.path, "Page", "Web", page.web, "", page.web?.position);
      add(page.path, "Page", "AI features", page.ai);
      for (const q of page.queries ?? []) add(page.path, "Page query", "Web", q, q.term, q.position);
    }
  }
  exportCSV("google-search-" + report.appId + "-" + report.current.through, values);
}

function Metrics({ current, previous, compare }: { current?: Period | Page; previous?: Period | Page; compare: boolean }) {
  const fields = [
    ["Web impressions", current?.web?.impressions, previous?.web?.impressions],
    ["Web clicks", current?.web?.clicks, previous?.web?.clicks],
    ["AI impressions", current?.ai?.impressions, previous?.ai?.impressions],
    ["AI clicks", current?.ai?.clicks, previous?.ai?.clicks],
  ] as const;
  return <dl className={s.kpis}>
    {fields.map(([label, after, before]) => (
      <div key={label}>
        <dt>{label}</dt>
        <dd><strong>{num(after)}</strong>{compare && <small>Previous {num(before)}</small>}</dd>
      </div>
    ))}
  </dl>;
}

function Queries({ current, previous, busy, prepare }: {
  current?: Page; previous?: Page; busy: boolean; prepare: Props["prepare"];
}) {
  const terms = new Set([...(current?.queries ?? []), ...(previous?.queries ?? [])].map(q => q.term));
  if (!terms.size) return <p className={s.muted}>No page-specific Web queries available.</p>;
  return <div className={s.stack}>
    <h3>Searches that showed this page</h3>
    <p className={s.muted}>Only disclosed Web queries for this URL. Google does not identify AI prompts here.
      Prepare a phrase in Rankings to review it before any App Store search.</p>
    <div className={s.wrap}>
      <table>
        <thead><tr>
          <th>Web query</th><th>Impressions</th><th>Clicks</th><th>Avg. position</th><th>Check wording</th>
        </tr></thead>
        <tbody>
          {[...terms].map(term => {
            const now = current?.queries?.find(q => q.term === term);
            const before = previous?.queries?.find(q => q.term === term);
            return <tr key={term}>
              <th scope="row" className={s.term}><bdi>{term}</bdi></th>
              {(["impressions", "clicks", "position"] as const).map(field => (
                <td key={field}>{num(now?.[field])}{previous?.queries && <><br /><small>Previous {num(before?.[field])}</small></>}</td>
              ))}
              <td>{term.length <= 80 && !/[,，]/u.test(term) && /[\p{L}\p{N}]/u.test(term) && (
                <button className={s.chip} disabled={busy} onClick={() => prepare(term)}
                  aria-label={`Prepare ${term} in Rankings`}>Prepare</button>
              )}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
  </div>;
}

function Evidence({ report, name, prepare, busy }: Omit<Props, "appId"> & { report: Report }) {
  const { current, previous, sensitivity } = report;
  const paths = new Set([...current.pages, ...(previous?.pages ?? [])].map(p => p.path));
  return <section className={s.stack}>
    <div className={s.spread}>
      <h2>Google Search for {name}</h2>
      <button className={s.btn} onClick={() => download(report)}>Export Google CSV</button>
    </div>
    <div>
      <p>Worldwide · {current.from} to {current.through}
        {previous && <> · Previous {previous.from} to {previous.through}</>}</p>
      <p className={s.muted}>Google Search Console · Pacific dates · Saved {berlinTime(report.exportedAt)} in Berlin.
        The selected App Store market does not filter this report.</p>
    </div>
    <p className={s.note}>AI features are included in Web. A dash means Google did not report a value in this export.
      Clicks lead to a website. They do not establish downloads.</p>
    {report.candidate && <article className={`glass ${s.panel} ${s.stack}`}>
      <h3>Which search could this page answer sooner?</h3>
      <p><strong><bdi>{report.candidate.term}</bdi></strong> showed {num(report.candidate.impressions)} times at an average Web position of {num(report.candidate.position)}, with no clicks.
        Compare the title and first sentence on <bdi>{report.candidate.path}</bdi> with this wording before testing a change.</p>
      <small>Most impressions among this app’s disclosed page queries with at least 10 impressions, no clicks and an average position of 10 or better. This is a review suggestion.</small>
    </article>}
    {!paths.size && <p>No app page was reported in these exports. Traffic is unknown.</p>}
    {[...paths].map(path => {
      const now = current.pages.find(p => p.path === path);
      const old = previous?.pages.find(p => p.path === path);
      return <article key={path} className={`glass ${s.panel} ${s.stack}`}>
        <div className={s.spread}>
          <h3><a className={s.link} href={`https://lawoflarge.app${path}`} target="_blank" rel="noreferrer">{path}</a></h3>
          <small>Avg. Web position {num(now?.web?.position)}{previous && <> · Previous {num(old?.web?.position)}</>}</small>
        </div>
        <Metrics current={now} previous={old} compare={!!previous} />
        <Queries current={now} previous={old} prepare={prepare} busy={busy} />
      </article>;
    })}
    <article className={`glass ${s.panel} ${s.stack}`}>
      <h3>Entire directory · {report.property}</h3>
      <Metrics current={current} previous={previous ?? undefined} compare={!!previous} />
      <p className={s.muted}>Google counts the property once when several pages appear in the same result.
        Page impressions can add up to more than the site total. This report excludes separate app websites.</p>
      {sensitivity && <div className={s.stack}>
        <h3>How much did the busiest two-day stretch matter?</h3>
        <p>In the previous period, {sensitivity.from} and {sensitivity.through} accounted for {num(sensitivity.previousRemoved)} Web impressions.
          The same weekdays four weeks later, {sensitivity.matchedFrom} and {sensitivity.matchedThrough}, had {num(sensitivity.currentRemoved)}.</p>
        <p className={s.note}>Across the other 26 days, Web impressions went from {num(sensitivity.previousRemaining)} to {num(sensitivity.currentRemaining)}.
          This check leaves the reported totals above unchanged.</p>
      </div>}
      <a className={s.link} target="_blank" rel="noreferrer" href="https://support.google.com/webmasters/answer/16984139">
        How Google counts AI features
      </a>
    </article>
  </section>;
}

export default function GoogleSearch({ appId, ...props }: Props) {
  const [report, setReport] = useState<Results["googleSearch"]>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    request("googleSearch", { appId }, signal)
      .then(data => {
        if (data && data.appId !== appId) throw Error("App selection changed.");
        if (!signal.aborted) setReport(data);
      })
      .catch(e => { if (!signal.aborted) setError(message(e)); });
    return () => controller.abort();
  }, [appId, attempt]);
  if (error) return <div className={s.row}>
    <p role="alert" className={s.alert}>{error}</p>
    <button className={s.btn} onClick={() => { setError(""); retry(n => n + 1); }}>Try again</button>
  </div>;
  if (report === undefined) return <p role="status">Loading saved Google evidence…</p>;
  if (report === null) return <p className={s.note}>No eligible Google Search Console snapshot for this app.</p>;
  return <Evidence report={report} {...props} />;
}
