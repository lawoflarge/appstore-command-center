import { expect, test, vi } from "vitest";
import { addDays, berlinDay } from "@/lib/dates";
import { run } from "@/lib/keyword-lab/service";
import { configPath, keywordsPath, runStatusPath } from "@/lib/store/paths";

const db = vi.hoisted(() => ({ readJson: vi.fn() }));
vi.mock("@/lib/store/store", () => ({ ghBackendFromEnv: () => ({}), makeStore: () => db }));
vi.mock("@/lib/keyword-lab/apple", () => ({ metadata: async () => [] }));

test("reloading a workspace keeps daily result counts and omits old competitor details", async () => {
  const today = berlinDay();
  const query = { country: "US", term: "panel cuts", rank: null };
  const samples = [addDays(today, -1), today].map((day) => ({
    ...query, day, checkedAt: day + "T00:00:00Z", returned: 0, top: [],
  }));
  const legacy = { ...query, day: addDays(today, -2) };
  const files = new Map<string, unknown>([
    [configPath(), { apps: { "42": {} } }],
    [runStatusPath(), { activeAppIds: ["42"] }],
    [keywordsPath("42", legacy.day), [legacy]],
  ]);
  for (const sample of samples) {
    const file = "data/42/keyword-lab/IOS-" + sample.day.slice(0, 7) + ".json";
    files.set(file, [...((files.get(file) as unknown[]) ?? []), sample]);
  }
  db.readJson.mockImplementation((path: string, fallback: unknown) => files.get(path) ?? fallback);
  const workspace = await run("workspace", { appId: "42", country: "US", platform: "IOS" });
  expect(workspace.samples).toEqual([samples[1]]);
  expect(workspace.history).toEqual([legacy, ...samples.map(({ day }) => ({ ...query, day, returned: 0 }))]);
});
