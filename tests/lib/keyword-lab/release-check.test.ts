import { expect, test } from "vitest";
import type { Version, Workspace } from "@/lib/keyword-lab/contract";
import { draftComparison, releaseCheck } from "@/lib/keyword-lab/release-check";

const listing = { locale: "en-US", name: "Wood shop", subtitle: "Cut list", keywords: "timber", description: "" };
const live: Version = {
  id: "v1", platform: "IOS", state: "READY_FOR_SALE", version: "1.0", listings: [listing],
  createdDate: "2026-10-11T00:00:00Z", verifiedLocales: ["en-US"],
};
const next: Version = {
  ...live, id: "v2", version: "1.1", state: "WAITING_FOR_REVIEW", createdDate: "2026-11-12T00:00:00Z",
  listings: [{ ...listing, subtitle: "Cut planner", keywords: "list,sheet" }],
};
const sample = {
  country: "US", term: "timber sheet", day: "2026-12-01", checkedAt: "2026-12-01T22:00:00Z",
  returned: 34, rank: 6, top: [],
};
function review(versions = [next, live], samples: Workspace["samples"] = [sample]) {
  return releaseCheck({ versions, samples, external: false, metadataError: false }, "IOS");
}

test("compares Apple copy, even when replacing a hidden keyword leaves overall coverage unchanged", () => {
  const report = review([live, next], [sample, { ...sample, term: "cut list", rank: 1 }]);
  expect(report).toMatchObject({
    live: "1.0", staged: "1.1", state: "WAITING_FOR_REVIEW", compared: ["en-US"], ranked: 2,
    changes: [
      { term: "cut list", rank: 1, losses: [{ locale: "en-US", missing: [], lostFrom: "subtitle" }] },
      { term: "timber sheet", returned: 34, losses: [{ locale: "en-US", missing: ["timber"] }] },
    ],
  });
  const hiddenOnly = { ...live, listings: [{ ...listing, keywords: "sheet" }] };
  expect(review([hiddenOnly, next])?.changes).toEqual([]);
});

test("requires a real newer Apple version, an owned workspace and unique matching metadata", () => {
  for (const other of [
    { ...next, id: live.id }, { ...next, platform: "MAC_OS" }, { ...next, createdDate: live.createdDate },
    { ...next, createdDate: "unknown" }, { ...next, state: "REJECTED" }, { ...next, state: "DEVELOPER_REMOVED_FROM_SALE" },
  ]) expect(review([live, other])).toBeNull();
  expect(review([live, next, { ...next, id: "third" }])).toBeNull();
  expect(releaseCheck({ versions: [live, next], samples: [sample], external: true, metadataError: false }, "IOS")).toBeNull();
  expect(releaseCheck({ versions: [live, next], samples: [sample], external: false, metadataError: true }, "IOS")).toBeNull();
  for (const other of [
    { ...next, verifiedLocales: undefined }, { ...next, listings: [] },
    { ...next, listings: [...next.listings, ...next.listings] },
  ]) expect(review([live, other])).toMatchObject({ compared: [], unavailable: ["en-US"], ranked: 0, changes: [] });
});

test("only the latest ranked query in a mapped market counts, regardless of how many languages changed", () => {
  const bilingual = (v: Version) => ({
    ...v, verifiedLocales: ["en-US", "ja"], listings: [...v.listings, { ...v.listings[0], locale: "ja" }],
  });
  const japan = { ...sample, country: "JP" };
  const old = { ...japan, term: "ＴＩＭＢＥＲ   SHEET", rank: 1, day: "2026-11-28", checkedAt: "2026-11-28T22:00:00Z" };
  const report = review([bilingual(next), bilingual(live)], [
    old, japan, { ...sample, country: "DE" }, { ...sample, rank: 35 }, { ...sample, term: "shop", rank: null },
  ]);
  expect(report?.ranked).toBe(1);
  expect(report?.changes).toHaveLength(1);
  expect(report?.changes[0]).toMatchObject({ country: "JP", rank: 6, checkedAt: japan.checkedAt });
  expect(report?.changes[0].losses.map((l) => l.locale).sort()).toEqual(["en-US", "ja"]);
  expect(review([live, next], [old, { ...japan, rank: null }])?.ranked).toBe(0);
});

