import { addAlertContext } from "./alert-context";
import { releaseContext } from "./anomaly";
import { countFromMap, isCalendarDay } from "@/lib/countFrom";
import { configPath, insightsPath, type Config } from "@/lib/store/paths";
import type { Store } from "@/lib/store/store";
import type { Insights } from "./engine";
import { funnelThrough, pendingFunnel } from "./funnel";
import { keywordWatches } from "@/lib/intelligence/keywords";

// Watch lists and ownership can change between collection runs. A cached forecast,
// anomaly or funnel cannot be re-sliced here once the underlying days are gone.
export function currentInsights(saved: Insights, config: Config): Insights {
  const starts = countFromMap(config, "countNothing");
  const through = isCalendarDay(saved.generatedAt) ? funnelThrough(saved.generatedAt) : null;
  const apps: Insights["apps"] = {};
  for (const [id, insight] of Object.entries(saved.apps)) {
    const settings = config.apps[id];
    if (settings?.hidden || settings?.archived || insight.countFrom !== starts[id]) continue;
    const watches = keywordWatches(settings?.keywords);
    const opportunities = (insight.opportunities ?? []).filter((row) =>
      watches.some((w) => w.term === row.term && w.country === row.country));
    // Older snapshots mixed different calendar windows. Keep their other metrics.
    const funnel = through && insight.funnel?.comparison?.through === through ? insight.funnel : pendingFunnel();
    // Never carry read-time notes or priorities across a snapshot refresh.
    const savedAlert = insight.anomaly;
    // Early records omitted the ID. An explicit different ID is never a match.
    const anomaly = savedAlert && (savedAlert.appId === undefined || savedAlert.appId === id)
      ? { ...savedAlert } : null;
    if (anomaly) delete anomaly.watchOnly;
    apps[id] = {
      ...insight, funnel, opportunities,
      anomaly: anomaly?.cause
        ? { ...anomaly, ...releaseContext(anomaly.day, anomaly.release ? [anomaly.release] : [], starts[id]) }
        : anomaly,
    };
    delete apps[id].dailySources;
  }
  return { generatedAt: saved.generatedAt, apps };
}

export async function readInsights(store: Pick<Store, "readJson">, config?: Config) {
  const saved = await store.readJson<Insights>(insightsPath(), { generatedAt: "", apps: {} });
  const settings = config ?? await store.readJson<Config>(configPath(), { apps: {} });
  const current = currentInsights(saved, settings);
  await Promise.all(Object.entries(current.apps).map(async ([id, insight]) => {
    await addAlertContext(store, id, current.generatedAt, insight);
    // Older unflagged snapshots have no download-date evidence. Reuse
    // existing alert reads only, then let the next sync fill in the rest.
    if (insight.funnel.comparison && !insight.funnel.comparison.coverage) insight.funnel = pendingFunnel();
  }));
  return current;
}
