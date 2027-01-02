/**
 * Web の利用者に許す、設定用の MCP App の範囲（docs/design/mcp-apps-web-settings.md 4 章、docs/adr/0001）。
 * 画面の規則（packages/ui/api/mcp-app-util.ts の uiBase など）と同じ物を Center 側で判定する。package 間で code は共有しない。
 */
import type { McpAppCallOrigin, McpAppTool } from "./mcp-apps.js";

/** Web backend が利用者の識別（検証済みの email の SHA-256、hex）を載せる header。在れば制限つきの要求。 */
export const WEB_SUBJECT_HEADER = "x-bantou-web-subject";

/** 呼び出し元の利用者。Desktop は渡さない（undefined）。key・subject のどちらかが null なら、誰とも一致しない（断る側）。 */
export interface McpAppCaller {
  /** client の鍵の識別（ClientIdentity.id）。 */
  key: string | null;
  subject: string | null;
}
export interface McpAppOwner {
  key: string;
  subject: string;
}

const SUBJECT = /^[0-9a-f]{64}$/;

/** header の値を読む。undefined = 無い（Desktop）、null = 在るが不正。重ねた header は node が ", " でつなぐので不正になる。 */
export function webSubjectOf(header: string | string[] | undefined): string | null | undefined {
  if (header === undefined) return undefined;
  return typeof header === "string" && SUBJECT.test(header) ? header : null;
}

/** Web backend が、守りで確かめた Web の公開の origin（変更系の要求の `Origin`）を載せる header。 */
export const WEB_ORIGIN_HEADER = "x-bantou-web-origin";
/** header の値を読む。origin そのものの形でなければ undefined。 */
export function webOriginOf(header: string | string[] | undefined): string | undefined {
  if (typeof header !== "string" || header.length > 300 || !/^https?:\/\//.test(header)) return undefined;
  try {
    return new URL(header).origin === header ? header : undefined;
  } catch {
    return undefined;
  }
}

/** App session の持ち主にできる形か。できなければ undefined。 */
export function ownerOf(caller: McpAppCaller): McpAppOwner | undefined {
  const { key, subject } = caller;
  return key && subject !== null && SUBJECT.test(subject) ? { key, subject } : undefined;
}

/** その session を扱える呼び出し元か。Desktop の session は Desktop だけ、Web の session は鍵と利用者の両方が同じ時だけ。 */
export function ownedBy(owner: McpAppOwner | undefined, caller: McpAppCaller | undefined): boolean {
  if (!caller) return owner === undefined;
  const who = ownerOf(caller);
  return who !== undefined && owner !== undefined && who.key === owner.key && who.subject === owner.subject;
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `ui://<名前>/<path>` から query を除いた物。fragment・escape・`.` `..`・空の区切りなどが在る形は null。 */
export function uiBase(uri: unknown): string | null {
  if (typeof uri !== "string" || uri.length > 2048 || /[#\s\\\u0000-\u001f\u007f]/.test(uri)) return null;
  const base = uri.replace(/\?.*$/, "");
  return /^ui:\/\/[\w.~-]+(\/[\w.~-]+)+$/.test(base) && !/\/\.{1,2}(\/|$)/.test(base) ? base : null;
}

/** 許可された直接起動の道具。1 つに決まらなければ undefined。 */
export function directEntry(tools: readonly McpAppTool[]): McpAppTool | undefined {
  const found = tools.filter((t) => t.globalEntrypoint && t.uiResourceUri && t.allowed);
  return found.length === 1 ? found[0] : undefined;
}

/** 直接起動の道具の成功の結果に在る resource_link の画面。 */
export function linkedScreens(result: unknown): string[] {
  if (!isRec(result) || result.isError || !Array.isArray(result.content)) return [];
  return result.content.filter((c) => isRec(c) && c.type === "resource_link").map((c) => uiBase(c.uri)).filter((u) => u !== null);
}

/** 制限つきの session で呼べるか。直接起動の道具は引数なしだけ。他は View からの、紐付いた画面の画面専用の道具だけ。 */
export function settingsCallAllowed(entry: string, screens: ReadonlySet<string>, tool: McpAppTool, args: unknown, origin: McpAppCallOrigin): boolean {
  if (!tool.allowed) return false;
  if (tool.name === entry) return args === undefined || args === null || (isRec(args) && Object.keys(args).length === 0);
  const screen = uiBase(tool.uiResourceUri);
  return origin === "VIEW" && tool.visibility.length > 0 && tool.visibility.every((v) => v === "app") && screen !== null && screens.has(screen);
}