test("notes exact visible wording in a new storefront language without assigning the rank to it", () => {
  const added = { ...listing, locale: "ja", name: "Wood • Cut-list" };
  const other = { ...next, verifiedLocales: ["en-US", "ja"], listings: [...next.listings, added] };
  const report = review([live, other], [{ ...sample, country: "JP", term: "cut list" }]);
  expect(report).toMatchObject({ added: ["ja"], changes: [{ alsoVisibleIn: ["ja"] }] });
  expect(review([live, other], [{ ...sample, term: "cut list" }])?.changes[0].alsoVisibleIn).toEqual([]);
});

test("attached symbols cannot hide a Japanese wording loss or preserve it in the affected language", () => {
  const title = (v: Version, name: string) => ({
    ...v, verifiedLocales: ["ja"], listings: [{ ...listing, locale: "ja", name }],
  });
  const result = review([title(live, "脈拍計"), title(next, "脈拍計+")], [{ ...sample, country: "JP", term: "脈拍計" }]);
  expect(result?.changes).toMatchObject([{
    losses: [{ locale: "ja", missing: ["計"], lostFrom: "name" }], alsoVisibleIn: [],
  }]);
});

test("respects compound spellings, symbols and word boundaries across name, subtitle and hidden keywords", () => {
  const compare = (term: string, from: string, to: string) => {
    const row = (v: Version, keywords: string) => ({
      ...v, listings: [{ ...listing, name: "Example", subtitle: "", locale: "ja", keywords }], verifiedLocales: ["ja"],
    });
    return review([row(live, from), row(next, to)], [{ ...sample, term, country: "JP" }])?.changes;
  };
  expect(compare("脈拍計", "脈拍計", "脈拍,計")?.[0].losses[0].lostCompound).toBe(true);
  expect(compare("脈拍計", "脈拍計", "脈拍 計")?.[0].losses[0].lostCompound).toBe(true);
  expect(compare("脈拍計 測定", "脈拍計,測定", "脈拍 計,測定")?.[0].losses[0].lostCompound).toBe(true);
  expect(compare("切断図 計算", "切断図 計算", "切断 図 計算")?.[0].losses[0].lostCompound).toBe(true);
  expect(compare("AI 画像認識", "AI 画像認識", "AI 画像 認識")?.[0].losses[0].lostCompound).toBe(true);
  expect(compare("脈拍計 測定", "脈拍計 測定", "測定,脈拍計")).toEqual([]);
  expect(compare("C++", "Ｃ＋＋", "C#")?.[0].losses[0].missing).toEqual(["c++"]);
  expect(compare("C++", "C#", "wood")).toEqual([]);
  expect(compare("saw", "sawmill", "wood")).toEqual([]);
  expect(compare("板取り 計算", "板取り,計算", "板取り")?.[0].losses[0].missing).toEqual(["計算"]);
});

test("rejected wording requires its own mode and a unique newer numeric version", () => {
  const rejected = { ...next, state: "REJECTED" };
  const recover = (versions: Version[]) =>
    releaseCheck({ versions, samples: [sample], external: false, metadataError: false }, "IOS", "rejected");
  expect(review([live, rejected])).toBeNull();
  expect(recover([live, next])).toBeNull();
  expect(recover([live, rejected])).toMatchObject({
    live: "1.0", staged: "1.1", state: "REJECTED", compared: ["en-US"],
    changes: [{ term: "timber sheet", losses: [{ missing: ["timber"] }] }],
  });
  expect(recover([live, { ...rejected, state: "METADATA_REJECTED" }])?.state).toBe("METADATA_REJECTED");
  for (const patch of [
    { version: "1.0.0" }, { version: "0.9" }, { version: "beta" }, { state: "DEVELOPER_REJECTED" },
    { createdDate: live.createdDate }, { releaseConflict: true }, { platform: "MAC_OS" },
  ]) expect(recover([live, { ...rejected, ...patch }])).toBeNull();
  expect(recover([rejected])).toBeNull();
  expect(recover([live, rejected, { ...next, id: "extra" }])).toBeNull();
  expect(recover([live, rejected, { ...rejected, id: "other" }])).toBeNull();
  expect(recover([live, { ...rejected, verifiedLocales: [] }])).toMatchObject({
    compared: [], ranked: 0, unavailable: ["en-US"], changes: [],
  });
});

