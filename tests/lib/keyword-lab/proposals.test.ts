import { beforeEach, expect, test, vi } from "vitest";
import { recordProposal, run } from "@/lib/keyword-lab/service";
import { markets } from "@/lib/keyword-lab/engine";
import { configPath, runStatusPath } from "@/lib/store/paths";

const db = vi.hoisted(() => ({ readJson: vi.fn(), writeJson: vi.fn() }));
vi.mock("@/lib/store/store", () => ({ ghBackendFromEnv: () => ({}), makeStore: () => db }));

const file = "data/42/keyword-lab/proposals.json";
const revision = "a".repeat(64);
const query = {
  term: "panel saw", country: "GB", checkedAt: "2025-03-07T08:30:00.000Z",
  returned: 8, rank: 3, priority: 61, difficulty: 25, confidence: "Medium",
};
const row = {
  locale: "en-GB",
  before: { name: "Saw Cuts", subtitle: "Your panel list", keywords: "timber" },
  proposed: { name: "Panel Saw", subtitle: "Plan each cut", keywords: "timber,sheet" },
  queries: [query],
};
const snapshot = {
  appId: "42", revision, version: "1.1", build: "7", recorded: "2025-03-07T09:00:00.000Z",
  baseline: "1.0", checkedAt: "2025-03-07T08:00:00.000Z", rows: [row],
};
const next = { ...snapshot, revision: "b".repeat(64), recorded: "2025-03-08T09:00:00.000Z" };
const input = { appId: "42" };
let files: Map<string, unknown>;
beforeEach(() => {
  vi.resetAllMocks();
  files = new Map<string, unknown>([
    [configPath(), { apps: { "42": {} } }],
    [runStatusPath(), { activeAppIds: ["42"] }],
    [file, [snapshot, next]],
  ]);
  db.readJson.mockImplementation((p: string, fallback: unknown) => files.get(p) ?? fallback);
  db.writeJson.mockImplementation((p, value, _reason, merge) => files.set(p, merge(files.get(p), value)));
});

test("private proposals keep two revisions for the same version and build without an Apple version ID", async () => {
  const page = await run("proposals", input, true);
  expect(page.revisions.map((s) => s.revision)).toEqual([next.revision, revision]);
  expect(page.selected).toEqual(next);
  expect((await run("proposals", { ...input, revision })).selected).toEqual(snapshot);
  files.set(file, [snapshot, { ...next, recorded: snapshot.recorded }]);
  expect((await run("proposals", input)).selected?.revision).toBe(next.revision);
  expect(db.writeJson).not.toHaveBeenCalled();
  expect(new Set(db.readJson.mock.calls.map(([p]) => p))).toEqual(new Set([configPath(), runStatusPath(), file]));
});

test("a missing archive is empty and an unknown revision never selects a different build", async () => {
  files.delete(file);
  expect(await run("proposals", input)).toEqual({ revisions: [], selected: null });
  files.set(file, [snapshot]);
  await expect(run("proposals", { ...input, revision: next.revision })).rejects.toThrow();
});

test("external apps, path fragments and write parameters cannot read proposals", async () => {
  for (const bad of [{ appId: "83" }, { ...input, revision: "../drafts" }, { ...input, write: true }])
    await expect(run("proposals", bad, true)).rejects.toThrow();
  expect(db.readJson.mock.calls.every(([p]) => p === configPath() || p === runStatusPath())).toBe(true);
  expect(db.writeJson).not.toHaveBeenCalled();
});

test("an ownership cutoff excludes older snapshots, baselines and sample times, including invalid cutoffs", async () => {
  const newTime = "2025-03-08T08:00:00.000Z";
  const recent = { ...next, revision: "c".repeat(64), checkedAt: newTime };
  const clean = { ...recent, revision: "d".repeat(64), rows: [{ ...row, queries: [{ ...query, checkedAt: newTime }] }] };
  files.set(file, [snapshot, next, recent, clean]);
  files.set(configPath(), { apps: { "42": { countFrom: "2025-03-08" } } });
  const result = await run("proposals", input);
  expect(result.selected).toEqual(clean);
  expect(result.revisions).toHaveLength(1);
  files.set(configPath(), { apps: { "42": { countFrom: "2025-03-33" } } });
  expect((await run("proposals", input)).selected).toBeNull();
});

