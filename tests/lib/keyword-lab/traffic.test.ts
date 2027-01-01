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

function setup(withDiscovery = true) {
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
  if (withDiscovery) add("traffic", "views", friday, weekly);
  list.mockImplementation(
    async (_key, path: string) => resources[path.replace("/v1/", "").replace(/[?&]limit=200$/, "")] ?? [],
  );
  get.mockImplementation(async ({ checksum }) => contents[checksum]);
  return { add, firsts, contents, weekly, resources };
}

function discoveryDays(add: ReturnType<typeof setup>["add"], days = 7) {
  for (let i = 0; i < days; i++) {
    const day = addDays(monday, i);
    add("d" + i, "views", addDays(day, 1), file("Event",
      [day, "GB", "Impression", "8"],
      [day, "GB", "Page view", "1", "Product page"],
      [day, "GB", "Page view", "2", "Store sheet"],
    ), "DAILY");
  }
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
      productDownloads: 1,
      otherDownloads: 0,
      discoverySource: "weekly",
      downloadSource: "weekly",
    });
    expect(rows.find((r) => r.country === "US")?.downloads).toBe(0);
    expect(list.mock.calls.some(([, path]) => path.includes("views/instances?filter[granularity]=DAILY"))).toBe(false);
  });

  it.each([
    ["Auto-update", "0", null],
    ["New unrecognized event", "2", null],
    ["Auto-update", "1", 6],
    ["First-time download", "0", 6],
  ] as const)("checks day seven before summing six days with %s and count %s", async (event, count, expected) => {
    const { add } = setup();
    for (let i = 0; i < 7; i++) {
      const day = addDays(monday, i);
      add("d" + i, "firsts", addDays(day, 1),
        file("Download Type", [day, "GB", i < 6 ? "First-time download" : event, i < 6 ? "1" : count]), "DAILY");
    }
    const row = (await traffic("123", monday)).find(r => r.country === "GB");
    expect(row).toMatchObject({
      downloads: expected, listDownloads: expected, downloadSource: expected === null ? null : "daily", impressions: 35,
    });
  });

  it("limits an unknown download type to its own week in either row order", async () => {
    const { add, contents } = setup();
    const earlier = addDays(monday, -7);
    const valid = [monday, "GB", "First-time download", "4"];
    const unknown = [monday, "GB", "Unexpected", "2"];
    const prior = [earlier, "GB", "First-time download", "2"];
    add("d", "firsts", friday, file("Download Type", prior, valid, unknown));
    for (const pair of [[valid, unknown], [unknown, valid]]) {
      contents.d = file("Download Type", prior, ...pair);
      const rows = (await traffic("123", earlier)).filter(r => r.country === "GB");
      expect(rows.find(r => r.day === monday)?.downloads).toBeNull();
      expect(rows.find(r => r.day === earlier)?.downloads).toBe(2);
    }
  });

  it("uses the last valid daily count after an invalid revision in either order", async () => {
    const { add, contents } = setup();
    for (let i = 0; i < 7; i++) {
      const day = addDays(monday, i);
      add("d" + i, "firsts", "2024-04-01", file("Download Type", [day, "GB", "First-time download", "1"]), "DAILY");
    }
    const last = addDays(monday, 6);
    const valid = [last, "GB", "First-time download", "4"];
    const unexpected = [last, "GB", "Unexpected", "2"];
    add("revised", "firsts", "2024-04-02", file("Download Type", valid, unexpected), "DAILY");
    for (const pair of [[valid, unexpected], [unexpected, valid]]) {
      contents.revised = file("Download Type", ...pair);
      const rows = await traffic("123", monday);
      expect(rows.find(r => r.country === "GB")).toMatchObject({ downloads: 7, listDownloads: 7 });
    }
  });

  it("groups Apple territory identifiers with their storefront codes and ignores unrelated unknowns", async () => {
    const { add } = setup(false);
    add("f", "firsts", friday, file("Download Type",
      [monday, "GB", "First-time download", "1"],
      [monday, "GBR", "First-time download", "3", "Product page"],
      [monday, "", "Auto-update", "8"],
      [monday, "Unavailable", "First-time download", "3", "No page", "App referrer"],
      [monday, "", "First-time download", "0"],
    ));
    add("v", "views", friday, file("Event",
      [monday, "GBR", "Impression", "35"],
      [monday, "GB", "Page view", "4", "Product page"],
      [monday, "", "Page view", "2", "Store sheet"],
      [monday, "ZZ", "Impression", "17", "", "App Store browse"],
    ));
    const rows = await traffic("123", monday);
    expect(rows.find(r => r.country === "GB")).toMatchObject({
      impressions: 35, productViews: 4, downloads: 4, listDownloads: 1, productDownloads: 3,
    });
    expect(rows.find(r => r.country === "US")).toMatchObject({ impressions: 0, downloads: 0 });
  });

  it.each(["", "ZZ", "Unavailable"])("withholds only the week with unassigned Search firsts (%s)", async country => {
    const { add, firsts } = setup();
    const earlier = addDays(monday, -7);
    add("f", "firsts", friday, file("Download Type",
      [earlier, "GB", "First-time download", "2"],
      [monday, country, "First-time download", "1"],
      [monday, "GB", "First-time download", "3"],
    ));
    for (let i = 0; i < 7; i++) {
      add("d" + i, "firsts", friday, firsts.replaceAll(monday, addDays(monday, i)), "DAILY");
    }
    const rows = await traffic("123", earlier);
    expect(rows.find(r => r.day === earlier && r.country === "GB")?.downloads).toBe(2);
    expect(rows.find(r => r.day === monday && r.country === "GB")).toMatchObject({
      impressions: 35, productViews: 4, downloads: null, listDownloads: null, productDownloads: null,
      otherDownloads: null, downloadSource: null,
    });
    expect(rows.find(r => r.day === monday && r.country === "DE")?.downloads).toBeNull();
  });

  it("keeps only fully assigned Discovery counters after a revised daily delivery", async () => {
    const { add, contents, firsts } = setup(false);
    add("f", "firsts", friday, firsts);
    discoveryDays(add);
    add("new", "views", friday, file("Event",
      [monday, "", "Page view", "1", "Product page"],
      [monday, "GB", "Impression", "2"],
    ), "DAILY");
    const rows = await traffic("123", monday);
    expect(rows.find(r => r.country === "GB")).toMatchObject({ impressions: 50, productViews: null, downloads: 4 });
    expect(rows.find(r => r.country === "DE")).toMatchObject({ impressions: 0, productViews: null, downloads: 0 });
    contents.new = file("Event", [monday, "GB", "Page view", "2", "Product page"], [monday, "ZZ", "Impression", "1"]);
    expect((await traffic("123", monday)).find(r => r.country === "GB")).toMatchObject({
      impressions: null, productViews: 8, downloads: 4,
    });
  });

  it("does not claim Discovery coverage when neither counter has a complete territory breakdown", async () => {
    const { add, firsts } = setup(false);
    add("f", "firsts", friday, firsts);
    add("v", "views", friday, file("Event", [monday, "", "Impression", "3"], [monday, "", "Page view", "1", ""]));
    expect((await traffic("123", monday)).find(r => r.country === "GB")).toMatchObject({
      impressions: null, productViews: null, discoverySource: null, downloads: 4, downloadSource: "weekly",
    });
  });

  it("keeps country totals when a Search row has no page classification", async () => {
    const { add } = setup(false);
    add("f", "firsts", friday, file("Download Type",
      [monday, "GB", "First-time download", "6"],
      [monday, "GB", "First-time download", "3", " "],
      [monday, "GB", "First-time download", "2", "Product page"],
      [monday, "US", "First-time download", "2", " No page "],
      [monday, "US", "First-time download", "3", "", "Web referrer"],
    ));
    add("v", "views", friday, file("Event",
      [monday, "GB", "Impression", "35", ""],
      [monday, "GB", "Page view", "4", ""],
      [monday, "GB", "Page view", "3", "Product page"],
      [monday, "US", "Page view", "1", " Product page "],
      [monday, "US", "Page view", "0", ""],
    ));
    const rows = await traffic("123", monday);
    expect(rows.find(r => r.country === "GB")).toMatchObject({
      downloads: 11, listDownloads: null, productDownloads: null, otherDownloads: null, productViews: null, impressions: 35,
    });
    expect(rows.find(r => r.country === "US")).toMatchObject({ downloads: 2, listDownloads: 2, productViews: 1 });
    expect(rows.find(r => r.country === "DE")).toMatchObject({ downloads: 0, listDownloads: 0, productViews: 0 });
  });

  it("keeps incomplete page splits unknown across daily aggregation and missing columns", async () => {
    const { add, contents } = setup(false);
    discoveryDays(add);
    for (let i = 0; i < 7; i++) {
      const day = addDays(monday, i);
      add("f" + i, "firsts", friday, file("Download Type", [day, "GB", "First-time download", "2"]), "DAILY");
    }
    for (const name of ["d2", "f2"]) {
      contents[name] = contents[name].split("\r\n").map(line =>
        line.split("\t").filter((_, i) => i !== 4).join("\t")).join("\r\n");
    }
    const rows = await traffic("123", monday);
    expect(rows.find(r => r.country === "GB")).toMatchObject({
      downloads: 14, listDownloads: null, productDownloads: null, otherDownloads: null, productViews: null, impressions: 56,
    });
  });

  it.each(["DAILY", "WEEKLY"])("partitions first downloads by actual page on %s reports", async (mode) => {
    const { add } = setup();
    const count = mode === "DAILY" ? 7 : 1;
    for (let i = 0; i < count; i++) {
      const day = addDays(monday, i);
      add("d" + i, "firsts", friday, file("Download Type",
        [day, "GB", "First-time download", "4"],
        [day, "GB", "First-time download", "2", "Product page"],
        [day, "GB", "First-time download", "1", "Store sheet"],
        [day, "GB", "First-time download", "2", "In-app event"],
        [day, "GB", "Redownload", "5", "Product page"],
        [day, "GB", "First-time download", "3", "Product page", "Web referrer"],
      ), mode);
    }
    const rows = await traffic("123", monday);
    expect(rows.find(r => r.country === "GB")).toMatchObject({
      downloads: count * 9, listDownloads: count * 4, productDownloads: count * 2, otherDownloads: count * 3,
      productViews: 4, impressions: 35,
    });
    expect(rows.find(r => r.country === "DE")).toMatchObject({
      downloads: 0, listDownloads: 0, productDownloads: 0, otherDownloads: 0,
    });
  });

  it("recovers the latest Discovery week without requiring or inventing downloads", async () => {
    const { add } = setup(false);
    add("old", "views", monday, "unrelated old daily file", "DAILY");
    discoveryDays(add);
    const rows = await traffic("123", undefined);
    expect(rows.find((r) => r.country === "GB")).toMatchObject({
      day: monday, impressions: 56, productViews: 7, discoverySource: "daily",
      downloads: null, listDownloads: null, downloadSource: null,
    });
    expect(rows.find((r) => r.country === "US")).toMatchObject({ impressions: 0, productViews: 0 });
    expect(get).toHaveBeenCalledTimes(7);
  });

  it("requires seven relevant Discovery dates across all sources and keeps the independent week", async () => {
    const { add, firsts, contents } = setup(false);
    add("week", "firsts", friday, firsts);
    discoveryDays(add, 6);
    const day = addDays(monday, 6);
    add("last", "views", friday, file("Event", [day, "GB", "Get", "5"]), "DAILY");
    const gb = async () => (await traffic("123", monday)).find((r) => r.country === "GB");
    expect(await gb()).toMatchObject({
      impressions: null, productViews: null, discoverySource: null, downloads: 4, downloadSource: "weekly",
    });
    contents.last = file("Event", [day, "US", "Page view", "2", "Developer page", "App Store browse"]);
    expect(await gb()).toMatchObject({ impressions: 48, productViews: 6, discoverySource: "daily", downloads: 4 });
    contents.last = "malformed";
    expect(await gb()).toMatchObject({ impressions: null, productViews: null, downloads: 4 });
  });

  it("keeps a revised Discovery pair together, ignores aged zeros, and withholds conflicting daily dates", async () => {
    const { add } = setup(false);
    discoveryDays(add);
    add("revision", "views", "2024-04-03", file("Event", [monday, "GB", "Impression", "2"]), "DAILY");
    add("expired", "views", friday, file("Event", [monday, "GB", "Impression", "0"]), "DAILY");
    expect((await traffic("123", monday)).find((r) => r.country === "GB")).toMatchObject({
      impressions: 50, productViews: 6,
    });
    add("tie", "views", "2024-04-03", file("Event", [monday, "GB", "Impression", "3"]), "DAILY");
    await expect(traffic("123", monday)).resolves.toEqual([]);
  });

  it("cannot age out a zero published on the same day as a conflicting positive revision", async () => {
    const { add } = setup(false);
    discoveryDays(add);
    add("tie", "views", addDays(monday, 1), file("Event", [monday, "GB", "Impression", "0"]), "DAILY");
    await expect(traffic("123", monday)).resolves.toEqual([]);
  });

  it.each(["weekly", "weekly tie", "daily tie"])("retains a Get-only %s as observed without counting it", async (kind) => {
    const { add, firsts } = setup(kind === "weekly tie");
    add("confirmed", "firsts", friday, firsts);
    discoveryDays(add);
    const daily = kind === "daily tie";
    add("taps", "views", daily ? addDays(monday, 1) : friday,
      file("Event", [monday, "GB", "Get", "5"]), daily ? "DAILY" : "WEEKLY");
    const rows = await traffic("123", monday);
    expect(rows.find((r) => r.country === "GB")).toMatchObject({
      impressions: null, productViews: null, discoverySource: null, downloads: 4, downloadSource: "weekly",
    });
    expect(list.mock.calls.some(([, path]) => path.includes("views/instances?filter[granularity]=DAILY"))).toBe(daily);
  });

  it("keeps counters sharing the same file with Get taps, in either order", async () => {
    const { add } = setup(false);
    add("mixed", "views", friday, file("Event",
      [monday, "GB", "Get", "5"],
      [monday, "GB", "Impression", "35"],
      [monday, "GB", "Get", "8"],
    ));
    const rows = await traffic("123", monday);
    expect(rows.find((r) => r.country === "GB")).toMatchObject({
      impressions: 35, productViews: 0, discoverySource: "weekly",
    });
  });

  it("never substitutes daily traffic for an ambiguous weekly delivery", async () => {
    const { add, weekly } = setup();
    add("disputed", "views", friday, weekly.replace("\t35\t", "\t10\t"));
    discoveryDays(add);
    await expect(traffic("123", monday)).resolves.toEqual([]);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("bounds daily Discovery reads even when Apple lists excess revisions", async () => {
    const { add, weekly } = setup(false);
    for (let i = 0; i < 15; i++) add("d" + i, "views", friday, weekly, "DAILY");
    await expect(traffic("123", monday)).resolves.toEqual([]);
    expect(get).not.toHaveBeenCalled();
  });

  it("stops starting new segment reads after the deadline, even within a daily report", async () => {
    const { add, resources, contents } = setup(false);
    discoveryDays(add, 1);
    resources["analyticsReportInstances/d0/segments"].push({ id: "extra", attributes: { checksum: "extra" } });
    get.mockImplementationOnce(async () => {
      vi.advanceTimersByTime(40_000);
      return contents.d0;
    });
    await expect(traffic("123", monday)).resolves.toEqual([]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("preserves prior weeks if seven valid daily totals overflow when combined", async () => {
    const { add, weekly, contents } = setup(false);
    const prior = addDays(monday, -7);
    add("lastWeek", "views", friday, weekly.replaceAll(monday, prior));
    discoveryDays(add);
    contents.d0 = file("Event", [monday, "GB", "Impression", String(Number.MAX_SAFE_INTEGER)]);
    const rows = await traffic("123", undefined);
    expect(rows.filter((r) => r.country === "GB")).toMatchObject([{ day: prior, impressions: 35 }]);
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
    expect(complete.find((r) => r.country === "GB")).toMatchObject({
      downloads: 28, listDownloads: 21, discoverySource: "weekly", downloadSource: "daily",
    });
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
    for (let i = 0; i < 7; i++) {
      add("d" + i, "firsts", friday, firsts.replaceAll(monday, addDays(monday, i)), "DAILY");
    }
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
