// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import Lab from "@/app/keyword-lab/Lab";
import * as common from "@/app/keyword-lab/common";
import type { Outcome } from "@/lib/keyword-lab/outcomes";
vi.mock("@/app/keyword-lab/lab.module.css", () => ({ default: {} }));

const app = {
  id: "42",
  name: "Workshop",
  tracked: 0,
  hidden: false,
  search: null,
  previous: null,
  through: "",
  impressions: null,
};
const workspace = {
  id: app.id,
  name: app.name,
  external: false,
  metadataError: false,
  watches: [],
  history: [],
  reviews: [],
  releases: [],
  seeds: [],
  drafts: [],
  versions: [],
  samples: [],
};
const outcome: Outcome = {
  version: "1.1",
  baseline: "1.0",
  status: "READY_FOR_SALE",
  canComparePositions: false,
  release: "2026-03-08",
  changes: [{ locale: "en-US", before: "wood,saw", after: "wood,panels", reason: "Test panel planning." }],
  windows: [
    {
      days: 7,
      through: "2026-03-15",
      before: { impressions: 0, downloads: 0 },
      after: { impressions: null, downloads: 3 },
      overlap: true,
    },
  ],
  caveats: ["Another change shipped."],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const compared = {
  baseline: "1.0", version: "1.1", days: 7, release: "2026-03-08",
  from: "2026-03-01", through: "2026-03-15", asOf: "2026-03-13T21:15:00.000Z",
  open: true, overlap: true, conflicts: 1,
  boundaries: { baseline: "2026-02-28", next: null, sameDay: false },
};
const earlier = {
  rank: 7, returned: 22, checkedAt: "2026-03-07T23:15:00.000Z", source: "catalog-position", observedDays: 2,
};
const later = { rank: 3, returned: 31, checkedAt: "2026-03-12T08:13:00.000Z", source: "sample", observedDays: 1 };
const positions = [
  { term: "板取り 計算", country: "JP", before: earlier, after: later, change: 4, status: "up" },
  { term: "saw", country: "US", before: null, after: later, change: null, status: "missingBefore" },
  { term: "panels", country: "US", before: earlier, after: { ...later, rank: null, returned: 0 }, change: null, status: "empty" },
  { term: "wood", country: "US", before: earlier, after: { ...later, rank: null }, change: null, status: "left" },
];
function published(handler: (init: RequestInit) => Promise<Response>) {
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body));
    if (action === "workspace") return Response.json({ data: workspace });
    if (action === "outcomes") return Response.json({ data: [{ ...outcome, status: "LIVE", canComparePositions: true }] });
    return handler(init);
  });
  render(<Lab apps={[app]} />);
}

