import { ghBackendFromEnv, makeStore, type Store } from "@/lib/store/store";
import {
  configPath,
  runStatusPath,
  appMetaPath,
  keywordsPath,
  reviewsPath,
  analyticsPath,
  type Config,
  type AppMeta,
  type RunStatus,
  type AnalyticsDay,
  type KeywordRank,
  type Review,
} from "@/lib/store/paths";
import { addDays, berlinDay, dayRange, monthsBetween, rowsInMonth, ymd } from "@/lib/dates";
import { countFromMap, isCalendarDay, onOrAfter, reviewsOnOrAfter } from "@/lib/countFrom";
import { keywordWatches } from "@/lib/intelligence/keywords";
import { fold, key, latest, markets, type Sample } from "./engine";
import { actions, type Action, type App, type Input, type Results, type Workspace } from "./contract";
import { metadata, lookup, search } from "./apple";
import { outcomes, positionWindow, searchTotals } from "./outcomes";
import { comparePositions } from "./release-positions";
import { appendProposal, proposals } from "./proposals";
import { productPages } from "./product-pages";
import { traffic } from "./traffic";
import { importedPositions, priorPositions } from "./prior-positions";

const snapshot = () => makeStore(ghBackendFromEnv(), { cacheReads: true });
const writer = () => makeStore(ghBackendFromEnv());

async function catalog(db: Store) {
  const [config, status] = await Promise.all([
    db.readJson<Config | null>(configPath(), null),
    db.readJson<RunStatus | null>(runStatusPath(), null),
  ]);
  if (
    !config?.apps ||
    typeof config.apps !== "object" ||
    Array.isArray(config.apps) ||
    !Array.isArray(status?.activeAppIds) ||
    !status.activeAppIds.every((id) => typeof id === "string" && /^[1-9]\d{0,11}$/.test(id))
  )
    throw Error("No discovery snapshot");
  const ids = status.activeAppIds.filter((id) => !config.apps[id]?.archived);
  return { config, ids, cutoffs: countFromMap(config, "countNothing") };
}

export function compare(rows: AnalyticsDay[], today: string) {
  const byDay = new Map<string, AnalyticsDay>();
  for (const row of rows) {
    if (row.day < today && isCalendarDay(row.day)) byDay.set(row.day, row);
  }
  const through = [...byDay.values()].filter((r) => !r.downloadsPending).map((r) => r.day).sort().pop() ?? "";
  if (!through) return { through, search: null, previous: null, impressions: null, completeWeeks: null };

  const week = (end: string) => searchTotals(byDay, dayRange(addDays(end, -6), end));
  const latest = week(through);
  const prior = week(addDays(through, -7));
  // Discovery can lag downloads. Keep the latest figures intact and expose a separate pair of complete weeks.
  let completeWeeks: App["completeWeeks"] = null;
  for (let offset = 0; offset <= 7; offset++) {
    const end = addDays(through, -offset);
    const a = offset ? week(end) : latest;
    if (a.impressions === null || a.downloads === null) continue;
    const b = offset ? week(addDays(end, -7)) : prior;
    if (b.impressions === null || b.downloads === null) continue;
    completeWeeks = {
      through: end,
      impressions: a.impressions,
      previousImpressions: b.impressions,
      search: a.downloads,
      previous: b.downloads,
    };
    break;
  }
  return { through, search: latest.downloads, previous: prior.downloads, impressions: latest.impressions, completeWeeks };
}

export async function portfolio(): Promise<App[]> {
  const db = snapshot(),
    { config, ids, cutoffs } = await catalog(db);
  const today = berlinDay();
  const months = monthsBetween(addDays(today, -40).slice(0, 7), today.slice(0, 7));
  const result = await Promise.all(
    ids.map(async (id) => {
      const meta = await db.readJson<AppMeta | null>(appMetaPath(id), null);
      const c = config.apps[id];
      const rows = (
        await Promise.all(
          months.map(async (m) => rowsInMonth(await db.readJson<AnalyticsDay[]>(analyticsPath(id, m), []), m)),
        )
      ).flat();
      return {
        id,
        name: meta?.name ?? id,
        tracked: keywordWatches(c?.keywords).length,
        hidden: !!c?.hidden,
        ...compare(onOrAfter(rows, cutoffs[id]), today),
      };
    }),
  );
  return result.sort((a, b) => Number(a.hidden) - Number(b.hidden) || a.name.localeCompare(b.name));
}

const root = (id: string) => `data/${id}/keyword-lab`;
const samplePath = (id: string, platform: string, day: string) => `${root(id)}/${platform}-${day.slice(0, 7)}.json`;
const seedsPath = (id: string) => root(id) + "/seeds.json";
const draftsPath = (id: string) => root(id) + "/drafts.json";

