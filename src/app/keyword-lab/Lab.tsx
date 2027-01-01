"use client";
import { useState, useEffect, useRef, useMemo } from "react";
import { country as shopCountry } from "@/lib/keyword-lab/contract";
import type { App, Workspace, TrafficRow } from "@/lib/keyword-lab/contract";
import { blank, fold, split, languages, markets, plan, latest, key, type Sample, type Copy } from "@/lib/keyword-lab/engine";
import { language, market, MarketOptions, Modal, message, num, request, type Platform } from "./common";
import Rankings from "./Rankings";
import ReleaseCheck from "./ReleaseCheck";
import Outcomes from "./Outcomes";
import GoogleSearch from "./GoogleSearch";
import { Ideas, Editor, Competitors, Research } from "./Research";
import { RankingDates, type RankingContext } from "./RankingDates";
import { marketPeriod, rankingPeriod, type MarketPeriod, type RankingPeriod } from "@/lib/keyword-lab/market-period";
import { Markets, Portfolio } from "./Overview";
import s from "./lab.module.css";

const sections = ["Rankings", "Ideas", "Competition", "Optimize", "Outcomes", "Google & AI", "Markets", "Portfolio"] as const;
type Tab = (typeof sections)[number];

type LabProps = { apps: App[]; requested?: string; view?: string; storefront?: string; period?: MarketPeriod; ranking?: RankingContext };

// A generic rankings link can compare storefronts. An explicit US link cannot
// share its navigation key or its permission to discard a draft.
function entryKey(id?: string, view?: string, country = "", period?: MarketPeriod, ranking?: RankingPeriod) {
  const tab = view === "markets" || view === "google" || view === "outcomes" ? view : "rankings";
  const context = tab === "markets" && period ? `${period.through}/${period.metric}/`
    : tab === "rankings" && country && ranking ? `${ranking.through}/${ranking.metric}/${ranking.dates.join(",")}/` : "";
  return id ? `${id}/${country}/${context}${tab}` : "";
}

function choice(app?: App, publicId = "") {
  return { id: app?.id ?? publicId, scope: app ? (app.hidden ? "portfolio" : "visible") : undefined } as const;
}

