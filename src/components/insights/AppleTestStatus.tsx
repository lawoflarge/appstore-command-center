"use client";

import { useState } from "react";
import { checkPageTest } from "@/app/insights/actions";
import { BERLIN_TIME_ZONE } from "@/lib/dates";
import type { ApplePageTest, ApplePageTestState } from "@/lib/sources/apple-page-test";

const labels: Record<ApplePageTestState, string> = {
  PREPARE_FOR_SUBMISSION: "Draft",
  READY_FOR_REVIEW: "Ready for review",
  WAITING_FOR_REVIEW: "Waiting for review",
  IN_REVIEW: "In review",
  ACCEPTED: "Accepted",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  COMPLETED: "Completed",
  STOPPED: "Stopped",
};

const berlin = new Intl.DateTimeFormat("en-US", {
  timeZone: BERLIN_TIME_ZONE, month: "short", day: "numeric", year: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function Result({ snapshot }: { snapshot: ApplePageTest | null }) {
  if (!snapshot) return <>Apple test status unavailable. Check App Store Connect before making changes.</>;
  const { checkedAt, test } = snapshot;
  const status = test?.running ? "Running at last check" : test && labels[test.state];
  const outcome = test && (test.running || test.state === "COMPLETED" || test.state === "STOPPED");
  return (
    <>
      {test ? (
        <div className="break-words">
          <strong>{test.name}</strong> · {status}
          {test.running && test.endDate && (
            <> · {test.trafficProportion}% assigned to treatments · Scheduled end {berlin.format(new Date(test.endDate))} Berlin</>
          )}
          {test.state === "APPROVED" && !test.running && <> · Activity unconfirmed</>}
          {outcome && <div>Check treatment results in App Store Connect before changing the listing.</div>}
        </div>
      ) : <div>Apple returned no iOS product page test for this app.</div>}
      <div className="text-xs text-[var(--ink-2)]">Checked {berlin.format(new Date(checkedAt))} in Berlin</div>
    </>
  );
}

export function AppleTestStatus({ appId, appName }: { appId: string; appName: string }) {
  const [snapshot, setSnapshot] = useState<ApplePageTest | null>();
  const [pending, setPending] = useState(false);

  async function check() {
    setPending(true);
    setSnapshot(undefined);
    try {
      setSnapshot(await checkPageTest(appId));
    } catch {
      setSnapshot(null);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="min-w-0 text-sm">
      <button
        type="button" disabled={pending} onClick={check}
        aria-label={`Check Apple test for ${appName}`}
        className="min-h-11 cursor-pointer rounded font-medium underline underline-offset-4 focus-visible:outline-2 disabled:cursor-wait"
      >
        {pending ? "Checking Apple…" : "Check Apple test"}
      </button>
      <div role="status" aria-busy={pending}>
        {snapshot !== undefined && <Result snapshot={snapshot} />}
      </div>
      {snapshot !== undefined && (
        <a href={`https://appstoreconnect.apple.com/apps/${appId}/analytics`} aria-label={`Open App Analytics for ${appName}`}
          className="inline-flex min-h-11 items-center rounded underline underline-offset-4 focus-visible:outline-2">
          Open App Analytics
        </a>
      )}
    </div>
  );
}
