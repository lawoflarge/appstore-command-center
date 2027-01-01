"use client";

import { useState } from "react";
import { referralSources } from "@/lib/intelligence/referral-sources";
import type { referralWeeks } from "@/lib/intelligence/referral-weeks";
import type { WeeklyReferralsResult } from "@/lib/sources/weekly-referrals";
import { tikTokUrl } from "@/lib/tiktok";
import { checkWeeklyReferrals } from "./actions";

const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const label = (n: number | null | undefined) => n == null
  ? <><span aria-hidden="true">—</span><span className="sr-only">Unknown</span></>
  : n.toLocaleString("en-US");

function Week({ start, end }: { start: string; end: string }) {
  return (
    <>
      <time dateTime={start}>{shortDate.format(new Date(start))}</time>
      {" – "}
      <time dateTime={end}>{shortDate.format(new Date(end))}, {end.slice(0, 4)}</time>
    </>
  );
}

function CopyTikTokLink({ url }: { url: string }) {
  const [copy, setCopy] = useState<"copied" | "manual">();

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setCopy("copied");
    } catch { setCopy("manual"); }
  }

  return (
    <>
      <button type="button" onClick={copyLink}
        className="min-h-11 w-full rounded-xl border border-black/20 bg-white/70 px-4 text-sm font-semibold sm:w-auto">
        Copy TikTok link
      </button>
      <span role="status" className="text-sm">
        {copy === "copied" && "TikTok link copied."}
        {copy === "manual" && "Select and copy the link below."}
      </span>
      {copy === "manual" && (
        <input aria-label="TikTok link" className="min-h-11 w-full min-w-0 select-all rounded-lg border border-black/20 bg-white px-2"
          readOnly value={url} onFocus={event => event.currentTarget.select()} />
      )}
    </>
  );
}

