import { createHash } from "node:crypto";
import { get } from "node:https";
import { gunzipSync } from "node:zlib";
import { ascGetAllPages } from "@/lib/asc/client";
import type { AscKey } from "@/lib/asc/jwt";
import { isCalendarDay } from "@/lib/countFrom";
import { addDays, berlinDay } from "@/lib/dates";
import { tikTokCampaign } from "@/lib/tiktok";
import { parseCount, parseLine } from "./analytics";

// Report individual disclosures, never sums across channels. A link can also
// be credited to an app or a website, and all can overlap the Standard report.
const channels = ["chatGPT", "tiktokApp", "tiktokWeb", "tiktokLink"] as const;
type Counts = Partial<Record<(typeof channels)[number], number>>;
// A missing date has no verified report. An empty date has a report but no named count.
type Weeks = Record<string, Counts>;
export type WeeklyReferralsResult = { downloads: Weeks | null; views: Weeks | null };

// Verified with Apple lookup for TikTok (US, JP) and TikTok Lite (JP).
const tikTokApps = new Set(["com.zhiliaoapp.musically", "com.ss.iphone.ugc.Ame", "com.ss.iphone.ugc.tiktok.lite"]);
const tikTokSite = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*tiktok\.com(?:[/?#]|$)/i;

function add(target: Counts, channel: (typeof channels)[number], value: number) {
  const count = (target[channel] ?? 0) + value;
  if (!Number.isSafeInteger(count)) throw Error("Invalid weekly count");
  if (count > 0) target[channel] = count;
}

type Metric = keyof WeeklyReferralsResult;

export function readWeeklyCounts(text: string, appId: string, processingDate: string, metric: Metric) {
  const [header, ...lines] = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const { cells: fields, valid: validHeader } = parseLine(header, "\t");
  const typeColumn = metric === "downloads" ? "Download Type" : "Event";
  const wanted = metric === "downloads" ? "First-time download" : "Page view";
  const cols = ["Date", "App Apple Identifier", typeColumn, "Source Type", "Source Info", "Campaign", "Counts"]
    .map(name => fields.indexOf(name));
  if (!validHeader || cols.includes(-1) || new Set(fields).size !== fields.length) throw Error("Unexpected weekly columns");
  const counts = new Map<string, Counts>();
  const tag = tikTokCampaign(appId);
  for (const line of lines) {
    if (!line) continue;
    const { cells: values, valid } = parseLine(line, "\t");
    const [day, product, type, source, referrer, campaign, raw] = cols.map(i => values[i]);
    const count = parseCount(raw);
    if (!valid || values.length !== fields.length || product !== appId || !isCalendarDay(day) ||
        new Date(day).getUTCDay() !== 1 || addDays(day, 6) >= processingDate || count === undefined)
      throw Error("Invalid weekly row");
    // A replacement week without these referrers also supersedes any previous disclosures.
    const row = counts.get(day) ?? {};
    counts.set(day, row);
    if (type !== wanted) continue;
    if (source === "App referrer") {
      if (referrer === "com.openai.chat") add(row, "chatGPT", count);
      if (tikTokApps.has(referrer)) add(row, "tiktokApp", count);
    }
    if (source === "Web referrer" && tikTokSite.test(referrer)) add(row, "tiktokWeb", count);
    if (tag && campaign === tag) add(row, "tiktokLink", count);
  }
  return counts;
}

type Segment = { url: string; sizeInBytes: number; checksum: string };

export async function download(segment: Segment) {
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

export async function fetchWeeklyReferrals(key: AscKey, appId: string, mondays: string[]): Promise<WeeklyReferralsResult> {
  if (!/^\d{1,12}$/.test(appId)) throw Error("Invalid app");
  if (!mondays.length) return { downloads: {}, views: {} };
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
  const reports = await list(`analyticsReportRequests/${requests[0].id}/reports?`);
  // A failure in Discovery must not erase a verified Downloads result or vice versa.
  const read = async (metric: Metric, name: string) => {
    const matches = reports.filter(r => r.attributes.name === name);
    if (matches.length !== 1) return null;
    try {
      return await readReport(list, matches[0].id, appId, mondays, metric);
    } catch {
      // Errors may contain a signed URL. Never return the error or log it.
      return null;
    }
  };
  const [downloads, views] = await Promise.all([
    read("downloads", "App Downloads Detailed"),
    read("views", "App Store Discovery and Engagement Detailed"),
  ]);
  return { downloads, views };
}

type ReportList = (path: string) => ReturnType<typeof ascGetAllPages>;

async function readReport(list: ReportList, reportId: string, appId: string, mondays: string[], metric: Metric) {
  const result: Weeks = {};
  const weekly = await list(`analyticsReports/${reportId}/instances?filter[granularity]=WEEKLY&`);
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
    const totals = new Map<string, Counts>();
    for (const { attributes } of segments) {
      for (const [date, count] of readWeeklyCounts(await download(attributes), appId, processed, metric)) {
        const total = totals.get(date) ?? {};
        for (const channel of channels) add(total, channel, count[channel] ?? 0);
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
