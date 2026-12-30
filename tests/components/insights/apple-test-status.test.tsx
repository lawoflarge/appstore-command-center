// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ActionCard } from "@/components/insights/ActionCard";
import type { ActionItem } from "@/lib/intelligence/actions";
import type { ApplePageTest } from "@/lib/sources/apple-page-test";
import { checkPageTest } from "@/app/insights/actions";

vi.mock("@/app/insights/actions", () => ({ checkPageTest: vi.fn() }));

const item: ActionItem = {
  appId: "123", appName: "Example", kind: "funnel_pvd", severity: "opportunity",
  title: "Fewer downloads", detail: "Results list 10 → 1.", recommendation: "Check the current Apple test.",
  destination: "markets", checkPageTest: true, score: 562,
};

const selected = {
  name: "First frame", state: "APPROVED", running: true,
  startDate: "2026-03-01T04:30:25Z", endDate: "2026-05-01T22:30:00Z", trafficProportion: 50,
} as const;
const checkedAt = "2026-03-29T01:15:00Z";
const check = () => fireEvent.click(screen.getByRole("button", { name: "Check Apple test for Example" }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("checks only when requested on full, eligible cards", async () => {
  const { rerender } = render(<ActionCard item={item} variant="compact" />);
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<ActionCard item={{ ...item, checkPageTest: undefined }} />);
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<ActionCard item={{ ...item, appId: "../2" }} />);
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<ActionCard item={item} />);
  expect(checkPageTest).not.toHaveBeenCalled();
  let resolve!: (value: ApplePageTest) => void;
  vi.mocked(checkPageTest).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  check();
  check();
  expect(checkPageTest).toHaveBeenCalledOnce();
  expect(checkPageTest).toHaveBeenCalledWith("123");
  resolve({ test: selected, checkedAt });
  await screen.findByText("First frame");
  const content = screen.getByRole("status").textContent;
  expect(content).toContain("Running at last check");
  expect(content).toContain("50%");
  expect(content).toContain("03:15");
  expect(content).toContain("May 2, 2026");
  expect(content).toContain("00:30");
  expect(screen.getByRole("link", { name: "Open App Analytics for Example" }).getAttribute("href"))
    .toBe("https://appstoreconnect.apple.com/apps/123/analytics");
  expect(content).toContain("Berlin");
  expect(content).not.toMatch(/winner|lift|better|confidence/i);
  rerender(<ActionCard item={{ ...item, appId: "234" }} />);
  expect(screen.queryByText("First frame")).toBeNull();
});

it("distinguishes no test, missing status and unconfirmed approval", async () => {
  vi.mocked(checkPageTest)
    .mockResolvedValueOnce({ test: { ...selected, running: false, startDate: null }, checkedAt })
    .mockResolvedValueOnce({ test: null, checkedAt })
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(Error("Provider details"));
  render(<ActionCard item={item} />);
  check();
  await screen.findByText(/Activity unconfirmed/);
  expect(screen.queryByText(/Running at last check/)).toBeNull();
  check();
  await screen.findByText(/no iOS product page test/);
  check();
  await screen.findByText(/unavailable/);
  check();
  await screen.findByText(/unavailable/);
  expect(screen.getByRole("status").textContent).not.toMatch(/no iOS|Provider details|First frame|Running/);
});

it.each(["WAITING_FOR_REVIEW", "IN_REVIEW", "STOPPED", "COMPLETED", "REJECTED"] as const)(
  "does not label %s as running", async state => {
    vi.mocked(checkPageTest).mockResolvedValueOnce({ test: { ...selected, state, running: false }, checkedAt });
    render(<ActionCard item={item} />);
    check();
    await screen.findByText("First frame");
    expect(screen.getByRole("status").textContent?.toLowerCase()).toContain(state.toLowerCase().replaceAll("_", " "));
    expect(screen.getByRole("status").textContent).not.toMatch(/Running|Scheduled end/);
  },
);
