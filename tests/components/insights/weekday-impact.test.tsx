// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import { WeekdayImpact } from "@/components/insights/WeekdayImpact";
import { runIntelligence } from "@/lib/intelligence/engine";
import { funnelWeeks } from "@/lib/intelligence/funnel";
import { addDays } from "@/lib/dates";

test("shows the matched sample, complete control and both sides of a change in direction", async () => {
  const day = "2026-12-31";
  const rows = [1, 1, 1, 1, 1, 13, 1, 2, 2, 2, 2, 2, 1, 2].map((n, i) => ({
    day: addDays(day, i - 16), downloadsProcessed: day, downloads: n, impressions: 40, pageViews: 12,
    bySource: { "App Store browse": n },
  }));
  const base = { name: "One", downloads: [], keywords: [], releases: [] };
  const insights = await runIntelligence({ day, apps: [
    { ...base, appId: "1", ...funnelWeeks(rows, day) },
    { ...base, appId: "2", ...funnelWeeks([], day) },
  ] });
  const view = render(<WeekdayImpact insights={insights} />);
  expect(view.getByText(/1 of 2 apps/).textContent).toContain("7 matched");
  expect(view.container.textContent).toContain("19 → 13");
  expect(view.container.textContent).toContain("6 → 12");
  expect(view.container.textContent).toContain("Browse");
  expect(view.container.textContent).toMatch(/Dec 20.*Dec 27/);
  expect(view.container.textContent).not.toMatch(/conver(sion|ted)|estimated/i);
  view.rerender(<WeekdayImpact insights={{ generatedAt: day, apps: {} }} />);
  expect(view.container.textContent).toBe("");
});
