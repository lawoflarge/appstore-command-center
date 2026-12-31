import { expect, test, vi } from "vitest";
import { metadata } from "@/lib/keyword-lab/apple";
import { releaseCheck } from "@/lib/keyword-lab/release-check";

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
  infos.push(info("second", "IN_REVIEW"));
  expect((await metadata("42"))[0].verifiedLocales).toEqual([]);
});
