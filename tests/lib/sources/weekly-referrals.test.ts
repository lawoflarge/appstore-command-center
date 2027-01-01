import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { fetchWeeklyReferrals, readWeeklyCounts } from "@/lib/sources/weekly-referrals";

const { list, get } = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/asc/client", () => ({ ascGetAllPages: list }));
vi.mock("node:https", () => ({ get }));

const key = { keyId: "", issuerId: "", privateKey: "" };
const header = "Date\tApp Apple Identifier\tDownload Type\tSource Type\tSource Info\tCampaign\tCounts";
const day = "2024-03-25";
const friday = "2024-04-05";
const row = (n: number | string) => [day, "123", "First-time download", "App referrer", "com.openai.chat", "", n].join("\t");
const data = (line: string) => "\uFEFF" + header + "\r\n" + line + "\r\n";
const bytes = (n: number) => gzipSync(data(row(n)));
function segment(n: number) {
  const blob = bytes(n);
  return { id: "part-" + n, attributes: {
    url: "https://example.s3.us-west-2.amazonaws.com/" + n,
    sizeInBytes: blob.length, checksum: createHash("md5").update(blob).digest("hex"),
  } };
}
const instance = (processingDate: string) => ({ id: processingDate, attributes: { granularity: "WEEKLY", processingDate } });
function reports(instances = [instance(friday)]) {
  list.mockResolvedValueOnce([{ id: "req", attributes: { accessType: "ONGOING" } }])
    .mockResolvedValueOnce([{ id: "downloads", attributes: { name: "App Downloads Detailed" } }])
    .mockResolvedValueOnce(instances);
}
function payload(blob: Buffer, code = 200, length = blob.length) {
  get.mockImplementationOnce((_url, _options, callback) => {
    const stream = Object.assign(Readable.from([blob]), {
      statusCode: code, headers: { "content-length": String(length) },
    });
    callback(stream);
    return new EventEmitter();
  });
}

