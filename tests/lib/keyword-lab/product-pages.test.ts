import { beforeEach, expect, test, vi } from "vitest";
import { run } from "@/lib/keyword-lab/service";
import { pageTerms } from "@/lib/keyword-lab/page-terms";
import { configPath, runStatusPath } from "@/lib/store/paths";

const mocks = vi.hoisted(() => ({ apple: vi.fn(), store: vi.fn(), cached: vi.fn() }));
vi.mock("@/lib/store/store", () => ({
  ghBackendFromEnv: () => ({}),
  makeStore: (_: unknown, opts?: { cacheReads?: boolean }) => ({
    readJson: opts?.cacheReads && mocks.cached.getMockImplementation() ? mocks.cached : mocks.store,
  }),
}));
vi.mock("@/env", () => ({ env: () => ({}) }));
vi.mock("@/lib/asc/jwt", () => ({ ascKeyFromEnv: () => ({}) }));
vi.mock("@/lib/asc/client", () => ({ ascGetJson: mocks.apple }));

const group = <T>(data: T[]) => ({ data, meta: { paging: { total: data.length } } });
const resource = (id: string, type: string) => ({ id, type });
const appId = "42";

function index(states: string[] = ["APPROVED"], visible = true) {
  const versions = states.map((state, i) => ({
    ...resource("version-" + i, "appCustomProductPageVersions"), attributes: { state },
  }));
  return {
    ...group([{
      ...resource("page", "appCustomProductPages"),
      attributes: { name: "Study plan", visible },
      relationships: { appCustomProductPageVersions: group(versions.map(({ type, id }) => ({ type, id }))) },
    }]),
    included: versions,
  };
}

function details() {
  const words = ["café", "PDF", "study guide"].map((id) => resource(id, "appKeywords"));
  return {
    ...group(["fr-CA", "fr-FR"].map((locale, i) => ({
      ...resource("copy-" + i, "appCustomProductPageLocalizations"),
      attributes: { locale },
      relationships: { searchKeywords: group(i ? [] : words) },
    }))),
    included: words,
  };
}

function catalog(config: object) {
  mocks.store.mockImplementation((path: string) => {
    if (path === configPath()) return { apps: { [appId]: config } };
    if (path === runStatusPath()) return { activeAppIds: [appId] };
    throw Error("Unexpected data access");
  });
}

beforeEach(() => {
  mocks.apple.mockReset();
  mocks.cached.mockReset();
  catalog({});
});

test("a stale visible snapshot never authorizes a live lookup after the app is hidden", async () => {
  mocks.cached.mockImplementation(mocks.store.getMockImplementation()!);
  catalog({ hidden: true });
  mocks.apple.mockResolvedValueOnce(index([], false));
  await expect(run("productPages", { appId })).rejects.toThrow("App unavailable");
  expect(mocks.cached).not.toHaveBeenCalled();
  expect(mocks.apple).not.toHaveBeenCalled();
});

test("inspects the approved version, keeps multiword terms intact and separates three locale states", async () => {
  mocks.apple.mockResolvedValueOnce(index(["WAITING_FOR_REVIEW", "APPROVED"])).mockResolvedValueOnce(details());
  const data = await run("productPages", { appId }, true);
  expect(mocks.apple).toHaveBeenCalledTimes(2);
  expect(mocks.apple.mock.calls[0][1]).toMatch(/^\/v1\/apps\/42\/appCustomProductPages\?/);
  expect(mocks.apple.mock.calls[1][1]).toMatch(/^\/v1\/appCustomProductPageVersions\/version-1\/appCustomProductPageLocalizations\?/);
  expect(data).toMatchObject({ approved: 1, hidden: 0, unapproved: 0, batch: 1, batches: 1 });
  expect(pageTerms(data.pages, "fr-CA", " cafe\u0301, pdf,study,guide ")).toEqual([{
    name: "Study plan", assigned: ["café", "PDF", "study guide"], missing: ["PDF", "study guide"],
  }]);
  expect(pageTerms(data.pages, "fr-FR", "")).toEqual([{ name: "Study plan", assigned: [], missing: [] }]);
  expect(pageTerms(data.pages, "en-GB", "study guide")).toEqual([{ name: "Study plan", assigned: null, missing: null }]);
});

