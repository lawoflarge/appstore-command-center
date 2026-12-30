"use server";

import { env } from "@/env";
import { ascKeyFromEnv } from "@/lib/asc/jwt";
import { auth } from "@/lib/auth/config";
import { isCalendarDay } from "@/lib/countFrom";
import { berlinDay } from "@/lib/dates";
import { fetchApplePageTest, type ApplePageTest } from "@/lib/sources/apple-page-test";
import {
  appMetaPath, configPath, runStatusPath, type AppMeta, type Config, type RunStatus,
} from "@/lib/store/paths";
import { ghBackendFromEnv, makeStore } from "@/lib/store/store";

// A stale Insights tab must not let a user query a removed app.
export async function checkPageTest(appId: string): Promise<ApplePageTest | null> {
  if (typeof appId !== "string" || !/^[1-9]\d{0,11}$/.test(appId)) return null;
  try {
    if (!(await auth())?.user) return null;
    const store = makeStore(ghBackendFromEnv());
    const [config, status, meta] = await Promise.all([
      store.readJson<Config | null>(configPath(), null),
      store.readJson<RunStatus | null>(runStatusPath(), null),
      store.readJson<AppMeta | null>(appMetaPath(appId), null),
    ]);
    if (!Array.isArray(status?.activeAppIds) || !status.activeAppIds.includes(appId) ||
        meta?.appId !== appId || meta.archived || meta.hidden ||
        !config?.apps || typeof config.apps !== "object" || Array.isArray(config.apps)) return null;
    const settings = config.apps[appId];
    if (settings !== undefined && (!settings || typeof settings !== "object" ||
        Array.isArray(settings) || settings.archived || settings.hidden)) return null;
    const from = settings?.countFrom;
    if (from !== undefined && (!isCalendarDay(from) || from > berlinDay())) return null;
    return await fetchApplePageTest(ascKeyFromEnv(env()), appId, from);
  } catch {
    // Provider errors can contain private request details.
    return null;
  }
}
