// #269: the theme the Host gives a View (api/mcp-app-theme.ts): the existing colors of main.css as the standard variables of
// MCP Apps, and light / dark as the document shows it.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { McpUiHostContextSchema } from "@modelcontextprotocol/ext-apps/app-bridge";

import { MCP_APP_THEME_COLORS, MCP_APP_THEME_UNMAPPED, mcpAppThemeContext, mcpAppThemeFrom, type McpAppThemeSource } from "../api/mcp-app-theme";

const CSS = readFileSync(join(import.meta.dirname, "..", "assets", "css", "main.css"), "utf8");
const DEFINED = new Map([...CSS.matchAll(/^\s*(--color-cork-[a-z-]+)\s*:\s*([^;]+);/gm)].map((m) => [m[1]!, m[2]!.trim()]));

const source = (over: { attr?: string | null; classes?: string[]; vars?: Record<string, string> } = {}): McpAppThemeSource => ({
  attr: (name) => (name === "data-theme" ? (over.attr ?? null) : null),
  hasClass: (name) => (over.classes ?? []).includes(name),
  cssVar: (name) => (over.vars ?? Object.fromEntries(DEFINED))[name] ?? "",
});

describe("MCP Apps theme: the colors", () => {
  test("every existing color of main.css is either given as one standard key or listed as not sent", () => {
    assert.equal(DEFINED.size, 13);
    const sources = MCP_APP_THEME_COLORS.map(([s]) => s);
    assert.equal(new Set(sources).size, sources.length);
    assert.deepEqual([...sources, ...MCP_APP_THEME_UNMAPPED].sort(), [...DEFINED.keys()].sort());
  });

  test("each color goes to a key of its own, and the SDK accepts every key (a key that is not standard is refused)", () => {
    const keys = MCP_APP_THEME_COLORS.map(([, k]) => k);
    assert.equal(new Set(keys).size, keys.length);
    for (const k of keys) assert.match(k, /^--color-(background|border|text|ring)-/);
    const t = mcpAppThemeFrom(source({ classes: ["dark"] }));
    assert.equal(Object.keys(t.variables).length, MCP_APP_THEME_COLORS.length);
    assert.ok(McpUiHostContextSchema.safeParse(mcpAppThemeContext(t)).success);
    assert.equal(McpUiHostContextSchema.safeParse({ styles: { variables: { "--color-cork-bg": "#000" } } }).success, false);
  });

  test("the values are the ones of main.css, not values of this module", () => {
    const t = mcpAppThemeFrom(source({ classes: ["dark"] }));
    for (const [s, k] of MCP_APP_THEME_COLORS) assert.equal(t.variables[k], DEFINED.get(s), s);
    assert.equal(t.variables["--color-background-primary"], "#020617");
    assert.equal(t.variables["--color-text-primary"], "#f1f5f9");
  });

  test("a color with no value is left out; a value is trimmed", () => {
    const t = mcpAppThemeFrom(source({ vars: { "--color-cork-bg": "  #fff ", "--color-cork-text": "   ", "--color-cork-border": "x".repeat(201) } }));
    assert.deepEqual(t.variables, { "--color-background-primary": "#fff" });
  });
});

describe("MCP Apps theme: light or dark", () => {
  test("data-theme first, then the class of the root element; neither = not said", () => {
    assert.equal(mcpAppThemeFrom(source({ classes: ["dark"] })).theme, "dark");
    assert.equal(mcpAppThemeFrom(source({ classes: ["light"] })).theme, "light");
    assert.equal(mcpAppThemeFrom(source({ attr: "light", classes: ["dark"] })).theme, "light");
    assert.equal(mcpAppThemeFrom(source({ attr: "dark", classes: ["light"] })).theme, "dark");
    assert.equal(mcpAppThemeFrom(source({ attr: "blue", classes: ["dark"] })).theme, "dark");
    assert.equal("theme" in mcpAppThemeFrom(source()), false);
  });

  test("the host context carries only what is known", () => {
    assert.deepEqual(mcpAppThemeContext(undefined), {});
    assert.deepEqual(mcpAppThemeContext({ variables: {} }), {});
    assert.deepEqual(mcpAppThemeContext({ theme: "dark", variables: {} }), { theme: "dark" });
    assert.deepEqual(mcpAppThemeContext({ theme: "light", variables: { "--color-text-primary": "#000" } }), {
      theme: "light",
      styles: { variables: { "--color-text-primary": "#000" } },
    });
  });
});
