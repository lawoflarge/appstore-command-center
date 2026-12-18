"use client";

import { useState } from "react";
import type { referralWeeks } from "@/lib/intelligence/referral-weeks";
import { checkWeeklyReferrals } from "./actions";

const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const label = (n: number | null | undefined) => n == null
  ? <><span aria-hidden="true">—</span><span className="sr-only">Unknown</span></>
  : n.toLocaleString("en-US");

export function WeeklyReferrals({ appId, weeks }: {
  appId: string; weeks: ReturnType<typeof referralWeeks>;
}) {
  const [detail, setDetail] = useState<Record<string, number> | null>();
  const [pending, setPending] = useState(false);
  const [latest, prior] = weeks;
  const delta = latest.apps != null && prior.apps != null ? latest.apps - prior.apps : null;
  const summary = delta == null ? "Comparison unavailable" : delta === 0 ? "No change from apps"
    : Math.abs(delta).toLocaleString("en-US") + (delta > 0 ? " more" : " fewer") + " from apps";

  async function check() {
    setPending(true);
    try { setDetail(await checkWeeklyReferrals(appId)); }
    catch { setDetail(null); }
    finally { setPending(false); }
  }

  return (
    <details className="glass mb-5 px-4 py-3 sm:px-5">
      <summary className="cursor-pointer rounded text-sm font-semibold focus-visible:outline-2">
        Weekly referrals
        <span className="ml-2 inline-block font-normal text-[var(--ink-2)]">{summary} · {shortDate.format(new Date(latest.start))} – {shortDate.format(new Date(latest.end))}</span>
      </summary>
      <p className="mt-3 text-sm text-[var(--ink-2)]">
        First downloads for the four Monday–Sunday weeks due from Apple. Apple releases these reports on Fridays.
      </p>
      <table className="my-3 w-full table-fixed text-right text-xs tabular-nums sm:text-sm">
        <caption className="sr-only">Weekly first downloads by referral channel, newest first</caption>
        <thead>
          <tr>
            <th className="w-[36%] text-left" scope="col">Week</th>
            <th scope="col">Apps</th>
            <th scope="col">Web</th>
            {detail && <th className="w-[27%]" scope="col">ChatGPT</th>}
          </tr>
        </thead>
        <tbody>
          {weeks.map(({ start, end, apps, web }) => (
            <tr key={start} className="border-t border-black/10">
              <th className="py-2 text-left font-medium" scope="row">
                <time dateTime={start}>{shortDate.format(new Date(start))}</time>
                {" – "}
                <time dateTime={end}>{shortDate.format(new Date(end))}, {end.slice(0, 4)}</time>
              </th>
              <td>{label(apps)}</td>
              <td>{label(web)}</td>
              {detail && <td>{label(detail[start])}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={pending}
          onClick={check} className="min-h-11 rounded-xl bg-[var(--ink)] px-4 text-sm font-semibold text-white disabled:opacity-60">
          {pending ? "Checking Apple…" : detail ? "Refresh ChatGPT counts" : "Check ChatGPT referrals"}
        </button>
        <span role="status" className="text-sm">
          {detail === null && "Apple’s detailed report could not be verified. Try again later."}
          {detail && (weeks.some(w => detail[w.start])
            ? "ChatGPT counts added to the table." : "No ChatGPT count disclosed for these weeks.")}
        </span>
      </div>
      <p className="mt-3 text-sm text-[var(--ink-2)]">
        ChatGPT referrals overlap the Apps column. Adding both would double count downloads.
        Apple applies privacy thresholds and noise. A dash means unknown, including incomplete weeks and withheld counts. Weekly figures can appear before daily totals are complete.
      </p>
    </details>
  );
}
