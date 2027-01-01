import { Fragment, useEffect, useState } from "react";
import type { Workspace } from "@/lib/keyword-lab/contract";
import type { Outcome } from "@/lib/keyword-lab/outcomes";
import { language, message, num, request } from "./common";
import Proposals from "./Proposals";
import ReleasePositions from "./ReleasePositions";
import s from "./lab.module.css";

function Comparison({ label, before, after }: { label: string; before: number | null; after: number | null }) {
  const change = before == null || after == null ? null : after - before;
  return (
    <div>
      <dt className={s.muted}>{label}</dt>
      <dd className={s.row}>
        <span aria-hidden="true">
          {num(before)} → <strong>{num(after)}</strong>
        </span>
        <span className="sr-only">
          Before {before === null ? "unavailable" : num(before)}. After {after === null ? "unavailable" : num(after)}.
        </span>
        {change !== null && (
          <span className={change > 0 ? s.up : change < 0 ? s.down : s.muted}>
            {change === 0 ? "No change" : (change > 0 ? "+" : "") + num(change)}
          </span>
        )}
      </dd>
    </div>
  );
}

function Keywords({ text, other, added, locale }: { text: string; other: string; added: boolean; locale: string }) {
  const unchanged = new Set(other.split(",").map((term) => term.trim()));
  const Mark = added ? "ins" : "del";
  return (
    <div>
      <dt className={s.muted}>{added ? "After" : "Before"}</dt>
      <dd dir="auto" lang={locale}>
        {text
          ? text.split(",").map((term, i) => (
              <Fragment key={i}>
                {i > 0 && ","}
                {unchanged.has(term.trim()) ? term : <Mark>{term}</Mark>}
              </Fragment>
            ))
          : "—"}
      </dd>
    </div>
  );
}

function Release({ row, appId }: { row: Outcome; appId: string }) {
  return (
    <article className={`glass ${s.panel} ${s.stack}`}>
      <header className={s.spread}>
        <h3>
          Version {row.baseline} → {row.version}
        </h3>
        <div className={s.row}>
          <span className={s.badge}>{row.status.replaceAll("_", " ").toLowerCase()}</span>
          <small>{row.release ? "Released " + row.release : "Release date pending"}</small>
        </div>
      </header>
      {row.windows.map(({ days, through, before, after, overlap }) => (
        <dl className={s.window} key={days}>
          <div>
            <dt>
              <strong>{days} days</strong>
            </dt>
            <dd className={s.muted}>{through ? "Through " + through : "Pending"}</dd>
          </div>
          <Comparison label="First downloads" before={before.downloads} after={after.downloads} />
          <Comparison label="Impressions" before={before.impressions} after={after.impressions} />
          {(before.pages || after.pages) && (
            <>
              <Comparison label="No page" before={before.pages?.list ?? null} after={after.pages?.list ?? null} />
              <Comparison label="Product page" before={before.pages?.product ?? null} after={after.pages?.product ?? null} />
              <Comparison label="Other pages" before={before.pages?.other ?? null} after={after.pages?.other ?? null} />
            </>
          )}
          {overlap && (
            <div className={s.alert}>
              <dt className="sr-only">Caution</dt>
              <dd>Another release overlaps this comparison.</dd>
            </div>
          )}
        </dl>
      ))}
      {row.canComparePositions && row.release && (
        <ReleasePositions appId={appId} version={row.version} release={row.release} baseline={row.baseline} />
      )}
      {row.caveats.length > 0 && (
        <ul className={s.note}>
          {row.caveats.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
      <details className={s.changes}>
        <summary>
          Keyword changes · {row.changes.length} {row.changes.length === 1 ? "locale" : "locales"}
        </summary>
        {row.changes.map(({ locale, before, after, reason }) => (
          <section key={locale}>
            <strong>
              {language(locale)} <small>{locale}</small>
            </strong>
            <dl className={s.keywordPair}>
              <Keywords text={before} other={after} locale={locale} added={false} />
              <Keywords text={after} other={before} locale={locale} added />
            </dl>
            {reason && <p>{reason}</p>}
          </section>
        ))}
      </details>
    </article>
  );
}

export default function Outcomes({ data, locale }: { data: Workspace; locale: string }) {
  const appId = data.id;
  const [rows, setRows] = useState<Outcome[]>();
  const [error, setError] = useState("");
  const [revision, reload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setRows(undefined);
    setError("");
    request("outcomes", { appId }, signal)
      .then((result) => {
        if (!signal.aborted) setRows(result);
      })
      .catch((e) => {
        if (!signal.aborted) setError(message(e));
      });
    return () => controller.abort();
  }, [appId, revision]);

  return (
    <section className={s.stack}>
      <div className={s.spread}>
        <h2>App Store Search · All storefronts</h2>
        <button className={s.btn} disabled={!rows && !error} onClick={() => reload((n) => n + 1)}>
          {error ? "Try again" : "Refresh outcomes"}
        </button>
      </div>
      <Proposals data={data} locale={locale} />
      {error ? (
        <p role="alert" className={s.alert}>
          {error}
        </p>
      ) : !rows ? (
        <p role="status">Loading release history…</p>
      ) : rows.length === 0 ? (
        <p className={s.note}>No keyword changes recorded for this app yet.</p>
      ) : (
        <>
          <p className={s.muted}>
            App-wide totals include all platforms. Each comparison excludes the iOS release day (UTC). A dash means data is
            unavailable. The page breakdown shows where Apple recorded first downloads. “No page” includes downloads
            from search results. The breakdown appears only for windows with complete page data.
            Small samples, seasonality and other changes can shift these totals. They cannot isolate
            the effect of a keyword or language.
          </p>
          {rows.map((row, i) => (
            <Release key={[appId, row.version, row.release, row.baseline, i].join("/")} appId={appId} row={row} />
          ))}
        </>
      )}
    </section>
  );
}
