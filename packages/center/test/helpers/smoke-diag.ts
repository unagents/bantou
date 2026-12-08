/**
 * daemon-smoke 系の test が落ちた時だけ、原因の手がかりを出力に付ける道具。
 * どの段の何の条件を待っていたか・一覧の状態・center の log の末尾 80 行・偽の claude/codex の引数の形（長い値は長さだけ。環境変数の値は出さない）。
 */
import { readFileSync } from "node:fs";

let waiting = "（待ちに入っていない）";
let waitingSince = Date.now();
/** until が待ちに入る時に呼ぶ。 */
export function noteWait(what: string): void {
  waiting = what;
  waitingSince = Date.now();
}

const shape = (a: string): string => (a.length > 40 ? `<${a.length} 文字>` : a);
const argvShape = (argv: unknown): string => (Array.isArray(argv) ? argv.map((a) => shape(String(a))).join(" ") : "?");
const readRec = (path: string, lines: boolean): string => {
  try {
    const text = readFileSync(path, "utf8");
    const entries = lines ? text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { argv?: unknown }) : [JSON.parse(text) as { argv?: unknown }];
    return entries.map((e, i) => `  [${i}] ${argvShape(e.argv)}`).join("\n") || "  （記録なし）";
  } catch (e) {
    return `  （読めない: ${(e as Error).message.slice(0, 80)}）`;
  }
};

export interface DiagTarget {
  url: string;
  logs: string[];
}
export async function diagnose(c: DiagTarget | undefined, token: string, claudeRec: string, codexRec: string): Promise<string> {
  const out: string[] = [`--- 診断（落ちた時だけ）---`, `待っていた条件: ${waiting}（${Date.now() - waitingSince} ms 前から）`];
  if (c) {
    try {
      const r = await fetch(`${c.url}/graphql`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ query: "{sessions{reachable sessions{name agent state activity sleeping inputLocked lastError contextUsage{usedTokens percent}}}}" }),
        signal: AbortSignal.timeout(3000),
      });
      const j = (await r.json()) as { data?: { sessions?: { sessions?: unknown[] } }; errors?: unknown };
      out.push("一覧（startupStalled は GraphQL に出ていないので、state=starting と activity で見る）:");
      for (const s of (j.data?.sessions?.sessions ?? []) as Record<string, unknown>[]) out.push(`  ${JSON.stringify(s)}`);
      if (j.errors) out.push(`  errors: ${JSON.stringify(j.errors).slice(0, 300)}`);
    } catch (e) {
      out.push(`一覧が取れない: ${(e as Error).message.slice(0, 100)}`);
    }
    const all = c.logs.join("").split("\n");
    const focus = /session=(sl-codex|sl-claude)|project=sl-codex|\[trace\]/;
    out.push("center の log 末尾 80 行:", all.slice(-80).join("\n"));
    out.push("trace と対象 session の行（末尾 200 行まで）:", all.filter((l) => focus.test(l)).slice(-200).join("\n"));
  } else out.push("center は起きていない");
  out.push("偽の claude が受け取った引数:", readRec(claudeRec, true), "偽の codex が受け取った引数:", readRec(codexRec, false));
  return out.join("\n");
}

let context: (() => { c?: DiagTarget; token: string; claudeRec: string; codexRec: string }) | undefined;
/** 待ちが時間切れになった時の error。center が止められる前（test の finally の前）に、その場の状態を付ける。 */
export async function timeoutError(what: string): Promise<Error> {
  const g = context?.();
  return new Error(`タイムアウト: ${what}${g ? `\n${await diagnose(g.c, g.token, g.claudeRec, g.codexRec)}` : ""}`);
}

/** 落ちたら診断を付けて投げ直す。通った時は何も出さない。 */
export async function withDiag<T>(get: () => { c?: DiagTarget; token: string; claudeRec: string; codexRec: string }, body: () => Promise<T>): Promise<T> {
  context = get;
  try {
    return await body();
  } catch (e) {
    if (e instanceof Error && e.message.includes("--- 診断")) throw e;
    const g = get();
    const text = await diagnose(g.c, g.token, g.claudeRec, g.codexRec);
    const err = e instanceof Error ? e : new Error(String(e));
    err.message = `${err.message}\n${text}`;
    throw err;
  }
}
