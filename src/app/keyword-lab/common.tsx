import { useEffect, useRef, useId, type ReactNode } from "react";
import type { Action, Input, Results } from "@/lib/keyword-lab/contract";
import { csv, languages, markets } from "@/lib/keyword-lab/engine";
import s from "./lab.module.css";

export async function request<K extends Action>(action: K, input: Input<K>, signal?: AbortSignal): Promise<Results[K]> {
  const response = await fetch("/api/keyword-lab", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, input }),
    signal,
    cache: "no-store",
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result || result.data === undefined)
    throw Error(result?.error || "Could not load Keyword Lab. Check your connection and sign in again.");
  return result.data;
}

export const message = (err: unknown) => (err instanceof Error ? err.message : "Request failed. Please retry.");
export const num = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("en-US"));
export const language = (locale: string) => languages[locale as keyof typeof languages] ?? locale;
export const market = (code: string) => markets.find((m) => m.code === code.toUpperCase())!;
export type Platform = "IOS" | "MAC_OS";
export function exportCSV(name: string, rows: (string | number | null)[][]) {
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv(rows)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function MarketOptions() {
  return markets.map((m) => (
    <option key={m.code} value={m.code}>
      {m.name} ({m.code})
    </option>
  ));
}

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog ref={dialog} className={s.dialog} aria-labelledby={titleId} onCancel={close}>
      <div className={s.stack}>
        <div className={s.spread}>
          <h2 id={titleId}>{title}</h2>
          <button type="button" className={s.btn} onClick={close}>
            Close
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function Gauge({ value, inverse = false }: { value: number | null; inverse?: boolean }) {
  if (value === null) return <>—</>;
  const good = inverse ? 100 - value : value;
  const color = good >= 65 ? "var(--teal)" : good >= 35 ? "#725ad7" : "#be515e";
  return (
    <span className={s.gauge}>
      <i aria-hidden>
        <b style={{ width: value + "%", backgroundColor: color }} />
      </i>
      {num(value)}
    </span>
  );
}

export function Limit({
  children,
  total,
  shown,
  more,
}: {
  children: ReactNode;
  total: number;
  shown: number;
  more: () => void;
}) {
  return (
    <>
      {children}
      {total > shown && (
        <div>
          <button className={s.btn} onClick={more}>
            Show more ({total - shown} left)
          </button>
        </div>
      )}
    </>
  );
}
