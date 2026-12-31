import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/config";
import { makeStore, ghBackendFromEnv } from "@/lib/store/store";
import { configPath, type Config } from "@/lib/store/paths";
import { applyConfigPatch } from "./logic";
import { z } from "zod";

const watches = z.array(z.strictObject({ term: z.string().trim().min(1), country: z.string().regex(/^[a-z]{2}$/i) }));
const settings = z.strictObject({
  appId: z.string().regex(/^[1-9]\d{0,11}$/),
  hidden: z.boolean().optional(),
  archived: z.boolean().optional(),
  keywords: watches.optional(),
  previousKeywords: watches.optional(),
}).refine((value) => (value.keywords === undefined) === (value.previousKeywords === undefined));

class WatchlistChanged extends Error {}

export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const contentType = req.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (req.headers.get("origin") !== new URL(req.url).origin || contentType !== "application/json")
    return NextResponse.json({ error: "Invalid origin or content type." }, { status: 403 });
  const parsed = settings.safeParse(await req.json().catch(() => null));
  if (!parsed.success || Object.keys(parsed.data).length < 2)
    return NextResponse.json({ error: "Invalid app settings." }, { status: 400 });
  const patch = parsed.data;
  const store = makeStore(ghBackendFromEnv());
  try {
    // Reapply only this row's edits to the exact snapshot used by each write attempt.
    await store.writeJson<Config>(configPath(), { apps: {} }, `chore(config): update ${patch.appId}`,
      (latest) => {
        const before = patch.previousKeywords;
        const current = latest?.apps[patch.appId]?.keywords ?? [];
        if (before && (before.length !== current.length || before.some((k, i) =>
          k.country !== current[i].country || k.term !== current[i].term))) throw new WatchlistChanged();
        return applyConfigPatch(latest ?? { apps: {} }, patch);
      });
    return NextResponse.json({ ok: true });
  } catch (error) {
    const conflict = error instanceof WatchlistChanged || (error instanceof Error && error.message.includes("GH PUT 409"));
    return NextResponse.json({ error: "Could not save app settings." }, { status: conflict ? 409 : 500 });
  }
}
