import { z } from "zod";
import { languages, markets, issues, type Listing, type Copy, type Seed, type Sample } from "./engine";
import type { KeywordRank } from "@/lib/store/paths";
import type { TrafficRow } from "./traffic";

export type { TrafficRow };
export type App = {
  id: string;
  name: string;
  tracked: number;
  hidden: boolean;
  search: number | null;
  previous: number | null;
  through: string;
  impressions: number | null;
  completeWeeks?: {
    through: string;
    impressions: number;
    previousImpressions: number;
    search: number;
    previous: number;
  } | null;
};
export type Version = {
  id: string;
  platform: string;
  state: string;
  version: string;
  listings: Listing[];
  createdDate?: string;
  /** Apple returned conflicting release candidates for this platform. */
  releaseConflict?: boolean;
  /** A draft could refer to multiple rejected or upcoming versions. */
  draftConflict?: boolean;
  /** Only locale pairs tied to a single App Info record in this exact state. */
  verifiedLocales?: string[];
};
export type Draft = Copy & { locale: string; versionId: string; updated: string };
export type Workspace = {
  id: string;
  name: string;
  external: boolean;
  versions: Version[];
  metadataError: boolean;
  samples: Sample[];
  history: (KeywordRank & { source?: "catalog-position" })[];
  watches: { term: string; country: string }[];
  reviews: { territory: string; text: string; rating: number }[];
  releases: { date: string; version: string }[];
  drafts: Draft[];
  seeds: (Seed & { country: string })[];
};
export const appId = z.string().regex(/^[1-9]\d{0,11}$/);
export const country = z
  .string()
  .toUpperCase()
  .refine((c) => markets.some((m) => m.code === c));
export const locale = z.string().refine((c) => Object.hasOwn(languages, c));
export const term = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((t) => !/\p{Cc}/u.test(t) && /[\p{L}\p{N}]/u.test(t));
export const seed = z.object({ term, popularity: z.number().int().min(1).max(5).optional() });
export const copy = z.object({
  name: z.string().max(120),
  subtitle: z.string().max(120),
  keywords: z.string().max(500),
});
const platform = z.enum(["IOS", "MAC_OS"]).default("IOS");
export const revision = z.string().regex(/^[a-f0-9]{64}$/);
export const actions = {
  portfolio: z.object({}),
  workspace: z.object({ appId, country, platform, scope: z.enum(["visible", "portfolio"]).optional() }),
  discover: z.object({ country, term, platform }),
  search: z.object({ appId, country, term, platform }),
  outcomes: z.object({ appId }).strict(),
  googleSearch: z.strictObject({ appId }),
  sourceCoverage: z.strictObject({}),
  storefrontContext: z.strictObject({}),
  storefrontWindows: z.strictObject({ appId, country, through: z.iso.date() }),
  releasePositions: z.strictObject({
    appId,
    version: z.string().max(40).regex(/^\d+(?:\.\d+){0,2}$/),
    days: z.union([z.literal(7), z.literal(28)]),
    includeRecentSearch: z.boolean().optional().describe("Add recent country Search totals across platforms for the same markets, independent of the release window."),
    betweenReleases: z.boolean().optional().describe("Limit dates to the published baseline and selected version. Exclude every release day. Omit for the wider calendar window."),
  }),
  proposals: z.strictObject({ appId, revision: revision.optional() }),
  traffic: z.object({ appId }),
  watch: z.object({ appId, country, term, enabled: z.boolean() }),
  seeds: z.object({ appId, country, seeds: z.array(seed).max(200) }),
  draft: z
    .object({ appId, versionId: z.string().regex(/^[a-zA-Z0-9-]{1,80}$/), locale, ...copy.shape })
    .refine((c) => !issues(c).length),
};
export type Results = {
  portfolio: App[];
  sourceCoverage: Awaited<ReturnType<typeof import("./source-coverage").sourceCoverage>>;
  storefrontContext: import("./storefront-context").StorefrontReport;
  storefrontWindows: import("./storefront-windows").StorefrontWindows;
  workspace: Workspace;
  discover: Sample;
  search: Sample;
  outcomes: import("./outcomes").Outcome[];
  googleSearch: Awaited<ReturnType<typeof import("./google-search").googleSearch>>;
  releasePositions: import("./release-positions").PositionReport;
  proposals: Awaited<ReturnType<typeof import("./proposals").proposals>>;
  traffic: TrafficRow[];
  watch: Workspace["watches"];
  seeds: Workspace["seeds"];
  draft: Draft;
};
export type Action = keyof typeof actions;
export type Input<K extends Action> = z.input<(typeof actions)[K]>;
