// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { WeeklyReferrals } from "@/app/app/[appId]/WeeklyReferrals";

const check = vi.hoisted(() => vi.fn());
vi.mock("@/app/app/[appId]/actions", () => ({ checkWeeklyReferrals: check }));
const weeks = [
  { start: "2024-04-01", end: "2024-04-07", apps: 13, web: 1 },
  { start: "2024-03-25", end: "2024-03-31", apps: 16, web: 4 },
  { start: "2024-03-18", end: "2024-03-24", apps: null, web: null },
];
afterEach(() => { cleanup(); check.mockReset(); });

it("leaves daily totals alone, fetches only on request, and keeps missing counts distinct", async () => {
  check.mockResolvedValue({ "2024-04-01": 5, "2024-03-18": 8 });
  render(<WeeklyReferrals appId="123" weeks={weeks} />);
  fireEvent.click(screen.getByText(/3 fewer from apps/));
  expect(check).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Check ChatGPT/ }));
  await screen.findByText("ChatGPT counts added to the table.");
  expect(check).toHaveBeenCalledWith("123");
  const rows = screen.getAllByRole("row");
  expect(within(rows[1]).getByText("13")).toBeTruthy();
  expect(within(rows[2]).getByText("Unknown")).toBeTruthy();
  expect(within(rows[3]).getByText("8")).toBeTruthy();
  expect(within(rows[3]).getAllByText("Unknown")).toHaveLength(2);
});

it("distinguishes a missing disclosure from an error and discards a stale result on failure", async () => {
  check.mockResolvedValueOnce({}).mockResolvedValueOnce(null);
  render(<WeeklyReferrals appId="123" weeks={weeks} />);
  fireEvent.click(screen.getByText(/Weekly referrals/));
  fireEvent.click(screen.getByRole("button"));
  await screen.findByText("No ChatGPT count disclosed for these weeks.");
  fireEvent.click(screen.getByRole("button"));
  await screen.findByText(/could not be verified/);
  expect(screen.queryByRole("columnheader", { name: "ChatGPT" })).toBeNull();
});
