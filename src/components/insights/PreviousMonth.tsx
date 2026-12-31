import Link from "next/link";
import { addDays } from "@/lib/dates";
import type { AppInsight } from "@/lib/intelligence/engine";
import type { ReportedMonth } from "@/lib/intelligence/previous-month";

const number = (v: number) => v.toLocaleString("en-US");

function split({ sources }: ReportedMonth) {
  if (!sources) return "Source breakdown unavailable";
  const { search, browse, app, web, other } = sources;
  return [
    "Search " + number(search), "Browse " + number(browse),
    "App referrals " + number(app), "Web referrals " + number(web),
    ...(other ? ["Other or unavailable " + number(other)] : []),
  ].join(" · ");
}

export function PreviousMonth({ entries, day }: { entries: [string, AppInsight][]; day: string }) {
  if (!day) return null;
  const end = addDays(day.slice(0, 7) + "-01", -1);
  // A legacy or mixed snapshot cannot support an aggregate.
  if (entries.some(([, a]) => a.previousMonth === undefined || (a.previousMonth && a.previousMonth.end !== end))) return null;
  const reports = entries.flatMap(([id, a]) =>
    a.previousMonth ? [{ id, name: a.name, report: a.previousMonth }] : []
  ).sort((a, b) => b.report.downloads - a.report.downloads || a.name.localeCompare(b.name, "en"));
  if (!reports.length) return null;
  const sum = (field: "downloads" | "reported" | "days") => reports.reduce((s, r) => s + r.report[field], 0);
  const total = sum("downloads");
  const month = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(end));
  return (
    <details className="glass mb-5 px-4 py-2 text-sm">
      <summary className="cursor-pointer py-2 font-semibold">
        {month} · {number(total)} first {total === 1 ? "download" : "downloads"} reported
      </summary>
      <p className="mb-3 text-[var(--ink-2)]">
        Apple provided counts for {reports.length} of {entries.length} tracked {entries.length === 1 ? "app" : "apps"}.
        {" "}The reporting apps have counts for {number(sum("reported"))} of {number(sum("days"))} calendar app-days under your ownership.
        {" "}Missing dates are excluded. Some can fall before launch.
      </p>
      <ul className="divide-y divide-[var(--chart-grid)]">
        {reports.map(({ id, name, report }) => (
          <li key={id} className="py-2">
            <div className="flex flex-wrap justify-between gap-x-3">
              <Link className="min-w-0 break-words font-medium underline underline-offset-2" href={`/app/${id}`} prefetch={false}>{name}</Link>
              <span className="num font-medium">{number(report.downloads)}</span>
            </div>
            <div className="num text-xs text-[var(--ink-2)]">
              {report.reported} of {report.days} days · Latest report {report.through}
            </div>
            <div className="num mt-1 text-xs">{split(report)}</div>
          </li>
        ))}
      </ul>
    </details>
  );
}
