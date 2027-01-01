// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { WeeklyReferrals } from "@/app/app/[appId]/WeeklyReferrals";

const check = vi.hoisted(() => vi.fn());
vi.mock("@/app/app/[appId]/actions", () => ({ checkWeeklyReferrals: check }));
const weeks = [
  { start: "2024-04-01", end: "2024-04-07", apps: 13, web: 1 },
  { start: "2024-03-25", end: "2024-03-31", apps: 16, web: 0 },
  { start: "2024-03-18", end: "2024-03-24", apps: null, web: null },
];
const appId = "6779969826";
function loadSources() {
  fireEvent.click(screen.getByRole("button", { name: /named sources/ }));
}
afterEach(() => {
  check.mockReset();
  vi.unstubAllGlobals();
});

it("previews sources when collapsed and fetches only on request, preserving totals and unknowns", async () => {
  check.mockResolvedValue({
    views: { "2024-04-01": { tiktokApp: 18, tiktokLink: 7, chatGPT: 10 } },
    downloads: { "2024-04-01": { tiktokApp: 5, tiktokWeb: 1, tiktokLink: 5, chatGPT: 8 } },
  });
  render(<WeeklyReferrals appId={appId} weeks={weeks} />);
  expect(screen.getByText(/TikTok, ChatGPT & more/, { selector: "summary span" }).closest("details")).not.toHaveAttribute("open");
  fireEvent.click(screen.getByText(/3 fewer from apps/));
  expect(check).not.toHaveBeenCalled();
  loadSources();
  const first = await screen.findByRole("table", { name: /Apr 1 – Apr 7, 2024/ });
  expect(screen.getByText("App Store page views and first downloads")).toBeTruthy();
  expect(screen.getByText("Verified weeks · Views 1/3 · First downloads 1/3")).toBeTruthy();
  expect(screen.getByText(/product and developer pages/)).toBeTruthy();
  expect(check).toHaveBeenCalledExactlyOnceWith(appId, weeks[0].start);
  const standard = screen.getByRole("table", { name: /Weekly first downloads/ });
  expect(within(standard).getByText("13")).toBeTruthy();
  expect(within(standard).getByText("0")).toBeTruthy();
  expect(within(standard).getAllByText("Unknown")).toHaveLength(2);
  const rows = within(first).getAllByRole("row").slice(1);
  expect(rows.map(row => within(row).getAllByRole("cell").map(cell => cell.textContent))).toEqual([
    ["18", "5"], ["—Unknown", "1"], ["7", "5"], ["10", "8"],
  ]);
  expect(rows.map(row => within(row).getByRole("rowheader").textContent)).toEqual([
    "TikTok app", "TikTok web", "TikTok link", "ChatGPT app",
  ]);
  expect(screen.getAllByRole("table")).toHaveLength(weeks.length + 1);
  expect(screen.getByText(/Manual App Store searches/)).toBeTruthy();
});

it("opens from alerts without fetching or offering a link for uncataloged apps", () => {
  render(<WeeklyReferrals appId="123" weeks={weeks} initiallyOpen />);
  const details = screen.getByText(/Weekly referrals/).closest("details");
  expect(details).toHaveAttribute("id", "weekly-referrals");
  expect(details).toHaveAttribute("open");
  expect(screen.queryByRole("button", { name: "Copy TikTok link" })).toBeNull();
  expect(check).not.toHaveBeenCalled();
});

it("distinguishes no disclosure, partial reports and failed refreshes without leaving stale counts", async () => {
  check.mockResolvedValueOnce({ views: { "2024-04-01": {} }, downloads: { "2024-04-01": {} } })
    .mockResolvedValueOnce({ views: null, downloads: { "2024-03-18": { tiktokLink: 8 } } })
    .mockResolvedValueOnce({ views: { "2024-03-18": { chatGPT: 17 } }, downloads: null })
    .mockRejectedValueOnce(new Error("network error"));
  render(<WeeklyReferrals appId={appId} weeks={weeks} initiallyOpen />);
  loadSources();
  await screen.findByText(/Apple disclosed no counts for these sources/);
  expect(screen.getAllByRole("table")).toHaveLength(1);
  loadSources();
  await screen.findByText(/Page views are unavailable/);
  expect(screen.getByText("8")).toBeTruthy();
  loadSources();
  await screen.findByText(/First downloads are unavailable/);
  expect(screen.queryByText("8")).toBeNull();
  expect(screen.getByText("17")).toBeTruthy();
  loadSources();
  await screen.findByText(/could not be verified/);
  expect(screen.queryByText("17")).toBeNull();
  expect(screen.getAllByRole("table")).toHaveLength(1);
});

