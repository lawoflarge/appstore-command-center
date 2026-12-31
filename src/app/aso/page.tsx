import { Nav } from "@/components/glass/Nav";
import { Card } from "@/components/glass/Card";
import { makeStore, ghBackendFromEnv } from "@/lib/store/store";
import { configPath, keywordsPath, type Config, type KeywordRank } from "@/lib/store/paths";
import { visibleAppIds } from "@/lib/aggregate/api";
import { addDays, berlinDay, monthsBetween } from "@/lib/dates";
import type { AppInsight } from "@/lib/intelligence/engine";
import { readInsights } from "@/lib/intelligence/current";
import { key, markets } from "@/lib/keyword-lab/engine";
import { isRankObservation, keywordWatches, latestRank } from "@/lib/intelligence/keywords";
import { countFromMap } from "@/lib/countFrom";

export const dynamic = "force-dynamic";

// Only scheduled checks belong here. Keyword Lab also includes manual searches.
function rankLabel(row: KeywordRank) {
  if (row.rank != null) return `#${row.rank}`;
  if (row.returned === 0) return "No results";
  return row.returned ? "Outside sample" : "Unranked";
}

function rankColor(rank: number | null): string {
  if (rank == null) return "text-[var(--ink-2)]";
  if (rank <= 10) return "text-[var(--ok)]";
  if (rank <= 25) return "text-[var(--star)]";
  return "text-[var(--ink-2)]";
}

export default async function Aso() {
  const store = makeStore(ghBackendFromEnv(), { cacheReads: true });
  const now = new Date();
  const today = berlinDay(now);
  const start = addDays(today, -27);
  const ids = await visibleAppIds(store);
  const config = await store.readJson<Config>(configPath(), { apps: {} });
  const cf = countFromMap(config, "countNothing");
  const insights = await readInsights(store, config);
  const perApp = await Promise.all(
    ids.map(async (id) => {
      const watches = keywordWatches(config.apps[id]?.keywords)
        .filter((w) => markets.some((m) => m.code === w.country.toUpperCase()));
      const active = new Map(watches.map((w) => [key(w), w]));
      const from = cf[id] && cf[id] > start ? cf[id] : start;
      const months = active.size && from <= today ? monthsBetween(from.slice(0, 7), today.slice(0, 7)) : [];
      const latest = new Map<string, KeywordRank>();
      await Promise.all(months.map(async (month) => {
        const rows = await store.readJson<KeywordRank[]>(keywordsPath(id, month), []);
        for (const row of rows) {
          if (!isRankObservation(row) || !row.day.startsWith(month) || row.day < from || row.day > today) continue;
          if (row.checkedAt && Date.parse(row.checkedAt) > now.getTime()) continue;
          const pair = key(row);
          if (!active.has(pair)) continue;
          const prev = latest.get(pair);
          if (!prev || row.day > prev.day) latest.set(pair, row);
          else if (row.day === prev.day) latest.set(pair, latestRank(prev, row));
        }
      }));
      const pairs = [...active].map(([pair, watch]) => ({ ...watch, pair, row: latest.get(pair) }))
        .sort((a, b) => (a.row?.rank ?? 999) - (b.row?.rank ?? 999));
      return { id, pairs, tracked: pairs.length, insight: insights.apps[id] as AppInsight | undefined };
    }),
  );

  return (
    <main>
      <Nav asOf={today} />
      <h1 className="mb-1 text-2xl font-bold tracking-tight">ASO / Growth</h1>
      <p className="mb-5 text-sm text-[var(--ink-2)]">
        Each term shows its latest scheduled check from the past 28 days in Berlin. Open a term to see
        that storefront in Keyword Lab, including manual checks. Rankings reflect a sample of search results.
        People can download directly from search.
      </p>

      <div className="grid gap-4">
        {perApp.map(({ id, pairs, tracked, insight }) => (
          <Card key={id}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">{insight?.name ?? id}</span>
              <span className="text-xs text-[var(--ink-2)]">{tracked} keyword{tracked === 1 ? "" : "s"} tracked</span>
            </div>
            <div className="mt-1 text-sm text-[var(--ink-2)]">{insight?.funnel?.message ?? "Waiting for store traffic."}</div>

            {tracked > 0 ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {pairs.map(({ pair, term, country, row }) => (
                  <a key={pair} href={`/keyword-lab?appId=${encodeURIComponent(id)}&country=${country.toUpperCase()}`}
                    className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-[var(--chart-grid)] px-3 py-2 text-xs hover:underline">
                    <bdi className="[overflow-wrap:anywhere]">{term}</bdi>
                    <span className="font-semibold">{country.toUpperCase()}</span>
                    {row ? (
                      <>
                        <span className={`num font-semibold ${rankColor(row.rank)}`}>{rankLabel(row)}</span>
                        <time className="text-[var(--ink-2)]" dateTime={row.day}>{row.day}</time>
                        {row.returned != null && row.returned > 0 && (
                          <span className="text-[var(--ink-2)]">{row.returned} {row.returned === 1 ? "result" : "results"}</span>
                        )}
                      </>
                    ) : <span>Awaiting sync</span>}
                  </a>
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