test("invalid or cross-app records fail closed, including a rank outside the returned results", async () => {
  for (const records of [
    [{ ...snapshot, appId: "43" }],
    [snapshot, { ...next, revision }],
    [{ ...snapshot, privateNotes: "not for export" }],
    [{ ...snapshot, rows: [row, row] }],
    [{ ...snapshot, rows: [{ ...row, queries: [{ ...query, rank: 9 }] }] }],
    [{ ...snapshot, rows: [{ ...row, queries: [{ ...query, confidence: "High" }] }] }],
    [{ ...snapshot, rows: [{ ...row, queries: [{ ...query, difficulty: null }] }] }],
    [{ ...snapshot, rows: [{ ...row, queries: [{ ...query, rank: 1, returned: 2 }] }] }],
    [{ ...snapshot, rows: [{ ...row, queries: [query, query] }] }],
    [{ ...snapshot, rows: [{ ...row, queries: [{ ...query, checkedAt: next.recorded }] }] }],
    [{ ...snapshot, baseline: null }],
    [{ ...snapshot, rows: [{ ...row, before: { ...row.before, name: "" } }] }],
  ]) {
    files.set(file, records);
    await expect(run("proposals", input)).rejects.toThrow();
  }
});

test("first releases distinguish no measurements, empty catalogs and absence from the sample", async () => {
  const empty = { ...query, rank: null, returned: 0, priority: null, difficulty: null, confidence: null };
  const rows = [
    { ...row, before: null, queries: [empty, { ...query, term: "timber cuts", rank: null },
      { ...query, term: "❶", priority: null }] },
    { ...row, locale: "en-US", before: null, queries: [] },
  ];
  files.set(file, [{ ...snapshot, baseline: null, rows }]);
  expect((await run("proposals", input)).selected?.rows).toEqual(rows);
});

test("the local writer uses current discovery and acquisition dates before the first write", async () => {
  await expect(recordProposal("83", { ...snapshot, appId: "83" })).rejects.toThrow();
  await expect(recordProposal("42", { ...snapshot, appId: "83" })).rejects.toThrow();
  await expect(recordProposal("42", { ...snapshot, recorded: "2999-01-01T10:00:00.000Z" })).rejects.toThrow();
  files.set(configPath(), { apps: { "42": { countFrom: "2025-03-08" } } });
  await expect(recordProposal("42", { ...next, checkedAt: next.recorded })).rejects.toThrow();
  files.delete(runStatusPath());
  await expect(recordProposal("42", next)).rejects.toThrow();
  expect(db.writeJson).not.toHaveBeenCalled();
});

test("appends a new proposal once, rejects a conflicting retry and leaves release history intact", async () => {
  files.set(file, [snapshot]);
  await recordProposal("42", next);
  await recordProposal("42", next);
  expect(files.get(file)).toEqual([snapshot, next]);
  await expect(recordProposal("42", { ...next, build: "8" })).rejects.toThrow("different data");
  expect(files.get(file)).toEqual([snapshot, next]);
  expect(db.writeJson.mock.calls.every(([p]) => p === file)).toBe(true);
});

test("a write preserves zero returned results without presenting a difficulty or confidence", async () => {
  files.delete(file);
  const empty = { ...query, returned: 0, rank: null, difficulty: null, priority: null, confidence: null };
  const proposal = { ...next, rows: [{ ...row, queries: [empty] }] };
  await recordProposal("42", proposal);
  expect((await run("proposals", input)).selected).toEqual(proposal);
});

test("keeps all mapped markets and rejects a different locale's storefront during import", async () => {
  const queries = markets.filter((m) => m.locales.includes(row.locale)).flatMap(({ code }) =>
    [query.term, "woodwork"].map((term) => ({ ...query, term, country: code })),
  );
  expect(queries.length).toBeGreaterThan(200);
  const wrong = { ...row, queries: [{ ...query, country: "CA" }] };
  await expect(recordProposal("42", { ...snapshot, rows: [wrong] })).rejects.toThrow();
  expect(db.writeJson).not.toHaveBeenCalled();
  files.delete(file);
  await recordProposal("42", { ...snapshot, rows: [{ ...row, queries }] });
  expect((await run("proposals", input)).selected?.rows[0].queries).toEqual(queries);
});
