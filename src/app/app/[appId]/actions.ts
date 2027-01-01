"use server";

import { env } from "@/env";
import { ascKeyFromEnv } from "@/lib/asc/jwt";
import { auth } from "@/lib/auth/config";
import { isCalendarDay } from "@/lib/countFrom";
import { berlinDay } from "@/lib/dates";
import { referralMondays } from "@/lib/intelligence/referral-weeks";
import { fetchWeeklyReferrals, type WeeklyReferralsResult } from "@/lib/sources/weekly-referrals";
import { appMetaPath, configPath, type AppMeta, type Config } from "@/lib/store/paths";
import { ghBackendFromEnv, makeStore } from "@/lib/store/store";

// Keep this optional read off the cron and the initial page request.
export async function checkWeeklyReferrals(appId: string, displayedStart?: string): Promise<WeeklyReferralsResult | "stale" | null> {
  if (typeof appId !== "string" || !/^\d{1,12}$/.test(appId)) return null;
  try {
    if (!(await auth())?.user) return null;
    const store = makeStore(ghBackendFromEnv());
    const [meta, config] = await Promise.all([
      store.readJson<AppMeta | null>(appMetaPath(appId), null),
      store.readJson<Config | null>(configPath(), null),
    ]);
    if (meta?.appId !== appId || !config?.apps || typeof config.apps !== "object" || Array.isArray(config.apps)) return null;
    const settings = config.apps[appId];
    if (settings !== undefined && (!settings || typeof settings !== "object" || Array.isArray(settings))) return null;
    if (settings?.archived) return null;
    const from = settings?.countFrom;
    if (from !== undefined && !isCalendarDay(from)) return null;
    const due = referralMondays(berlinDay());
    // An open tab may still show last Friday's reporting window.
    if (displayedStart !== undefined && displayedStart !== due[0]) return "stale";
    const weeks = due.filter(day => !from || day >= from);
    return await fetchWeeklyReferrals(ascKeyFromEnv(env()), appId, weeks);
  } catch {
    // Network errors may carry an expiring report URL. Do not log or return them.
    return null;
  }
}
