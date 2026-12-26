import { Nav } from "@/components/glass/Nav";
import { berlinDay } from "@/lib/dates";
import { portfolio } from "@/lib/keyword-lab/service";
import Lab from "./Lab";
import s from "./lab.module.css";

export const dynamic = "force-dynamic";

export default async function KeywordLab() {
  const apps = await portfolio().catch(() => null);
  return (
    <main>
      <Nav asOf={berlinDay()} />
      <div className={s.lab}>
        {apps ? (
          <Lab apps={apps} />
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
