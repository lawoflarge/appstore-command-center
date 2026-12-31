import { NextResponse } from "next/server";
import { planCronBatch, runCronBatch } from "@/lib/runCollection";
import { syncCoverage } from "@/lib/batch";

export const maxDuration = 60;

// Each call does the account-wide work and one bounded batch. A full sweep
// takes ceil(apps / size) completed calls regardless of when they arrive.
const DEFAULT_BATCH = 4;

export async function GET(req: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  const authz = req.headers.get("authorization");
  const url = new URL(req.url);
  if (!secret || (authz !== `Bearer ${secret}` && url.searchParams.get("key") !== secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const raw = url.searchParams.get("batch");
  const override = raw === null ? null : Number(raw);
  if (override !== null && (!raw?.trim() || !Number.isSafeInteger(override))) {
    return NextResponse.json({ error: "invalid batch" }, { status: 400 });
  }

  try {
    const configured = Number(process.env.CRON_APP_BATCH);
    const size = Number.isSafeInteger(configured) && configured > 0 ? configured : DEFAULT_BATCH;
    const { batch, batchOf, discovery } = await planCronBatch(size, override);
    const { status, admob, subscriptions } = await runCronBatch(batch, discovery);
    // The workflow logs this response. Keep app IDs and service errors in the private store.
    const active = batch.filter((id) => !status.activeAppIds || status.activeAppIds.includes(id));
    const { failed } = syncCoverage(active, status.perApp, Date.now());
    return NextResponse.json({
      ok: true, batchSize: active.length, batchOf, failedApps: failed,
      admobOk: admob.ok, subscriptionsOk: subscriptions.ok,
    });
  } catch {
    return NextResponse.json({ ok: false, error: "collection failed" }, { status: 500 });
  }
}