export default function Lab({ apps, requested, view, storefront, period, ranking }: LabProps) {
  const visible = apps.filter((a) => !a.hidden).sort((a, b) => b.tracked - a.tracked || a.name.localeCompare(b.name));
  const linked = visible.find((a) => a.id === requested);
  const preferred = linked ?? visible[0];
  const initialCountry = linked && storefront ? storefront : "US";
  const target = linked && view === "markets" ? period : undefined;
  const entry = entryKey(linked?.id, view, storefront, target, ranking?.period);
  const [opened, setOpened] = useState({ key: entry, target });
  const [selection, setSelection] = useState(choice(preferred));
  // Only an explicit public selection may open a workspace outside the portfolio.
  const removed = selection.scope && !apps.some((a) =>
    a.id === selection.id && (selection.scope === "portfolio" || !a.hidden));
  const id = removed ? preferred?.id ?? "" : selection.id;
  const [country, setCountry] = useState(initialCountry);
  const [platform, setPlatform] = useState<Platform>("IOS");
  const [discover, setDiscover] = useState(apps.length === 0);
  const [revision, reload] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loaded, setData] = useState<Workspace>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [unsaved, setUnsaved] = useState<Copy | false>(false);
  const [recovery, setRecovery] = useState<Copy>();
  const dirty = Boolean(unsaved || recovery);
  const [discard, setDiscard] = useState<{ entry: string; draft: Copy }>();
  const accepted = discard && discard.draft === unsaved && discard.entry === entry;
  const external = !apps.some((a) => a.id === id);
  const scope = selection.scope ?? (external ? undefined : "visible");
  const data = loaded?.id === id && (!external || loaded.external) ? loaded : undefined;
  // A changed query can reuse this component. Keep unsaved drafts across refreshes.
  if (removed || (entry !== opened.key && (!dirty || accepted) && !busy)) {
    setDiscard(undefined);
    setOpened({ key: entry, target });
    setCountry(initialCountry);
    setSelection(choice(preferred));
    if (removed && unsaved) setRecovery(unsaved);
    setUnsaved(false);
    setBusy(false);
    setLoading(false);
    setError("");
  }
  const externalStore = external ? country : "US";
  const confirmExit = () => !dirty || window.confirm("Discard your unsaved metadata edits?");
  const change = (fn: () => void) => {
    if (!busy && confirmExit()) {
      setUnsaved(false);
      fn();
    }
  };
  useEffect(() => {
    if (!id || recovery) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setData(undefined);
    request("workspace", { appId: id, country: externalStore, platform, scope }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id, platform, revision, externalStore, scope, recovery]);
  useEffect(() => {
    if (!dirty) return;
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    const linkGuard = (e: MouseEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      const a = e.target instanceof Element ? e.target.closest("a") : null;
      if (
        !a ||
        a.target === "_blank" ||
        a.hasAttribute("download") ||
        a.origin !== location.origin ||
        (a.pathname === location.pathname && a.search === location.search)
      )
        return;
      if (!window.confirm("Discard your unsaved metadata edits?")) {
        e.preventDefault();
        e.stopPropagation();
        setDiscard(undefined);
      } else if (a.pathname === location.pathname && unsaved) {
        // Next may keep this component mounted. Discard only the exact copy
        // that was confirmed, when the router renders the corresponding entry.
        const params = new URLSearchParams(a.search);
        const ids = params.getAll("appId"), views = params.getAll("view");
        const match = ids.length === 1 && apps.some(app => app.id === ids[0] && !app.hidden);
        const countries = params.getAll("country");
        const selected = countries.length === 1 ? shopCountry.safeParse(countries[0]).data : undefined;
        const dates = params.getAll("through"), metrics = params.getAll("metric");
        const period = dates.length === 1 && metrics.length <= 1 ? marketPeriod(dates[0], metrics[0]) : undefined;
        const days = params.getAll("dates");
        const ranking = views.length === 1 && dates.length === 1 && metrics.length === 1 && days.length <= 1
          ? rankingPeriod(views[0], dates[0], metrics[0], days[0]) : undefined;
        setDiscard({
          entry: entryKey(match ? ids[0] : undefined, views.length === 1 ? views[0] : undefined, selected, period, ranking),
          draft: unsaved,
        });
      }
    };
    document.addEventListener("click", linkGuard, true);
    window.addEventListener("beforeunload", guard);
    return () => {
      document.removeEventListener("click", linkGuard, true);
      window.removeEventListener("beforeunload", guard);
    };
  }, [dirty, unsaved, apps]);
  if (recovery) return (
    <div className={s.stack}>
      <h1>Copy your unsaved edits</h1>
      <p>This app left the portfolio. Copy the text below before closing this tab.</p>
      <textarea readOnly aria-label="Unsaved listing" rows={6} dir="auto"
        value={[recovery.name, recovery.subtitle, recovery.keywords].join("\n")} />
      <button className={s.btn} onClick={() => setRecovery(undefined)}>Discard edits</button>
    </div>
  );
  function selectApp(value: string, store = country) {
    if (value !== id)
      change(() => {
        setData(undefined);
        setSelection(choice(apps.find((a) => a.id === value), value));
        setCountry(store);
      });
    setDiscover(false);
  }
  return (
    <div className={s.stack}>
      <div className={s.spread}>
        <div>
          <h1>Keyword Lab</h1>
          <p className={s.muted}>
            {apps.length} apps · {markets.length} storefronts · {Object.keys(languages).length} metadata languages
          </p>
        </div>
        <button className={s.btn} disabled={busy} onClick={() => setDiscover(true)}>
          Find a public app
        </button>
      </div>
      <div className={s.row}>
        <label className="flex-1" style={{ minWidth: "min(210px, 100%)" }}>
          App
          <select value={id} disabled={busy} onChange={(e) => selectApp(e.target.value)}>
            {external && <option value={id}>{data?.name || id || "Select an app"}</option>}
            {apps.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.hidden ? " · Hidden" : ""}
              </option>
            ))}
          </select>
        </label>
        <label>
          Platform
          <select
            value={platform}
            disabled={busy}
            onChange={(e) =>
              change(() => {
                setData(undefined);
                setPlatform(e.target.value as Platform);
              })
            }
          >
            <option value="IOS">iOS</option>
            <option value="MAC_OS">Mac</option>
          </select>
        </label>
        <label className="grow" style={{ flexBasis: 210 }}>
          Storefront
          <select
            disabled={busy}
            value={country}
            onChange={(e) =>
              change(() => {
                if (external) setData(undefined);
                setCountry(e.target.value);
              })
            }
          >
            <MarketOptions />
          </select>
        </label>
      </div>
      {loading && (
        <div className="glass p-5" role="status">
          Loading listings and rank history…
        </div>
      )}
      {error && (
        <div role="alert" className={s.alert}>
          {error}{" "}
          <button className={s.link} onClick={() => reload((v) => v + 1)}>
            Try again
          </button>
        </div>
      )}
      {discover && (
        <FindApp country={country} platform={platform} close={() => setDiscover(false)} select={selectApp} />
      )}
      {data && (
        <Workbench
          key={id + platform}
          initial={data}
          entry={opened.key}
          period={opened.target}
          ranking={entry === opened.key ? ranking : undefined}
          apps={apps}
          country={country}
          platform={platform}
          selectApp={selectApp}
          changeCountry={(code) =>
            change(() => {
              if (external) setData(undefined);
              setCountry(code);
            })
          }
          busy={busy}
          setBusy={setBusy}
          mark={setUnsaved}
          confirmExit={confirmExit}
        />
      )}
    </div>
  );
}

