import { auth } from "@/lib/auth/config";
import { actions, type Action } from "@/lib/keyword-lab/contract";
import { run } from "@/lib/keyword-lab/service";

export const maxDuration = 60;
export async function POST(request: Request) {
  if (!(await auth())?.user) return Response.json({ error: "Sign in again." }, { status: 401 });
  const origin = request.headers.get("origin");
  if (
    !origin ||
    origin !== new URL(request.url).origin ||
    !request.headers.get("content-type")?.startsWith("application/json")
  )
    return Response.json({ error: "Invalid origin or content type." }, { status: 403 });
  const body = await request.text();
  if (body.length > 64000) return Response.json({ error: "Import too large." }, { status: 413 });
  const json = await Promise.resolve()
    .then(() => JSON.parse(body))
    .catch(() => null);
  const action: Action = json?.action;
  if (typeof action !== "string" || !Object.hasOwn(actions, action) || !actions[action].safeParse(json?.input).success)
    return Response.json({ error: "Check the app ID, market, and field limits." }, { status: 400 });
  try {
    const data = await run(action, json.input, true);
    return Response.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return Response.json(
      {
        error:
          action === "workspace"
            ? "App unavailable. Check the ID, platform, and storefront."
            : "Data unavailable or rate limited. Retry in a minute.",
      },
      { status: 502 },
    );
  }
}
