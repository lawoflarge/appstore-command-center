import { expect, test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("the local MCP server lists read-only tools, resolves markets and rejects unsafe calls offline", async () => {
  const client = new Client({ name: "test-client", version: "1" });
  // Do not load .env.local. StdioClientTransport forwards only its default safe environment.
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", "scripts/keyword-lab-mcp.ts"],
  });
  const errors: Error[] = [];
  client.onerror = (error) => errors.push(error);
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "audit",
      "compare_release",
      "discover",
      "google_search",
      "markets",
      "optimize",
      "optimize_locales",
      "outcomes",
      "portfolio",
      "proposals",
      "release_positions",
      "search",
      "source_coverage",
      "storefront_context",
      "storefront_windows",
      "traffic",
      "workspace",
    ]);
    expect(tools.every((t) => t.annotations?.readOnlyHint && !t.annotations.destructiveHint)).toBe(true);
    expect(tools.find((t) => t.name === "traffic")?.description).toMatch(/discoverySource.*downloadSource.*seven/i);
    expect(tools.find((t) => t.name === "traffic")?.description).toMatch(/listDownloads.*productDownloads.*otherDownloads/);
    const result = await client.callTool({ name: "markets", arguments: { country: "de", locale: "de-DE" } });
    expect(result.structuredContent).toMatchObject({ markets: [{ code: "DE", territory: "DEU" }] });
    const invalid = await client.callTool({ name: "markets", arguments: { country: "ZZ" } });
    expect(invalid.isError).toBe(true);
    expect(tools.find(t => t.name === "google_search")?.description).toMatch(/Search Console.*subset/i);
    for (const args of [{appId: "1", write: true}, {appId: "1", path: "/en/apps/test"}, {appId: "../other"}]) {
      const bad = await client.callTool({ name: "google_search", arguments: args });
      expect(bad.isError).toBe(true);
    }
    const positions = { appId: "123", version: "1.0", days: 7 };
    expect(tools.find((t) => t.name === "release_positions")?.inputSchema.properties).toMatchObject({
      term: { type: "string" }, exact: { type: "boolean", default: false }, betweenReleases: { type: "boolean" },
      includeRecentSearch: { type: "boolean" },
    });
    const empty = await client.callTool({ name: "release_positions", arguments: { ...positions, exact: true } });
    expect(empty.isError).toBe(true);
    expect(JSON.stringify(empty.content)).toContain("term");
    for (const extra of [{ includeRecentSearch: "false" }, { betweenReleases: "false" }, { days: 0 }, { country: "ZZ" }, { limit: 201 }, { release: "2026-03-01" }, { version: "../data" }]) {
      const bad = await client.callTool({ name: "release_positions", arguments: { ...positions, ...extra } });
      expect(bad.isError).toBe(true);
    }
    expect(tools.find(t => t.name === "compare_release")?.inputSchema.properties).toHaveProperty("comparison");
    const unrecognized = await client.callTool({ name: "compare_release", arguments: { appId: "42", comparison: "draft" } });
    expect(unrecognized.isError).toBe(true);
    const noEdits = await client.callTool({ name: "compare_release", arguments: { appId: "42", draft: true } });
    expect(noEdits.isError).toBe(true);
    const invalidId = await client.callTool({ name: "traffic", arguments: { appId: "../other" } });
    expect(invalidId.isError).toBe(true);
    const sf = tools.find(t => t.name === "storefront_context");
    expect(sf?.description).toContain("withoutLargest");
    for (const bad of [{ showHidden: true }, { metric: "sales" }, { country: "nonmarket" }, { offset: -1 }]) {
      const result = await client.callTool({ name: "storefront_context", arguments: bad });
      expect(result.isError).toBe(true);
    }
    for (const bad of [{ showHidden: true }, { country: "nonmarket" }, { through: "2026-02-29" }]) {
      const result = await client.callTool({ name: "storefront_windows",
        arguments: { appId: "42", country: "ES", through: "2026-01-01", ...bad } });
      expect(result.isError).toBe(true);
    }
    const privateFilter = await client.callTool({ name: "source_coverage", arguments: { showHidden: true } });
    expect(privateFilter.isError).toBe(true);
    const excess = await client.callTool({ name: "portfolio", arguments: { write: true } });
    expect(excess.isError).toBe(true);
    for (const args of [{ appId: "42", revision: "../draft" }, { appId: "42", write: true }, { appId: "42", locale: "zz" }]) {
      const bad = await client.callTool({ name: "proposals", arguments: args });
      expect(bad.isError).toBe(true);
    }
    const invalidSeeds = await client.callTool({
      name: "optimize",
      arguments: { appId: "123", country: "US", locale: "en-US", seeds: Array(6).fill({ term: "sample" }) },
    });
    expect(invalidSeeds.isError).toBe(true);
    expect(JSON.stringify(invalidSeeds.content)).toContain("seeds");
    const copy = { locale: "es-MX", term: "cortes", name: "Sawgrid", subtitle: "Tableros", keywords: "madera" };
    const duplicate = await client.callTool({
      name: "optimize_locales",
      arguments: { appId: "123", proposals: [copy, copy] },
    });
    expect(duplicate.isError).toBe(true);
    expect(JSON.stringify(duplicate.content)).toContain("Duplicate locale");
    for (const alternatives of [[" CORTES "], ["panel", "Panel"], ["a", "b", "c", "d", "e"]]) {
      const badQueries = await client.callTool({
        name: "optimize_locales",
        arguments: { appId: "123", proposals: [{ ...copy, alternatives }] },
      });
      expect(badQueries.isError).toBe(true);
      expect(JSON.stringify(badQueries.content)).toContain(alternatives.length > 4 ? "alternatives" : "Duplicate query");
    }
    const offline = await client.callTool({ name: "portfolio", arguments: {} });
    expect(offline.isError).toBe(true);
    expect(JSON.stringify(offline.content)).not.toMatch(/ASC_|GITHUB_|AUTH_SECRET/);
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
}, 15000);
