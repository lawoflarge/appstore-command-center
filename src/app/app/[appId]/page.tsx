import Link from "next/link";
import { Nav } from "@/components/glass/Nav";
import { ConfigurableDashboard } from "@/components/dashboard/ConfigurableDashboard";
import { makeStore, ghBackendFromEnv } from "@/lib/store/store";
import { appMetaPath, configPath, dashboardsPath, type AppMeta, type Config } from "@/lib/store/paths";
import { defaultsFor } from "@/lib/dashboards/defaults";
import { migrateSlice } from "@/lib/dashboards/migrate";
import { loadRawBundle } from "@/lib/aggregate/rawBundle";
import { berlinDay } from "@/lib/dates";
import { referralWeeks } from "@/lib/intelligence/referral-weeks";
import { WeeklyReferrals } from "./WeeklyReferrals";
import type { DashboardsFile } from "@/lib/dashboards/types";

export const dynamic = "force-dynamic";

export default async function AppDetail({ params, searchParams }: {
  params: Promise<{ appId: string }>;
  searchParams?: Promise<{ referrals?: string | string[] }>;
}) {
  const { appId } = await params;
  const showReferrals = (await searchParams)?.referrals === "1";
  const store = makeStore(ghBackendFromEnv(), { cacheReads: true });
  const meta = await store.readJson<AppMeta | null>(appMetaPath(appId), null);
  const config = await store.readJson<Config>(configPath(), { apps: {} });
  const archived = config.apps[appId]?.archived;
  const dashboards = await store.readJson<DashboardsFile>(dashboardsPath(), { byId: {} });
  const slice = migrateSlice(dashboards.byId[`app:${appId}`] ?? defaultsFor(`app:${appId}`));
  const raw = await loadRawBundle(store, [appId], berlinDay());
  const apps = [{ id: appId, name: meta?.name ?? appId }];
  return (
    <main>
      <Nav asOf={raw.today} />
      <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
        <h1 className="min-w-0 text-2xl font-bold tracking-tight [overflow-wrap:anywhere]">{meta?.name ?? appId}</h1>
        {archived ? <Link href="/settings" className="py-2 text-sm underline">Archived · Manage in Settings</Link> :
          <Link href={{ pathname: "/reviews", query: { app: appId } }} prefetch={false}
            className="py-2 text-sm font-semibold underline underline-offset-4">Ratings and reviews</Link>}
      </div>
      {!archived && <WeeklyReferrals key={appId} appId={appId} initiallyOpen={showReferrals}
        weeks={referralWeeks(raw.analytics[appId] ?? [], raw.today)} />}
      <ConfigurableDashboard id={`app:${appId}`} initial={slice} raw={raw} apps={apps} />
    </main>
  );
}