async function readPositions(db: Store, id: string) {
  try {
    return await db.readJson<unknown>(`${root(id)}/positions-IOS.json`, null);
  } catch (error) {
    // Match the snapshot reader if the optional file cannot be parsed on a direct read.
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

async function readRanks(db: Store, id: string, platform: string, from: string, today: string) {
  const mac = platform === "MAC_OS";
  const months = from > today ? [] : monthsBetween(from.slice(0, 7), today.slice(0, 7));
  const [samples, history, earlier] = await Promise.all([
    Promise.all(months.map((m) => db.readJson<Sample[]>(samplePath(id, platform, m), []))),
    mac ? [] : Promise.all(months.map((m) => db.readJson<KeywordRank[]>(keywordsPath(id, m), []))),
    mac ? null : readPositions(db, id),
  ]);
  const records = onOrAfter(history.flat(), from).filter((r) => r.day <= today);
  const checked = onOrAfter(samples.flat(), from).filter((s) => s.day <= today);
  return { records, checked, earlier };
}

async function storedRanks(db: Store, id: string, platform: string, from: string, today: string) {
  const { records, checked, earlier } = await readRanks(db, id, platform, from, today);
  const scheduled = records
    .filter((r): r is Sample => "top" in r && "checkedAt" in r && "returned" in r)
    .map((r) => ({ ...r, country: r.country.toUpperCase() }));
  const merged = mergeSamples(scheduled, checked);
  const current = latest(merged);
  const positions = new Map<string, Workspace["history"][number]>();
  for (const row of [...records, ...merged]) {
    const { day, term, country, rank } = row;
    const point: Workspace["history"][number] = { day, term, country, rank };
    if ("returned" in row && typeof row.returned === "number") point.returned = row.returned;
    if ("checkedAt" in row && typeof row.checkedAt === "string" && Number.isFinite(Date.parse(row.checkedAt))) {
      point.checkedAt = row.checkedAt;
    }
    positions.set(day + key(row), point);
  }
  return { current, history: [...positions.values(), ...priorPositions(earlier, id, current, positions, from)] };
}

async function workspace(
  db: Store,
  id: string,
  country: string,
  platform: string,
  owned: boolean,
  config: Config,
  cutoff?: string,
): Promise<Workspace> {
  const mac = platform === "MAC_OS";
  if (!owned) {
    const { name, version } = await lookup(id, country, markets.find((m) => m.code === country)!.locales[0], mac);
    return {
      id,
      name,
      external: true,
      versions: [version],
      metadataError: false,
      samples: [],
      history: [],
      reviews: [],
      releases: [],
      seeds: [],
      watches: [],
      drafts: [],
    };
  }
  const today = berlinDay(),
    start = addDays(today, -89),
    from = cutoff && cutoff > start ? cutoff : start;
  const [meta, versions, ranks, reviews, drafts, seeds] = await Promise.all([
    db.readJson<AppMeta | null>(appMetaPath(id), null),
    metadata(id).catch(() => null),
    storedRanks(db, id, platform, from, today),
    db.readJson<Review[]>(reviewsPath(id), []),
    db.readJson<Workspace["drafts"]>(draftsPath(id), []),
    db.readJson<Workspace["seeds"]>(seedsPath(id), []),
  ]);
  return {
    id,
    name: meta?.name ?? id,
    external: false,
    versions: versions ?? [],
    metadataError: !versions,
    samples: ranks.current,
    history: ranks.history,
    drafts,
    seeds,
    watches: mac ? [] : keywordWatches(config.apps[id]?.keywords),
    reviews: reviewsOnOrAfter(reviews, cutoff)
      .filter((r) => !r.archived)
      .sort((a, b) => b.createdDate.localeCompare(a.createdDate))
      .slice(0, 200)
      .map((r) => ({ territory: r.territory, rating: r.rating, text: (r.title + " " + r.body).slice(0, 320) })),
    releases: (meta?.releases ?? []).filter((r) => !cutoff || r.date.slice(0, 10) >= cutoff),
  };
}

export function toggle(config: Config, appId: string, country: string, term: string, enabled: boolean) {
  const before = config.apps[appId] ?? { hidden: false, archived: false, keywords: [] };
  const keywords = keywordWatches(before.keywords).filter((w) => key(w) !== key({ country, term }));
  if (enabled) keywords.push({ country: country.toLowerCase(), term });
  return { ...config, apps: { ...config.apps, [appId]: { ...before, keywords } } };
}
export function mergeSamples(prev: Sample[] | null, incoming: Sample[]) {
  const map = new Map<string, Sample>();
  for (const s of [...(prev ?? []), ...incoming]) {
    const k = s.day + key(s);
    if ((map.get(k)?.checkedAt ?? "") < s.checkedAt) map.set(k, s);
  }
  return [...map.values()];
}

// Intentionally outside the web and MCP action lists. Only a local operator can append a snapshot.
export async function recordProposal(id: string, value: unknown) {
  const db = writer();
  await appendProposal(db, id, value, await catalog(db));
}

export async function run<K extends Action>(action: K, input: Input<K>, write = false): Promise<Results[K]> {
  return dispatch(action, input, write) as Promise<Results[K]>;
}

async function dispatch(action: Action, input: unknown, write: boolean) {
  if (action === "portfolio") return portfolio();
  if (action === "discover") {
    const p = actions.discover.parse(input);
    return search("", p.country, p.term, p.platform === "MAC_OS");
  }
  if (action === "search" && !write) {
    const p = actions.search.parse(input);
    return search(p.appId, p.country, p.term, p.platform === "MAC_OS");
  }
  const parsed = actions[action].parse(input),
    id = parsed.appId;
  // Check product page access against the current portfolio before calling Apple.
  const db = ["workspace", "outcomes", "releasePositions", "proposals"].includes(action) ? snapshot() : writer();
  const { config, ids, cutoffs } = await catalog(db);
  const owned = ids.includes(id);
  if (action === "workspace") {
    const p = actions.workspace.parse(input);
    // The portfolio may have changed since the dashboard rendered.
    if (p.scope && (!owned || (p.scope === "visible" && config.apps[id]?.hidden))) throw Error("App unavailable");
    return workspace(db, id, p.country, p.platform, owned, config, cutoffs[id]);
  }
  if (action === "search") {
    const p = actions.search.parse(input);
    const sample = await search(id, p.country, p.term, p.platform === "MAC_OS");
    if (write && owned && sample.day >= (cutoffs[id] ?? "")) {
      // The public search can finish after the owner has changed the portfolio.
      const current = await db.readJson<Config | null>(configPath(), null);
      if (!current?.apps || current.apps[id]?.archived || sample.day < (countFromMap(current, "countNothing")[id] ?? ""))
        return sample;
      await writer().writeJson(
        samplePath(id, p.platform, sample.day),
        [sample],
        "Record storefront query",
        mergeSamples,
      );
    }
    return sample;
  }
  if (!owned) throw Error("Portfolio app required");
  if (action === "productPages") {
    const app = config.apps[id];
    if (app?.hidden || app?.archived || berlinDay() < (cutoffs[id] ?? "")) throw Error("App unavailable");
    return productPages(id, actions.productPages.parse(input).batch);
  }
  if (action === "proposals") return proposals(db, id, actions.proposals.parse(input).revision, cutoffs[id]);
  if (action === "releasePositions") {
    const { version, days } = actions.releasePositions.parse(input);
    const now = new Date();
    const window = await positionWindow(db, id, version, days, cutoffs[id] ?? "", ymd(now));
    // The final UTC evening can fall in the next Berlin month.
    const end = new Date(window.through + "T23:59:59.999Z");
    // Never collapse Berlin days here. A full sample on launch day can share
    // a local date with a valid observation from the previous UTC evening.
    const { records, checked, earlier } = await readRanks(db, id, "IOS", window.from, berlinDay(end < now ? end : now));
    const prior = importedPositions(earlier, id).map((p) => ({
      ...p, day: berlinDay(new Date(p.checkedAt)), source: "catalog-position" as const,
    }));
    return comparePositions([...records, ...checked, ...prior], window, now);
  }
  if (action === "outcomes") return outcomes(db, id, cutoffs[id]);
  if (action === "traffic") return traffic(id, cutoffs[id]);
  if (!write || berlinDay() < (cutoffs[id] ?? "")) throw Error("Write disabled");
  const store = writer();
  if (action === "watch") {
    const p = actions.watch.parse(input);
    let result: Workspace["watches"] = [];
    await store.writeJson(configPath(), config, "Update keyword watch", (previous) => {
      if (!previous || previous.apps[id]?.archived || berlinDay() < (countFromMap(previous, "countNothing")[id] ?? ""))
        throw Error("No current config");
      const next = toggle(previous, id, p.country, p.term, p.enabled);
      result = next.apps[id].keywords;
      return next;
    });
    return result;
  }
  if (action === "seeds") {
    const p = actions.seeds.parse(input);
    const distinct = new Map(p.seeds.map((s) => [fold(s.term), { ...s, country: p.country }]));
    let result: Workspace["seeds"] = [];
    await store.writeJson<Workspace["seeds"]>(
      seedsPath(id),
      [...distinct.values()],
      "Save market research",
      (prior, rows) => {
        result = [...(prior ?? []).filter((s) => s.country !== p.country), ...rows];
        return result;
      },
    );
    return result;
  }
  const { versionId, name, subtitle, keywords, locale } = actions.draft.parse(input);
  const draft = { versionId, name, subtitle, keywords, locale, updated: new Date().toISOString() };
  await store.upsertKeyedArray(
    draftsPath(id),
    [draft],
    (d) => d.versionId + "|" + d.locale,
    "Save localized keyword draft",
  );
  return draft;
}
