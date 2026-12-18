import { Card } from "@/components/glass/Card";
import { isCalendarDay, lifetimeFrom, onOrAfter } from "@/lib/countFrom";
import { addDays, berlinDay, monthsBetween, rowsInMonth } from "@/lib/dates";
import { ratingsPath, type RatingPoint } from "@/lib/store/paths";
import type { Store } from "@/lib/store/store";

const stores = { de: "Germany", us: "United States", gb: "United Kingdom", nl: "Netherlands", fr: "France" };
type Reading = RatingPoint["byCountry"][string];

export async function loadStorefrontRatings(
  store: Pick<Store, "readJson">, id: string, countFrom: string | undefined,
) {
  // Up to 30 days to find a storefront reading, plus its exact 28-day comparison.
  const today = berlinDay();
  const since = addDays(today, -29);
  const start = lifetimeFrom(addDays(since, -28), countFrom);
  if (start > today) return [];
  const months = monthsBetween(start.slice(0, 7), today.slice(0, 7));
  const parts = await Promise.all(months.map(async (month) => {
    const saved = await store.readJson<RatingPoint[]>(ratingsPath(id, month + "-01"), []);
    return onOrAfter(rowsInMonth(saved, month), start).filter((p) => isCalendarDay(p.day) && p.day <= today);
  }));
  const points = parts.flat().sort((a, b) => b.day.localeCompare(a.day));
  return Object.entries(stores).map(([code, name]) => {
    // A successful collection can omit individual countries. Never substitute another
    // storefront, a nearby day or the blended average for an absent reading.
    const latest = points.find((p) => p.day >= since && p.byCountry[code])?.day;
    const cells = [0, 7, 28].map((offset) => {
      const day = latest && addDays(latest, -offset);
      return { day, reading: day ? points.find((p) => p.day === day)?.byCountry[code] : undefined };
    });
    const age = latest ? (Date.parse(today) - Date.parse(latest)) / 86_400_000 : null;
    return { code, name, age, cells };
  });
}

function Rating({ reading }: { reading?: Reading }) {
  if (!reading || !Number.isSafeInteger(reading.count) || reading.count < 0) {
    return <><span aria-hidden="true">—</span><span className="sr-only">Unavailable</span></>;
  }
  const { avg, count } = reading;
  return <>
    {count > 0 && (Number.isFinite(avg) && avg >= 1 && avg <= 5 ? <span className="font-semibold">
      {avg.toFixed(2)}<span aria-hidden="true" className="text-amber-800"> ★</span><span className="sr-only"> out of 5 stars </span>
    </span> : <span>Average unavailable</span>)}
    <span className="block text-xs text-[var(--ink-2)] sm:ml-2 sm:inline">
      {count.toLocaleString("en-US")} {count === 1 ? "rating" : "ratings"}
    </span>
  </>;
}

export function StorefrontRatings({ history, failed }: {
  history: Awaited<ReturnType<typeof loadStorefrontRatings>> | null; failed: boolean;
}) {
  return (
    <Card className="mb-5 max-sm:px-3">
      <h2 id="storefront-ratings" className="text-lg font-bold">Storefront ratings</h2>
      {failed && <p role="status" className="mt-1 text-sm text-amber-900">The last ratings sync failed. Only saved readings are available.</p>}
      {!history ? <p role="status" className="mt-1 text-sm">Rating history could not be loaded.</p>
        : !history.some((row) => row.age !== null) ? <p className="mt-1 text-sm">No storefront readings in the past 30 days.</p>
        : <>
          <p className="mt-1 text-sm text-[var(--ink-2)]">
            All star ratings, including those without a written review. Latest per country in the past 30 days, Berlin time.
          </p>
          <table aria-labelledby="storefront-ratings" className="num mt-3 w-full table-fixed text-right text-xs [overflow-wrap:anywhere] sm:text-sm">
            <thead className="text-[var(--ink-2)]">
              <tr>
                <th scope="col" className="w-10 py-2 text-left sm:w-1/4">Store</th>
                <th scope="col">Latest</th>
                <th scope="col">7 days earlier</th>
                <th scope="col">28 days earlier</th>
              </tr>
            </thead>
            <tbody>
              {history.map(({ code, name, age, cells }) => (
                <tr key={code} className="border-t border-black/10">
                  <th scope="row" className="text-left">
                    <span className="sr-only sm:not-sr-only">{name}</span>
                    <span aria-hidden="true" className="sm:hidden">{code.toUpperCase()}</span>
                  </th>
                  {cells.map(({ day, reading }, i) => (
                    <td key={i} className="py-2">
                      <Rating reading={reading} />
                      {day && <time dateTime={day} className="block text-xs text-[var(--ink-2)]">{day}</time>}
                      {i === 0 && age !== null && age > 0 && <span className="block text-xs text-amber-900">
                        {age} {age === 1 ? "day" : "days"} old
                      </span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-[var(--ink-2)]">A dash means no reading. With few ratings, one new score can shift the average sharply.</p>
        </>}
    </Card>
  );
}
