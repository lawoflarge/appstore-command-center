import { beforeEach, expect, test, vi } from "vitest";
import { run } from "@/lib/keyword-lab/service";
import { configPath, runStatusPath } from "@/lib/store/paths";
import { lookup, metadata } from "@/lib/keyword-lab/apple";

const db = vi.hoisted(() => ({ readJson: vi.fn(), writeJson: vi.fn() }));
vi.mock("@/lib/store/store", () => ({ ghBackendFromEnv: () => ({}), makeStore: () => db }));
vi.mock("@/lib/keyword-lab/apple", () => ({
  metadata: vi.fn(async () => []),
  lookup: vi.fn(async () => ({ name: "Public", version: { id: "v1" } })),
}));

beforeEach(() => {
  vi.clearAllMocks();
  const files = new Map<string, unknown>([
    [configPath(), { apps: { "41": { archived: true }, "42": { hidden: true } } }],
    [runStatusPath(), { activeAppIds: ["41", "42", "43"] }],
  ]);
  db.readJson.mockImplementation((path: string, fallback: unknown) => files.get(path) ?? fallback);
});

test.each(["41", "42", "44"])("a visible entry stops before any lookup if %s became unavailable", async (appId) => {
  await expect(run("workspace", { appId, country: "US", scope: "visible" })).rejects.toThrow("App unavailable");
  expect(lookup).not.toHaveBeenCalled();
  expect(metadata).not.toHaveBeenCalled();
  expect(db.writeJson).not.toHaveBeenCalled();
});

test("explicit portfolio selection of a hidden app stays private even if it is later archived", async () => {
  await expect(run("workspace", { appId: "42", country: "US", scope: "portfolio" }))
    .resolves.toMatchObject({ external: false });
  await expect(run("workspace", { appId: "41", country: "US", scope: "portfolio" }))
    .rejects.toThrow("App unavailable");
  expect(lookup).not.toHaveBeenCalled();
  expect(metadata).toHaveBeenCalledTimes(1);
});

test("visible apps, older clients and public requests keep their expected workspace types", async () => {
  await expect(run("workspace", { appId: "43", country: "US", scope: "visible" }))
    .resolves.toMatchObject({ id: "43", external: false });
  await expect(run("workspace", { appId: "43", country: "US" })).resolves.toMatchObject({ external: false });
  await expect(run("workspace", { appId: "44", country: "US" })).resolves.toMatchObject({ external: true });
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(metadata).toHaveBeenCalledTimes(2);
  expect(db.writeJson).not.toHaveBeenCalled();
});