test("hidden, unapproved and absent pages are separate from keyword-free localizations", async () => {
  mocks.apple.mockResolvedValueOnce(index(["APPROVED"], false))
    .mockResolvedValueOnce(index(["WAITING_FOR_REVIEW"])).mockResolvedValueOnce(group([]));
  for (const [hidden, unapproved] of [[1, 0], [0, 1], [0, 0]]) {
    expect(await run("productPages", { appId })).toMatchObject({ pages: [], approved: 0, hidden, unapproved });
  }
  expect(mocks.apple).toHaveBeenCalledTimes(3);
});

test("reads only the requested group of five pages in stable order", async () => {
  const many = Array.from({ length: 6 }, (_, i) => {
    const item = index();
    item.data[0].id = "page-" + i;
    item.data[0].attributes.name = "Guide " + i;
    item.included[0].id = item.data[0].relationships.appCustomProductPageVersions.data[0].id = "version-" + i;
    return item;
  }).reverse();
  const response = { ...group(many.flatMap((item) => item.data)), included: many.flatMap((item) => item.included) };
  mocks.apple.mockResolvedValueOnce(response).mockResolvedValueOnce(details()).mockResolvedValueOnce(response);
  expect(await run("productPages", { appId, batch: 2 })).toMatchObject({
    batch: 2, batches: 2, approved: 6, pages: [{ name: "Guide 5" }],
  });
  await expect(run("productPages", { appId, batch: 3 })).rejects.toThrow();
  expect(mocks.apple).toHaveBeenCalledTimes(3);
});

test("checks access, cutoffs and request shape before contacting Apple", async () => {
  for (const opt of [{ hidden: true }, { archived: true }, { countFrom: "9999-12-31" }]) {
    catalog(opt);
    await expect(run("productPages", { appId }, true)).rejects.toThrow();
  }
  catalog({});
  await expect(run("productPages", { appId: "43" })).rejects.toThrow();
  for (const extra of [{ batch: 0 }, { batch: 1.5 }, { batch: 41 }, { url: "untrusted" }, { keywords: "private" }]) {
    await expect(run("productPages", { appId, ...extra })).rejects.toThrow();
  }
  expect(mocks.apple).not.toHaveBeenCalled();
});

test("never treats whitespace as a keyword or drops a localization with a malformed tag", async () => {
  const empty = details();
  empty.included[0].id = "  ";
  const padded = details();
  padded.data[0].attributes.locale = "fr-CA ";
  const unknown = details();
  unknown.data[0].attributes.locale = "not-a-locale";
  for (const doc of [empty, padded, unknown]) {
    mocks.apple.mockResolvedValueOnce(index()).mockResolvedValueOnce(doc);
    await expect(run("productPages", { appId })).rejects.toThrow();
  }
});

test("fails closed on truncated, conflicting or foreign relationships", async () => {
  const cut = index();
  cut.data[0].relationships.appCustomProductPageVersions.meta.paging.total++;
  const wrong = index();
  wrong.included[0].id = "elsewhere";
  const bad = index();
  bad.included[0].id = bad.data[0].relationships.appCustomProductPageVersions.data[0].id = "../wrong";
  for (const doc of [cut, wrong, bad, index(["APPROVED", "APPROVED"]), { ...index(), links: { next: "untrusted" } }]) {
    mocks.apple.mockResolvedValueOnce(doc);
    await expect(run("productPages", { appId })).rejects.toThrow();
  }
  expect(mocks.apple).toHaveBeenCalledTimes(5);
  const copies = details();
  copies.data[1].attributes.locale = "fr-CA";
  const words = details();
  words.data[0].relationships.searchKeywords.meta.paging.total++;
  for (const doc of [words, copies, { ...details(), included: [] }, { ...details(), links: { next: "untrusted" } }]) {
    mocks.apple.mockResolvedValueOnce(index()).mockResolvedValueOnce(doc);
    await expect(run("productPages", { appId })).rejects.toThrow();
  }
});
