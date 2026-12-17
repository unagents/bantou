// codex の config.toml の写しで、ログインの道を替える key だけを落とす。
// 落とす物は完全一致の一覧（codex 0.174 の設定に在る物）。名前に token / auth などの語が入っているだけの key・table は落とさない。
// model_provider・model_providers は利用者の設定（接続先と env_key の「名前」。値の token を持たない）なので残す。
// 落とすのは根の table と [profiles.<名前>] の直下の key だけ。

export const CODEX_LOGIN_KEYS: ReadonlySet<string> = new Set([
  "forced_login_method", // chatgpt / api を強制する
  "forced_chatgpt_workspace_id", // ログインできる workspace を固定する
  "cli_auth_credentials_store", // 認証情報の置き場（file / keyring / auto）を替える
  "preferred_auth_method", // 旧名の login 方式
]);

// どの table の中でも落とす key: provider に直に書く token の値（experimental_bearer_token）。値そのものを写さない為。
const ANY_SCOPE_KEYS: ReadonlySet<string> = new Set(["experimental_bearer_token"]);

/** 1 行を走査して、文字列・注釈を除いた括弧の深さの増減と、開いたままの複数行文字列を返す。 */
function scanLine(line: string, multi: string | null): { depth: number; multi: string | null } {
  let depth = 0;
  let i = 0;
  let m = multi;
  while (i < line.length) {
    if (m) {
      if (m === '"""' && line[i] === "\\") { i += 2; continue; }
      if (line.startsWith(m, i)) { m = null; i += 3; continue; }
      i++;
      continue;
    }
    const c = line[i]!;
    if (c === "#") break;
    if (line.startsWith('"""', i)) { m = '"""'; i += 3; continue; }
    if (line.startsWith("'''", i)) { m = "'''"; i += 3; continue; }
    if (c === '"') { i++; while (i < line.length && line[i] !== '"') i += line[i] === "\\" ? 2 : 1; i++; continue; }
    if (c === "'") { i++; while (i < line.length && line[i] !== "'") i++; i++; continue; }
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    i++;
  }
  return { depth, multi: m };
}

function keyName(line: string): string | null {
  const m = /^\s*(?:"([^"\\]*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*=/.exec(line);
  return m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
}

/** 落とした key の名前だけを onDrop に渡す（値は渡さない）。 */
export function sanitizeCodexConfig(text: string, onDrop?: (name: string) => void): string {
  const out: string[] = [];
  let inScope = true;
  let multi: string | null = null;
  let depth = 0;
  let dropping = false;
  for (const line of text.split("\n")) {
    const starts = multi === null && depth <= 0;
    if (starts) {
      dropping = false;
      const t = /^\s*(\[\[?)\s*([^\]]*?)\s*\]\]?\s*(?:#.*)?$/.exec(line);
      if (t) {
        inScope = t[1] === "[" && /^profiles\.[^.]+$/.test(t[2]!.replace(/["']/g, ""));
        out.push(line);
        continue;
      }
      const name = keyName(line);
      if (name !== null && (ANY_SCOPE_KEYS.has(name) || (inScope && CODEX_LOGIN_KEYS.has(name)))) { dropping = true; onDrop?.(name); }
    }
    const r = scanLine(line, multi);
    multi = r.multi;
    depth = starts ? r.depth : depth + r.depth;
    if (!dropping) out.push(line);
  }
  return out.join("\n");
}
