import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { traffic } from "@/lib/keyword-lab/traffic";
import { addDays } from "@/lib/dates";

const { list, get } = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/asc/client", () => ({ ascGetAllPages: list }));
vi.mock("@/lib/sources/weekly-referrals", () => ({ download: get }));
vi.mock("@/env", () => ({ env: () => ({ ASC_PRIVATE_KEY: "" }) }));

const monday = "2024-03-25";
const friday = "2024-04-05";
const search = "App Store search";

function file(kind: "Event" | "Download Type", ...lines: string[][]) {
  return (
    "\uFEFF" +
    [
      ["Date", "App Apple Identifier", "Territory", "Source Type", "Page Type", kind, "Counts", "Unique Counts"],
      ...lines.map(([day, country, type, count, page = "No page", source = search]) => [
        day,
        "123",
        country,
        source,
        page,
        type,
        count,
        "999",
      ]),
    ]
      .map((line) => line.join("\t"))
      .join("\r\n")
  );
}

function setup() {
  const weekly = file(
    "Event",
    [monday, "GB", "Impression", "35"],
    [monday, "GB", "Page view", "4", "Product page"],
    [monday, "GB", "Page view", "1", "Developer page"],
    [monday, "GB", "Impression", "70", "No page", "App Store browse"],
  );
  const firsts = file(
    "Download Type",
    [monday, "GB", "First-time download", "3"],
    [monday, "GB", "First-time download", "1", "Product page"],
    [monday, "GB", "Auto-update", "20"],
    [monday, "US", "First-time download", "2", "No page", "App referrer"],
  );
  const resources: Record<string, { id: string; attributes: object }[]> = {
    "apps/123/analyticsReportRequests": [{ id: "request", attributes: { accessType: "ONGOING" } }],
    "analyticsReportRequests/request/reports": [
      { id: "views", attributes: { name: "App Store Discovery and Engagement Standard" } },
      { id: "firsts", attributes: { name: "App Downloads Standard" } },
    ],
  };
  const contents: Record<string, string> = {};
  function add(id: string, report: string, date: string, text: string, granularity = "WEEKLY") {
    const path = `analyticsReports/${report}/instances?filter[granularity]=${granularity}`;
    (resources[path] ??= []).push({ id, attributes: { granularity, processingDate: date } });
    resources[`analyticsReportInstances/${id}/segments`] = [{ id, attributes: { checksum: id } }];
    contents[id] = text;
  }
  add("traffic", "views", friday, weekly);
  list.mockImplementation(
    async (_key, path: string) => resources[path.replace("/v1/", "").replace(/[?&]limit=200$/, "")] ?? [],
  );
  get.mockImplementation(async ({ checksum }) => contents[checksum]);
  return { add, firsts, contents };
}

describe("country Search evidence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-04-07T22:30:00Z")); // Already Monday in Berlin, still Sunday at Apple.
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it("counts Search only and keeps first downloads distinct from list downloads and other page views", async () => {
    const { add, firsts } = setup();
    add("a", "firsts", friday, firsts);
    add("older", "firsts", "2024-04-04", firsts.replace("\t3\t", "\t33\t"));
    const rows = await traffic("123", undefined);
    expect(rows.find((r) => r.country === "GB")).toEqual({
      day: monday,
      country: "GB",
      impressions: 35,
      productViews: 4,
      downloads: 4,
      listDownloads: 3,
    });
    expect(rows.find((r) => r.country === "US")?.downloads).toBe(0);
  });

  it("requires all seven daily dates for a weekly fallback and picks the latest full date snapshot", async () => {
    const { add, firsts } = setup();
    for (let i = 0; i < 6; i++) {
      add("d" + i, "firsts", addDays(monday, i + 1), firsts.replaceAll(monday, addDays(monday, i)), "DAILY");
    }
    const incomplete = await traffic("123", monday);
    expect(incomplete.find((r) => r.country === "GB")?.downloads).toBeNull();
    add("last", "firsts", "2024-04-01", firsts.replaceAll(monday, "2024-03-31"), "DAILY");
    add("correction", "firsts", friday, file("Download Type", [monday, "GB", "Auto-update", "9"]), "DAILY");
    const complete = await traffic("123", monday);
    expect(complete.find((r) => r.country === "GB")).toMatchObject({ downloads: 28, listDownloads: 21 });
    add(
      "later",
      "firsts",
      "2024-04-06",
      file("Download Type", [monday, "GB", "First-time download", "1,200", "Product page", "App referrer"]),
      "DAILY",
    );
    expect((await traffic("123", monday)).find((r) => r.country === "GB")).toMatchObject({
      downloads: 24,
      listDownloads: 18,
    });
  });

  it("discards tied revisions and malformed rows without losing independent Discovery counts", async () => {
    const { add, firsts, contents } = setup();
    add("one", "firsts", friday, firsts);
    add("two", "firsts", friday, firsts);
    expect((await traffic("123", monday)).find((r) => r.country === "GB")?.downloads).toBeNull();
    contents.one = firsts.replace("123", "456");
    expect((await traffic("123", monday)).find((r) => r.country === "GB")).toMatchObject({
      impressions: 35,
      productViews: 4,
      downloads: null,
      listDownloads: null,
    });
  });

  it("preserves verified weekly totals if another week's daily fallback is corrupt", async () => {
    const { add, firsts } = setup();
    add("primary", "firsts", friday, firsts);
    add("corrupt", "firsts", friday, "malformed", "DAILY");
    const rows = await traffic("123", undefined);
    expect(rows.find((r) => r.country === "GB" && r.day === monday)?.downloads).toBe(4);
  });

  it("skips a transfer week and fails closed before touching Apple for bad scope", async () => {
    setup();
    await expect(traffic("123", "2024-03-26")).resolves.toEqual([]);
    await expect(traffic("123", "2024-02-31")).rejects.toThrow("Invalid scope");
    await expect(traffic("../", undefined)).rejects.toThrow("Invalid scope");
    expect(list).not.toHaveBeenCalled();
  });

  it("keeps details from upstream failures private", async () => {
    list.mockRejectedValueOnce(Error("private report details"));
    await expect(traffic("123", undefined)).rejects.toThrow(/^Apple search reports unavailable$/);
  });
});
