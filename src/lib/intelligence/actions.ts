import type { MarketPeriod } from "@/lib/keyword-lab/market-period";
import { weeklyCoverage, type NextCheck } from "./funnel";
import { anomalyDetail } from "./anomaly";
import type { Insights, AppInsight } from "./engine";

export type Severity = "critical" | "opportunity" | "good";
export type ActionKind =
  | "anomaly_drop"
  | "anomaly_spike"
  | "funnel_pvd"
  | "funnel_ipv"
  | "search_visibility"
  | "search_downloads"
  | "keyword_declining"
  | "keyword_opportunity";

export interface ActionItem {
  appId: string;
  appName: string;
  kind: ActionKind;
  severity: Severity;
  title: string;
  detail: string;
  recommendation: string;
  destination?: NextCheck["destination"] | "rankings";
  storefront?: string;
  period?: MarketPeriod;
  score: number;
}

// Max keyword items emitted per app so one noisy app cannot flood the feed.
const KEYWORD_CAP = 3;

function appItems(appId: string, a: AppInsight): ActionItem[] {
  const items: ActionItem[] = [];

  // --- Anomalies ---
  if (a.anomaly) {
    const z = Math.abs(a.anomaly.z);
    const detail = [anomalyDetail(a.anomaly), a.dailySources].filter(Boolean).join(" ");
    if (a.anomaly.direction === "drop" && a.anomaly.watchOnly) {
      items.push({
        appId, appName: a.name, kind: "anomaly_drop", severity: "opportunity",
        title: "Watch daily downloads", destination: "app", detail,
        recommendation: "Check the next report and the seven-day total before changing the listing.",
        score: 300,
      });
    } else if (a.anomaly.direction === "drop") {
      items.push({
        appId, appName: a.name, kind: "anomaly_drop", severity: "critical",
        title: "Downloads dropped sharply", destination: "app",
        detail,
        recommendation: "Check storefront availability and compare download sources. Verify when the decline began against the release date.",
        score: 1000 + z * 10,
      });
    } else {
      items.push({
        appId, appName: a.name, kind: "anomaly_spike", severity: "good",
        title: "Downloads spiked", destination: "app",
        detail,
        recommendation: "Check which sources and countries gained downloads before repeating a campaign.",
        score: 100 + z,
      });
    }
  }

  // Count declines are leads to investigate. The reports cannot attribute a
  // download to a page view or a change to an individual creative.
  const { comparison, leak } = a.funnel;
  if (comparison && weeklyCoverage(a.funnel) === "complete" && leak !== "none") {
    const byView = leak === "pageView_to_install";
    const visibility = leak === "search_visibility";
    const searchLoss = leak === "search_downloads";
    const destination = a.funnel.nextCheck?.destination ?? (visibility || searchLoss ? "markets" : undefined);
    const loss = searchLoss && comparison.search
      ? comparison.search.prior.downloads - comparison.search.current.downloads
      : comparison.baselineDownloads - comparison.downloads;
    items.push({
      appId, appName: a.name, kind: visibility || searchLoss ? leak : byView ? "funnel_pvd" : "funnel_ipv", severity: "opportunity",
      title: searchLoss ? "Fewer first downloads from Search" : visibility ? "Fewer Search impressions and first downloads" :
        byView ? "Fewer downloads per 100 page views" : "Fewer page views per 100 impressions",
      detail: a.funnel.message,
      destination,
      period: destination === "markets"
        ? { through: comparison.through, metric: a.funnel.nextCheck?.metric ?? (visibility ? "impressions" : "downloads") }
        : undefined,
      recommendation: a.funnel.nextCheck?.recommendation ?? (searchLoss
        ? "Compare Search first downloads by storefront." : visibility
        ? "Check Search impressions by storefront in Keyword Lab." : byView
        ? "Check downloads by source. Direct installs can bypass the product page."
        : "Referral views can arrive without a store impression. Compare search and browse separately before changing the listing."),
      score: 550 + Math.min(400, loss),
    });
  }

  // --- Keyword moves (cap per app) ---
  const kw = a.opportunities
    .filter((o) => o.trend === "declining" || o.trend === "improving")
    .map<ActionItem>((o) => {
      const declining = o.trend === "declining";
      return {
        appId, appName: a.name,
        kind: declining ? "keyword_declining" : "keyword_opportunity",
        severity: "opportunity",
        title: o.previous && o.day
          ? `Keyword "${o.term}" moved ${declining ? "down" : "up"}`
          : `Keyword "${o.term}" ranking`,
        detail: o.previous && o.day
          ? `${o.country.toUpperCase()} · #${o.previous.rank} on ${o.previous.day} → #${o.rank} on ${o.day}.`
          : `${o.term} (${o.country.toUpperCase()}) reached #${o.rank}.`,
        destination: "rankings", storefront: o.country,
        recommendation: declining
          ? "Check the same storefront again. Compare competing listings and confirm Search demand before replacing a keyword."
          : "Check whether Search first downloads also rose before changing the title or subtitle.",
        score: (declining ? 500 : 400) + (26 - o.rank),
      };
    })
    .sort((x, y) => y.score - x.score)
    .slice(0, KEYWORD_CAP);
  items.push(...kw);

  return items;
}

export function buildActionItems(insights: Insights): ActionItem[] {
  const out: ActionItem[] = [];
  for (const [appId, a] of Object.entries(insights.apps)) {
    out.push(...appItems(appId, a));
  }
  return out.sort((x, y) => y.score - x.score);
}
