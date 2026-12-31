// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import Rankings from "@/app/keyword-lab/Rankings";
import * as common from "@/app/keyword-lab/common";
import { csv } from "@/lib/keyword-lab/engine";
import type { Workspace } from "@/lib/keyword-lab/contract";

vi.mock("@/app/keyword-lab/lab.module.css", () => ({ default: {} }));

const prior = { country: "US", day: "2026-01-03", rank: 33 };
const absent = { country: "US", day: "2026-01-06", rank: null };

function show(history: Workspace["history"], samples: Workspace["samples"] = [], watches: Workspace["watches"] = []) {
  const data: Workspace = {
    id: "42",
    name: "Workshop",
    external: false,
    metadataError: false,
    history,
    samples,
    versions: [],
    watches,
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

function openTerm(name: string | RegExp) {
  const dialog = HTMLDialogElement.prototype;
  const { showModal, close } = dialog;
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; };
  onTestFinished(() => { Object.assign(dialog, { showModal, close }); });
  fireEvent.click(screen.getByRole("button", { name }));
  return within(screen.getByRole("dialog"));
}

test("daily details distinguish imported observations from watch status and show Berlin daylight time", () => {
  const term = "blade";
  show([
    { ...prior, term, source: "catalog-position", day: "2026-03-29", returned: 82,
      checkedAt: "2026-03-29T01:06:07.000Z" },
    { ...absent, term, day: "2026-03-31", returned: 0 },
  ]);
  const detail = openTerm(term);
  const source = detail.getByText(/Imported position only/, { selector: "p" });
  expect(source.textContent).toMatch(/29 Mar.*03:06.*Berlin/);
  expect(source.textContent).toContain("82 results");
  expect(detail.getByText(/On demand/)).toBeTruthy();
  expect(detail.queryByText(/Top results/)).toBeNull();
  expect(detail.queryByText("Left sample")).toBeNull();
  expect(detail.getByText("No results")).toBeTruthy();
  expect(detail.getByText("—")).toBeTruthy();
});

test("history CSV includes only observed days for the selected pair, with blank unknown values", () => {
  const output = vi.spyOn(common, "exportCSV").mockImplementation(() => {});
  onTestFinished(() => output.mockRestore());
  const term = "=blade";
  const early = { ...prior, term, source: "catalog-position" as const, returned: 43, checkedAt: "2026-01-02T23:15:00Z" };
  const last = { ...absent, term, checkedAt: "2026-01-06T09:00:00Z", returned: 60, top: [] };
  show([
    early,
    { ...absent, term, day: "2026-01-04" },
    { ...early, country: "FR", term: "blade" },
    { ...absent, term, checkedAt: last.checkedAt, returned: 60 },
  ], [last]);
  const detail = openTerm(term);
  expect(detail.getByText(/3 Jan.*00:15.*Berlin/, { selector: "p" })).toBeTruthy();
  fireEvent.click(detail.getByRole("button", { name: "Export history CSV" }));
  expect(output).toHaveBeenCalledTimes(1);
  const [filename, [headers, ...rows]] = output.mock.calls[0];
  expect(filename).toBe("history-42-IOS-US");
  expect(detail.queryByText(/Reopen this app in Keyword Lab/)).toBeNull();
  expect(rows).toHaveLength(3);
  const field = (column: string) => rows.map((row) => row[headers.indexOf(column)]);
  expect(field("Day (Berlin)")).toEqual(["2026-01-06", "2026-01-04", "2026-01-03"]);
  expect(field("Checked at (ISO)")).toEqual([last.checkedAt, null, early.checkedAt]);
  expect(field("Rank")).toEqual([null, null, 33]);
  expect(field("Results")).toEqual([60, null, 43]);
  expect(field("Source")).toEqual(["Catalog sample", "Saved check", "Imported position only"]);
  expect(field("Keyword")).toEqual([term, term, term]);
  expect(csv(rows)).toContain('"\'=blade"');
  expect(field("Store")).toEqual(["US", "US", "US"]);
});

test.each([{ existing: [] }, { existing: [{ ...absent, term: "blade" }] }])(
  "a first full sample shows how to load earlier checks with $existing on file",
  ({ existing }) => {
    const sample = { ...absent, term: "blade", checkedAt: "2026-01-06T09:00:00Z", returned: 60, top: [] };
    show(existing, [sample]);
    expect(openTerm("blade").getByText(/Reopen this app in Keyword Lab/)).toBeTruthy();
  },
);

test("ordinary observations without times keep neutral labels and do not invent import provenance", () => {
  show([{ ...prior, term: "case" }]);
  const detail = openTerm("case");
  expect(detail.queryByText(/Imported position only|Invalid Date|Berlin/)).toBeNull();
  expect(detail.getByText(/1 observed day$/)).toBeTruthy();
});

test("a current watch leaves empty and unranked imported checks distinct", () => {
  const term = "wood";
  const point = { term, country: "US", rank: null, source: "catalog-position" as const };
  show([
    { ...point, day: "2026-01-03", returned: 0 },
    { ...point, day: "2026-01-04", returned: 1, checkedAt: "invalid" },
  ], [{ term, country: "US", day: "2026-01-05", rank: 1, checkedAt: "2026-01-05T05:30:00Z", returned: 1, top: [] }], [
    { term, country: "US" },
  ]);
  const detail = openTerm(/wood/);
  expect(detail.getByText(/Tracking now/)).toBeTruthy();
  expect(detail.getByText(/2 imported checks/)).toBeTruthy();
  expect(detail.getByText("No results")).toBeTruthy();
  expect(detail.getByText("Outside sample")).toBeTruthy();
  expect(detail.getByText("Imported position only · 1 result")).toBeTruthy();
  expect(detail.queryByText(/Invalid Date/)).toBeNull();
});
