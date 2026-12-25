/**
 * 起動後の致命の失敗（Issue #191）: log に、原因を辿れる診断（kind・code・原因・分類・HTTP の status・場所・文の長さ）が出て、SDK の文と知らない code の値そのものは出ない。
 * 203 の Center で起きた形（起動は通り、その後に子が error を送って code=1 で終わる）を、driver の代役で合成する。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createJaiSession } from "../../../src/plugins/jai/session.ts";
import type { JaiSdkDriver, JaiSdkDriverOptions } from "../../../src/plugins/jai/sdk-driver.ts";
import { jaiFatalDiag } from "../../../src/plugins/jai/start-failure.ts";

const MARK = "/home/victim/.config/sk-LEAKMARK123456 LEAKMARK";
const FORM = /^kind=\S+ code=\S+ cause=[a-z_]+ class=[a-z_]+ http=(none|\d{3}) at=[a-z]+ message=len:\d+$/;

function started() {
  const out: unknown[] = [], logs: string[] = [];
  let opts!: JaiSdkDriverOptions;
  const driver: JaiSdkDriver = {
    pid: 4242, exited: null, writable: true,
    start: async () => ({ ok: true, sessionId: "jc-1" }),
    input: () => true, interrupt: async () => ({ ok: true }), setModel: async () => ({ ok: true }), permit: () => true,
    stop: async () => ({ code: 0, signal: null }), descendants: () => [],
  };
  const s = createJaiSession({
    command: "x", args: [], cwd: "/", env: {}, plan: () => ({ options: {} as never }),
    emit: (o) => void out.push(...o), decide: async () => ({ decision: "deny" }),
    log: (m) => void logs.push(m),
    driverFactory: (o) => { opts = o; return driver; },
  });
  return { s, out, logs, fatal: (f: Parameters<NonNullable<JaiSdkDriverOptions["onFatal"]>>[0]) => opts.onFatal?.(f) };
}
const failLine = (logs: string[]): string => logs.find((m) => m.includes("SDK が失敗で終わった")) ?? "";

test("起動後の致命の失敗: 分類できない時は、その事が log に出る。SDK の文と知らない code の値は出ない", async () => {
  const t = started();
  assert.deepEqual(await t.s.start(), { ok: true });
  t.fatal({ kind: "internal", code: "mcpServerFailed", message: MARK, at: "query" });
  assert.match(failLine(t.logs), /^jai-session: SDK が失敗で終わった error \[kind=internal code=other\(len=15,sha256=[0-9a-f]{12}\) cause=unclassified class=unclassified http=none at=query message=len:\d+\]$/);
  const all = JSON.stringify([t.logs, t.out]);
  assert.ok(!all.includes("LEAKMARK") && !all.includes("victim") && !all.includes("mcpServerFailed"), all);
  // notice（利用者に見える文）は変えない
  assert.ok(JSON.stringify(t.out).includes("JAI の SDK が失敗で終わりました: error"));
  assert.ok(!JSON.stringify(t.out).includes("sha256"));
  await t.s.stop();
});

test("起動後の致命の失敗: 認証・HTTP の status・場所が log に残る（文は出ない）", async () => {
  const t = started();
  assert.deepEqual(await t.s.start(), { ok: true });
  t.fatal({ kind: "internal", message: `request failed with status 401 Unauthorized ${MARK}`, at: "query" });
  assert.match(failLine(t.logs), /\[kind=internal code=none cause=unclassified class=auth http=401 at=query message=len:\d+\]$/);
  assert.ok(!JSON.stringify([t.logs, t.out]).includes("LEAKMARK"));
  await t.s.stop();
});

test("jaiFatalDiag: 文から決める分類（語だけを出す）", () => {
  const cases: Array<[string, string, string]> = [
    ["request failed with status 401 Unauthorized", "auth", "401"],
    ["JAI の資格情報がありません", "auth", "none"],
    ["HTTP 403", "auth", "403"],
    ["status code 429 too many requests", "rate_limit", "429"],
    ["HTTP 503 Service Unavailable: fetch failed", "network", "503"],
    ["connect ECONNREFUSED 127.0.0.1:7901", "network", "none"],
    ["model some-model not found", "model", "none"],
    ["MCP server exited", "mcp", "none"],
    ["request timed out", "timeout", "none"],
    ["Invalid session JSON", "input", "none"],
    ["native addon panic", "sdk", "none"],
    ["something else happened", "unclassified", "none"],
    ["", "unclassified", "none"],
  ];
  for (const [message, cls, http] of cases) {
    const d = jaiFatalDiag({ kind: "internal", message: `${message} ${MARK}`.trim(), at: "query" });
    assert.match(d, FORM);
    assert.ok(d.includes(` class=${cls} http=${http} at=query `), `${message} -> ${d}`);
    assert.ok(!d.includes("LEAKMARK") && !d.includes("victim") && !d.includes("127.0.0.1"), d);
  }
});

test("jaiFatalDiag: 既知の語はそのまま、知らない語は長さと digest、原因と場所は許可した語だけ", () => {
  assert.equal(jaiFatalDiag({ kind: "exited", message: "host exited" }), "kind=exited code=none cause=lost class=unclassified http=none at=unknown message=len:11");
  assert.equal(jaiFatalDiag({ kind: "internal", code: "resumeFailed", message: "x", at: "command" }), "kind=internal code=resumeFailed cause=session class=unclassified http=none at=command message=len:1");
  assert.match(jaiFatalDiag({ kind: "internal", message: "Invalid session JSON", at: "input" }), / class=input http=none at=input /);
  // 文の分類は、起動の失敗と同じ物（鍵の error）を使う
  assert.match(jaiFatalDiag({ kind: "internal", message: `${MARK} credential` }), /cause=auth class=auth /);
  // 子が付けた原因は、知っている語だけ通す。場所も同じ
  assert.match(jaiFatalDiag({ kind: "internal", message: "", cause: "sdk_broken" }), /cause=sdk_broken /);
  for (const f of [
    { kind: MARK, code: MARK, message: MARK, cause: MARK, at: MARK },
    { kind: "internal", code: "sk-LEAKMARK123456", message: `${MARK} credential chmod 600`, cause: "constructor", at: "toString" },
  ]) {
    const d = jaiFatalDiag(f);
    assert.ok(!d.includes("LEAKMARK") && !d.includes("victim") && !d.includes("constructor") && !d.includes("toString"), d);
    assert.match(d, FORM);
    assert.ok(d.includes(" at=unknown "), d);
  }
  // 同じ code は同じ digest（SDK の code の一覧と照らせる）
  assert.equal(jaiFatalDiag({ kind: "internal", code: "abcDef", message: "" }), jaiFatalDiag({ kind: "internal", code: "abcDef", message: "" }));
});