test("compares the same iPhone queries on demand and exports only matching storefronts with provenance", async () => {
  const csv = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  const calls: unknown[] = [];
  published(async (init) => {
    calls.push(JSON.parse(String(init.body)));
    return Response.json({ data: { ...compared, rows: positions } });
  });
  fireEvent.click(await screen.findByRole("button", { name: "Outcomes" }));
  const open = await screen.findByRole("button", { name: "Compare keyword positions" });
  expect(calls).toHaveLength(0);
  fireEvent.click(open);
  expect(await screen.findByText("板取り 計算")).toBeTruthy();
  expect(calls).toEqual([{ action: "releasePositions", input: { appId: app.id, version: "1.1", days: 7, betweenReleases: true } }]);
  expect(screen.getByText("Up 4")).toBeTruthy();
  expect(screen.getAllByText("2026-03-07 UTC")).toHaveLength(3);
  expect(screen.queryByText("2026-03-12 UTC")).toBeNull();
  expect(screen.getByText("Outside first 31")).toBeTruthy();
  expect(screen.getByText("No results")).toBeTruthy();
  expect(screen.getByText("No check")).toBeTruthy();
  expect(screen.getByText(/Window still open/)).toBeTruthy();
  expect(screen.getByText(/Conflicting observations/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Position change"), { target: { value: "up" } });
  expect(screen.queryByText("Outside first 31")).toBeNull();
  fireEvent.change(screen.getByLabelText("Storefront for positions"), { target: { value: "US" } });
  expect(screen.getByText("No matching searches.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Storefront for positions"), { target: { value: "JP" } });
  fireEvent.click(screen.getByRole("button", { name: "Export 1 search" }));
  const [name, [header, data]] = csv.mock.calls[0];
  expect(name).toBe("positions-42-1.1-7-between-releases");
  expect(data).toHaveLength(header.length);
  for (const [field, expected] of Object.entries({
    Storefront: "JP", Query: positions[0].term, "Before checked UTC": earlier.checkedAt, "Before source": earlier.source,
    "Before days": 2, "After depth": 31, "Places gained": 4, "Window open": "yes", "Release overlap": "yes", Scope: "Between releases", "Baseline release UTC": "2026-02-28",
  })) expect(data[header.indexOf(field)]).toBe(expected);
  fireEvent.change(screen.getByLabelText("Filter queries"), { target: { value: "absent" } });
  expect(screen.getByText("No matching searches.")).toBeTruthy();
  fireEvent.click(open);
  expect(screen.queryByLabelText("Filter queries")).toBeNull();
});

test("rejects a stale release date, retries, and aborts a comparison when the window changes", async () => {
  const signals: AbortSignal[] = [];
  published(async (init) => {
    signals.push(init.signal!);
    if (signals.length === 1) return Response.json({ data: { ...compared, release: "2026-03-09", rows: positions } });
    if (signals.length === 2) return new Promise(() => {});
    return Response.json({ data: { ...compared, days: 28, through: "2026-04-05", rows: [] } });
  });
  fireEvent.click(await screen.findByRole("button", { name: "Outcomes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Compare keyword positions" }));
  expect(await screen.findByText(/Refresh outcomes to see the current release/)).toBeTruthy();
  expect(screen.queryByText("板取り 計算")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry comparison" }));
  await waitFor(() => expect(signals[1]?.aborted).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "28 days" }));
  expect(signals[1].aborted).toBe(true);
  expect(await screen.findByText(/No dated searches/)).toBeTruthy();
  expect(screen.queryByLabelText("Filter queries")).toBeNull();
});

test("loads global outcomes on demand, distinguishes unknown from zero and highlights changed terms", async () => {
  const calls: unknown[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const call = JSON.parse(String(init.body));
    calls.push(call);
    return Response.json({ data: call.action === "workspace" ? workspace : [outcome] });
  });
  render(<Lab apps={[app]} />);
  const button = await screen.findByRole("button", { name: "Outcomes" });
  expect(calls).toHaveLength(1);
  fireEvent.click(button);
  expect(await screen.findByText("+3")).toBeTruthy();
  expect(calls.at(-1)).toEqual({ action: "outcomes", input: { appId: app.id } });
  expect(screen.getByText("—")).toBeTruthy();
  expect(screen.getByText(/overlaps/)).toBeTruthy();
  expect(screen.getByText("Another change shipped.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Compare keyword positions" })).toBeNull();
  fireEvent.click(screen.getByText(/Keyword changes/));
  expect(screen.getByText("saw").tagName).toBe("DEL");
  expect(screen.getByText("panels").tagName).toBe("INS");
  expect(screen.getByText("Test panel planning.")).toBeTruthy();
});

test("shows Apple page counts without treating an incomplete window as zero", async () => {
  const window = outcome.windows[0];
  const after = { ...window.after, pages: { list: 2, product: 0, other: 1 } };
  const data = [{ ...outcome, windows: [{ ...window, after }] }];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) =>
    Response.json({ data: JSON.parse(String(init.body)).action === "workspace" ? workspace : data }));
  render(<Lab apps={[app]} />);
  fireEvent.click(await screen.findByRole("button", { name: "Outcomes" }));
  expect((await screen.findByText("No page")).nextElementSibling?.textContent).toContain("— → 2");
  expect(screen.getByText("Product page").nextElementSibling?.textContent).toContain("— → 0");
  expect(screen.getByText("Other pages").nextElementSibling?.textContent).toContain("— → 1");
  expect(screen.getByText("Before unavailable. After 0.")).toBeTruthy();
});

