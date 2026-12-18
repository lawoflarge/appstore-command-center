import { createHash } from "node:crypto";
import { get } from "node:https";
import { gunzipSync } from "node:zlib";
import { ascGetAllPages } from "@/lib/asc/client";
import type { AscKey } from "@/lib/asc/jwt";
import { isCalendarDay } from "@/lib/countFrom";
import { addDays, berlinDay } from "@/lib/dates";
import { splitLine } from "./analytics";

// Detailed counts are privacy-protected and overlap the daily Standard report.
// Only return positive disclosures for the verified ChatGPT iOS bundle.
// No free-form referrer, campaign, country or download URL leaves this module.
export function readWeeklyCounts(text: string, appId: string, processingDate: string) {
  const [header, ...lines] = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const fields = splitLine(header, "\t");
  const cols = ["Date", "App Apple Identifier", "Download Type", "Source Type", "Source Info", "Counts"]
    .map(name => fields.indexOf(name));
  if (cols.includes(-1) || new Set(fields).size !== fields.length) throw Error("Unexpected weekly columns");
  const counts = new Map<string, number>();
  for (const line of lines) {
    if (!line) continue;
    const values = splitLine(line, "\t");
    const [day, product, type, source, referrer, count] = cols.map(i => values[i]);
    if (line.split('"').length % 2 !== 1 || values.length !== fields.length || product !== appId || !isCalendarDay(day) ||
        new Date(day).getUTCDay() !== 1 || addDays(day, 6) >= processingDate ||
        !/^\d+$/.test(count) || !Number.isSafeInteger(Number(count))) throw Error("Invalid weekly row");
    const matches = type === "First-time download" && source === "App referrer" && referrer === "com.openai.chat";
    // A replacement week without this referrer must also replace an older disclosure.
    counts.set(day, (counts.get(day) ?? 0) + (matches ? Number(count) : 0));
  }
  return counts;
}

type Segment = { url: string; sizeInBytes: number; checksum: string };

async function download(segment: Segment) {
  const url = new URL(segment.url);
  // Apple supplies an expiring S3 URL. Never follow redirects or forward ASC authorization.
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      !/^[a-z0-9-]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(url.hostname) ||
      !Number.isSafeInteger(segment.sizeInBytes) || segment.sizeInBytes < 1 ||
      segment.sizeInBytes > 8 * 1024 * 1024) throw Error("Unexpected weekly segment");
  // Next's patched fetch can put query strings in trace spans. Use a single
  // native HTTPS request and retain only the expected number of compressed bytes.
  const data = await new Promise<Buffer>((resolve, reject) => {
    const fail = () => reject(Error("Weekly download failed"));
    get(url, { signal: AbortSignal.timeout(8000) }, res => {
      res.once("error", fail);
      if (res.statusCode !== 200 || Number(res.headers["content-length"]) !== segment.sizeInBytes) {
        res.destroy();
        return fail();
      }
      const parts: Buffer[] = [];
      let received = 0;
      res.on("data", (chunk: Buffer) => {
        received += chunk.length;
        if (received > segment.sizeInBytes) {
          res.destroy();
          return fail();
        }
        parts.push(chunk);
      });
      res.once("end", () => received === segment.sizeInBytes ? resolve(Buffer.concat(parts)) : fail());
    }).once("error", fail);
  });
  // Match Apple's supplied file checksum before using any counts.
  if (data.length !== segment.sizeInBytes ||
      createHash("md5").update(data).digest("hex") !== segment.checksum.toLowerCase()) {
    throw Error("Invalid weekly checksum");
  }
  return gunzipSync(data, { maxOutputLength: 24 * 1024 * 1024 }).toString("utf8");
}

export async function fetchChatGPTWeeks(key: AscKey, appId: string, mondays: string[]) {
  if (!/^\d{1,12}$/.test(appId)) throw Error("Invalid app");
  const result: Record<string, number> = {};
  if (!mondays.length) return result;
  const list = async (path: string) => {
    const rows = await ascGetAllPages(key, "/v1/" + path + "limit=200", { requireTotal: true });
    const ids = new Set(rows.map(r => r.id));
    if (ids.size !== rows.length || rows.some(r => typeof r.id !== "string" || !/^[a-z0-9-]+$/i.test(r.id) || !r.attributes)) {
      throw Error("Invalid report list");
    }
    return rows;
  };
  const requests = (await list(`apps/${appId}/analyticsReportRequests?`))
    .filter(r => r.attributes.accessType === "ONGOING" && !r.attributes.stoppedDueToInactivity);
  if (requests.length !== 1) throw Error("Expected an active analytics request");
  const reports = (await list(`analyticsReportRequests/${requests[0].id}/reports?`))
    .filter(r => r.attributes.name === "App Downloads Detailed");
  if (reports.length !== 1) throw Error("Detailed report unavailable");
  const weekly = await list(`analyticsReports/${reports[0].id}/instances?filter[granularity]=WEEKLY&`);
  const oldest = [...mondays].sort()[0];
  const today = berlinDay();
  if (weekly.some(r => r.attributes.granularity !== "WEEKLY" ||
      !isCalendarDay(r.attributes.processingDate) || r.attributes.processingDate > today)) {
    throw Error("Invalid weekly metadata");
  }
  const recent = weekly.filter(r => r.attributes.processingDate >= addDays(oldest, 7));
  if (recent.length > 8) throw Error("Unexpected number of weekly reports");
  const snapshots = await Promise.all(recent.map(async instance => {
    const processed = instance.attributes.processingDate as string;
    const segments = await list(`analyticsReportInstances/${instance.id}/segments?`);
    const checksums = new Set(segments.map(s => s.attributes.checksum.toLowerCase()));
    if (segments.length < 1 || segments.length > 8 || checksums.size !== segments.length) {
      throw Error("Missing or repeated weekly segments");
    }
    const totals = new Map<string, number>();
    for (const { attributes } of segments) {
      for (const [date, count] of readWeeklyCounts(await download(attributes), appId, processed)) {
        const total = (totals.get(date) ?? 0) + count;
        if (!Number.isSafeInteger(total)) throw Error("Invalid weekly count");
        totals.set(date, total);
      }
    }
    return { processed, totals };
  }));
  // Use the newest complete snapshot per reporting week, including any corrections.
  snapshots.sort((a, b) => b.processed.localeCompare(a.processed));
  for (const date of mondays) {
    const [latest, prior] = snapshots.filter(s => s.totals.has(date));
    const value = latest?.totals.get(date);
    if (value && latest.processed !== prior?.processed) result[date] = value;
  }
  return result;
}
