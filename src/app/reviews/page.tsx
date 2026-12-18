import Link from "next/link";
import { Nav } from "@/components/glass/Nav";
import { Card } from "@/components/glass/Card";
import { makeStore, ghBackendFromEnv } from "@/lib/store/store";
import { visibleAppIds } from "@/lib/aggregate/api";
import { appMetaPath, reviewsPath, runStatusPath, type AppMeta, type Review, type RunStatus } from "@/lib/store/paths";
import { loadCountFrom, reviewsOnOrAfter } from "@/lib/countFrom";
import { reviewDay } from "@/lib/dates";
import { newestFirst } from "@/lib/sources/reviews";
import { loadStorefrontRatings, StorefrontRatings } from "./StorefrontRatings";

export const dynamic = "force-dynamic";

type Query = { searchParams?: Promise<Record<string, string | string[] | undefined>> };

export default async function Reviews({ searchParams }: Query) {
  const store = makeStore(ghBackendFromEnv(), { cacheReads: true });
  const [ids, cf, status, params] = await Promise.all([
    visibleAppIds(store), loadCountFrom(store), store.readJson<RunStatus | null>(runStatusPath(), null), searchParams,
  ]);
  const selected = typeof params?.app === "string" && ids.includes(params.app) ? params.app : "";
  const ratings = selected ? loadStorefrontRatings(store, selected, cf[selected]).catch(() => null) : null;
  const low = params?.low === "1";
  const view = params?.view === "unanswered" || params?.view === "archived" ? params.view : "all";
  const apps = await Promise.all(ids.map(async (id) => {
    const meta = await store.readJson<AppMeta | null>(appMetaPath(id), null);
    return { id, name: meta?.name || id, failed: status?.perApp[id]?.reviews?.ok === false };
  }));
  apps.sort((a, b) => a.name.localeCompare(b.name, "en"));
  const scope = apps.filter(({ id }) => !selected || id === selected);
  const failed = scope.filter((app) => app.failed);
  const rows = (await Promise.all(scope.map(async (app) => {
    const saved = await store.readJson<Review[]>(reviewsPath(app.id), []);
    return reviewsOnOrAfter(saved, cf[app.id])
      .filter((r) => !low || r.rating <= 3)
      .map((review) => ({ app, review }));
  }))).flat().sort((a, b) => newestFirst(a.review, b.review));
  const all = rows.filter(({ review }) => !review.archived);
  const lists = {
    all,
    unanswered: all.filter(({ review }) => !review.responded),
    archived: rows.filter(({ review }) => review.archived),
  };
  const labels = { all: "All", unanswered: "Unanswered", archived: "Archived" } as const;

  return (
    <main>
      <Nav />
      <h1 className="mb-4 text-2xl font-bold tracking-tight">Reviews</h1>
      <form method="get" key={`${selected}/${low}/${view}`} className="glass mb-4 flex flex-wrap items-center gap-3 p-3 text-sm">
        <label className="flex min-w-0 flex-wrap items-center gap-2 font-medium">
          App
          <select name="app" className="max-w-full rounded-xl bg-white/80 px-3 py-2" defaultValue={selected}>
            <option value="">All apps</option>
            {apps.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 py-2">
          <input type="checkbox" name="low" value="1" defaultChecked={low} />
          1 to 3 stars only
        </label>
        <input type="hidden" name="view" value={view} />
        <button className="rounded-xl bg-[var(--accent)] px-4 py-2 font-semibold text-white">Apply</button>
        {(selected || low || view !== "all") && <Link href="/reviews" prefetch={false} className="underline">Clear filters</Link>}
      </form>
      {selected && <>
        <StorefrontRatings history={await ratings} failed={status?.perApp[selected]?.ratings?.ok === false} />
        <h2 className="mb-3 text-lg font-bold">Written reviews</h2>
      </>}
      <nav aria-label="Review status" className="mb-4 flex flex-wrap gap-2 text-sm">
        {(["all", "unanswered", "archived"] as const).map((key) => (
          <Link key={key} href={{ pathname: "/reviews", query: { view: key, ...(selected && { app: selected }), ...(low && { low: "1" }) } }}
            aria-current={key === view ? "page" : undefined} prefetch={false}
            className={`rounded-xl px-3 py-2 font-semibold ${key === view ? "bg-[var(--ink)] text-white" : "bg-white/60 hover:bg-white"}`}>
            {labels[key]} ({lists[key].length})
          </Link>
        ))}
      </nav>
      {failed.length > 0 && <p role="status" className="mb-4 text-sm">
        Last review sync failed for {failed.map(({ name }) => name).join(", ")}. Showing the last saved reviews.
      </p>}
      {view === "archived" && <p className="mb-4 text-sm text-[var(--ink-2)]">
        Apple did not return these reviews in the last complete sync. They are excluded from review counts and reply rates.
      </p>}
      <div className="grid gap-3">
        {lists[view].map(({ app, review: r }) => (
          <Card key={app.id + "/" + r.id} className="min-w-0 [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <Link href={`/app/${app.id}`} prefetch={false} className="font-bold hover:underline">{app.name}</Link>
              <span className="text-[var(--ink-2)]">{r.territory} · <time dateTime={r.createdDate} title="Berlin date">{reviewDay(r.createdDate)}</time></span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <span role="img" aria-label={`${r.rating} out of 5 stars`} className="text-amber-800">{"★".repeat(r.rating)}{"☆".repeat(5 - r.rating)}</span>
              <span className="text-[var(--ink-2)]">{r.archived ? "Archived" : r.responded ? "Reply on file" : "Unanswered"}</span>
            </div>
            {r.title && <h2 className="mt-1 font-semibold" dir="auto">{r.title}</h2>}
            <p className="whitespace-pre-line text-sm text-[var(--ink-2)]" dir="auto">{r.body}</p>
          </Card>
        ))}
        {lists[view].length === 0 && <Card>No reviews match this view.</Card>}
      </div>
    </main>
  );
}