test("a direction mark in a ranked Arabic phrase does not hide a lost word", () => {
  const localized = (v: Version, name: string) => ({
    ...v, verifiedLocales: ["ar-SA"], listings: [{ ...listing, locale: "ar-SA", name }],
  });
  const result = review([localized(live, "فحص الشبكة"), localized(next, "فحص")], [
    { ...sample, country: "SA", term: "فحص الشبكة\u200f" },
  ]);
  expect(result?.changes[0].losses[0]).toMatchObject({
    locale: "ar-SA", missing: ["الشبكة"], lostFrom: "name",
  });
});

const data = { external: false, metadataError: false, versions: [live, next], samples: [sample] };
test("checks live and incoming wording even if the draft merely copies the incoming version", () => {
  const draft = next.listings[0];
  const check = (keywords: string) => draftComparison(data, "IOS", [{ ...draft, keywords }])?.locales[0];
  expect(check("list,sheet")).toMatchObject({
    locale: "en-US", ranked: 1, changes: [{
      term: "timber sheet", country: "US", live: 50, incoming: 50, proposed: 50,
      incomingLoss: { missing: ["timber"] }, vsLive: { missing: ["timber"] }, vsIncoming: null,
    }],
  });
  expect(check("timber")).toMatchObject({
    changes: [{ vsLive: null, vsIncoming: { missing: ["sheet"] } }],
  });
  expect(check("timber,sheet")).toMatchObject({
    changes: [{ incomingLoss: { missing: ["timber"] }, proposed: 100, vsLive: null, vsIncoming: null }],
  });
});

test("distinguishes restoring a visible phrase from retaining only its individual words", () => {
  const draft = next.listings[0];
  const copy = { ...data, samples: [{ ...sample, term: "cut list" }] };
  const reviewed = draftComparison(copy, "IOS", [draft]);
  expect(reviewed?.locales[0].changes[0]).toMatchObject({
    vsLive: { lostFrom: "subtitle", missing: [] }, incomingLoss: { lostFrom: "subtitle" }, proposed: 100,
  });
  const restored = draftComparison(copy, "IOS", [{ ...draft, subtitle: "Cut list" }]);
  expect(restored?.locales[0].changes[0].vsLive).toBeNull();
});

test("paired wording checks require current, unambiguous owner data and ranked evidence", () => {
  const drafts = [listing];
  for (const w of [
    { ...data, external: true }, { ...data, metadataError: true },
    ...[{ ...next, version: "0.9" }, { ...next, releaseConflict: true }, { ...next, id: live.id },
      { ...next, createdDate: live.createdDate }, { ...next, platform: "MAC_OS" },
    ].map((v) => ({ ...data, versions: [live, v] })),
    { ...data, versions: [live, next, { ...next, id: "another", state: "REJECTED" }] },
  ]) expect(draftComparison(w, "IOS", drafts)).toBeNull();
  const rejection = { ...data, versions: [live, { ...next, state: "REJECTED" }] };
  expect(draftComparison(rejection, "IOS", drafts)?.state).toBe("REJECTED");
  for (const v of [{ ...next, listings: [listing, listing] }, { ...next, verifiedLocales: [] }]) {
    expect(draftComparison({ ...data, versions: [live, v] }, "IOS", drafts)).toMatchObject({
      locales: [], unavailable: ["en-US"],
    });
  }
  for (const samples of [[], [sample, { ...sample, rank: 7 }], [{ ...sample, rank: null }]]) {
    expect(draftComparison({ ...data, samples }, "IOS", drafts)?.locales[0]).toMatchObject({ ranked: 0, changes: [] });
  }
});
