import { expect, test, vi } from "vitest";
import { metadata } from "@/lib/keyword-lab/apple";
import { draftComparison, releaseCheck } from "@/lib/keyword-lab/release-check";

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/asc/client", () => ({ ascGetAllPages: get }));
vi.mock("@/lib/asc/jwt", () => ({ ascKeyFromEnv: () => ({}) }));
vi.mock("@/env", () => ({ env: () => ({}) }));

test("Apple display fallbacks never qualify as verified live-to-next metadata", async () => {
  const language = { locale: "en-US", name: "Wood shop", subtitle: null };
  const names = [language, { ...language, locale: "en-GB" }, { ...language, locale: "en-GB" },
    { locale: "en-AU", name: "Wood app" }];
  const locales = ["en-US", "en-GB", "en-AU"].map((locale) => ({ locale, keywords: "timber" }));
  const info = (id: string, appStoreState: string) => ({ id, attributes: { appStoreState } });
  const infos = [info("public", "READY_FOR_SALE"), info("edit", "PREPARE_FOR_SUBMISSION")];
  const versions = [
    { id: "live", attributes: {
      platform: "IOS", versionString: "1.0", appStoreState: "READY_FOR_SALE", createdDate: "2026-01-01T00:00:00Z",
    } },
    { id: "new", attributes: {
      platform: "IOS", versionString: "1.1", appStoreState: "IN_REVIEW", createdDate: "2026-01-04T00:00:00Z",
    } },
  ];
  get.mockImplementation((_key: unknown, path: string) => {
    if (path.includes("/appStoreVersions?")) return versions;
    if (path.includes("/appInfos?")) return infos;
    if (path.includes("/appInfoLocalizations?")) return names.map((attributes) => ({ attributes }));
    if (path.includes("/appStoreVersionLocalizations?")) return locales.map((attributes) => ({ attributes }));
    throw new Error("Unexpected request");
  });
  const [staged, live] = await metadata("42");
  expect(staged.listings[0].name).toBe("Wood shop");
  expect(staged.verifiedLocales).toEqual([]);
  expect(live.verifiedLocales).toEqual(["en-US"]);
  expect(live.createdDate).toBe(versions[0].attributes.createdDate);
  infos[1] = info("edit", "IN_REVIEW");
  expect((await metadata("42"))[0].verifiedLocales).toEqual(["en-US"]);
  const compare = async () => {
    get.mockClear();
    const rows = await metadata("42");
    expect(get).toHaveBeenCalledTimes(6);
    return releaseCheck({ versions: rows, samples: [], external: false, metadataError: false }, "IOS");
  };
  expect(await compare()).toMatchObject({ compared: ["en-US"] });
  for (const appStoreState of ["READY_FOR_SALE", "WAITING_FOR_REVIEW", "IN_REVIEW", "REPLACED_WITH_NEW_VERSION"]) {
    versions.push({ id: "extra", attributes: {
      ...versions[0].attributes, appStoreState, createdDate: "2026-01-02T00:00:00Z",
    } });
    if (appStoreState === "REPLACED_WITH_NEW_VERSION") expect(await compare()).toBeTruthy();
    else expect(await compare()).toBeNull();
    versions.pop();
  }
  const copy = { locale: "en-US", name: "Wood shop", subtitle: "Cut list", keywords: "timber" };
  const draft = async () => draftComparison({
    versions: await metadata("42"), samples: [], external: false, metadataError: false,
  }, "IOS", [copy]);
  expect((await draft())?.locales[0].ranked).toBe(0);
  for (const createdDate of ["2026-01-03T00:00:00Z", "2026-01-04T00:00:00Z", "2026-01-05T00:00:00Z"]) {
    versions.push({ id: "another", attributes: {
      ...versions[1].attributes, versionString: "1.0.5", appStoreState: "REJECTED", createdDate,
    } });
    expect(await draft()).toBeNull();
    versions.pop();
  }
  versions[1].attributes.appStoreState = "REJECTED";
  const rejection = async () => releaseCheck({
    versions: await metadata("42"), samples: [], external: false, metadataError: false,
  }, "IOS", "rejected");
  expect(await rejection()).toMatchObject({ compared: [], unavailable: ["en-AU", "en-GB", "en-US"] });
  infos[1] = info("edit", "REJECTED");
  expect(await rejection()).toMatchObject({ compared: ["en-US"], unavailable: ["en-AU", "en-GB"] });
  for (const appStoreState of ["REJECTED", "METADATA_REJECTED", "IN_REVIEW"]) {
    versions.push({ id: "another", attributes: {
      ...versions[1].attributes, appStoreState, createdDate: "2026-01-03T00:00:00Z",
    } });
    expect(await rejection()).toBeNull();
    versions.pop();
  }
  versions[1].attributes.appStoreState = "IN_REVIEW";
  infos[1] = info("edit", "IN_REVIEW");
  infos.push(info("second", "IN_REVIEW"));
  expect((await metadata("42"))[0].verifiedLocales).toEqual([]);
});

test("older downloadable releases are historical only when time and version agree", async () => {
  const item = (id: string, versionString: string, createdDate: string, appStoreState = "READY_FOR_SALE") => ({
    id, attributes: { platform: "IOS", versionString, createdDate, appStoreState, downloadable: true },
  });
  const upcoming = item("edit", "2.0.11", "2026-03-04T00:00:00Z", "WAITING_FOR_REVIEW");
  const live = item("public", "2.0.10", "2026-03-02T03:00:00-08:00");
  const past = item("past", "2.0.9", "2026-03-02T11:30:00+01:00");
  const rows = [past, upcoming, item("first", "2.0", "2025-01-03T08:00:00Z"), live];
  const reads: string[] = [];
  get.mockImplementation((_key: unknown, path: string) => {
    reads.push(path);
    if (path.includes("/appStoreVersions?")) return rows;
    if (path.includes("/appInfos?")) return [live, upcoming];
    if (path.includes("/appInfoLocalizations?")) return [{ attributes: { locale: "en-US", name: "Books", subtitle: null } }];
    if (path.includes("/appStoreVersionLocalizations?")) return [{ attributes: { locale: "en-US", keywords: "reader" } }];
    throw new Error("Unexpected request");
  });
  const compare = async () => releaseCheck({
    versions: await metadata("85"), samples: [], external: false, metadataError: false,
  }, "IOS");
  expect(await compare()).toMatchObject({ live: "2.0.10", staged: "2.0.11", compared: ["en-US"] });
  expect(reads).toHaveLength(6);
  expect(reads.filter((p) => p.includes("/past/") || p.includes("/first/"))).toEqual([]);

  for (const [number, date] of [
    ["2.0.10", past.attributes.createdDate], ["2.1", past.attributes.createdDate],
    ["2.0.9", live.attributes.createdDate], ["2.0.9", "unknown"], ["beta", past.attributes.createdDate],
  ]) {
    rows[0] = item("other", number, date);
    expect(await compare()).toBeNull();
  }
});
