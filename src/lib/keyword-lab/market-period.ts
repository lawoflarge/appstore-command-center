import { isCalendarDay } from "@/lib/countFrom";
import { addDays } from "@/lib/dates";

export type MarketPeriod = { through: string; metric: "impressions" | "downloads" };

// Validate both the server query and the client-side draft confirmation.
// Repeated parameters are arrays and cannot identify one comparison.
export function marketPeriod(through: unknown, metric: unknown = "impressions"): MarketPeriod | undefined {
  if (!isCalendarDay(through) || through < "0001-01-01" || (metric !== "impressions" && metric !== "downloads")) return;
  return { through, metric };
}

export function rollingMarketsHref(appId: string, period: MarketPeriod) {
  return `/insights?appId=${appId}&through=${period.through}&metric=${period.metric}#search-markets`;
}

export function marketsHref(appId: string, period?: MarketPeriod) {
  const valid = marketPeriod(period?.through, period?.metric);
  const suffix = valid ? `&through=${valid.through}&metric=${valid.metric}` : "";
  return `/keyword-lab?appId=${appId}&view=markets${suffix}`;
}

// Insights uses seven rolling days. The territory report is Monday–Sunday
// in UTC, so never select a week that includes days after the alert.
export function marketMonday(through: string) {
  return addDays(through, -6 - new Date(through + "T00:00:00Z").getUTCDay());
}