describe("weekly referral disclosures", () => {
  beforeEach(() => { list.mockReset(); get.mockReset(); });

  it("requires the exact bundle, download type and channel, without exposing other source strings", () => {
    const rows = [row(3), row(2), row(7).replace("First-time download", "Redownload"),
      row(4).replace("App referrer", "Web referrer"), row(5).replace("com.openai.chat", "com.openai.chat.extra"),
      row(1).replace("com.openai.chat", '"an unrelated\treferrer"')];
    expect([...readWeeklyCounts(data(rows.join("\n")), "123", friday, "downloads")]).toEqual([[day, { chatGPT: 5 }]]);
  });

  it("counts the three TikTok apps, verified websites and the app’s assigned campaign independently", () => {
    const id = "6779969826";
    const line = (source: string, value: string, tag = "", type = "First-time download") =>
      [day, id, type, source, value, tag, 2].join("\t");
    const rows = [
      line("App referrer", "com.zhiliaoapp.musically", "dermly_tiktok_organic"),
      line("App referrer", "com.ss.iphone.ugc.Ame"),
      line("App referrer", "com.ss.iphone.ugc.tiktok.lite"),
      line("Web referrer", "tiktok.com", "dermly_tiktok_organic"),
      line("Web referrer", "HTTPS://www.tiktok.com/path"),
      line("Web referrer", "vm.tiktok.com"),
      line("App referrer", "other.browser", "dermly_tiktok_organic"),
      line("App referrer", "com.openai.chat", "sawgrid_tiktok"),
      line("App referrer", "com.zhiliaoapp.musically", "dermly_tiktok_organic", "Redownload"),
      line("App Store search", "TikTok", "another_tiktok_organic"),
    ];
    expect([...readWeeklyCounts(data(rows.join("\n")), id, friday, "downloads")]).toEqual([
      [day, { tiktokApp: 6, tiktokWeb: 6, tiktokLink: 6, chatGPT: 2 }],
    ]);
  });

  it("never infers TikTok from a partial domain, wrong source, lookalike or unrelated campaign", () => {
    const spoof = ["nottiktok.com", "tiktok.com.other.test", "https://tiktok.com@other.test/",
      "https://other.test/tiktok.com", "tiktok.com:8000", "tiktok.co", "com.ss.iphone.ugc.Ame"];
    const rows = spoof.map(info => [day, "123", "First-time download", "Web referrer", info, "sawgrid_tiktok", 9]);
    for (const value of ["www.tiktok.com", "com.zhiliaoapp.musically.test", "TikTok", "com.ss.android.ugc.aweme"]) {
      rows.push([day, "123", "First-time download", "App referrer", value, "lol_tiktok_123", 8]);
    }
    const text = data(rows.map(r => r.join("\t")).join("\n"));
    expect([...readWeeklyCounts(text, "123", friday, "downloads")]).toEqual([[day, {}]]);
  });

  it("keeps iOS apps, approved website hosts and the exact campaign distinct", () => {
    const id = "6779969826";
    const line = (source: string, value: string, tag = "", type = "First-time download") =>
      [day, id, type, source, value, tag, 2].join("\t");
    const rows = [
      line("App referrer", "com.openai.chat"),
      line("App referrer", "com.anthropic.claude"),
      line("App referrer", "com.google.gemini"),
      line("App referrer", "ai.perplexity.app"),
      line("Web referrer", "HTTPS://CHATGPT.COM/?q=x", "dermly_tiktok_organic"),
      line("Web referrer", "www.chatgpt.com"),
      line("Web referrer", "chat.openai.com"),
      line("Web referrer", "claude.ai/chat"),
      line("Web referrer", "gemini.google.com?hl=en"),
      line("Web referrer", "perplexity.ai"),
      line("Web referrer", "www.perplexity.ai#ref"),
      line("Web referrer", "claude.ai", "", "Auto-update"),
      line("App referrer", "com.google.gemini", "", "Redownload"),
    ];
    const report = data(rows.join("\n"));
    const expected = {
      chatGPT: 2, chatGPTWeb: 6, claudeApp: 2, claudeWeb: 2, geminiApp: 2, geminiWeb: 2,
      perplexityApp: 2, perplexityWeb: 4, tiktokLink: 2,
    };
    expect(readWeeklyCounts(report, id, friday, "downloads").get(day)).toEqual(expected);
    const discovery = report.replace("Download Type", "Event").replaceAll("First-time download", "Page view");
    expect(readWeeklyCounts(discovery, id, friday, "views").get(day)).toEqual(expected);
  });

  it("ignores generic browsers, spoof hosts, wrong channels and undisclosed sources", () => {
    const web = ["", "google.com", "openai.com", "anthropic.com", "com.openai.chat", "com.google.gemini",
      "com.anthropic.claude", "ai.perplexity.app", "chatgpt.com.example.org", "claude.ai@x.test",
      "https://x.test/chatgpt.com", "https://test@claude.ai", "claude.ai:443", "docs.perplexity.ai",
      "notgemini.google.com", "chatgpt.com\\@other.test", "constructor", "__proto__"];
    const app = ["claude.ai", "Claude", "com.google.chrome.ios", "com.google.gemini.fake", "CHATGPT.COM"];
    const rows = [...web.map(value => ["Web referrer", value]), ...app.map(value => ["App referrer", value]),
      ["App Store search", "claude.ai"], ["App Store browse", "com.openai.chat"]];
    const lines = rows.map(([source, info]) => [day, "123", "First-time download", source, info, "chatgpt.com", 6].join("\t"));
    expect(readWeeklyCounts(data(lines.join("\n")), "123", friday, "downloads").get(day)).toEqual({});
  });

  it("counts views across page types for a named referrer", () => {
    const source = [
      header.replace("Download Type", "Event") + "\tPage Type",
      row(2).replace("First-time download", "Page view") + "\tProduct page",
      row(1).replace("First-time download", "Page view") + "\tDeveloper page",
      row(8).replace("First-time download", "Impression") + "\tProduct page",
    ].join("\n");
    expect([...readWeeklyCounts(source, "123", friday, "views")]).toEqual([[day, { chatGPT: 3 }]]);
  });

  it("uses only page view events and Counts, never impressions or Unique Counts, for Discovery", () => {
    const source = data([row(17), row(2), row(3)].join("\n"))
      .replace("Download Type", "Event")
      .replace("Counts", "Counts\tUnique Counts")
      .replace("First-time download", "Impression")
      .replaceAll("First-time download", "Page view")
      .replaceAll("com.openai.chat", "com.zhiliaoapp.musically")
      .replaceAll(/(\d+)(\r?\n)/g, "$1\t1$2");
    expect([...readWeeklyCounts(source, "123", friday, "views")]).toEqual([[day, { tiktokApp: 5 }]]);
    expect(() => readWeeklyCounts(source, "123", friday, "downloads")).toThrow();
    expect(() => readWeeklyCounts(data(row(3)), "123", friday, "views")).toThrow();
  });

  it("keeps a verified page view when the parallel download report has an invalid checksum", async () => {
    const view = gzipSync(data(row(9)).replace("Download Type", "Event").replace("First-time download", "Page view"));
    const part = segment(9);
    part.attributes.checksum = createHash("md5").update(view).digest("hex");
    part.attributes.sizeInBytes = view.length;
    const names = ["App Downloads Detailed", "App Store Discovery and Engagement Detailed"];
    list.mockImplementation(async (_k, path: string) => {
      if (path.includes("analyticsReportRequests?")) return [{ id: "req", attributes: { accessType: "ONGOING" } }];
      if (path.includes("/reports?")) return names.map((name, i) => ({ id: "report-" + i, attributes: { name } }));
      if (path.includes("/instances?")) return [{ ...instance(friday), id: path.includes("report-0") ? "down" : "view" }];
      return [path.includes("/down/") ? segment(4) : part];
    });
    payload(Buffer.alloc(bytes(4).length));
    payload(view);
    expect(await fetchWeeklyReferrals(key, "123", [day])).toEqual({ downloads: null, views: { [day]: { chatGPT: 9 } } });
  });

  it("rejects wrong apps, partial rows, missing headers, non-Mondays and invalid counts", () => {
    for (const text of [row(1), data(row(2).replace("123", "345")), data(row(1).replace(day, "2024-03-26")),
      data(row(1).replace(day, "2024-04-01")), data(row(1) + "\textra"), data(row(1) + '"'), data(row(-1))]) {
      expect(() => readWeeklyCounts(text, "123", friday, "downloads")).toThrow();
    }
  });

  it("rejects misplaced quotes before they can become a real campaign or referrer", () => {
    const id = "6796387104";
    const raw = data([day, id, "First-time download", "App referrer", "com.openai.chat", "sawgrid_tiktok", 2].join("\t"));
    for (const text of [
      raw.replace("sawgrid_tiktok", 'sawgrid_"tiktok"'),
      raw.replace("com.openai.chat", 'com."openai".chat'),
      raw.replace("Campaign", 'Cam"paign"'),
    ]) {
      expect(() => readWeeklyCounts(text, id, friday, "downloads")).toThrow();
    }
  });

  it("uses the same strict grouped Counts as the daily reports", () => {
    const read = (count: string) => readWeeklyCounts(data(row(count)), "123", friday, "downloads");
    expect(read('"1,200"').get(day)).toEqual({ chatGPT: 1200 });
    for (const value of ["", "1,20", "12,34,567", "9007199254740992"]) expect(() => read(value)).toThrow();
  });

  it("sums partitions once, keeps the newest correction, and omits absent weeks", async () => {
    reports([instance(friday), instance("2024-04-12")]);
    list.mockResolvedValueOnce([segment(8)]).mockResolvedValueOnce([segment(1), segment(4)]);
    payload(bytes(8)); payload(bytes(1)); payload(bytes(4));
    expect(await fetchWeeklyReferrals(key, "123", [day, "2024-04-01"])).toEqual({ downloads: { [day]: { chatGPT: 5 } }, views: null });
    expect(list.mock.calls.every(([, , opts]) => opts.requireTotal)).toBe(true);
    expect(list.mock.calls[2][1]).toContain("granularity]=WEEKLY");
    expect(get.mock.calls[0][1].headers).toBeUndefined();
  });

  it("marks tied latest dates as ambiguous and does not fall back to an older week", async () => {
    for (const [first, second] of [[5, 6], [6, 5]]) {
      reports([instance(friday), instance("2024-04-12"), { ...instance("2024-04-12"), id: "another" }]);
      list.mockResolvedValueOnce([segment(2)]).mockResolvedValueOnce([segment(first)]).mockResolvedValueOnce([segment(second)]);
      payload(bytes(2)); payload(bytes(first)); payload(bytes(second));
      const result = await fetchWeeklyReferrals(key, "123", [day, "2024-04-01"]);
      expect(result).toEqual({ downloads: { [day]: null }, views: null });
    }
  });

  it("keeps a corrected week without reviving or inventing a named disclosure", async () => {
    reports([instance(friday), instance("2024-04-12")]);
    list.mockResolvedValueOnce([segment(5)]).mockResolvedValueOnce([segment(0)]);
    payload(bytes(5)); payload(bytes(0));
    expect(await fetchWeeklyReferrals(key, "123", [day])).toEqual({ downloads: { [day]: {} }, views: null });
    expect(await fetchWeeklyReferrals(key, "123", [])).toEqual({ downloads: {}, views: {} });
  });

  it("distinguishes no eligible report from a lookup failure or a withheld count", async () => {
    for (const instances of [[], [instance("2024-03-22")]]) {
      reports(instances);
      expect(await fetchWeeklyReferrals(key, "123", [day])).toEqual({ downloads: {}, views: null });
    }
    expect(get).not.toHaveBeenCalled();
    reports();
    list.mockResolvedValueOnce([segment(8)]);
    payload(bytes(8));
    expect(await fetchWeeklyReferrals(key, "123", ["2024-03-18"])).toEqual({ downloads: {}, views: null });
  });

  it("fails closed on missing, duplicate or future metadata and dropped segments", async () => {
    for (const date of ["bad", "9999-12-31"]) {
      reports([instance(date)]);
      await expect(fetchWeeklyReferrals(key, "123", [day])).resolves.toEqual({ downloads: null, views: null });
    }
    for (const segments of [[], [segment(1), segment(1)], [segment(2), { ...segment(2), id: "other" }]]) {
      reports(); list.mockResolvedValueOnce(segments);
      await expect(fetchWeeklyReferrals(key, "123", [day])).resolves.toEqual({ downloads: null, views: null });
    }
    expect(get).not.toHaveBeenCalled();
  });

  it("rejects other hosts and credentials before opening a connection", async () => {
    for (const url of ["https://example.org", "https://example.s3.us-west-2.amazonaws.com.example.org",
      "https://user@example.s3.us-west-2.amazonaws.com/", "http://example.s3.us-west-2.amazonaws.com/"]) {
      reports(); const s = segment(3); s.attributes.url = url; list.mockResolvedValueOnce([s]);
      await expect(fetchWeeklyReferrals(key, "123", [day])).resolves.toEqual({ downloads: null, views: null });
    }
    expect(get).not.toHaveBeenCalled();
  });

  it("rejects redirects, truncated bodies, excess bytes and invalid checksums", async () => {
    const full = bytes(4);
    for (const [body, code] of [[full, 302], [full.subarray(1), 200],
      [Buffer.concat([full, full]), 200], [Buffer.alloc(full.length), 200]] as const) {
      reports(); list.mockResolvedValueOnce([segment(4)]);
      payload(body, code, full.length);
      await expect(fetchWeeklyReferrals(key, "123", [day])).resolves.toEqual({ downloads: null, views: null });
    }
  });
});
