import { gunzipSync } from "node:zlib";
import { signAscToken, type AscKey } from "./jwt";

const BASE = "https://api.appstoreconnect.apple.com";
const MAX_PAGES = 500;

function authHeaders(key: AscKey) {
  return { Authorization: `Bearer ${signAscToken(key)}` };
}

export async function ascGetJson<T = unknown>(key: AscKey, url: string): Promise<T> {
  const res = await fetch(url.startsWith("http") ? url : BASE + url, {
    redirect: "error", // Each page must come from the validated Apple endpoint.
    headers: authHeaders(key),
  });
  if (!res.ok) throw new Error(`ASC ${res.status} ${url}: ${await res.text()}`);
  return (await res.json()) as T;
}

interface AscPage {
  data?: unknown[];
  links?: { next?: string };
  meta?: { paging?: { total?: number } };
}

export async function ascGetAllPages(key: AscKey, url: string, options: { requireTotal?: boolean } = {}): Promise<any[]> {
  let next: string | undefined = url.startsWith("http") ? url : BASE + url;
  const start = new URL(next);
  const visited = new Set([start.href]);
  let total: number | undefined;
  const out: any[] = [];
  let pages = 0;
  while (next) {
    if (++pages > MAX_PAGES) throw new Error(`ascGetAllPages: exceeded ${MAX_PAGES} pages at ${next}`);
    const page: AscPage = await ascGetJson<AscPage>(key, next);
    if (!Array.isArray(page.data)) throw new Error("Missing ASC page data");
    if (options.requireTotal) {
      const count = page.meta?.paging?.total;
      if (count === undefined || !Number.isSafeInteger(count) || count < 0 || (total !== undefined && count !== total)) {
        throw new Error("Missing or inconsistent ASC page total");
      }
      total = count;
    }
    out.push(...page.data);
    next = page.links?.next;
    if (next) {
      const target: URL = new URL(next, start);
      if (target.origin !== start.origin || (options.requireTotal && target.pathname !== start.pathname)) {
        throw new Error("Unexpected ASC pagination target");
      }
      if (options.requireTotal) {
        target.hash = "";
        if (visited.has(target.href) || (total !== undefined && out.length >= total)) {
          throw new Error("Inconsistent ASC pagination");
        }
        visited.add(target.href);
      }
      next = target.href;
    }
  }
  if (total !== undefined && out.length !== total) throw new Error("Incomplete ASC snapshot");
  return out;
}

export async function ascGetGzipTsv(
  key: AscKey, url: string,
): Promise<Record<string, string>[]> {
  const res = await fetch(url.startsWith("http") ? url : BASE + url, {
    headers: { ...authHeaders(key), Accept: "application/a-gzip" },
  });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`ASC ${res.status} ${url}: ${await res.text()}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const text = gunzipSync(buf).toString("utf8");
  return parseTsv(text);
}

export function parseTsv(text: string): Record<string, string>[] {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];
  const header = lines[0].split("\t");
  return lines.slice(1).map((line) => {
    const cells = line.split("\t");
    const row: Record<string, string> = {};
    header.forEach((h, idx) => (row[h] = cells[idx] ?? ""));
    return row;
  });
}
