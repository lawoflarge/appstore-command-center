import { describe, expect, it } from "vitest";
import { tikTokCampaign, tikTokUrl } from "@/lib/tiktok";

describe("TikTok campaign links", () => {
  it.each([
    ["6779969826", "dermly", "dermly_tiktok_organic"],
    ["6778935387", "mixgrade", "mixgrade_tiktok_organic"],
    ["6796387104", "sawgrid", "sawgrid_tiktok"],
    ["6773665355", "pulsecheck", "lol_tiktok_pulsecheck"],
    ["6782103756", "supplement-streak", "lol_tiktok_supplement-streak"],
  ])("keeps the catalog destination and Apple campaign together for %s", (id, slug, campaign) => {
    expect(tikTokUrl(id)).toBe("https://lawoflarge.app/t/" + slug);
    expect(tikTokCampaign(id)).toBe(campaign);
    expect(campaign.length).toBeLessThanOrEqual(30);
  });

  it.each(["", "123", "constructor", "6779969826?ct=other", "../sawgrid"])("rejects unknown ids like %s", id => {
    expect(tikTokCampaign(id)).toBeNull();
    expect(tikTokUrl(id)).toBeNull();
  });
});
