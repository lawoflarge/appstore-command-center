import { isCalendarDay } from "@/lib/countFrom";
import { addDays, berlinDay } from "@/lib/dates";
import type { Insights } from "@/lib/intelligence/engine";
import { funnelThrough } from "@/lib/intelligence/funnel";
import { checkedRows } from "@/lib/intelligence/market-rows";
import { insightsPath } from "@/lib/store/paths";
import type { Store } from "@/lib/store/store";
import { markets } from "./engine";

const storefronts = new Set(markets.map(m => m.code));

// One collection snapshot keeps every app on the same pair of weeks.
// The optional matched-day subset varies by app and is never pooled here.
export async function storefrontContext(db: Store, visible: ReadonlyMap<string, string>) {
  const snapshot = await db.readJson<Insights | null>(insightsPath(), null);
  if (!snapshot?.apps || typeof snapshot.apps !== "object" || Array.isArray(snapshot.apps) ||
      !isCalendarDay(snapshot.generatedAt) || snapshot.generatedAt < "2008-07-11" || snapshot.generatedAt > berlinDay()) {
    throw Error("No comparable Search snapshot");
  }
  const through = funnelThrough(snapshot.generatedAt);
  const from = addDays(through, -13);
  const visibleIds = [...visible.keys()].sort();
  const groups = visibleIds.flatMap(appId => {
    const saved = snapshot.apps[appId];
    const cutoff = visible.get(appId);
    if (!saved || cutoff !== (saved.countFrom ?? "") || (cutoff && from < cutoff)) return [];
    const group = checkedRows(saved.searchMarkets);
    if (!group || group.through !== through) return [];
    return [{ appId, downloadsComplete: group.downloadsComplete, rows: group.rows.filter(r => storefronts.has(r.country)) }];
  });
  return { through, visibleIds, groups };
}

export type StorefrontReport = Awaited<ReturnType<typeof storefrontContext>>;
