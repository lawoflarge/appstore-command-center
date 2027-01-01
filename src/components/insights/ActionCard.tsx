import Link from "next/link";
import { marketPeriod, marketsHref, rollingMarketsHref } from "@/lib/keyword-lab/market-period";
import { Card } from "@/components/glass/Card";
import type { ActionItem, Severity } from "@/lib/intelligence/actions";

const COLOR: Record<Severity, string> = {
  critical: "var(--bad)",
  opportunity: "var(--accent)",
  good: "var(--ok)",
};
const LABEL: Record<Severity, string> = {
  critical: "Needs attention",
  opportunity: "Opportunity",
  good: "Good news",
};

export function ActionCard({ item, variant = "full" }: { item: ActionItem; variant?: "full" | "compact" }) {
  const color = COLOR[item.severity];
  const fallback = ["anomaly_drop", "anomaly_spike", "funnel_pvd", "funnel_ipv"].includes(item.kind);
  const target = item.destination ?? (fallback ? "referrals" : undefined);
  const country = item.storefront && /^[a-z]{2}$/i.test(item.storefront) ? `&country=${item.storefront.toUpperCase()}` : "";
  // Keyword Lab uses Monday–Sunday weeks. Keep the primary action on
  // the exact rolling dates behind this card, including from Glance.
  const period = item.period && marketPeriod(item.period.through, item.period.metric);
  const markets = period
    ? rollingMarketsHref(item.appId, period)
    : marketsHref(item.appId);
  const [label, href] = target === "markets" ? ["Search markets", markets]
    : target === "rankings" ? ["Rankings", `/keyword-lab?appId=${item.appId}${country}`]
    : target === "app" ? ["App details", `/app/${item.appId}`]
    : ["Referrals", `/app/${item.appId}?referrals=1#weekly-referrals`];
  const action = /^\d{1,12}$/.test(item.appId) && target && (
    <Link href={href} prefetch={false} aria-label={`${label} for ${item.appName}`}
      className="inline-flex min-h-11 shrink-0 items-center rounded text-sm font-medium underline underline-offset-4 focus-visible:outline-2">
      {label}<span aria-hidden="true">&nbsp;→</span>
    </Link>
  );

  if (variant === "compact") {
    return (
      <div className="flex items-center gap-2 py-1.5 text-sm">
        <span aria-hidden className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />
        <div className="min-w-0 flex-1 sm:flex sm:gap-1.5">
          <span className="sr-only">{LABEL[item.severity]}: </span>
          <span className="block truncate font-medium">{item.appName}</span>
          <span className="block text-[var(--ink-2)] sm:truncate"><span aria-hidden="true" className="hidden sm:inline">· </span>{item.title}</span>
        </div>
        {action}
      </div>
    );
  }

  return (
    <Card>
      <div className="border-l-2 pl-3" style={{ borderColor: color }}>
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold">{item.appName}</span>
          <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: `color-mix(in srgb, ${color} 12%, transparent)`, color }}>
            {LABEL[item.severity]}
          </span>
        </div>
        <div className="mt-1 font-medium">{item.title}</div>
        <div className="mt-0.5 text-sm text-[var(--ink-2)]">{item.detail}</div>
        <div className="mt-2 text-sm" style={{ color }}><span aria-hidden>→ </span><span>{item.recommendation}</span></div>
        {action}
      </div>
    </Card>
  );
}
