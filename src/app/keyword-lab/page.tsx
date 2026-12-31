import { Nav } from "@/components/glass/Nav";
import { berlinDay } from "@/lib/dates";
import { appId, country } from "@/lib/keyword-lab/contract";
import { marketPeriod } from "@/lib/keyword-lab/market-period";
import { portfolio } from "@/lib/keyword-lab/service";
import Lab from "./Lab";
import s from "./lab.module.css";

export const dynamic = "force-dynamic";

type Query = {
  searchParams?: Promise<Partial<Record<"appId" | "view" | "country" | "through" | "metric", string | string[]>>>;
};

export default async function KeywordLab({ searchParams }: Query) {
  const apps = await portfolio().catch(() => null);
  const query = await searchParams;
  const requested = appId.safeParse(query?.appId).data;
  return (
    <main>
      <Nav asOf={berlinDay()} />
      <div className={s.lab}>
        {apps ? (
          <Lab apps={apps} requested={requested} marketsView={query?.view === "markets"}
            storefront={country.safeParse(query?.country).data} period={marketPeriod(query?.through, query?.metric)} />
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
