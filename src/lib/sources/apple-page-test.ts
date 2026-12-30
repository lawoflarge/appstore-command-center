import { z } from "zod";
import { ascGetAllPages } from "@/lib/asc/client";
import type { AscKey } from "@/lib/asc/jwt";
import { isCalendarDay } from "@/lib/countFrom";
import { berlinDay } from "@/lib/dates";

const state = z.enum([
  "PREPARE_FOR_SUBMISSION", "READY_FOR_REVIEW", "WAITING_FOR_REVIEW", "IN_REVIEW", "ACCEPTED",
  "APPROVED", "REJECTED", "COMPLETED", "STOPPED",
]);
const instant = z.iso.datetime({ offset: true }).nullish();
const experiment = z.object({
  type: z.literal("appStoreVersionExperiments"),
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/),
  attributes: z.object({
    name: z.string().trim().min(1).max(256),
    platform: z.enum(["IOS", "MAC_OS", "TV_OS", "VISION_OS"]),
    state, startDate: instant, endDate: instant,
    trafficProportion: z.number().int().min(0).max(100),
  }),
  relationships: z.object({
    app: z.object({ data: z.object({ type: z.literal("apps"), id: z.string() }) }).optional(),
  }).optional(),
});

export type ApplePageTestState = z.infer<typeof state>;
type Test = {
  name: string;
  state: ApplePageTestState;
  running: boolean;
  startDate: string | null;
  endDate: string | null;
  trafficProportion: number;
};
// A null response means inconclusive. Only a complete snapshot can establish no iOS test.
export type ApplePageTest = { checkedAt: string; test: Test | null };

export async function fetchApplePageTest(
  key: AscKey, appId: string, countFrom?: string,
): Promise<ApplePageTest | null> {
  if (typeof appId !== "string" || !/^[1-9]\d{0,11}$/.test(appId)) return null;
  if (countFrom !== undefined && (!isCalendarDay(countFrom) || countFrom > berlinDay())) return null;
  try {
    const fields = "name,platform,state,startDate,endDate,trafficProportion";
    const rows = await ascGetAllPages(key,
      `/v1/apps/${appId}/appStoreVersionExperimentsV2?fields[appStoreVersionExperiments]=${fields}&limit=200`,
      { requireTotal: true });
    const checkedAt = new Date().toISOString();
    const seen = new Set<string>();
    let current: Test | null = null;
    const ended: (Test & { startDate: string; endDate: string })[] = [];
    for (const raw of rows) {
      const { id, attributes: a, relationships } = experiment.parse(raw);
      if (seen.has(id) || (relationships?.app && relationships.app.data.id !== appId)) return null;
      seen.add(id);
      if (a.platform !== "IOS") continue;

      const startDate = a.startDate ? new Date(a.startDate).toISOString() : null;
      const endDate = a.endDate ? new Date(a.endDate).toISOString() : null;
      if (startDate && endDate && startDate >= endDate) return null;
      // A transfer can fall on different calendar dates in Apple's offset and Berlin.
      if (countFrom && (!a.startDate || a.startDate.slice(0, 10) < countFrom ||
          berlinDay(new Date(a.startDate)) < countFrom)) return null;

      // Approval alone doesn't prove that a test has started or is still running.
      const running = a.state === "APPROVED" && startDate !== null && endDate !== null &&
        startDate <= checkedAt && checkedAt < endDate;
      const test = { name: a.name, state: a.state, startDate, endDate, trafficProportion: a.trafficProportion, running };
      if (a.state === "COMPLETED" || a.state === "STOPPED") {
        if (!startDate || !endDate || endDate > checkedAt) return null;
        ended.push({ ...test, startDate, endDate });
      } else {
        if (current) return null;
        current = test;
      }
    }
    ended.sort((a, b) => a.endDate.localeCompare(b.endDate));
    if (ended.some((t, i) => i > 0 && t.startDate < ended[i - 1].endDate)) return null;
    const latest = ended.at(-1) ?? null;
    if (current?.startDate && latest?.endDate && current.startDate < latest.endDate) return null;
    return { checkedAt, test: current ?? latest };
  } catch {
    // ASC errors can contain private URLs or response bodies.
    return null;
  }
}
