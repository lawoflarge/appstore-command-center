import { Nav } from "@/components/glass/Nav";
import { berlinDay } from "@/lib/dates";
import { appId, country } from "@/lib/keyword-lab/contract";
import { marketPeriod, rankingPeriod } from "@/lib/keyword-lab/market-period";
import { portfolio, weekdayPositions } from "@/lib/keyword-lab/service";
import Lab from "./Lab";
import s from "./lab.module.css";

export const dynamic = "force-dynamic";

type Query = {
  searchParams?: Promise<Partial<Record<"appId" | "view" | "country" | "through" | "metric" | "dates", string | string[]>>>;
};

export default async function KeywordLab({ searchParams }: Query) {
  const apps = await portfolio().catch(() => null);
  const query = await searchParams;
  const requested = appId.safeParse(query?.appId).data;
  const storefront = country.safeParse(query?.country).data;
  const period = rankingPeriod(query?.view, query?.through, query?.metric, query?.dates);
  const ranking = requested && storefront && period && apps?.some(app => app.id === requested && !app.hidden)
    ? { period, report: await weekdayPositions(requested, storefront, period.dates).catch(() => null) }
    : undefined;
  return (
    <main>
      <Nav asOf={berlinDay()} />
      <div className={s.lab}>
        {apps ? (
          <Lab apps={apps} requested={requested} view={typeof query?.view === "string" ? query.view : undefined}
            storefront={storefront} ranking={ranking} period={marketPeriod(query?.through, query?.metric)} />
        ) : (
          <div className="glass p-5" role="alert">
            <h1>Keyword Lab</h1>
            <p>
              Portfolio unavailable. <a href="/keyword-lab">Retry loading the dashboard</a>
            </p>
          </div>
        )}
      </div>
    </main>
  );
}
