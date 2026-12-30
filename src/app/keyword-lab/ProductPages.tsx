import { useEffect, useRef, useState } from "react";
import { berlinTime } from "@/lib/dates";
import type { Results } from "@/lib/keyword-lab/contract";
import { pageTerms } from "@/lib/keyword-lab/page-terms";
import { language, message, request } from "./common";
import s from "./lab.module.css";

type Props = { appId: string; locale: string; keywords: string };

export default function ProductPages({ appId, locale, keywords }: Props) {
  const [data, setData] = useState<Results["productPages"]>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function check(batch: number) {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setLoading(true);
    setError("");
    setData(undefined);
    try {
      const result = await request("productPages", { appId, batch }, current.signal);
      if (!current.signal.aborted) setData(result);
    } catch (e) {
      if (!current.signal.aborted) setError(message(e));
    } finally {
      if (!current.signal.aborted) setLoading(false);
    }
  }

  return (
    <section className={s.stack} aria-label="Custom product pages">
      <div className={s.spread}>
        <h3>Custom product pages</h3>
        <button type="button" className={s.btn} disabled={loading} onClick={() => check(1)}>
          {loading ? "Checking…" : data ? "Refresh pages" : "Check page keywords"}
        </button>
      </div>
      {error && <p role="alert" className={s.alert}>{error}</p>}
      {data && (
        <>
          <p role="status" className={s.muted}>
            {data.approved} approved and visible · {data.hidden} hidden · {data.unapproved} visible without approval
            <br />Checked {berlinTime(data.checkedAt)} Berlin
          </p>
          {data.batches > 1 && (
            <div className={s.row}>
              <button type="button" className={s.btn} disabled={data.batch === 1} onClick={() => check(data.batch - 1)}>
                Previous
              </button>
              Group {data.batch} of {data.batches}
              <button type="button" className={s.btn} disabled={data.batch === data.batches} onClick={() => check(data.batch + 1)}>
                Next
              </button>
            </div>
          )}
          {data.approved > 0 && (
            <p className={s.muted}>
              Compare assignments with the {language(locale)} keyword field. Review missing phrases before submitting.
              Apple determines future search eligibility.
            </p>
          )}
          {pageTerms(data.pages, locale, keywords).map(({ name, assigned, missing }, index) => (
            <div key={index} className={missing?.length ? s.alert : s.note} style={{ overflowWrap: "anywhere" }}>
              <strong dir="auto">{name}</strong>
              {assigned === null ? (
                <p>No page localization for {locale}.</p>
              ) : assigned.length === 0 ? (
                <p>No search keywords assigned for {locale}.</p>
              ) : (
                <>
                  <p>Assigned · <bdi>{assigned.join(" · ")}</bdi></p>
                  <p>{missing?.length ? <>Missing from draft · <bdi>{missing.join(" · ")}</bdi></> : "All assigned terms are in the draft."}</p>
                </>
              )}
            </div>
          ))}
        </>
      )}
    </section>
  );
}
