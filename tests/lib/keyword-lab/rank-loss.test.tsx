// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import Rankings from "@/app/keyword-lab/Rankings";
import * as common from "@/app/keyword-lab/common";
import type { Workspace } from "@/lib/keyword-lab/contract";

vi.mock("@/app/keyword-lab/lab.module.css", () => ({ default: {} }));

const prior = { country: "US", day: "2026-01-03", rank: 33 };
const absent = { country: "US", day: "2026-01-06", rank: null };

function show(history: Workspace["history"], samples: Workspace["samples"] = []) {
  const data: Workspace = {
    id: "42",
    name: "Workshop",
    external: false,
    metadataError: false,
    history,
    samples,
    versions: [],
    watches: [],
    reviews: [],
    releases: [],
    drafts: [],
    seeds: [],
  };
  render(
    <Rankings
      data={data}
      country="US"
      platform="IOS"
      listings={[]}
      compare
      busy={false}
      setCompare={vi.fn()}
      selectApp={vi.fn()}
      run={vi.fn()}
      toggleWatch={vi.fn()}
    />,
  );
  return within(screen.getByRole("table", { name: "Keyword rankings" }));
}

test("a sample exit requires results reaching the prior position on the last observed day", () => {
  const table = show([
    ...["equal", "deeper", "shallow", "empty", "unknown", "lower", "higher"].map((term) => ({ ...prior, term })),
    { ...absent, term: "equal", returned: 33 },
    { ...absent, term: "deeper", returned: 80 },
    { ...absent, term: "shallow", returned: 32 },
    { ...absent, term: "empty", returned: 0 },
    { ...absent, term: "unknown" },
    { ...absent, term: "lower", rank: 36 },
    { ...absent, term: "higher", rank: 2 },
    { ...absent, term: "new", returned: 80 },
    { ...prior, term: "unranked", rank: null, returned: 55 },
    { ...absent, term: "unranked", returned: 80 },
    { ...prior, term: "different store", country: "FR" },
    { ...absent, term: "different store", returned: 80 },
  ]);
  expect(table.getByText("No results")).toBeTruthy();
  expect(table.getAllByText("Left sample")).toHaveLength(2);
  const filter = screen.getByRole("combobox", { name: "Filter by opportunity" });
  fireEvent.change(filter, { target: { value: "declining" } });
  expect(table.getAllByRole("row")).toHaveLength(4);
  expect(table.getByText("-3")).toBeTruthy();
  fireEvent.change(filter, { target: { value: "exits" } });
  expect(table.getAllByRole("row")).toHaveLength(3);
  expect(table.getByText("equal")).toBeTruthy();
  expect(table.getByText("deeper")).toBeTruthy();
});

test("export uses the latest same-day sample and never assigns a numeric change to an exit", () => {
  const output = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  onTestFinished(() => output.mockRestore());
  const latest = { ...absent, term: "saw", returned: 50, top: [], checkedAt: "2026-01-06T16:00:00Z" };
  show(
    [
      { ...prior, term: "Saw" },
      { ...absent, term: "saw", rank: 28 },
      { ...prior, term: "drill" },
      { ...absent, term: "drill", returned: 50 },
      { ...absent, term: "drill", day: "2026-01-04", returned: 50 },
    ],
    [latest, { ...latest, rank: 15, checkedAt: "2026-01-06T08:00:00Z" }],
  );
  fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
  const [headers, ...rows] = output.mock.calls[0][1];
  const field = (term: string, name: string) => rows.find((row) => row[headers.indexOf("Keyword")] === term)?.[headers.indexOf(name)];
  expect(field("saw", "Position")).toBe("Outside sample");
  expect(field("saw", "Change")).toBeNull();
  expect(field("saw", "Sample exit from position")).toBe(33);
  expect(field("drill", "Sample exit from position")).toBeNull();
});
