import { describe, expect, it } from "vitest";
import { addDays } from "@/lib/dates";
import { referralMondays, referralWeeks } from "@/lib/intelligence/referral-weeks";
import type { AnalyticsDay } from "@/lib/store/paths";

const today = "2024-04-12";
const monday = "2024-04-01";
function sample(): AnalyticsDay[] {
  return Array.from({ length: 14 }, (_, i) => ({
    day: addDays(monday, i - 7), downloads: 5, impressions: 0, pageViews: 0,
    bySource: { "App referrer": i < 7 ? 3 : 2, "Web referrer": 1, "App Store search": i < 7 ? 1 : 2 },
    sessions: 0, activeDevices: 0, deletions: 0, crashes: 0,
  }));
}

describe("Apple reporting weeks", () => {
  it("uses the last Friday's Monday–Sunday week across a clock change and year boundary", () => {
    expect(referralMondays("2024-04-11")[0]).toBe("2024-03-25");
    expect(referralMondays(today)).toEqual([monday, "2024-03-25", "2024-03-18", "2024-03-11"]);
    expect(referralMondays("2024-04-18")[0]).toBe(monday);
    expect(referralMondays("2025-01-03")[0]).toBe("2024-12-23");
  });

  it("keeps app and website referrals separate even with no impressions", () => {
    const [current, previous, missing] = referralWeeks(sample().reverse(), today);
    expect(current).toEqual({ start: monday, end: "2024-04-07", apps: 14, web: 7 });
    expect(previous).toMatchObject({ apps: 21, web: 7 });
    expect(missing).toMatchObject({ apps: null, web: null });
    expect(referralWeeks(sample().map(r => ({ ...r, bySource: { "App Store search": 5 } })), today)[0])
      .toMatchObject({ apps: 0, web: 0 });
  });

  it("never substitutes another week or a zero for missing, pending, duplicate or unbalanced dates", () => {
    const all = sample();
    const [row] = all.slice(7);
    for (const data of [
      all.slice(8), [...all, row], [all[8], ...all.slice(8)],
      [{ ...row, downloadsPending: true as const }, ...all.slice(8)],
      [{ ...row, downloads: 4 }, ...all.slice(8)],
      [{ ...row, bySource: { "App referral": 5 } }, ...all.slice(8)],
    ]) {
      expect(referralWeeks(data, today)[0]).toMatchObject({ apps: null, web: null });
    }
  });
});

it("requires a real zero in each reported referral week", () => {
  const remaining = sample().slice(8);
  const placeholder = { ...sample()[7], downloads: 0, bySource: {} };
  const week = (downloadsProcessed?: string) =>
    referralWeeks([{ ...placeholder, downloadsProcessed }, ...remaining], today)[0];
  expect(week()).toMatchObject({ apps: null, web: null });
  expect(week("2024-04-13")).toMatchObject({ apps: null, web: null });
  expect(week("2024-04-02")).toMatchObject({ apps: 12, web: 6 });
});
