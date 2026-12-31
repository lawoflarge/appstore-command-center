import { detectAnomalies, type Anomaly } from "./anomaly";
import { diagnoseFunnel, funnelThrough, type FunnelStage, type FunnelDiagnosis, type DownloadWindow, type WeekdayPair } from "./funnel";
import { keywordOpportunities, type Opportunity } from "./keywords";
import { forecastMonth, type Forecast } from "./forecast";
import type { ReportedMonth } from "./previous-month";
import type { Point } from "./baseline";
import type { SearchMarkets } from "./search-markets";
import type { KeywordRank } from "@/lib/store/paths";

export interface AppInput {
  appId: string; name: string;
  countFrom?: string;
  downloads: Point[];
  previousMonth?: ReportedMonth | null;
  /** One earlier month when the download report lags. Null means the read failed. */
  anomalyHistory?: Point[] | null;
  downloadWindow?: DownloadWindow;
  weekdayPairs?: WeekdayPair[];
  searchMarkets?: SearchMarkets;
  funnelToday: FunnelStage | null; funnelBaseline: FunnelStage | null;
  keywords: KeywordRank[];
  releases: { version: string; date: string }[];
}
export interface AppInsight {
  countFrom?: string;
  name: string;
  anomaly: Anomaly | null;
  /** Added only after the alert date and count reconcile with stored analytics. */
  dailySources?: string;
  downloadWindow?: DownloadWindow;
  weekdayPairs?: WeekdayPair[];
  searchMarkets?: SearchMarkets;
  funnel: FunnelDiagnosis;
  opportunities: Opportunity[];
  forecast: Forecast;
  previousMonth?: ReportedMonth | null;
}
export interface Insights {
  generatedAt: string;
  apps: Record<string, AppInsight>;
}

export async function runIntelligence(input: {
  day: string;
  apps: AppInput[];
}): Promise<Insights> {
  const apps: Record<string, AppInsight> = {};
  for (const a of input.apps) {
    const reportedDay = a.downloads.map(r => r.day).filter(day => day <= input.day).sort().at(-1) ?? input.day;
    const series = a.anomalyHistory ? [...a.anomalyHistory, ...a.downloads] : a.downloads;
    apps[a.appId] = {
      name: a.name,
      countFrom: a.countFrom,
      anomaly: a.anomalyHistory === null ? null : detectAnomalies({
        appId: a.appId, metric: "downloads", series, day: reportedDay, releases: a.releases,
      }),
      weekdayPairs: a.weekdayPairs,
      downloadWindow: a.downloadWindow,
      previousMonth: a.previousMonth,
      searchMarkets: a.searchMarkets,
      funnel: diagnoseFunnel(a.funnelToday, a.funnelBaseline, funnelThrough(input.day)),
      opportunities: keywordOpportunities(a.keywords, input.day),
      forecast: forecastMonth(a.downloads, reportedDay.slice(0, 7) === input.day.slice(0, 7) ? reportedDay : input.day, a.countFrom),
    };
  }
  return { generatedAt: input.day, apps };
}
