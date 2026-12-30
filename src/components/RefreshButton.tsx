"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { berlinDay } from "@/lib/dates";
import { useRouter } from "next/navigation";
import { chunk, syncCoverage } from "@/lib/batch";

// Per-batch app count. The full collection can't finish in one Vercel Hobby invocation (60s
// cap → 504), so the refresh runs as a sequence of small POSTs the client drives: one "start"
// (AdMob + discovery), then per-app batches of this size, then one "finish" (intelligence).
const BATCH_SIZE = 4;

// Triggers an on-demand collection (same work as the daily cron) and re-renders the page with
// the fresh data. App Store Connect data lags ~24-48h, so a refresh only surfaces a new day
// once Apple has published it — AdMob revenue is near-real-time and updates right away.
export function RefreshButton({ asOf }: { asOf?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const lastRollover = useRef("");

  // Only update the view. A midnight change must never trigger the manual collection below.
  useEffect(() => {
    if (!asOf || busy || pending) return;
    const hour = 3_600_000;
    let timer: number | undefined;
    const check = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      const now = new Date();
      const today = berlinDay(now);
      if (today > asOf && lastRollover.current !== today) {
        lastRollover.current = today;
        router.refresh();
      }
      // Berlin midnight is on an hour boundary in both CET and CEST.
      timer = window.setTimeout(check, hour - (now.getTime() % hour));
    };
    check();
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [asOf, busy, pending, router]);

  async function post(body: Record<string, unknown>) {
    const res = await fetch("/api/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`refresh failed (${res.status})`);
    return res.json();
  }

  async function refresh() {
    setErr(null);
    setBusy(true);
    setStage("Starting…");
    try {
      const start = await post({ phase: "start" });
      const appIds: string[] = Array.isArray(start.appIds) ? start.appIds : [];
      const batches = chunk(appIds, BATCH_SIZE);
      let done = 0;
      for (const batch of batches) {
        setStage(`Syncing ${done + batch.length}/${appIds.length} apps…`);
        await post({ phase: "collect", appIds: batch });
        done += batch.length;
      }
      setStage("Finishing…");
      const finish = await post({ phase: "finish" });
      const warnings: string[] = [];
      const active = appIds.filter((id) => !finish.status?.activeAppIds || finish.status.activeAppIds.includes(id));
      const coverage = syncCoverage(active, finish.status?.perApp ?? {}, Date.now());
      if (coverage.failed || coverage.recent < active.length) {
        warnings.push("Some apps could not be fully refreshed.");
      }
      if (start.subscriptions && !start.subscriptions.ok) {
        warnings.push("Subscription report could not be refreshed. The last available snapshot is still shown.");
      }
      if (start.admob?.error) warnings.push("Ad revenue could not be refreshed.");
      if (warnings.length) setErr(warnings.join(" "));
      startTransition(() => router.refresh());
    } catch (e) {
      setErr(e instanceof Error ? e.message : "refresh failed");
    } finally {
      setBusy(false);
      setStage(null);
    }
  }

  const loading = busy || pending;
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={refresh}
        disabled={loading}
        className="rounded-xl bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50"
      >
        {loading ? "Refreshing…" : "Refresh now"}
      </button>
      {loading && stage ? <span className="text-xs text-[var(--ink-2)]">{stage}</span> : null}
      {err ? <span className="text-xs text-[var(--bad)]">{err}</span> : null}
    </span>
  );
}
