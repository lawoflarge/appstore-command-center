"use client";

import { useState } from "react";
import type { referralWeeks } from "@/lib/intelligence/referral-weeks";
import type { WeeklyReferralsResult } from "@/lib/sources/weekly-referrals";
import { tikTokUrl } from "@/lib/tiktok";
import { checkWeeklyReferrals } from "./actions";

const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const label = (n: number | null | undefined) => n == null
  ? <><span aria-hidden="true">—</span><span className="sr-only">Unknown</span></>
  : n.toLocaleString("en-US");

const sources = [
  ["tiktokApp", "TikTok app"],
  ["tiktokWeb", "TikTok web"],
  ["tiktokLink", "TikTok link"],
  ["chatGPT", "ChatGPT app"],
] as const;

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
  const [detail, setDetail] = useState<WeeklyReferralsResult | null>();
  const [pending, setPending] = useState(false);
  const url = tikTokUrl(appId);
  const [latest, prior] = weeks;
  const delta = latest.apps != null && prior.apps != null ? latest.apps - prior.apps : null;
  const summary = delta == null ? "Comparison unavailable" : delta === 0 ? "No change from apps"
    : Math.abs(delta).toLocaleString("en-US") + (delta > 0 ? " more" : " fewer") + " from apps";
  const hasViews = detail?.views && weeks.some(w => detail.views?.[w.start]);
  const hasDownloads = detail?.downloads && weeks.some(w => detail.downloads?.[w.start]);
  const hasData = detail && weeks.some(({ start }) => sources.some(([key]) =>
    detail.views?.[start]?.[key] != null || detail.downloads?.[start]?.[key] != null));

  async function check() {
    setPending(true);
    setDetail(undefined);
    try { setDetail(await checkWeeklyReferrals(appId)); }
    catch { setDetail(null); }
    finally { setPending(false); }
  }

  return (
    <details id="weekly-referrals" open={initiallyOpen} className="glass mb-5 scroll-mt-4 px-4 py-3 sm:px-5">
      <summary className="cursor-pointer rounded text-sm font-semibold focus-visible:outline-2">
        Weekly referrals <span className="inline-block text-[var(--ink-2)]">· TikTok &amp; ChatGPT</span>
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
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={pending}
          onClick={check} className="min-h-11 w-full rounded-xl bg-[var(--ink)] px-4 text-sm font-semibold text-white disabled:opacity-60 sm:w-auto">
          {pending ? "Checking Apple…" : detail ? "Refresh TikTok & ChatGPT" : "Check TikTok & ChatGPT"}
        </button>
        {url && <CopyTikTokLink url={url} />}
      </div>
      <div role="status" className="mt-3 text-sm">
        {detail === null || (detail && detail.views === null && detail.downloads === null) ? (
          <p>Apple’s detailed reports could not be verified. Try again later.</p>
        ) : detail && (
          <>
            {!detail.views && <p>Page views are unavailable. Try again later.</p>}
            {!detail.downloads && <p>First downloads are unavailable. Try again later.</p>}
            {detail.views && !hasViews && <p>No weekly page view report covers these dates.</p>}
            {detail.downloads && !hasDownloads && <p>No weekly download report covers these dates.</p>}
            {hasData && <p className="font-semibold">App Store page views and first downloads</p>}
            {!hasData && (hasViews || hasDownloads) &&
              <p>Apple disclosed no TikTok or ChatGPT counts in the available reports.</p>}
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
                {sources.map(([key, name]) => (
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
        Manual App Store searches can’t be traced back to TikTok. Apple applies privacy thresholds and noise.
        A dash means unknown, including withheld counts and incomplete weeks.
      </p>
    </details>
  );
}
