import { Nav } from "@/components/glass/Nav";
import { Card } from "@/components/glass/Card";
import { makeStore, ghBackendFromEnv } from "@/lib/store/store";
import { configPath, keywordsPath, type Config, type KeywordRank } from "@/lib/store/paths";
import { visibleAppIds } from "@/lib/aggregate/api";
import { berlinDay } from "@/lib/dates";
import type { AppInsight } from "@/lib/intelligence/engine";
import { readInsights } from "@/lib/intelligence/current";
import { keywordWatches } from "@/lib/intelligence/keywords";
import { countFromMap, onOrAfter } from "@/lib/countFrom";

export const dynamic = "force-dynamic";

// Latest known rank per (term, country) from this month's keyword history.
function latestRanks(rows: KeywordRank[]): { term: string; country: string; rank: number | null }[] {
  const latest = new Map<string, KeywordRank>();
  for (const r of rows) {
    const key = `${r.term}|${r.country}`;
    const prev = latest.get(key);
    if (!prev || r.day > prev.day) latest.set(key, r);
  }
  return [...latest.values()]
    .sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999))
    .map((r) => ({ term: r.term, country: r.country, rank: r.rank }));
}

function rankColor(rank: number | null): string {
  if (rank == null) return "text-[var(--ink-2)]";
  if (rank <= 10) return "text-[var(--ok)]";
  if (rank <= 25) return "text-[var(--star)]";
  return "text-[var(--ink-2)]";
}

export default async function Aso() {
  const store = makeStore(ghBackendFromEnv(), { cacheReads: true });
  const today = berlinDay();
  const month = today.slice(0, 7);
  const ids = await visibleAppIds(store);
  const config = await store.readJson<Config>(configPath(), { apps: {} });
  const cf = countFromMap(config, "countNothing");
  const insights = await readInsights(store, config);
  const perApp = await Promise.all(
    ids.map(async (id) => {
      // Watches persist across the Berlin month boundary, even before the next batch.
      const watches = keywordWatches(config.apps[id]?.keywords);
      const active = new Map(watches.map((w) => [`${w.term}|${w.country}`, w]));
      const tracked = active.size;
      const history = tracked ? await store.readJson<KeywordRank[]>(keywordsPath(id, `${month}-01`), []) : [];
      const ranks = latestRanks(onOrAfter(history, cf[id])).filter((r) => active.has(`${r.term}|${r.country}`));
      const pending = [...active.values()].filter((w) => !ranks.some((r) => r.term === w.term && r.country === w.country));
      return { id, ranks, pending, tracked, insight: insights.apps[id] as AppInsight | undefined };
    }),
  );

  return (
    <main>
      <Nav asOf={today} />
      <h1 className="mb-1 text-2xl font-bold tracking-tight">ASO / Growth</h1>
      <p className="mb-5 text-sm text-[var(--ink-2)]">
        Keyword positions reflect a sample of storefront searches. Compare two full weeks of store traffic,
        allowing three days for Apple’s reports. People can download directly from search.
        Use Apple’s product page tests to evaluate creative changes.
      </p>

      <div className="grid gap-4">
        {perApp.map(({ id, ranks, pending, tracked, insight }) => (
          <Card key={id}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">{insight?.name ?? id}</span>
              <span className="text-xs text-[var(--ink-2)]">{tracked} keyword{tracked === 1 ? "" : "s"} tracked</span>
            </div>
            <div className="mt-1 text-sm text-[var(--ink-2)]">{insight?.funnel?.message ?? "Waiting for store traffic."}</div>

            {ranks.length + pending.length > 0 ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {ranks.map((r) => (
                  <span key={`${r.term}|${r.country}`} className="flex items-center gap-1.5 rounded-full bg-[var(--chart-grid)] px-2.5 py-1 text-xs">
                    <span>{r.term}</span>
                    <span className="uppercase opacity-60">{r.country}</span>
                    <span className={`num font-semibold ${rankColor(r.rank)}`}>{r.rank == null ? "—" : `#${r.rank}`}</span>
                  </span>
                ))}
                {pending.map((w) => (
                  <span key={`${w.term}|${w.country}`} className="flex items-center gap-1.5 rounded-full bg-[var(--chart-grid)] px-2.5 py-1 text-xs">
                    <span>{w.term}</span>
                    <span className="uppercase opacity-60">{w.country}</span>
                    <span>Awaiting sync</span>
                  </span>
                ))}
              </div>
            ) : (
              <div className="mt-3 text-sm text-[var(--ink-2)]">No keywords watched yet. Add terms on the Settings page.</div>
            )}
          </Card>
        ))}
        {perApp.length === 0 && <Card>No apps yet. Check back after the next sync or select Refresh on the home page.</Card>}
      </div>
    </main>
  );
}