test("retries after an error and cancels pending requests when switching to Mac", async () => {
  let signal: AbortSignal | undefined;
  let count = 0;
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    if (JSON.parse(String(init.body)).action === "workspace") return Response.json({ data: workspace });
    if (++count === 1) return Response.json({ error: "Reports unavailable" }, { status: 503 });
    signal = init.signal ?? undefined;
    return new Promise(() => {});
  });
  render(<Lab apps={[app]} />);
  fireEvent.click(await screen.findByRole("button", { name: "Outcomes" }));
  expect(await screen.findByText("Reports unavailable")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(signal?.aborted).toBe(false));
  expect(screen.queryByText("Reports unavailable")).toBeNull();
  fireEvent.change(screen.getByLabelText(/Platform/), { target: { value: "MAC_OS" } });
  await screen.findByRole("button", { name: "Rankings" });
  expect(signal?.aborted).toBe(true);
  expect(screen.queryByRole("button", { name: "Outcomes" })).toBeNull();
});

test("loads scoped Google evidence on demand and queues a phrase without overwriting existing weights or searching", async () => {
  const csv = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  const calls: unknown[] = [];
  const page = {
    path: "/en/apps/one", web: { clicks: 0, impressions: 9, position: 7.5 }, ai: null,
    queries: [{ term: "is one free", clicks: 0, impressions: 3, position: 4.25 },
      { term: "two, words", clicks: 0, impressions: 2, position: 5 }],
  };
  const report = {
    appId: app.id, property: "lawoflarge.app", exportedAt: "2026-03-05T12:00:00.000Z",
    timeZone: "America/Los_Angeles", previous: null, sensitivity: null, current: {
      from: "2026-02-02", through: "2026-03-01", web: { clicks: 3, impressions: 100 },
      ai: { clicks: 1, impressions: 20 }, pages: [page],
    },
  };
  published(async init => {
    calls.push(JSON.parse(String(init.body)));
    return Response.json({ data: report });
  });
  const button = await screen.findByRole("button", { name: "Google & AI" });
  fireEvent.change(screen.getByLabelText("Keywords to check"), { target: { value: "photos\t4" } });
  expect(calls).toHaveLength(0);
  fireEvent.click(button);
  const add = await screen.findByRole("button", { name: "Prepare is one free in Rankings" });
  expect(calls).toEqual([{ action: "googleSearch", input: { appId: app.id } }]);
  expect(screen.queryByRole("button", { name: /Prepare two/ })).toBeNull();
  expect(screen.getByText(/AI features are included in Web/)).toBeTruthy();
  expect(screen.getByRole("link", { name: page.path }).getAttribute("href")).toBe("https://lawoflarge.app" + page.path);
  fireEvent.click(screen.getByRole("button", { name: "Export Google CSV" }));
  const [, [header, ...rows]] = csv.mock.calls[0];
  expect(header).toContain("Scope");
  expect(rows.filter(r => r.includes("is one free"))).toHaveLength(1);
  expect(rows.filter(r => r.includes("AI features") && r.includes(page.path))).toHaveLength(0);
  fireEvent.click(add);
  expect((screen.getByLabelText("Keywords to check") as HTMLTextAreaElement).value).toBe("photos\t4\nis one free");
  expect(calls).toHaveLength(1);
});

test("handles a missing private Google report and retries without a live call to Google", async () => {
  let n = 0;
  published(async () => ++n === 1 ? Response.json({ error: "Snapshot unavailable" }, { status: 503 }) : Response.json({ data: null }));
  fireEvent.click(await screen.findByRole("button", { name: "Google & AI" }));
  expect(await screen.findByText("Snapshot unavailable")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText(/No eligible Google Search Console snapshot/)).toBeTruthy();
  expect(screen.queryByText("Snapshot unavailable")).toBeNull();
});