function FindApp({
  country,
  platform,
  select,
  close,
}: {
  country: string;
  platform: Platform;
  select: (id: string) => void;
  close: () => void;
}) {
  const [q, setQ] = useState("");
  const [result, setResult] = useState<Sample>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  return (
    <Modal title={"Find an app in " + market(country).name} close={close}>
      <form
        className={s.row}
        onSubmit={async (e) => {
          e.preventDefault();
          if (loading || !q.trim()) return;
          if (/^[1-9]\d{0,11}$/.test(q.trim())) {
            select(q.trim());
            return;
          }
          setLoading(true);
          setError("");
          setResult(undefined);
          try {
            setResult(await request("discover", { term: q.trim(), country, platform }));
          } catch (e) {
            setError(message(e));
          } finally {
            setLoading(false);
          }
        }}
      >
        <input
          className="flex-1"
          disabled={loading}
          autoFocus
          aria-label="App name or numeric Apple ID"
          maxLength={80}
          value={q}
          placeholder="Name or Apple ID"
          onChange={(e) => setQ(e.target.value)}
        />
        <button className={s.primary} disabled={loading || !q.trim()}>
          {loading ? "Searching…" : "Search"}
        </button>
      </form>
      <p className={s.muted}>
        Public listings use Apple’s catalog. Only your portfolio has private keywords and analytics.
      </p>
      {error && (
        <p role="alert" className={s.alert}>
          {error}
        </p>
      )}
      {result &&
        (result.top.length === 0 ? (
          <p>No matches in this storefront.</p>
        ) : (
          <ol>
            {result.top.map((app, i) => (
              <li className={s.spread} key={app.id}>
                <button className={s.link} onClick={() => select(app.id)}>
                  {i + 1}. {app.name}
                </button>
                <small>
                  {app.genre} · {num(app.ratings)} ratings
                </small>
              </li>
            ))}
          </ol>
        ))}
    </Modal>
  );
}

type WorkProps = {
  initial: Workspace;
  entry: string;
  period?: MarketPeriod;
  ranking?: RankingContext;
  apps: App[];
  country: string;
  platform: Platform;
  selectApp: (id: string, store?: string) => void;
  changeCountry: (country: string) => void;
  busy: boolean;
  setBusy: (value: boolean) => void;
  mark: (draft: Copy | false) => void;
  confirmExit: () => boolean;
};