it("shows missing weeks without prompting a retry or discarding a verified metric", async () => {
  check.mockResolvedValueOnce({ views: {}, downloads: {} })
    .mockResolvedValueOnce({ views: { "2024-04-01": { tiktokWeb: 21 } }, downloads: {} });
  render(<WeeklyReferrals appId={appId} weeks={weeks} initiallyOpen />);
  loadSources();
  await screen.findByText(/No weekly page view report/);
  expect(screen.getByText(/No weekly download report/)).toBeTruthy();
  expect(screen.queryByText(/Try again|could not be verified|Apple disclosed no/)).toBeNull();
  loadSources();
  await screen.findByText("21");
  expect(screen.getByText(/No weekly download report/)).toBeTruthy();
  expect(screen.queryByText(/Try again|No weekly page view report/)).toBeNull();
});

it.each([null, { views: null, downloads: null }])("reports failed lookups as unavailable", async result => {
  check.mockResolvedValueOnce(result);
  render(<WeeklyReferrals appId={appId} weeks={weeks} initiallyOpen />);
  loadSources();
  await screen.findByText(/could not be verified/);
  expect(screen.queryByText(/Apple disclosed no/)).toBeNull();
});

it("copies the app-specific TikTok link and offers selectable text if clipboard access is blocked", async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("blocked"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  render(<WeeklyReferrals appId={appId} weeks={weeks} initiallyOpen />);
  const button = screen.getByRole("button", { name: "Copy TikTok link" });
  fireEvent.click(button);
  await screen.findByText("TikTok link copied.");
  expect(writeText).toHaveBeenCalledExactlyOnceWith("https://lawoflarge.app/t/dermly");
  fireEvent.click(button);
  const input = await screen.findByRole<HTMLInputElement>("textbox", { name: "TikTok link" });
  expect(input.value).toBe("https://lawoflarge.app/t/dermly");
  input.focus();
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(input.value.length);
  expect(check).not.toHaveBeenCalled();
});

it("lists only disclosed channels across weeks and keeps web and app counts separate", async () => {
  check.mockResolvedValueOnce({
    views: { "2024-04-01": { claudeApp: 18, geminiWeb: 14 } },
    downloads: { "2024-03-25": { claudeWeb: 7, chatGPTWeb: 6, perplexityApp: 5 } },
  });
  render(<WeeklyReferrals appId={appId} weeks={weeks} initiallyOpen />);
  expect(screen.getByText(/Claude, Gemini, and Perplexity/)).toBeTruthy();
  loadSources();
  const first = await screen.findByRole("table", { name: /Apr 1 – Apr 7/ });
  const second = screen.getByRole("table", { name: /Mar 25 – Mar 31/ });
  expect(within(first).getAllByRole("rowheader").map(row => row.textContent)).toEqual([
    "ChatGPT web", "Claude app", "Claude web", "Gemini web", "Perplexity app",
  ]);
  expect(within(first).getByRole("row", { name: "Claude app 18 Unknown" })).toBeTruthy();
  expect(within(second).getByRole("row", { name: "Claude web Unknown 7" })).toBeTruthy();
  expect(screen.queryByText("ChatGPT app")).toBeNull();
});

it("marks ambiguous weeks as unknown while preserving verified counts", async () => {
  check.mockResolvedValueOnce({
    views: { "2024-04-01": { chatGPTWeb: 21 }, "2024-03-25": null, "2024-03-18": null },
    downloads: { "2024-04-01": null, "2024-03-18": null },
  });
  render(<WeeklyReferrals appId={appId} weeks={weeks} initiallyOpen />);
  loadSources();
  await screen.findByText("21");
  expect(screen.getByText(/date\. First downloads are unknown/)).toHaveTextContent("Apr 1 – Apr 7");
  expect(screen.getByText(/date\. Page views are unknown/)).toHaveTextContent("Mar 25 – Mar 31");
  expect(screen.getByText(/date\. Page views and first downloads are unknown/)).toHaveTextContent("Mar 18 – Mar 24");
  expect(screen.queryByText(/No weekly|Apple disclosed no/)).toBeNull();
});

it("asks to reload across a Friday rollover without keeping the old results", async () => {
  check.mockResolvedValueOnce({ views: { "2024-04-01": { claudeWeb: 21 } }, downloads: {} })
    .mockResolvedValueOnce("stale");
  render(<WeeklyReferrals appId={appId} weeks={weeks} initiallyOpen />);
  loadSources();
  await screen.findByText("21");
  loadSources();
  await screen.findByRole("button", { name: "Reload this page" });
  expect(screen.queryByText("21")).toBeNull();
  expect(screen.queryByText(/No weekly|Apple disclosed no|Verified weeks/)).toBeNull();
});
