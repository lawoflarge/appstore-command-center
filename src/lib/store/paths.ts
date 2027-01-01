const month = (day: string) => day.slice(0, 7);

export const salesPath = (appId: string, day: string) => `data/${appId}/sales/${month(day)}.json`;
export const redownloadHistoryPath = () => "data/corrections/redownloads.json";
// App ID → day → country → redownloads from historical Apple sales reports.
export type RedownloadHistory = Record<string, Record<string, Record<string, number>>>;
export const analyticsPath = (appId: string, day: string) => `data/${appId}/analytics/${month(day)}.json`;
export const ratingsPath = (appId: string, day: string) => `data/${appId}/ratings/${month(day)}.json`;
export const keywordsPath = (appId: string, day: string) => `data/${appId}/keywords/${month(day)}.json`;
export const reviewsPath = (appId: string) => `data/${appId}/reviews.json`;
export const admobPath = (day: string) => `data/admob/${month(day)}.json`;
export const kickbacksPath = (day: string) => `data/kickbacks/${month(day)}.json`;
export const appMetaPath = (appId: string) => `data/${appId}/meta.json`;
export const configPath = () => `data/config.json`;
export const insightsPath = () => `data/insights.json`;
export const dashboardsPath = () => `data/dashboards.json`;
export const runStatusPath = () => `data/run-status.json`;
export const subscriptionsPath = () => `data/subscriptions/latest.json`;
export const admobCoveragePath = () => `data/admob/report-coverage.json`;

export interface DailyMetric { day: string; [k: string]: string | number; }
// proceedsUsd is the LEGACY field: a raw sum of Apple's "Developer Proceeds" across mixed
// currencies (EUR/GBP/BRL/…) — misnamed and not actually USD. proceedsByCcy keeps the proceeds
// split by their reported "Currency of Proceeds"; proceedsEur is that map converted to EUR with
// ECB rates (see lib/fx.ts). Readers prefer proceedsEur and fall back to proceedsUsd for rows
// collected before the FX fix / backfill.
export type SalesProceedsType = "oneTime" | "subscription" | "other";
export interface SalesDay {
  day: string; byCountry: Record<string, number>; total: number; redownloads: number;
  redownloadsByCountry?: Record<string, number>;
  proceedsUsd: number; proceedsByCcy?: Record<string, number>; proceedsEur?: number;
  // Absent on legacy rows: missing classification is unknown, not zero subscription revenue.
  proceedsByType?: Record<SalesProceedsType, Record<string, number>>;
  proceedsEurByType?: Record<SalesProceedsType, number>;
  otherProductTypes?: string[];
  proceedsCurrencyMissing?: true;
  // True only after a nonempty, valid account-wide SALES report was parsed. Zero-sale apps
  // receive an explicit zero row from that report so freshness is not the last purchase date.
  reportAvailable?: true;
  collectedAt?: string;
}
export interface SubscriptionCounts {
  standardPrice: number;
  freeTrial: number;
  paidOffer: number;
  marketingOptIn: number;
  gracePeriod: number;
  billingRetry: number;
}
export interface SubscriptionProduct {
  appName: string; appAppleId: string; subscriptionName: string; subscriptionAppleId: string;
  subscriptionGroupId: string; duration: string; counts: SubscriptionCounts;
}
export interface SubscriptionSnapshot {
  reportDate: string;
  collectedAt: string;
  source: "SUBSCRIPTION/SUMMARY 1_3";
  products: SubscriptionProduct[];
}
export interface AdMobReportCoverage {
  startDay: string;
  endDay: string;
  completeThroughDay: string;
  reportingTimeZone: string;
  currencyCode: string;
  collectedAt: string;
}
// Kickbacks.ai earnings (AI wait-time sponsored status-line ads). Account-wide like AdMob, one
// row per day. earningsUsd/lifetimeUsd come from the Kickbacks API; earningsEur/lifetimeEur are
// the ECB-converted (lib/fx) values written by the data repo's kickbacks-sync collector.
export interface KickbacksDay { day: string; earningsUsd: number; earningsEur: number; lifetimeUsd?: number; lifetimeEur?: number; rateUsd?: number; updatedMs?: number; }
export interface SearchDownloadPages { list: number; product: number; other: number }
export interface AnalyticsDay { day: string; impressions: number; pageViews: number; downloads: number; downloadsPending?: true; sessions: number; activeDevices: number; deletions: number; crashes: number; bySource: Record<string, number>;
  /** Discovery supplied an Impression or Page view count for this date, including zero. */
  discoveryReported?: true;
  /** Winning Discovery processing date. With both counts zero and no discoveryReported, a tie remains disputed. */
  discoveryProcessed?: string;
  /** First downloads in App Store search from one dated Downloads delivery. */
  searchDownloadPages?: SearchDownloadPages;
  /** Sparse Search totals. Omitted on legacy rows, null for disputed or incomplete country detail. */
  searchDiscoveryByCountry?: Record<string, { impressions: number; pageViews: number; productViews: number }> | null;
  searchDownloadsByCountry?: Record<string, number> | null;
  searchDownloadPagesByCountry?: Record<string, SearchDownloadPages> | null;
  /** Winning App Downloads processing date. Discovery has its own delivery schedule. */
  downloadsProcessed?: string;
  trafficBySource?: Record<string, { impressions: number; pageViews: number }>;
}
export interface RatingPoint {
  day: string; byCountry: Record<string, { avg: number; count: number }>; avg: number; count: number;
  releaseUTC?: string;
  release?: { version: string; date: string };
}
export interface Review {
  id: string; rating: number; title: string; body: string; reviewer: string;
  territory: string; createdDate: string; responded: boolean;
  /** Previously saved, absent from the last complete App Store Connect response. */
  archived?: true;
}
export interface KeywordRank {
  day: string; term: string; country: string; rank: number | null;
  /** Older rank-only rows may lack the observation time and list depth. */
  checkedAt?: string; returned?: number;
}
export interface AppMeta { appId: string; name: string; bundleId: string; sku: string; firstSeen: string; hidden: boolean; archived: boolean; releases: { version: string; date: string }[]; }
// countFrom (YYYY-MM-DD, inclusive): the first day this app counts in ANY metric. Set by hand for
// an app transferred in from another developer, so the previous owner's history never counts
// (see lib/countFrom.ts). Not editable from Settings; applyConfigPatch preserves it.
export interface AppConfig { hidden: boolean; archived: boolean; keywords: { term: string; country: string }[]; goalDownloadsPerMonth?: number; countFrom?: string; }
export interface Config { apps: Record<string, AppConfig>; }
export interface RunStatus {
  lastRun: string;
  lastSuccess: string;
  perApp: Record<string, Record<string, { ok: boolean; at: string; error?: string; rows?: number }>>;
  /** Latest discovery list. Retired apps keep their history without blocking sync health. */
  activeAppIds?: string[];
  /** Reserved before scheduled work starts. A reservation is never a successful analytics check. */
  cronAttempts?: Record<string, string>;
}
