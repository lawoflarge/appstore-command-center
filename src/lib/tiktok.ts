// Public App Store IDs and canonical slugs from the Law of Large catalog.
// Do not generate a campaign link for an unknown or newly transferred app.
const catalog = new Map([
  ["6796387774", "agitate"],
  ["6809859610", "alba"],
  ["6779644107", "circa"],
  ["6796387320", "co2-calculator"],
  ["6780036722", "cubo"],
  ["6777625723", "db-decibel"],
  ["6759842176", "defog"],
  ["6779969826", "dermly"],
  ["6780056392", "formatfox"],
  ["6796303062", "infill"],
  ["6779190296", "manymo"],
  ["6803373272", "minimum-effort"],
  ["6778935387", "mixgrade"],
  ["6796286190", "muenzo"],
  ["6773480175", "netguard"],
  ["6792568860", "nixly"],
  ["6792562928", "nixring"],
  ["6768918518", "noseprint"],
  ["6780053638", "paperlane"],
  ["6752936968", "pocketbook-ai"],
  ["6773665355", "pulsecheck"],
  ["6768628917", "rateradar"],
  ["6768082631", "relatably"],
  ["6796387104", "sawgrid"],
  ["6783421618", "schlummer"],
  ["6783515360", "selune"],
  ["6804299645", "sip"],
  ["6775278722", "soccer-odds-2026"],
  ["6804486604", "sunlit"],
  ["6782103756", "supplement-streak"],
  ["6767226388", "titi-bina"],
  ["6778094814", "voltsy"],
  ["6780977367", "voyalist"],
  ["6792852725", "wallby"],
  ["6783421289", "water-eject"],
  ["6779053256", "yorick"],
  ["6796306268", "zinsklar"],
]);

export function tikTokUrl(appId: string): string | null {
  const slug = catalog.get(appId);
  return slug ? `https://lawoflarge.app/t/${slug}` : null;
}

export function tikTokCampaign(appId: string): string | null {
  const slug = catalog.get(appId);
  // Keep the existing campaign names for the three original profiles.
  switch (slug) {
    case "dermly":
    case "mixgrade": return `${slug}_tiktok_organic`;
    case "sawgrid": return "sawgrid_tiktok";
    default: return slug ? `lol_tiktok_${slug}` : null;
  }
}
