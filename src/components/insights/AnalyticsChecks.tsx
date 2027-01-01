import { analyticsCheck } from "@/lib/batch";
import { berlinTime } from "@/lib/dates";
import type { AppInsight } from "@/lib/intelligence/engine";
import type { RunStatus } from "@/lib/store/paths";

type Props = {
  entries: [string, AppInsight][];
  status: RunStatus | null;
  now: number;
};

export function AnalyticsChecks({ entries, status, now }: Props) {
  if (!entries.length) return null;
  if (!status?.perApp || typeof status.perApp !== "object" || Array.isArray(status.perApp) ||
      (status.activeAppIds !== undefined && (!Array.isArray(status.activeAppIds) ||
        status.activeAppIds.some(id => typeof id !== "string")))) {
    return <p>Analytics check times unavailable.</p>;
  }
  const active = status.activeAppIds && new Set(status.activeAppIds);
  const apps = entries.filter(([id]) => !active || active.has(id));
  if (!apps.length) return <p>Analytics check times unavailable.</p>;

  let recent = 0;
  const issues = apps.flatMap(([id, app]) => {
    const { analytics, intelligence } = status.perApp[id] ?? {};
    const check = analyticsCheck(analytics, now);
    const reasons: string[] = [];
    if (check === "recent") recent++;
    else if (check === "failed") reasons.push("Analytics check failed");
    else if (check === "older") reasons.push("Last Analytics check on " + berlinTime(analytics.at));
    else reasons.push("Analytics check time unavailable");
    if (intelligence?.ok === false) reasons.push("Insights update incomplete");
    return reasons.length ? [{ id, name: app.name, reasons }] : [];
  });

  return (
    <>
      <p>App Store Analytics · {recent} of {apps.length} {apps.length === 1 ? "app" : "apps"} checked in the last 24 hours. Apple report dates can be earlier.</p>
      {issues.length > 0 && (
        <details className="mt-1">
          <summary className="w-fit cursor-pointer py-2 font-medium text-[var(--ink)]">
            Check data for {issues.length} {issues.length === 1 ? "app" : "apps"}
          </summary>
          <p>Scheduled checks rotate through apps. Use Refresh now to recheck the portfolio before changing a listing.</p>
          <ul className="mt-2 space-y-1">
            {issues.map(({ id, name, reasons }) => (
              <li key={id}><strong>{name}</strong> · {reasons.join(" · ")}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
