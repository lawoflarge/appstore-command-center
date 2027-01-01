import { isCalendarDay } from "@/lib/countFrom";
import type { RunStatus } from "@/lib/store/paths";

// A manual refresh splits the full list into bounded requests.

export function chunk<T>(items: T[], size: number): T[][] {
  if (size <= 0) return items.length ? [items] : [];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// Explicit ?batch= overrides use a stable, numbered slice for manual sweeps.
export function selectRoundRobinBatch(
  appIds: string[], batchSize: number, runIndex: number,
): string[] {
  if (appIds.length === 0 || batchSize <= 0) return [];
  const sorted = [...appIds].sort();
  const numBatches = Math.ceil(sorted.length / batchSize);
  const idx = ((Math.trunc(runIndex) % numBatches) + numBatches) % numBatches;
  return sorted.slice(idx * batchSize, idx * batchSize + batchSize);
}

// A manual refresh also updates analytics. A scheduled run may time out before
// reporting its result, so consider the most recent of the two timestamps.
export function selectOldestBatch(
  ids: string[], size: number, perApp: RunStatus["perApp"],
  attempts: NonNullable<RunStatus["cronAttempts"]> = {},
): string[] {
  const attempted = (id: string) => Math.max(
    Date.parse(perApp[id]?.analytics?.at ?? "") || 0, Date.parse(attempts[id]) || 0,
  );
  return [...ids].sort((a, b) => attempted(a) - attempted(b) || a.localeCompare(b))
    .slice(0, Math.max(0, size));
}

// Only a completed check has an instant. Apple day labels and reserved work do not.
export function analyticsCheck(mark: RunStatus["perApp"][string]["analytics"] | undefined, now: number) {
  if (mark?.ok === false) return "failed";
  const iso = mark?.at;
  if (mark?.ok !== true || typeof iso !== "string" || !isCalendarDay(iso.slice(0, 10)) ||
      !/^T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(iso.slice(10))) return "unknown";
  const at = Date.parse(iso);
  if (!Number.isFinite(at) || at > now) return "unknown";
  return now - at <= 86_400_000 ? "recent" : "older";
}

export function syncCoverage(ids: string[], perApp: RunStatus["perApp"], now: number) {
  let recent = 0;
  let failed = 0;
  for (const id of ids) {
    const marks = perApp[id];
    if (analyticsCheck(marks?.analytics, now) === "recent") recent++;
    if (marks && Object.values(marks).some((mark) => !mark.ok)) failed++;
  }
  return { recent, failed };
}

const sourceNames = new Map([
  ["meta", "App details"], ["sales", "Sales"], ["analytics", "Analytics"],
  ["reviews", "Reviews"], ["ratings", "Ratings"], ["keywords", "Keywords"],
  ["intelligence", "Insights"],
]);

// Provider errors can contain private URLs. Only expose known labels and causes.
export function syncFailures(ids: string[], perApp: RunStatus["perApp"]) {
  return ids.flatMap(id => {
    const sources = Object.entries(perApp[id] ?? {}).filter(([, mark]) => !mark.ok).map(([key, mark]) => {
      const source = sourceNames.get(key) ?? "Other";
      return /^ASC 429\b/.test(mark.error ?? "") ? source + " (Apple rate limit)" : source;
    });
    return sources.length ? [{ id, sources }] : [];
  });
}
