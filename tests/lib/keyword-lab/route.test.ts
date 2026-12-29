import { afterEach, expect, test, vi } from "vitest";
import { POST } from "@/app/api/keyword-lab/route";

const { user, run } = vi.hoisted(() => ({ user: vi.fn(), run: vi.fn() }));
vi.mock("@/lib/auth/config", () => ({ auth: user }));
vi.mock("@/lib/keyword-lab/service", () => ({ run }));

const origin = "https://example.test";
const request = (body: unknown, source = origin) =>
  new Request(origin + "/api/keyword-lab", {
    method: "POST",
    headers: { origin: source, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
afterEach(() => vi.resetAllMocks());

test("authentication, origin, action and app ID validation precede private access", async () => {
  const body = { action: "workspace", input: { appId: "42", country: "US" } };
  expect((await POST(request(body))).status).toBe(401);
  user.mockResolvedValue({ user: {} });
  expect((await POST(request(body, "https://other.example"))).status).toBe(403);
  expect((await POST(request({ ...body, action: "constructor" }))).status).toBe(400);
  expect((await POST(request({ ...body, input: { appId: "../../x", country: "US" } }))).status).toBe(400);
  expect(run).not.toHaveBeenCalled();
  run.mockResolvedValue({ id: "42" });
  const ok = await POST(request(body));
  expect(ok.headers.get("cache-control")).toContain("no-store");
  expect(await ok.json()).toEqual({ data: { id: "42" } });
  expect(run).toHaveBeenCalledWith("workspace", body.input, true);
});

test("private proposal reads reject writes and require an authenticated same-origin request", async () => {
  const body = { action: "proposals", input: { appId: "42" } };
  expect((await POST(request(body))).status).toBe(401);
  user.mockResolvedValue({ user: {} });
  expect((await POST(request(body, "https://other.example"))).status).toBe(403);
  expect((await POST(request({ ...body, action: "recordProposal" }))).status).toBe(400);
  expect((await POST(request({ ...body, input: { ...body.input, rows: [] } }))).status).toBe(400);
  expect(run).not.toHaveBeenCalled();
  run.mockResolvedValue({ revisions: [], selected: null });
  const res = await POST(request(body));
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  expect(await res.json()).toEqual({ data: { revisions: [], selected: null } });
});

test("never returns upstream errors or accepts oversized drafts", async () => {
  user.mockResolvedValue({ user: {} });
  run.mockRejectedValue(new Error("private marker"));
  const body = {
    action: "draft",
    input: { appId: "42", locale: "en-US", versionId: "v1", name: "Test", subtitle: "", keywords: "valid" },
  };
  expect((await POST(request({ ...body, input: { ...body.input, keywords: "木".repeat(34) } }))).status).toBe(400);
  const response = await POST(request(body));
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain("private marker");
});
