/**
 * 追加の MCP の server（mcpServers）と外部記憶（memory）の「今の値」を設定 file から読む（同期。mtime / size / inode が変わった時だけ読み直す）。
 *
 * どちらも center の側だけの項目で、center を起動した所の設定の画面（center が保存する）か、運用者が center-settings.json（共通）と
 * sessions.json（session ごと）を直接書く。
 * center は書かれた物を呼び出しの度に見る（割り当てを外すと、開いている古い MCP session からの呼び出しも次の呼び出しから断られる）。
 * file が壊れていて読めない時は undefined（呼ぶ側は割り当て無しとして扱う = fail closed）。file が無ければ空。
 * 値は log に出さない（理由の種類だけ）。
 */
import { readFileSync, statSync } from "node:fs";

export interface McpSource {
  /** center 共通の設定の mcpServers（無ければ undefined）。 */
  common: unknown;
  /** true = 2 つ目以降の保存 file（agent-sessions.json）が読めず、その session（claude 以外）の値は入っていない。claude の session の値は入っている。 */
  agentFileUnreadable?: true;
  /** session 名 → その session の設定の mcpServers。 */
  sessions: Map<string, unknown>;
  /** center 共通の設定の memory（無ければ undefined）。 */
  memory: unknown;
  /** center 共通の設定の projectMemory（config の projects 由来の session 名 → 外部記憶。無ければ undefined）。 */
  projectMemory: unknown;
  /** session 名 → その session の設定の memory。 */
  sessionMemory: Map<string, unknown>;
}

type Read<T> = { ok: true; value: T } | { ok: false };

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function readCached<T>(path: string, parse: (raw: unknown) => T, empty: T, log: (m: string) => void): () => Read<T> {
  let cache: { key: string; value: Read<T> } | undefined;
  return () => {
    let key: string;
    try {
      const st = statSync(path);
      key = `${st.mtimeMs}:${st.size}:${st.ino}`;
    } catch {
      cache = undefined;
      return { ok: true, value: empty };
    }
    if (cache?.key === key) return cache.value;
    let value: Read<T>;
    try {
      value = { ok: true, value: parse(JSON.parse(readFileSync(path, "utf8"))) };
    } catch (e) {
      value = { ok: false };
      log(`設定 file を読めない（追加の MCP の接続は割り当て無しとして扱う）: ${path} ${e instanceof Error ? e.name : "error"}`);
    }
    cache = { key, value };
    return value;
  };
}

/** center-settings.json と sessions.json から mcpServers と memory を読む関数を作る。どちらかが読めなければ undefined。 */
export function createMcpSource(centerSettingsPath: string, sessionsPaths: string | string[], log: (m: string) => void = () => {}): () => McpSource | undefined {
  const common = readCached<{ mcpServers: unknown; memory: unknown; projectMemory: unknown }>(
    centerSettingsPath,
    (raw) => {
      if (!isRec(raw)) throw new Error("not object");
      return { mcpServers: raw.mcpServers, memory: raw.memory, projectMemory: raw.projectMemory };
    },
    { mcpServers: undefined, memory: undefined, projectMemory: undefined },
    log,
  );
  /** session の保存 file（claude の sessions.json、他のエージェントの agent-sessions.json）。どれも同じ形で、エージェントの名前では分けない。 */
  const readers = (Array.isArray(sessionsPaths) ? sessionsPaths : [sessionsPaths]).map((path) => readCached<{ mcp: Map<string, unknown>; memory: Map<string, unknown> }>(
    path,
    (raw) => {
      if (!Array.isArray(raw)) throw new Error("not array");
      const mcp = new Map<string, unknown>();
      const memory = new Map<string, unknown>();
      for (const r of raw) {
        if (!isRec(r) || typeof r.name !== "string" || !isRec(r.settings)) continue;
        if (r.settings.mcpServers !== undefined) mcp.set(r.name, r.settings.mcpServers);
        if (r.settings.memory !== undefined) memory.set(r.name, r.settings.memory);
      }
      return { mcp, memory };
    },
    { mcp: new Map(), memory: new Map() },
    log,
  ));
  return () => {
    const c = common();
    if (!c.ok) return undefined;
    const mcp = new Map<string, unknown>();
    const memory = new Map<string, unknown>();
    let partial = false;
    for (const [i, r] of readers.entries()) {
      const s = r();
      // 1 つ目（sessions.json、claude の session）が読めなければ従来どおり全体が無い扱い。2 つ目以降（agent-sessions.json）が壊れても claude の session は巻き込まない
      if (!s.ok) {
        if (i === 0) return undefined;
        partial = true;
        continue;
      }
      for (const [k, v] of s.value.mcp) mcp.set(k, v);
      for (const [k, v] of s.value.memory) memory.set(k, v);
    }
    return { common: c.value.mcpServers, ...(partial ? { agentFileUnreadable: true as const } : {}), sessions: mcp, memory: c.value.memory, projectMemory: c.value.projectMemory, sessionMemory: memory };
  };
}
