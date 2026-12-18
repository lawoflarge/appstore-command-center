import type { Insights, AppInsight } from "./engine";

export type Severity = "critical" | "opportunity" | "good";
export type ActionKind =
  | "anomaly_drop"
  | "anomaly_spike"
  | "funnel_pvd"
  | "funnel_ipv"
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
  score: number;
}

// Max keyword items emitted per app so one noisy app cannot flood the feed.
const KEYWORD_CAP = 3;

function appItems(appId: string, a: AppInsight): ActionItem[] {
  const items: ActionItem[] = [];

  // --- Anomalies ---
  if (a.anomaly) {
    const z = Math.abs(a.anomaly.z);
    if (a.anomaly.direction === "drop") {
      const nearRelease = a.anomaly.nearRelease;
      items.push({
        appId, appName: a.name, kind: "anomaly_drop", severity: "critical",
        title: "Downloads dropped sharply",
        detail: `${a.anomaly.value.toLocaleString()} vs a baseline of ${Math.round(a.anomaly.baseline).toLocaleString()}. ${a.anomaly.cause}.`,
        recommendation: nearRelease
          ? "Downloads fell right after a recent release. Diff that release — a regression or store-listing change is the likely cause."
          : "No release nearby. Check App Store availability and look for an external cause (seasonality, a lost feature or ASA campaign).",
        score: 1000 + z * 10,
      });
    } else {
      items.push({
        appId, appName: a.name, kind: "anomaly_spike", severity: "good",
        title: "Downloads spiked",
        detail: `${a.anomaly.value.toLocaleString()} vs a baseline of ${Math.round(a.anomaly.baseline).toLocaleString()}. ${a.anomaly.cause}.`,
        recommendation: "Find what drove it (press, a feature, an ASA campaign) and double down while it lasts.",
        score: 100 + z,
      });
    }
  }

  // Count declines are leads to investigate. The reports cannot attribute a
  // download to a page view or a change to an individual creative.
  const { comparison, leak } = a.funnel;
  if (comparison && leak !== "none") {
    const byView = leak === "pageView_to_install";
    items.push({
      appId, appName: a.name, kind: byView ? "funnel_pvd" : "funnel_ipv", severity: "opportunity",
      title: byView ? "Fewer downloads per 100 page views" : "Fewer page views per 100 impressions",
      detail: a.funnel.message,
      recommendation: byView
        ? "Check downloads by source. Direct installs can bypass the product page."
        : "Compare search and browse traffic by source before testing a new icon or screenshot.",
      score: 550 + Math.min(400, comparison.baselineDownloads - comparison.downloads),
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
        title: declining ? `Keyword "${o.term}" is slipping` : `Keyword "${o.term}" is climbing`,
        detail: declining
          ? `${o.term} (${o.country}) is now #${o.rank}.`
          : `${o.term} (${o.country}) is #${o.rank} and climbing.`,
        recommendation: declining
          ? "Refresh your keyword field / metadata to defend the ranking."
          : "Work it into your title/subtitle to push it into the top 10.",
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