export function WeeklyReferrals({ appId, weeks, initiallyOpen = false }: {
  appId: string; weeks: ReturnType<typeof referralWeeks>; initiallyOpen?: boolean;
}) {
  const [response, setResponse] = useState<WeeklyReferralsResult | "stale" | null>();
  const detail = response === "stale" ? undefined : response;
  const [pending, setPending] = useState(false);
  const url = tikTokUrl(appId);
  const [latest, prior] = weeks;
  const delta = latest.apps != null && prior.apps != null ? latest.apps - prior.apps : null;
  const summary = delta == null ? "Comparison unavailable" : delta === 0 ? "No change from apps"
    : Math.abs(delta).toLocaleString("en-US") + (delta > 0 ? " more" : " fewer") + " from apps";
  const viewWeeks = weeks.filter(w => detail?.views?.[w.start]).length;
  const downloadWeeks = weeks.filter(w => detail?.downloads?.[w.start]).length;
  const tied = weeks.map(({ start, end }) => {
    const views = detail?.views?.[start] === null;
    const downloads = detail?.downloads?.[start] === null;
    return { start, end, views, downloads };
  }).filter(w => w.views || w.downloads);
  const visible = referralSources.filter(([key]) => weeks.some(({ start }) =>
    detail?.views?.[start]?.[key] != null || detail?.downloads?.[start]?.[key] != null));
  const hasData = visible.length > 0;

  async function check() {
    setPending(true);
    setResponse(undefined);
    try { setResponse(await checkWeeklyReferrals(appId, latest.start)); }
    catch { setResponse(null); }
    finally { setPending(false); }
  }

  return (
    <details id="weekly-referrals" open={initiallyOpen} className="glass mb-5 scroll-mt-4 px-4 py-3 sm:px-5">
      <summary className="cursor-pointer rounded text-sm font-semibold focus-visible:outline-2">
        Weekly referrals <span className="inline-block text-[var(--ink-2)]">· TikTok, ChatGPT &amp; more</span>
        <span className="block font-normal text-[var(--ink-2)] sm:ml-3 sm:inline-block">
          {summary} · {shortDate.format(new Date(latest.start))} – {shortDate.format(new Date(latest.end))}
        </span>
      </summary>
      <p className="mt-3 text-sm text-[var(--ink-2)]">
        First downloads for the last four Monday–Sunday weeks due from Apple. Weekly reports arrive on Fridays.
      </p>
      <table className="my-3 w-full table-fixed text-right text-xs tabular-nums sm:text-sm">
        <caption className="sr-only">Weekly first downloads by referral channel, newest first</caption>
        <thead>
          <tr>
            <th className="w-1/2 text-left" scope="col">Week</th>
            <th scope="col">Apps</th>
            <th scope="col">Web</th>
          </tr>
        </thead>
        <tbody>
          {weeks.map(({ start, end, apps, web }) => (
            <tr key={start} className="border-t border-black/10">
              <th className="py-2 text-left font-medium" scope="row"><Week start={start} end={end} /></th>
              <td>{label(apps)}</td>
              <td>{label(web)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mb-3 text-sm text-[var(--ink-2)]">
        Check TikTok, ChatGPT, Claude, Gemini, and Perplexity. Only sources Apple names in these weeks appear.
        App and web referrals are separate.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={pending}
          onClick={check} className="min-h-11 w-full rounded-xl bg-[var(--ink)] px-4 text-sm font-semibold text-white disabled:opacity-60 sm:w-auto">
          {pending ? "Checking Apple…" : detail ? "Refresh named sources" : "Check named sources"}
        </button>
        {url && <CopyTikTokLink url={url} />}
      </div>
      <div role="status" className="mt-3 text-sm">
        {response === "stale" && (
          <p>
            A new reporting week is due.{" "}
            <button type="button" className="min-h-11 font-semibold underline" onClick={() => window.location.reload()}>
              Reload this page
            </button>
          </p>
        )}
        {detail === null || (detail && detail.views === null && detail.downloads === null) ? (
          <p>Apple’s detailed reports could not be verified. Try again later.</p>
        ) : detail && (
          <>
            {!detail.views && <p>Page views are unavailable. Try again later.</p>}
            {!detail.downloads && <p>First downloads are unavailable. Try again later.</p>}
            {detail.views && !viewWeeks && !tied.some(w => w.views) &&
              <p>No weekly page view report covers these dates.</p>}
            {detail.downloads && !downloadWeeks && !tied.some(w => w.downloads) &&
              <p>No weekly download report covers these dates.</p>}
            {tied.map(({ start, end, views, downloads }) => (
              <p key={start}>
                <Week start={start} end={end} /> · Multiple reports share the latest processing date.
                {" "}{views && downloads ? "Page views and first downloads" : views ? "Page views" : "First downloads"} are unknown.
              </p>
            ))}
            {hasData && <p className="font-semibold">App Store page views and first downloads</p>}
            {(viewWeeks > 0 || downloadWeeks > 0) && (
              <p className="text-[var(--ink-2)]">
                Verified weeks · Views {viewWeeks}/{weeks.length} · First downloads {downloadWeeks}/{weeks.length}
              </p>
            )}
            {!hasData && (viewWeeks > 0 || downloadWeeks > 0) &&
              <p>Apple disclosed no counts for these sources in the verified reports.</p>}
          </>
        )}
      </div>
      {detail && hasData && (
        <div className="mt-3 grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
          {weeks.map(({ start, end }) => (
            <table key={start} className="w-full table-fixed text-right text-xs tabular-nums">
              <caption className="pb-2 text-left text-sm font-medium"><Week start={start} end={end} /></caption>
              <thead className="text-[var(--ink-2)]">
                <tr>
                  <th scope="col" className="w-[40%] text-left">Source</th>
                  <th scope="col" className="w-[25%]">Views</th>
                  <th scope="col">First downloads</th>
                </tr>
              </thead>
              <tbody>
                {visible.map(([key, name]) => (
                  <tr key={key} className="border-t border-black/10">
                    <th scope="row" className="py-1.5 text-left font-medium">{name}</th>
                    <td>{label(detail.views?.[start]?.[key])}</td>
                    <td>{label(detail.downloads?.[start]?.[key])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>
      )}
      <p className="mt-3 text-sm text-[var(--ink-2)]">
        Views include repeat visits across all App Store page types, including product and developer pages.
        TikTok link counts can overlap app and web referrals.
        Source counts can already be included in Apps and Web. Don’t add them together.
        Manual App Store searches can’t identify the referring service. Apple applies privacy thresholds and noise.
        A dash means unknown, including withheld counts and incomplete weeks.
      </p>
    </details>
  );
}
