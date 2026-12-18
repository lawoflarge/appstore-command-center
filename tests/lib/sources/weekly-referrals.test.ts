import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { fetchChatGPTWeeks, readWeeklyCounts } from "@/lib/sources/weekly-referrals";

const { list, get } = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/asc/client", () => ({ ascGetAllPages: list }));
vi.mock("node:https", () => ({ get }));

const key = { keyId: "", issuerId: "", privateKey: "" };
const header = "Date\tApp Apple Identifier\tDownload Type\tSource Type\tSource Info\tCounts";
const day = "2024-03-25";
const friday = "2024-04-05";
const row = (n: number) => [day, "123", "First-time download", "App referrer", "com.openai.chat", n].join("\t");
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

describe("weekly ChatGPT disclosures", () => {
  beforeEach(() => { list.mockReset(); get.mockReset(); });

  it("requires the exact bundle, download type and channel, without exposing other source strings", () => {
    const rows = [row(3), row(2), row(7).replace("First-time download", "Redownload"),
      row(4).replace("App referrer", "Web referrer"), row(5).replace("com.openai.chat", "com.openai.chat.extra"),
      row(1).replace("com.openai.chat", '"an unrelated\treferrer"')];
    expect([...readWeeklyCounts(data(rows.join("\n")), "123", friday)]).toEqual([[day, 5]]);
  });

  it("rejects wrong apps, partial rows, missing headers, non-Mondays and invalid counts", () => {
    for (const text of [row(1), data(row(2).replace("123", "345")), data(row(1).replace(day, "2024-03-26")),
      data(row(1).replace(day, "2024-04-01")), data(row(1) + "\textra"), data(row(1) + '"'), data(row(-1))]) {
      expect(() => readWeeklyCounts(text, "123", friday)).toThrow();
    }
  });

  it("sums partitions once, keeps the newest correction, and omits absent weeks", async () => {
    reports([instance(friday), instance("2024-04-12")]);
    list.mockResolvedValueOnce([segment(8)]).mockResolvedValueOnce([segment(1), segment(4)]);
    payload(bytes(8)); payload(bytes(1)); payload(bytes(4));
    expect(await fetchChatGPTWeeks(key, "123", [day, "2024-04-01"])).toEqual({ [day]: 5 });
    expect(list.mock.calls.every(([, , opts]) => opts.requireTotal)).toBe(true);
    expect(list.mock.calls[2][1]).toContain("granularity]=WEEKLY");
    expect(get.mock.calls[0][1].headers).toBeUndefined();
  });

  it("does not revive a replaced disclosure or expose zero as a missing observation", async () => {
    reports([instance(friday), instance("2024-04-12")]);
    list.mockResolvedValueOnce([segment(5)]).mockResolvedValueOnce([segment(0)]);
    payload(bytes(5)); payload(bytes(0));
    expect(await fetchChatGPTWeeks(key, "123", [day])).toEqual({});
    expect(await fetchChatGPTWeeks(key, "123", [])).toEqual({});
  });

  it("fails closed on missing, duplicate or future metadata and dropped segments", async () => {
    for (const date of ["bad", "9999-12-31"]) {
      reports([instance(date)]);
      await expect(fetchChatGPTWeeks(key, "123", [day])).rejects.toThrow();
    }
    for (const segments of [[], [segment(1), segment(1)], [segment(2), { ...segment(2), id: "other" }]]) {
      reports(); list.mockResolvedValueOnce(segments);
      await expect(fetchChatGPTWeeks(key, "123", [day])).rejects.toThrow();
    }
    expect(get).not.toHaveBeenCalled();
  });

  it("rejects other hosts and credentials before opening a connection", async () => {
    for (const url of ["https://example.org", "https://example.s3.us-west-2.amazonaws.com.example.org",
      "https://user@example.s3.us-west-2.amazonaws.com/", "http://example.s3.us-west-2.amazonaws.com/"]) {
      reports(); const s = segment(3); s.attributes.url = url; list.mockResolvedValueOnce([s]);
      await expect(fetchChatGPTWeeks(key, "123", [day])).rejects.toThrow();
    }
    expect(get).not.toHaveBeenCalled();
  });

  it("rejects redirects, truncated bodies, excess bytes and invalid checksums", async () => {
    const full = bytes(4);
    for (const [body, code] of [[full, 302], [full.subarray(1), 200],
      [Buffer.concat([full, full]), 200], [Buffer.alloc(full.length), 200]] as const) {
      reports(); list.mockResolvedValueOnce([segment(4)]);
      payload(body, code, full.length);
      await expect(fetchChatGPTWeeks(key, "123", [day])).rejects.toThrow();
    }
  });
});
