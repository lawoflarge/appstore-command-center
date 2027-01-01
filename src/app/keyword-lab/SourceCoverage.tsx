import { useState } from "react";
import { addDays, berlinTime } from "@/lib/dates";
import type { App, Results } from "@/lib/keyword-lab/contract";
import { exportCSV, Limit, num, request } from "./common";
import s from "./lab.module.css";

type Report = Results["sourceCoverage"];

function appWeeks(n: number) {
  return num(n) + (n === 1 ? " app week" : " app weeks");
}

function download({ apple, google }: Report) {
  const csv: (string | number | null)[][] = [[
    "Apple ID", "Report", "From", "Through", "Source or path", "Disclosed first downloads", "Disclosed Apple page views",
    "Web impressions", "Web clicks", "AI impressions", "AI clicks", "Disclosed queries",
  ]];
  if (apple) for (const a of apple.disclosures) {
    for (const point of a.weekly) {
      csv.push([a.appId, "Apple weekly", point.week, addDays(point.week, 6), a.label,
        point.downloads, point.views, null, null, null, null, null]);
    }
  }
  if (google) for (const p of google.pages) {
    csv.push([p.appId, "Google page (PT)", google.from, google.through, p.path, null, null,
      p.web?.impressions ?? null, p.web?.clicks ?? null, p.ai?.impressions ?? null, p.ai?.clicks ?? null, p.queries]);
  }
  exportCSV("portfolio-source-evidence", csv);
}

function Evidence({ report, apps }: { report: Report; apps: App[] }) {
  const { apple, google } = report;
  const [shown, show] = useState(5);
  const names = new Map(apps.filter(a => !a.hidden).map(a => [a.id, a.name]));
  if (names.size !== report.apps || !report.visibleIds || report.visibleIds.some(id => !names.has(id))) {
    return <p role="alert">Your portfolio changed. Reload Keyword Lab to compare the latest apps.</p>;
  }
  return <div className={s.stack}>
    <p className={s.note}>Each source has its own dates and coverage. A dash means unavailable.
      A website click cannot identify a first download. Keep each row separate.</p>
    {!apple ? <p>No eligible Apple referral snapshot.</p> : <section className={s.stack}>
      <div>
        <h3>Which sources did Apple name?</h3>
        <p>Apple weeks · {apple.from} to {apple.through} · {num(apple.checkedApps)} of {num(report.apps)} apps checked</p>
        <p className={s.muted}>Verified Detailed files cover {num(apple.downloadWeeks)} of {num(apple.eligibleWeeks)} app weeks for first downloads
          {" "}and {num(apple.viewWeeks)} of {num(apple.eligibleWeeks)} for page views across all page types.</p>
        {!!apple.disclosures.length && <p>Tracked sources appeared in {appWeeks(apple.namedDownloads)} for downloads
          {" "}and {appWeeks(apple.namedViews)} for page views. Source totals below include only weeks with a disclosed count for that source.
          {" "}A campaign and referrer may overlap.</p>}
        {(apple.downloadTies > 0 || apple.viewTies > 0) && <p>Weeks excluded for conflicting reports · First downloads {apple.downloadTies} · Page views {apple.viewTies}</p>}
        <small>Last checked {berlinTime(apple.lastCheck)} in Berlin</small>
      </div>
      {!apple.disclosures.length && <p>{apple.viewWeeks || apple.downloadWeeks
        ? "Apple disclosed no tracked names in the available reports."
        : "No weekly reports were verified for these dates."}</p>}
      <ul className={s.sourceRows}>
        {apple.disclosures.map(a => <li key={a.appId + a.source}>
          <div>
            <strong>{a.label}</strong><br />
            <a href={"/app/" + a.appId + "?referrals=1#weekly-referrals"} target="_blank" rel="noopener noreferrer"
              aria-label={names.get(a.appId) + " weekly referrals"}>{names.get(a.appId)}</a>
            {a.from !== apple.from && <small> · From {a.from}</small>}
          </div>
          <dl>
            <div><dt>First downloads</dt><dd>{num(a.downloads)}</dd></div>
            <div><dt>Page views</dt><dd>{num(a.views)}</dd></div>
          </dl>
          <details>
            <summary>Weekly counts</summary>
            {a.weekly.map(point => <p key={point.week}>
              Week of {point.week} · First downloads {num(point.downloads)} · Views {num(point.views)}
            </p>)}
          </details>
        </li>)}
      </ul>
    </section>}
    {!google ? <p>No eligible Google snapshot.</p> : <section className={s.stack}>
      <div>
        <h3>Which pages showed up on Google?</h3>
        <p>{google.property} · {google.from} to {google.through} Pacific · Pages for {google.appsWithPages} of {report.apps} apps</p>
        <p className={s.muted}>Google includes AI features in Web. One search can show multiple pages.
          Pages with AI clicks appear first, then those with more Web impressions. Open a page report to check wording.</p>
        <small>Saved {berlinTime(google.exportedAt)} in Berlin</small>
      </div>
      <Limit total={google.pages.length} shown={shown} more={() => show(n => n + 15)}>
        <ul className={s.sourceRows}>
          {google.pages.slice(0, shown).map(p => <li key={p.path}>
            <div>
              <strong>{names.get(p.appId)}</strong><br />
              <a href={"/keyword-lab?appId=" + p.appId + "&view=google"} target="_blank" rel="noopener noreferrer">{p.path}</a>
              {p.queries !== null && <p><small>Disclosed queries · {num(p.queries)}</small></p>}
            </div>
            <dl>
              <div><dt>Web impressions</dt><dd>{num(p.web?.impressions)}</dd></div>
              <div><dt>Web clicks</dt><dd>{num(p.web?.clicks)}</dd></div>
              <div><dt>AI impressions</dt><dd>{num(p.ai?.impressions)}</dd></div>
              <div><dt>AI clicks</dt><dd>{num(p.ai?.clicks)}</dd></div>
            </dl>
          </li>)}
        </ul>
      </Limit>
    </section>}
    {!!(apple?.disclosures.length || google?.pages.length) &&
      <div><button className={s.btn} onClick={() => download(report)}>Export source evidence</button></div>}
  </div>;
}

export default function SourceCoverage({ apps }: { apps: App[] }) {
  const [result, setResult] = useState<Report>();
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  async function check() {
    setStatus("loading");
    try {
      setResult(await request("sourceCoverage", {}));
      setStatus("idle");
    } catch {
      setStatus("error");
    }
  }
  return <section className={s.stack}>
    <div className={s.spread}>
      <div>
        <h3>Referrals and AI search</h3>
        <p className={s.muted}>Saved Apple and Google reports for the full visible portfolio.</p>
      </div>
      {result ? <button className={s.btn} onClick={() => setResult(undefined)}>Close source comparison</button> :
        <button className={s.btn} disabled={status === "loading"} onClick={check}>
          {status === "loading" ? "Reading sources…" : status === "error" ? "Retry source comparison" : "Compare referral sources"}
        </button>}
    </div>
    {status === "error" && <p role="alert">Could not verify the saved reports. Try again later.</p>}
    {result && <Evidence report={result} apps={apps} />}
  </section>;
}