function defaultComparison(data: Workspace, country: string) {
  return !data.samples.some((r) => r.country === country) &&
    (data.history.length > 0 || data.samples.length > 0 || data.watches.length > 0 || data.seeds.length > 0);
}

function Workbench({
  initial,
  entry,
  period,
  ranking,
  apps,
  country,
  platform,
  selectApp,
  changeCountry,
  busy,
  setBusy,
  mark,
  confirmExit,
}: WorkProps) {
  const [data, setData] = useState(initial);
  const [versionId, setVersion] = useState("");
  const [selection, setSelection] = useState({ country: "", locale: "" });
  const canViewGoogle = !data.external && apps.some(app => app.id === data.id && !app.hidden);
  const canViewOutcomes = platform === "IOS" && !data.external && apps.some((app) => app.id === data.id);
  const linked = !initial.external && entry.startsWith(`${initial.id}/`);
  let entryTab: Tab = "Rankings";
  if (linked && entry.endsWith("/markets")) entryTab = "Markets";
  if (linked && entry.endsWith("/google") && canViewGoogle) entryTab = "Google & AI";
  if (linked && entry.endsWith("/outcomes") && canViewOutcomes) entryTab = "Outcomes";
  const [edits, setEdits] = useState<{ target: string; copy: Copy }>();
  const [lastEntry, setLastEntry] = useState(entry);
  const [tab, setTab] = useState<Tab>(entryTab);
  const tabs = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = tabs.current;
    const active = nav?.querySelector("button[aria-current]");
    if (!nav || !active) return;
    // Scroll only the tab strip. A deep link should leave the page header in place.
    const reveal = () => {
      const strip = nav.getBoundingClientRect();
      const button = active.getBoundingClientRect();
      if (button.left < strip.left) nav.scrollLeft += button.left - strip.left;
      else if (button.right > strip.right) nav.scrollLeft += button.right - strip.right;
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [tab]);
  const explicitCountry = linked && entry.startsWith(`${initial.id}/${country}/`) && entryTab !== "Markets";
  const [compare, setCompare] = useState(() => !explicitCountry && defaultComparison(initial, country));
  // Keep the latest drafts, watches and samples when only the URL tab changes.
  if (entry !== lastEntry) {
    setLastEntry(entry);
    setEdits(undefined);
    setTab(entryTab);
    if (explicitCountry) setCompare(false);
    // Returning from Markets without a country preserves a manual comparison.
    else if (entryTab === "Rankings" && lastEntry.endsWith("/rankings")) setCompare(defaultComparison(data, country));
  }
  const [traffic, setTraffic] = useState<TrafficRow[]>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [terms, setTerms] = useState("");
  const [running, setRunning] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
    };
  }, []);
  useEffect(() => {
    setEdits(undefined);
    setError("");
    setTerms("");
    setStatus("");
  }, [country]);
  const store = market(country);
  const versions = data.versions.filter((v) => v.platform === platform);
  const version =
    versions.find((v) => v.id === versionId) ?? versions.find((v) => v.state === "READY_FOR_SALE") ?? versions[0];
  const listings = version?.listings ?? [];
  const locale =
    selection.country === country
      ? selection.locale
      : (store.locales.find((l) => listings.some((item) => item.locale === l)) ?? store.locales[0]);
  const listing = listings.find((l) => l.locale === locale);
  const saved = data.drafts.find((d) => d.locale === locale && d.versionId === version?.id);
  const target = [version?.id, locale, country].join("/");
  const baseline = saved ?? listing ?? blank;
  const draft: Copy =
    edits?.target === target
      ? edits.copy
      : { name: baseline.name, subtitle: baseline.subtitle, keywords: baseline.keywords };
  function edit(copy: Copy) {
    setEdits({ target, copy });
    const changed = copy.name !== baseline.name || copy.subtitle !== baseline.subtitle || copy.keywords !== baseline.keywords;
    mark(changed ? copy : false);
  }
  function switchScope(fn: () => void) {
    if (confirmExit()) {
      setEdits(undefined);
      mark(false);
      fn();
    }
  }
  const samples = useMemo(() => latest(data.samples.filter((r) => r.country === country)), [data.samples, country]);
  const seeds = useMemo(() => data.seeds.filter((r) => r.country === country), [data.seeds, country]);
  const reviews = useMemo(
    () => data.reviews.filter((r) => r.territory === store.territory || r.territory === country).map((r) => r.text),
    [data.reviews, store.territory, country],
  );
  const research = useMemo(
    () => plan(listing ?? { ...blank, locale, description: "" }, seeds, samples, reviews),
    [listing, locale, seeds, samples, reviews],
  );
  const queued = (items: string[]) => {
    setTerms(items.join(", "));
    setTab("Rankings");
  };
  async function run(queries: { country: string; term: string }[]) {
    if (busy || !queries.length) return;
    const control = new AbortController();
    controller.current = control;
    setRunning(true);
    setBusy(true);
    setError("");
    if (queries.some((q) => q.country !== country)) setCompare(true);
    let done = 0;
    try {
      for (const q of queries) {
        if (control.signal.aborted) break;
        setStatus(`Checking ${q.term} · ${q.country} · ${done + 1} of ${queries.length}`);
        const start = Date.now();
        const sample = await request(
          "search",
          { term: q.term, country: q.country, appId: data.id, platform },
          control.signal,
        );
        if (control.signal.aborted) break;
        setData((prev) => ({ ...prev, samples: [...prev.samples, sample] }));
        done++;
        if (done < queries.length)
          await new Promise((resolve) => setTimeout(resolve, Math.max(0, 3400 + start - Date.now())));
      }
    } catch (e) {
      if (!control.signal.aborted) setError(queries[done].term + " · " + queries[done].country + " — " + message(e));
    } finally {
      setStatus(`${done} of ${queries.length} checks complete${control.signal.aborted ? " · Stopped" : ""}`);
      if (mounted.current) setBusy(false);
      setRunning(false);
    }
  }
  async function update(job: () => Promise<void>, done: string) {
    if (busy) return;
    setBusy(true);
    setStatus("");
    setError("");
    try {
      await job();
      setStatus(done);
    } catch (e) {
      setError(message(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  function toggleWatch(row: { term: string; country: string }) {
    const enabled = !data.watches.some((w) => key(w) === key(row));
    void update(
      async () => {
        const watches = await request("watch", { appId: data.id, term: row.term, country: row.country, enabled });
        setData((prev) => ({ ...prev, watches }));
      },
      enabled ? "Added to ASO tracking." : "Removed from ASO tracking.",
    );
  }
  return (
    <>
      <div className={s.row}>
        <label className="flex-1" style={{ minWidth: "min(205px, 100%)" }}>
          Version
          <select
            disabled={busy || !version}
            value={version?.id ?? ""}
            onChange={(e) => switchScope(() => setVersion(e.target.value))}
          >
            {!version && <option value="">Unavailable</option>}
            {versions.map((v) => (
              <option value={v.id} key={v.id}>
                {v.version} · {v.state.replaceAll("_", " ").toLowerCase()}
              </option>
            ))}
          </select>
        </label>
        <label className="flex-1" style={{ minWidth: "min(205px, 100%)" }}>
          Metadata language
          <select
            disabled={busy}
            value={locale}
            onChange={(e) => switchScope(() => setSelection({ country, locale: e.target.value }))}
          >
            {[...store.locales, ...Object.keys(languages).filter((l) => !store.locales.includes(l))].map((l) => (
              <option value={l} key={l}>
                {language(l)}
                {listings.some((r) => r.locale === l) ? "" : data.external || !version ? " · Unknown" : " · Missing"}
                {store.locales.includes(l) ? " · Local" : ""}
              </option>
            ))}
          </select>
        </label>
        <div className="self-end">
          <button className={s.btn} onClick={() => setTab("Optimize")}>
            Edit draft
          </button>
        </div>
      </div>
      {data.external && (
        <p className={s.note}>
          Public copy · Language assumed from this storefront. Private keywords are unavailable. Keep your exports
          before leaving this app.
        </p>
      )}
      {data.metadataError || !version ? (
        <p className={s.alert}>Metadata unavailable. You can still compare storefront positions and competition.</p>
      ) : !listing && data.external ? (
        <p className={s.note}>Public metadata for this language is unknown.</p>
      ) : !listing ? (
        <p className={s.note}>
          No {language(locale)} listing for this version. Choose another language or start a draft.
        </p>
      ) : !store.locales.includes(locale) ? (
        <p className={s.note}>
          Comparing a language outside the default and additional languages Apple lists for {store.name}.
        </p>
      ) : null}
      <ReleaseCheck data={data} platform={platform} />
      <nav ref={tabs} className={s.tabs} aria-label="Keyword Lab sections">
        {sections
          .filter((t) => t !== "Outcomes" || canViewOutcomes)
          .filter((t) => t !== "Google & AI" || canViewGoogle)
          .filter((t) => !(t === "Markets" && data.external))
          .map((t) => (
            <button key={t} aria-current={tab === t ? "page" : undefined} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
      </nav>
      {error && (
        <p role="alert" className={s.alert}>
          {error}
        </p>
      )}
      {(status || running) && (
        <div className={s.spread}>
          <span role="status" className={s.muted}>
            {status}
          </span>
          {running && (
            <button className={s.btn} onClick={() => controller.current?.abort()}>
              Stop checks
            </button>
          )}
        </div>
      )}
      {tab === "Rankings" && (
        <>
          {ranking && !data.external && explicitCountry && !compare && platform === "IOS" && (
            <RankingDates {...ranking} country={country} />
          )}
          <Research
            key={country}
            {...{ country, terms, setTerms, busy, run, seeds }}
            external={data.external}
            listing={listing}
            saveSeeds={(values) =>
              update(async () => {
                const saved = await request("seeds", { appId: data.id, country, seeds: values });
                setData((prev) => ({
                  ...prev,
                  seeds: [
                    ...prev.seeds.filter((seed) => seed.country !== country),
                    ...saved.filter((seed) => seed.country === country),
                  ],
                }));
              }, "Keyword list saved.")
            }
          />
          <Rankings
            key={`${target}:${entry}`}
            {...{ data, country, platform, listing, listings, busy, run, compare, setCompare, toggleWatch, selectApp }}
          />
        </>
      )}
      {tab === "Ideas" && <Ideas key={target} {...{ research, queued, listing }} />}
      {tab === "Competition" && <Competitors {...{ samples, country, selectApp, busy }} appId={data.id} />}
      {tab === "Optimize" && (
        <Editor
          {...{ draft, edit, listing, locale, research, busy, saved }}
          samples={data.external ? [] : data.samples}
          canSave={Boolean(version && !data.external)}
          save={() =>
            update(async () => {
              const result = await request("draft", { appId: data.id, versionId: version.id, locale, ...draft });
              setData((prev) => ({
                ...prev,
                drafts: [...prev.drafts.filter((d) => d.versionId !== version.id || d.locale !== locale), result],
              }));
              setEdits(undefined);
              if (mounted.current) mark(false);
            }, "Private draft saved. Your App Store listing is unchanged.")
          }
        />
      )}
      {tab === "Outcomes" && canViewOutcomes && <Outcomes key={data.id} appId={data.id} locale={locale} />}
      {tab === "Google & AI" && canViewGoogle && (
        <GoogleSearch key={data.id} appId={data.id} name={data.name} busy={busy} prepare={phrase => {
          const included = split(terms).some(t => fold(t.split("\t")[0]) === fold(phrase));
          if (!included) setTerms(terms.trim() ? terms + "\n" + phrase : phrase);
          setTab("Rankings");
        }} />
      )}
      {tab === "Markets" && (
        <Markets
          key={entry}
          period={entryTab === "Markets" ? period : undefined}
          {...{ traffic, busy, country, changeCountry }}
          version={data.metadataError ? undefined : version}
          data={data}
          load={() =>
            update(async () => {
              setTraffic(await request("traffic", { appId: data.id }));
            }, "Apple Search reports checked.")
          }
        />
      )}
      {tab === "Portfolio" && <Portfolio {...{ apps, busy, selectApp }} />}
    </>
  );
}
