import { z } from "zod";
import { berlinDay } from "@/lib/dates";
import type { Store } from "@/lib/store/store";
import { appId, copy, country, locale, revision, term } from "./contract";
import { issues, key, markets } from "./engine";

const time = z.iso.datetime({ precision: 3 });
const score = z.int().min(0).max(100).nullable();
const version = z.string().regex(/^\d+(?:\.\d+){0,2}$/);
const query = z.strictObject({
  country, term, checkedAt: time,
  returned: z.int().min(0).max(200),
  rank: z.int().positive().nullable(),
  difficulty: score, priority: score,
  confidence: z.enum(["Low", "Medium", "High"]).nullable(),
}).refine((q) => {
  if (q.rank !== null && q.rank > q.returned) return false;
  if (!q.returned) return q.difficulty === null && q.priority === null && q.confidence === null;
  if (q.difficulty === null && q.priority !== null) return false;
  if (q.confidence === "High") return q.returned >= 10 && q.difficulty !== null;
  if (q.confidence === "Medium") return q.returned >= 5 && q.difficulty !== null;
  return q.confidence === "Low";
});
const row = z.strictObject({
  locale,
  before: copy.strict().refine((value) => value.name.trim().length > 0).nullable(),
  proposed: copy.strict(),
  // One primary phrase plus up to four alternatives per storefront in optimize_locales.
  queries: z.array(query).max(markets.length * 5),
}).refine((r) => new Set(r.queries.map(key)).size === r.queries.length);

// Operator snapshots are independent of Apple version IDs, editable drafts and live outcomes.
const record = z.strictObject({
  appId, revision, version, build: version, recorded: time,
  baseline: version.nullable(), checkedAt: time,
  rows: z.array(row).min(1).max(50),
}).refine((p) =>
  p.checkedAt <= p.recorded &&
  new Set(p.rows.map((r) => r.locale)).size === p.rows.length &&
  p.rows.every((r) => (p.baseline !== null || !r.before) && r.queries.every((q) => q.checkedAt <= p.recorded)),
);
export type Proposal = z.infer<typeof record>;

const path = (id: string) => `data/${appId.parse(id)}/keyword-lab/proposals.json`;

function history(id: string, value: unknown) {
  const rows = z.array(record).parse(value);
  if (rows.some((r) => r.appId !== id) || new Set(rows.map((r) => r.revision)).size !== rows.length)
    throw Error("Invalid proposal history");
  return rows;
}

function visible(p: Proposal, cutoff: string, now: string) {
  const allowed = (iso: string) => !cutoff || berlinDay(new Date(iso)) >= cutoff;
  return p.recorded <= now && allowed(p.checkedAt) && p.rows.every((r) => r.queries.every((q) => allowed(q.checkedAt)));
}

export async function proposals(db: Store, id: string, wanted?: string, cutoff = "") {
  const entries = history(id, await db.readJson(path(id), []));
  const now = new Date().toISOString();
  // When two imports have the same timestamp, the later append is the newest revision.
  const available = entries.filter((p) => visible(p, cutoff, now)).reverse()
    .sort((a, b) => b.recorded.localeCompare(a.recorded));
  const selected = wanted ? available.find((p) => p.revision === wanted) : available[0];
  if (wanted && !selected) throw Error("Unknown revision");
  return {
    revisions: available.map(({ revision, version, build, recorded, rows }) => ({
      revision, version, build, recorded, locales: rows.length,
    })),
    selected: selected ?? null,
  };
}

// A verified local release operation is the only writer. A retry must reproduce the same snapshot.
export async function appendProposal(
  db: Store, id: string, value: unknown, catalog: { ids: string[]; cutoffs: Record<string, string> },
) {
  if (!catalog.ids.includes(id)) throw Error("Portfolio app required");
  const incoming = record.parse(value);
  if (incoming.appId !== id || !visible(incoming, catalog.cutoffs[id] ?? "", new Date().toISOString()) ||
      incoming.rows.some((r) => issues(r.proposed).length ||
        r.queries.some((q) => !markets.some((m) => m.code === q.country && m.locales.includes(r.locale)))))
    throw Error("Invalid private proposal");
  await db.writeJson<Proposal[]>(path(id), [incoming], "Preserve private keyword proposal", (previous) => {
    const prior = history(id, previous ?? []);
    const match = prior.find((p) => p.revision === incoming.revision);
    if (!match) return [...(previous ?? []), incoming];
    if (JSON.stringify(match) !== JSON.stringify(incoming)) throw Error("Proposal already recorded with different data");
    return previous ?? [];
  });
}