test("hides private outcomes for external listings", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ data: { ...workspace, external: true } }));
  render(<Lab apps={[app]} />);
  await screen.findByRole("button", { name: "Rankings" });
  expect(screen.queryByRole("button", { name: "Outcomes" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Google & AI" })).toBeNull();
});

test("load a draft on demand without changing outcomes, including a same-version revision and empty results", async () => {
  const versions = ["a".repeat(64), "b".repeat(64)];
  const exported = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  const priorTime = "2025-03-07T06:00:00.000Z";
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const { action, input } = JSON.parse(String(init.body));
    calls.push(action);
    if (action === "workspace") {
      const common = { platform: "IOS", verifiedLocales: ["en-GB"] };
      const entry = { locale: "en-GB", name: "Saw", subtitle: "Check offcuts", description: "" };
      return Response.json({ data: { ...workspace, versions: [
        { ...common, id: "v1", state: "READY_FOR_SALE", version: "1.0", createdDate: "2025-03-07T08:20:00Z",
          listings: [{ ...entry, keywords: "timber" }] },
        { ...common, id: "v2", state: "REJECTED", version: "1.1", createdDate: "2025-03-08T08:20:00Z",
          listings: [{ ...entry, keywords: "sheets" }] },
      ], samples: [{ term: "timber", country: "GB", rank: 7, returned: 13, top: [],
        day: "2025-03-08", checkedAt: "2025-03-08T09:00:00Z" }] } });
    }
    if (action === "outcomes") return Response.json({ data: [outcome] });
    const revisions = versions.map((revision) => ({
      revision, version: "2.0", build: "7", recorded: "2025-03-07T09:00:00.000Z", locales: 2,
    }));
    const current = revisions.find((v) => v.revision === input.revision) ?? revisions[0];
    const proposed = { name: current === revisions[0] ? "Board plans" : "Earlier copy", subtitle: "Check offcuts", keywords: "timber,sheets" };
    const queries = [
      { term: "panel saw", country: "GB", returned: 8, rank: 3, priority: 61, difficulty: 23, confidence: "Medium" },
      { term: "offcut", country: "GB", returned: 0, rank: null, priority: null, difficulty: null, confidence: null },
      { term: "rip cut", country: "GB", returned: 4, rank: null, priority: 12, difficulty: 22, confidence: "Low" },
    ].map((q) => ({ ...q, checkedAt: "2025-03-07T08:30:00.000Z" }));
    const rows = [
      { locale: "en-GB", before: { ...proposed, name: "Previous name", keywords: "wood" }, proposed, queries },
      { locale: "de-DE", before: null, proposed: { ...proposed, name: "Zuschnitt" }, queries: [] },
    ];
    const selected = { ...current, appId: app.id, baseline: "1.0", checkedAt: priorTime, rows };
    return Response.json({ data: { revisions, selected } });
  });
  render(<Lab apps={[app]} />);
  fireEvent.click(await screen.findByRole("button", { name: "Outcomes" }));
  await screen.findByText("+3");
  expect(calls).toEqual(["workspace", "outcomes"]);
  fireEvent.click(screen.getByRole("button", { name: "Show private proposals" }));
  await screen.findByText("Board plans");
  expect(screen.getByText("Previous name")).toBeTruthy();
  expect(screen.getByText(/Live 1\.0 → Rejected 1\.1 → Draft/)).toBeTruthy();
  expect(screen.getByText(/Wording restored for 1 search/)).toBeTruthy();
  expect(screen.getByText(/Store copy · 1\.0/)).toBeTruthy();
  expect(screen.getByText("3 of 8")).toBeTruthy();
  expect(screen.getByText("No results")).toBeTruthy();
  expect(screen.getByText("Outside first 4")).toBeTruthy();
  const picker = screen.getByLabelText("Saved revision");
  picker.focus();
  fireEvent.change(picker, { target: { value: versions[1] } });
  expect(screen.queryByText("Board plans")).toBeNull();
  expect(screen.getByRole("button", { name: /Export all 2 locales/ })).toBeDisabled();
  await screen.findByText("Earlier copy");
  expect(document.activeElement).toBe(picker);
  fireEvent.change(screen.getByLabelText("Proposal language"), { target: { value: "de-DE" } });
  expect(screen.getByText("Zuschnitt")).toBeTruthy();
  expect(screen.getByText("No prior listing")).toBeTruthy();
  expect(screen.getByText(/Comparison unavailable/)).toBeTruthy();
  expect(screen.queryByText(/Wording restored for 1 search/)).toBeNull();
  expect(screen.getByText("No saved searches for this language.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Export all 2 locales/ }));
  const [filename, csv] = exported.mock.calls[0];
  expect(filename).toBe("proposal-42-bbbbbbbbbb");
  expect(csv).toHaveLength(5);
  const [keys, first, empty, absent, unmeasured] = csv;
  for (const data of csv.slice(1)) {
    expect(data).toHaveLength(keys.length);
    expect(data[keys.indexOf("Store copy checked UTC")]).toBe(priorTime);
    expect(data[keys.indexOf("Saved UTC")]).toBe("2025-03-07T09:00:00.000Z");
  }
  expect(first[keys.indexOf("Query checked UTC")]).toBe("2025-03-07T08:30:00.000Z");
  expect(empty[keys.indexOf("Results")]).toBe(0);
  expect(absent[keys.indexOf("Results")]).toBe(4);
  expect(unmeasured[keys.indexOf("Results")]).toBeNull();
  expect(unmeasured[keys.indexOf("Query checked UTC")]).toBeNull();
  expect(screen.getByText("+3")).toBeTruthy();
  expect(calls).toEqual(["workspace", "outcomes", "proposals", "proposals"]);
  fireEvent.click(screen.getByRole("button", { name: "Hide private proposals" }));
  expect(screen.queryByText("Zuschnitt")).toBeNull();
});

test("exact phrase mode separates longer searches in top ten counts and CSV", async () => {
  const csv = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  const rows = [
    { ...positions[3], term: "café" },
    { ...positions[0], country: "US", term: "café au lait" },
  ];
  published(async () => Response.json({ data: { ...compared, rows } }));
  fireEvent.click(await screen.findByRole("button", { name: "Outcomes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Compare keyword positions" }));
  const query = await screen.findByLabelText("Filter queries");
  fireEvent.change(query, { target: { value: "  CAFE\u0301  " } });
  expect(screen.getByText(/2 → 1 across 2 comparable pairs/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Query match"), { target: { value: "exact" } });
  expect(screen.getByText(/1 → 0 across 1 comparable pair/)).toBeTruthy();
  expect(screen.getByText(/1 of 1 search with a measurable position/)).toBeTruthy();
  expect(screen.getByText(/0 rose · 0 fell · 0 held · 0 entered · 1 left/)).toBeTruthy();
  expect(screen.queryByText("café au lait")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Export 1 search" }));
  const [, [header, ...exported]] = csv.mock.calls[0];
  expect(exported.map((r: unknown[]) => r[header.indexOf("Query")])).toEqual(["café"]);
  fireEvent.change(query, { target: { value: " " } });
  expect(screen.getByText(/2 → 1 across 2 comparable pairs/)).toBeTruthy();
});

test("top ten evidence follows the storefront and term, while the result filter controls the export", async () => {
  const csv = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  const rows = [
    { ...positions[3], term: "blade" },
    { ...positions[3], term: "Blade", country: "GB" },
    { ...positions[0], term: "blade", status: "entered", change: null, before: { ...earlier, rank: null, returned: 4 },
      after: { ...later, rank: 2, returned: 5 } },
    positions[2],
  ];
  published(async () => Response.json({ data: { ...compared, rows } }));
  fireEvent.click(await screen.findByRole("button", { name: "Outcomes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Compare keyword positions" }));
  expect(await screen.findByText(/2 → 1 across 3 comparable pairs/)).toBeTruthy();
  expect(screen.getByText(/2 → 0 across 2 pairs with at least 10 products/)).toBeTruthy();
  expect(screen.getByText(/Largest drop for a repeated phrase/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Position change"), { target: { value: "tenExit" } });
  fireEvent.click(screen.getByRole("button", { name: "Export 2 searches" }));
  const [, [header, ...exported]] = csv.mock.calls[0];
  expect(exported.map((r: unknown[]) => r[header.indexOf("Top ten outcome")])).toEqual(["Exit", "Exit"]);
  expect(exported.map((r: unknown[]) => r[header.indexOf("At least ten products on both dates")])).toEqual(["yes", "yes"]);
  fireEvent.change(screen.getByLabelText("Storefront for positions"), { target: { value: "JP" } });
  expect(screen.getByText("No matching searches.")).toBeTruthy();
  expect(screen.queryByText(/Largest drop for a repeated phrase/)).toBeNull();
  expect(screen.getByText(/0 → 1 across 1 comparable pair/)).toBeTruthy();
  expect(screen.getByText(/No comparable pair has ten products on both dates/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Filter queries"), { target: { value: "unseen" } });
  expect(screen.queryByText("Top ten visibility", { selector: "strong" })).toBeNull();
});

test("switches to the wider calendar and labels the overlap without mixing old positions", async () => {
  const calls: boolean[] = [];
  published(async (init) => {
    const { betweenReleases } = JSON.parse(String(init.body)).input;
    calls.push(betweenReleases);
    return Response.json({ data: {
      ...compared, boundaries: betweenReleases ? compared.boundaries : undefined, rows: betweenReleases ? [] : positions,
    } });
  });
  fireEvent.click(await screen.findByRole("button", { name: "Outcomes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Compare keyword positions" }));
  expect(await screen.findByText(/Only dates on 1\.0 and 1\.1/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Between releases" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByText("板取り 計算")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Full calendar window" }));
  expect(await screen.findByText(/calendar window includes another release/)).toBeTruthy();
  expect(screen.getByText("板取り 計算")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Between releases" }));
  expect(await screen.findByText(/No dated searches/)).toBeTruthy();
  expect(screen.queryByText("板取り 計算")).toBeNull();
  expect(calls).toEqual([true, false, true]);
});

test("recheck evidence can be isolated and exported with the intervening reading", async () => {
  const csv = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  const previousAfter = { ...later, rank: 12, checkedAt: "2026-03-11T09:00:00.000Z" };
  const rows = [
    { ...positions[3], previousAfter, recheck: "stayedOut" },
    { ...positions[0], previousAfter, recheck: "backIn" },
    { ...positions[3], term: "tools", previousAfter: null, recheck: "unconfirmed" },
  ];
  published(async () => Response.json({ data: { ...compared, rows } }));
  fireEvent.click(await screen.findByRole("button", { name: "Outcomes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Compare keyword positions" }));
  expect(await screen.findByText(/1 of 2 exits held · 1 returned/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Position change"), { target: { value: "backIn" } });
  expect(screen.getAllByText(/12 of 31/)).toHaveLength(1);
  expect(screen.getByText("Missing a comparable second check for 1 change.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Export 1 search" }));
  const [, [header, record]] = csv.mock.calls[0];
  expect(record[header.indexOf("Prior post-release checked UTC")]).toBe(previousAfter.checkedAt);
  expect(record[header.indexOf("Top ten recheck")]).toBe("Back in top ten");
  fireEvent.change(screen.getByLabelText("Storefront for positions"), { target: { value: "US" } });
  expect(screen.getByText(/1 of 1 exit held · 0 returned/)).toBeTruthy();
  expect(screen.getByText("No matching searches.")).toBeTruthy();
});

test("the market comparison groups filters by country, displays distinct periods and exports one row per country", async () => {
  const csv = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  const rows = [
    { ...positions[3], previousAfter: { ...later, rank: 11 }, recheck: "stayedOut" },
    { ...positions[3], term: "cut", previousAfter: null, recheck: "unconfirmed" },
    positions[0],
  ];
  const recentSearch = {
    through: "2026-04-01", dates: ["2026-03-26", "2026-03-30"], downloadsComplete: true,
    rows: [
      { country: "JP", impressions: [8, 11], views: [3, 5], downloads: [0, 2] },
      { country: "US", impressions: [30, 43], views: [9, 5], downloads: [3, 1], pages: { list: [3, 0], product: [0, 1], other: [0, 0] } },
    ],
  };
  const opts: boolean[] = [];
  published(async (init) => {
    const { input } = JSON.parse(String(init.body));
    opts.push(!!input.includeRecentSearch);
    return Response.json({ data: { ...compared, rows, ...(input.includeRecentSearch ? { recentSearch } : {}) } });
  });
  fireEvent.click(await screen.findByRole("button", { name: "Outcomes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Compare keyword positions" }));
  const reveal = await screen.findByRole("button", { name: "Compare recent Search by country" });
  expect(opts).toEqual([false]);
  fireEvent.click(reveal);
  expect(await screen.findByText(/Recent App Store Search/)).toBeTruthy();
  expect(opts).toEqual([false, true]);
  expect(screen.getByText(/2 of 7 weekdays/)).toBeTruthy();
  expect(screen.getByText(/2026-03-19, 2026-03-23/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Export 2 countries" }));
  const [, [header, us, jp]] = csv.mock.calls[0];
  expect(us[header.indexOf("Country")]).toBe("US");
  expect(us[header.indexOf("Queries")]).toBe(2);
  expect(us[header.indexOf("List first downloads · later")]).toBe(0);
  expect(jp[header.indexOf("List first downloads · later")]).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show US queries" }));
  expect(screen.getByRole("button", { name: "Export 2 searches" })).toBeTruthy();
  expect(screen.queryByText("Japan")).toBeNull();
  fireEvent.change(screen.getByLabelText("Storefront for positions"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Position change"), { target: { value: "unconfirmed" } });
  expect(screen.getByRole("button", { name: "Export 1 country" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Export 1 search" })).toBeTruthy();
  expect(screen.queryByText("Japan")).toBeNull();
});

test("network failure on the optional search keeps the active query and lets the owner retry inline", async () => {
  let n = 0;
  published(async () => {
    if (++n === 2) throw new TypeError("Connection lost");
    return Response.json({ data: { ...compared, rows: positions, ...(n === 3 ? { recentSearch: null } : {}) } });
  });
  fireEvent.click(await screen.findByRole("button", { name: "Outcomes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Compare keyword positions" }));
  fireEvent.change(await screen.findByLabelText("Filter queries"), { target: { value: "wood" } });
  fireEvent.click(screen.getByRole("button", { name: "Compare recent Search by country" }));
  const again = await screen.findByRole("button", { name: "Retry country data" });
  expect(screen.getByRole("button", { name: "Export 1 search" })).toBeTruthy();
  fireEvent.click(again);
  expect(await screen.findByText(/Recent Search by country is unavailable/)).toBeTruthy();
  expect((screen.getByLabelText("Filter queries") as HTMLInputElement).value).toBe("wood");
});

test("a changed release invalidates the first report before a delayed retry can expose it again", async () => {
  let n = 0;
  published(async () => {
    if (++n === 3) return new Promise(() => {});
    return Response.json({ data: { ...compared, rows: positions, ...(n === 2 ? { release: "2026-03-09" } : {}) } });
  });
  fireEvent.click(await screen.findByRole("button", { name: "Outcomes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Compare keyword positions" }));
  fireEvent.click(await screen.findByRole("button", { name: "Compare recent Search by country" }));
  fireEvent.click(await screen.findByRole("button", { name: "Retry comparison" }));
  expect(screen.queryByLabelText("Filter queries")).toBeNull();
  expect(screen.getByText("Loading saved searches…")).toBeTruthy();
});

test("shows the top ten context after filtering, with country-specific links and an auditable export", async () => {
  const csv = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  const rows = ["GB", "US"].map(country => ({
    ...positions[3], country, previousAfter: { ...later, rank: 11 }, recheck: "stayedOut",
    competition: { original: 9, retained: 9, rechecked: true,
      entrants: [{ id: "999", name: "Other app", rank: 6, priorRank: 9 }] },
  }));
  published(async () => Response.json({ data: { ...compared, rows } }));
  fireEvent.click(await screen.findByRole("button", { name: "Outcomes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Compare keyword positions" }));
  expect(await screen.findByText("Who else moved in the top ten?")).toBeTruthy();
  expect(screen.getByText(/Only our app left in 2 of 2/)).toBeTruthy();
  expect(screen.getByText(/entered and stayed in 2 of 2 storefronts/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Storefront for positions"), { target: { value: "GB" } });
  expect(screen.queryByText(/entered and stayed/)).toBeNull();
  expect(screen.getByText(/Only our app left in 1 of 1/)).toBeTruthy();
  fireEvent.click(screen.getByText(/9 of 9 other apps/));
  expect(screen.getByRole("link", { name: "Other app" }).getAttribute("href")).toBe("https://apps.apple.com/gb/app/id999");
  expect(screen.getByText(/#9 → #6/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Export 1 search" }));
  const [, [header, record]] = csv.mock.calls[0];
  expect(record[header.indexOf("Other apps still in top ten")]).toBe(9);
  expect(record[header.indexOf("New top ten IDs")]).toBe("999");
  expect(record[header.indexOf("New IDs on both later checks")]).toBe("999");
});

test("a direct Google link follows the active app and keeps the selected App Store market", async () => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (_input: string, init: RequestInit) => {
    const { action, input } = JSON.parse(String(init.body));
    calls.push(action + " " + input.appId);
    return Response.json({ data: action === "workspace" ? workspace : null });
  });
  const props = { apps: [app], requested: app.id, storefront: "FR" };
  const page = render(<Lab {...props} view="google" />);
  expect(await screen.findByText(/No eligible Google Search Console snapshot/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Google & AI" }).getAttribute("aria-current")).toBe("page");
  expect((screen.getByLabelText("Storefront") as HTMLSelectElement).value).toBe("FR");
  expect(calls).toEqual(["workspace 42", "googleSearch 42"]);
  page.rerender(<Lab {...props} />);
  expect(await screen.findByLabelText("Keywords to check")).toBeTruthy();
  page.rerender(<Lab {...props} view="google" />);
  expect(await screen.findByText(/No eligible Google Search Console snapshot/)).toBeTruthy();
  expect(calls).toEqual(["workspace 42", "googleSearch 42", "googleSearch 42"]);
});

test("unknown and hidden Google link targets never open a different app’s report", async () => {
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (_input: string, init: RequestInit) => {
    const { action, input } = JSON.parse(String(init.body));
    requests.push(action + " " + input.appId);
    return Response.json({ data: action === "workspace" ? workspace : null });
  });
  const apps = [app, { ...app, id: "77", hidden: true }];
  const page = render(<Lab apps={apps} requested="77" view="google" />);
  expect(await screen.findByLabelText("Keywords to check")).toBeTruthy();
  page.rerender(<Lab apps={apps} requested="567" view="google" />);
  expect(screen.getByLabelText("Keywords to check")).toBeTruthy();
  expect(requests).toEqual(["workspace 42"]);
});

test("an Outcomes link opens iOS release evidence and never opens a blank section on Mac", async () => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (_input: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body));
    calls.push(action);
    return Response.json({ data: action === "workspace" ? workspace : [] });
  });
  render(<Lab apps={[app]} requested={app.id} view="outcomes" />);
  const button = await screen.findByRole("button", { name: "Outcomes" });
  expect(button.getAttribute("aria-current")).toBe("page");
  await waitFor(() => expect(calls).toContain("outcomes"));
  fireEvent.change(screen.getByLabelText("Platform"), { target: { value: "MAC_OS" } });
  expect(await screen.findByLabelText("Keywords to check")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Outcomes" })).toBeNull();
});

test("opening Google on a phone reveals the selected tab without scrolling the page", async () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
    const x = this.tagName === "BUTTON" && this.textContent === "Google & AI" ? 420 : 0;
    return new DOMRect(x, 500, this.tagName === "NAV" ? 300 : 80, 40);
  });
  vi.stubGlobal("fetch", async (_input: string, init: RequestInit) =>
    Response.json({ data: JSON.parse(String(init.body)).action === "workspace" ? workspace : null }));
  render(<Lab apps={[app]} requested={app.id} view="google" />);
  const tabs = await screen.findByRole("navigation", { name: "Keyword Lab sections" });
  expect(tabs.scrollLeft).toBeGreaterThanOrEqual(200);
  expect(window.scrollY).toBe(0);
});
