import { ascGetAllPages } from "@/lib/asc/client";
import type { AscKey } from "@/lib/asc/jwt";
import type { AnalyticsCsvGroup } from "@/lib/sources/analytics";
import { download } from "@/lib/sources/weekly-referrals";
import { isCalendarDay } from "@/lib/countFrom";
import { berlinDay } from "@/lib/dates";

// Apple emits 150+ analytics reports per ongoing request; only these two carry
// the metrics that match ASC's "Analytics → Overview" UI (downloads,
// impressions, page views). Walking the rest blows the 60s function cap.
const ANALYTICS_REPORT_NAMES = new Set([
  "App Downloads Standard",
  "App Store Discovery and Engagement Standard",
]);

// Each DAILY instance covers ~1–3 days. 14 newest instances ≈ rolling fortnight.
const DAILY_INSTANCES_PER_REPORT = 14;

export async function listOngoingRequests(key: AscKey, appId: string) {
  const rows = await ascGetAllPages(
    key, `/v1/apps/${appId}/analyticsReportRequests?limit=200`);
  return rows.filter((r: any) => r.attributes?.accessType === "ONGOING").map((r: any) => ({ id: r.id }));
}

export async function createOngoingRequest(key: AscKey, appId: string) {
  const { ascGetJson } = await import("@/lib/asc/client");
  const res = await fetch("https://api.appstoreconnect.apple.com/v1/analyticsReportRequests", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${(await import("@/lib/asc/jwt")).signAscToken(key)}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      data: { type: "analyticsReportRequests",
        attributes: { accessType: "ONGOING" },
        relationships: { app: { data: { type: "apps", id: appId } } } },
    }),
  });
  if (!res.ok) throw new Error(`create report request ${res.status}`);
  const j = (await res.json()) as any;
  void ascGetJson;
  return { id: j.data.id as string };
}

// Fetch the entire DAILY list before selecting the rolling window. Apple may
// repeat an instance at a page boundary. An ID with two dates is ambiguous.
async function dailyInstances(key: AscKey, reportId: string) {
  const rows = await ascGetAllPages(key,
    `/v1/analyticsReports/${reportId}/instances?filter[granularity]=DAILY&limit=200`, { requireTotal: true });
  const dates = new Map<string, string>();
  const today = berlinDay();
  for (const { id, attributes } of rows) {
    if (attributes.granularity !== "DAILY") continue;
    const day = attributes.processingDate;
    if (!validId(id) || !isCalendarDay(day) || day > today || (dates.has(id) && dates.get(id) !== day))
      throw Error("Invalid daily instance");
    dates.set(id, day);
  }
  const sorted = [...dates].sort((a, b) => b[1].localeCompare(a[1]));
  // If a processing date straddles the request budget, skip the entire tie.
  // Choosing one revision would make counts depend on Apple's response order.
  const excludedDate = sorted[DAILY_INSTANCES_PER_REPORT]?.[1];
  return sorted.slice(0, DAILY_INSTANCES_PER_REPORT).filter(([, day]) => day !== excludedDate);
}

const validId = (id: unknown) => typeof id === "string" && /^[a-z0-9-]+$/i.test(id);

async function dailySegments(key: AscKey, instanceId: string) {
  const rows = await ascGetAllPages(key,
    `/v1/analyticsReportInstances/${instanceId}/segments?limit=200`, { requireTotal: true });
  const ids = new Set(rows.map(r => r.id));
  const files = new Set(rows.map(r => r.attributes.checksum.toLowerCase()));
  if (!rows.length || !rows.every(r => validId(r.id)) || ids.size !== rows.length || files.size !== rows.length)
    throw Error("Missing or repeated daily segment");
  // One corrupt partition would undercount the entire instance. Verify the
  // signed download, exact length, checksum and gzip stream before accepting it.
  const segments: string[] = [];
  for (const { attributes } of rows) segments.push(await download(attributes));
  return segments;
}

export async function fetchLatestAnalyticsCsv(key: AscKey, requestId: string): Promise<AnalyticsCsvGroup[]> {
  if (!validId(requestId)) throw Error("Invalid analytics request");
  const reports = await ascGetAllPages(key,
    `/v1/analyticsReportRequests/${requestId}/reports?limit=200`, { requireTotal: true });
  const groups: AnalyticsCsvGroup[] = [];
  let failed = 0, listFailures = 0;
  for (const report of reports) {
    const name = report.attributes?.name;
    if (typeof name !== "string" || !ANALYTICS_REPORT_NAMES.has(name)) continue;
    let dailies: [string, string][];
    try {
      if (!validId(report.id)) throw Error("Invalid report ID");
      dailies = await dailyInstances(key, report.id);
    } catch {
      listFailures++;
      console.warn(`analytics: instances listing for "${name}" failed, skipping report`);
      continue;
    }
    // Individual segment listings can fail on every retry for days. Keep
    // healthy neighboring deliveries and any independently available report.
    let skipped = 0;
    for (const [id, processingDate] of dailies) {
      try {
        groups.push({ report: name, processingDate, segments: await dailySegments(key, id) });
      } catch {
        skipped++;
      }
    }
    failed += skipped;
    if (skipped) console.warn(`analytics: "${name}" skipped ${skipped}/${dailies.length} instances`);
  }
  // An empty result during publication lag is normal. A complete outage is not.
  if (!groups.length && (failed || listFailures))
    throw Error(`all analytics instances failed (${failed} instances, ${listFailures} report lists)`);
  return groups;
}
