// #269: the theme the Host gives a View, in the standard form of MCP Apps (specification 2026-01-26, "Theming"):
// `hostContext.theme` and `hostContext.styles.variables`. Colors only: no font, no radius, no shadow, and no key of bantou's own.
// The colors are the existing ones of assets/css/main.css (`--color-cork-*`) and the background the screen already draws behind
// the View; nothing is defined here. No `~` import: a test drives it with a plain object in place of the document.
import type { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";

type HostContext = Parameters<AppBridge["setHostContext"]>[0];
export type McpAppThemeName = NonNullable<HostContext["theme"]>;
export type McpAppStyleVariables = NonNullable<NonNullable<HostContext["styles"]>["variables"]>;
export type McpAppStyleKey = keyof McpAppStyleVariables;

/**
 * The existing color of bantou → the standard variable it is given as, chosen by how the color is used in the screen (the page,
 * a panel, a raised part, a line, the text, the weaker text, the focus ring, and the three states). A standard key is given by
 * one color only. main.css has one line color, so it is given as both standard line keys: a View that draws a line with the
 * second key gets the line color of the Host, not a color of its own.
 */
export const MCP_APP_THEME_COLORS: ReadonlyArray<readonly [source: string, key: McpAppStyleKey]> = [
  ["--color-cork-bg", "--color-background-primary"],
  ["--color-cork-surface", "--color-background-secondary"],
  ["--color-cork-elevated", "--color-background-tertiary"],
  ["--color-cork-border", "--color-border-primary"],
  ["--color-cork-border", "--color-border-secondary"],
  ["--color-cork-text", "--color-text-primary"],
  ["--color-cork-muted", "--color-text-secondary"],
  // main.css draws the focus outline from the accent.
  ["--color-cork-accent", "--color-ring-primary"],
  ["--color-cork-danger-bg", "--color-background-danger"],
  ["--color-cork-danger-border", "--color-border-danger"],
  ["--color-cork-danger-text", "--color-text-danger"],
  ["--color-cork-success-text", "--color-text-success"],
  ["--color-cork-warning-text", "--color-text-warning"],
];
/** Existing colors with no standard key of the same meaning (a hover color, a button color): they are not sent. */
export const MCP_APP_THEME_UNMAPPED: readonly string[] = ["--color-cork-accent-hover"];

const VALUE_MAX = 200;

/** What the Host knows of its theme. `theme` absent = the document does not say light or dark. */
export interface McpAppHostTheme {
  theme?: McpAppThemeName;
  variables: Partial<Record<McpAppStyleKey, string>>;
}

/** The part of a document the theme is read from. */
export interface McpAppThemeSource {
  /** An attribute of the root element. */
  attr(name: string): string | null;
  /** A class of the root element. */
  hasClass(name: string): boolean;
  /** The computed value of a custom property of the root element ("" = not set). */
  cssVar(name: string): string;
  /** The computed background colors from the place the View is shown in, upward to the root element. Absent = not known. */
  backgrounds?(): Iterable<string>;
}

/** The alpha of a computed color: 0 = nothing is drawn, 1 = nothing behind it is seen. */
function alphaOf(value: string): number {
  const s = value.trim().toLowerCase();
  if (!s || s === "transparent") return 0;
  const m = /\/\s*([0-9.]+)(%?)\s*\)$/.exec(s) ?? /^(?:rgba|hsla)\((?:[^,]+,){3}\s*([0-9.]+)(%?)\s*\)$/.exec(s);
  if (!m) return 1;
  const n = Number(m[1]) / (m[2] ? 100 : 1);
  return Number.isFinite(n) ? n : 0;
}

/**
 * The background the View is really shown on: the first color that draws something, from the place of the View upward (an
 * element with no background of its own shows the one of its parent). "" = not known: nothing draws, or the first color that
 * draws is seen through (what is seen is then a mix this module does not compute).
 */
export function mcpAppPlacedBackground(colors: Iterable<string>): string {
  for (const c of colors) {
    const a = alphaOf(c);
    if (a === 0) continue;
    const v = c.trim();
    return a === 1 && v.length <= VALUE_MAX ? v : "";
  }
  return "";
}

/**
 * The theme as the document shows it now: `data-theme`, else the `dark` / `light` class of the root element (what the color mode
 * module sets). A color with no value is left out, so the View falls back to its own. The first background color is the one of
 * the place the View is shown in when it is known (a modal is not drawn in the color of the page); else the one of the page.
 */
export function mcpAppThemeFrom(src: McpAppThemeSource): McpAppHostTheme {
  const attr = src.attr("data-theme");
  const theme: McpAppThemeName | undefined =
    attr === "dark" || attr === "light" ? attr : src.hasClass("dark") ? "dark" : src.hasClass("light") ? "light" : undefined;
  const variables: McpAppHostTheme["variables"] = {};
  for (const [source, key] of MCP_APP_THEME_COLORS) {
    const v = src.cssVar(source).trim();
    if (v && v.length <= VALUE_MAX) variables[key] = v;
  }
  const placed = src.backgrounds ? mcpAppPlacedBackground(src.backgrounds()) : "";
  if (placed) variables["--color-background-primary"] = placed;
  return theme ? { theme, variables } : { variables };
}

/** The theme of the real document (the screen the View is shown in). `at` = the element the View is shown in, when known. */
export function readMcpAppTheme(doc: Document = document, at?: Element | null): McpAppHostTheme {
  const root = doc.documentElement;
  const view = doc.defaultView ?? window;
  const style = view.getComputedStyle(root);
  return mcpAppThemeFrom({
    attr: (name) => root.getAttribute(name),
    hasClass: (name) => root.classList.contains(name),
    cssVar: (name) => style.getPropertyValue(name),
    backgrounds: () => {
      const out: string[] = [];
      for (let el: Element | null = at ?? null; el; el = el.parentElement) out.push(view.getComputedStyle(el).backgroundColor);
      return out;
    },
  });
}

/** The keys of the host context that carry the theme. A part that is not known is left out. */
export function mcpAppThemeContext(t: McpAppHostTheme | undefined): Pick<HostContext, "theme" | "styles"> {
  if (!t) return {};
  const has = Object.keys(t.variables).length > 0;
  return {
    ...(t.theme ? { theme: t.theme } : {}),
    ...(has ? { styles: { variables: { ...t.variables } as McpAppStyleVariables } } : {}),
  };
}
