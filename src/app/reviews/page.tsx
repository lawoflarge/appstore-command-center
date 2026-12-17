import { Nav } from "@/components/glass/Nav";
import { Card } from "@/components/glass/Card";
import { makeStore, ghBackendFromEnv } from "@/lib/store/store";
import { visibleAppIds } from "@/lib/aggregate/api";
import { reviewsPath, type Review } from "@/lib/store/paths";
import { loadCountFrom, reviewsOnOrAfter } from "@/lib/countFrom";
import { reviewDay } from "@/lib/dates";
import { newestFirst } from "@/lib/sources/reviews";

export const dynamic = "force-dynamic";

export default async function Reviews() {
  const store = makeStore(ghBackendFromEnv(), { cacheReads: true });
  const ids = await visibleAppIds(store);
  const cf = await loadCountFrom(store);
  const all: Review[] = [];
  for (const id of ids) {
    // A transferred app shows only reviews from its countFrom on (lib/countFrom.ts).
    const rs = reviewsOnOrAfter(await store.readJson<Review[]>(reviewsPath(id), []), cf[id]);
    // Persisted order reflects arrival, which can differ from creation time.
    all.push(...[...rs].sort(newestFirst).slice(0, 20));
  }
  all.sort(newestFirst);
  return (
    <main>
      <Nav />
      <h1 className="mb-5 text-2xl font-bold tracking-tight">Reviews</h1>
      <div className="grid gap-3">
        {all.map((r) => (
          <Card key={r.id}>
            <div className="flex justify-between text-sm">
              <span className="text-[var(--star)]">{"★".repeat(r.rating)}{"☆".repeat(5 - r.rating)}</span>
              <span className="text-[var(--ink-2)]">{r.territory} · <time dateTime={r.createdDate} title="Berlin date">{reviewDay(r.createdDate)}</time>{r.responded ? " · replied" : ""}</span>
            </div>
            <div className="mt-1 font-semibold">{r.title}</div>
            <div className="text-sm text-[var(--ink-2)]">{r.body}</div>
          </Card>
        ))}
        {all.length === 0 && <Card>No reviews yet.</Card>}
      </div>
    </main>
  );
}
