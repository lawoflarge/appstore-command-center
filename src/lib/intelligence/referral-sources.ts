// A source and the app's TikTok campaign can overlap. Keep every disclosure separate.
export const referralSources = [
  ["tiktokApp", "TikTok app"],
  ["tiktokWeb", "TikTok web"],
  ["tiktokLink", "TikTok link"],
  ["chatGPT", "ChatGPT app"],
  ["chatGPTWeb", "ChatGPT web"],
  ["claudeApp", "Claude app"],
  ["claudeWeb", "Claude web"],
  ["geminiApp", "Gemini app"],
  ["geminiWeb", "Gemini web"],
  ["perplexityApp", "Perplexity app"],
  ["perplexityWeb", "Perplexity web"],
] as const;

export type ReferralSource = (typeof referralSources)[number][0];
