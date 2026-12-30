import type { Config } from "@/lib/store/paths";

export function applyConfigPatch(cfg: Config, patch: {
  appId: string; hidden?: boolean; archived?: boolean;
  keywords?: { term: string; country: string }[];
}): Config {
  const cur = cfg.apps[patch.appId] ?? { hidden: false, archived: false, keywords: [] };
  return {
    ...cfg,
    apps: {
      ...cfg.apps,
      [patch.appId]: {
        ...cur,
        hidden: patch.hidden ?? cur.hidden,
        archived: patch.archived ?? cur.archived,
        keywords: patch.keywords ?? cur.keywords,
      },
    },
  };
}
