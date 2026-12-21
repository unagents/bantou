/** SDK・OS から来た error の文は、どの code でも、notice・onFail・start の結果・log に出ない（出すのはこちらで書いた決まった文と、既知の code の名前だけ）。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createJaiSession } from "../../../src/plugins/jai/session.ts";
import type { JaiSdkDriver, JaiSdkDriverOptions, JaiSdkStartResult } from "../../../src/plugins/jai/sdk-driver.ts";
import { createJaiNormalizer } from "../../../src/plugins/jai/normalizer.ts";

const MARK = "/home/victim/.config/sk-LEAKMARK123456 LEAKMARK";

function run(start: JaiSdkStartResult, fatal?: { kind: string; code?: string; message: string }) {
  const out: unknown[] = [], logs: string[] = [], fails: unknown[] = [];
  let opts!: JaiSdkDriverOptions;
  const driver: JaiSdkDriver = {
    pid: 4242, exited: null, writable: true,
    start: async () => { if (fatal) opts.onFatal?.(fatal); return start; },
    input: () => true, interrupt: async () => ({ ok: true }), setModel: async () => ({ ok: true }), permit: () => true,
    stop: async () => ({ code: 0, signal: null }), descendants: () => [],
  };
  const s = createJaiSession({
    command: "x", args: [], cwd: "/", env: {}, plan: () => ({ options: {} as never }),
    emit: (o) => void out.push(...o), decide: async () => ({ decision: "deny" }),
    onFail: (...a) => void fails.push(a), log: (m) => void logs.push(m),
    driverFactory: (o) => { opts = o; return driver; },
  });
  return { s, out, logs, fails };
}

const STARTS: JaiSdkStartResult[] = [
  ...["internal", "resumeFailed", "version", "spawn", "exited", "protocol", "invalidConfig", "unsupportedPlatform", "weird-code"].flatMap((code) => [
    { ok: false, kind: "error", code, message: MARK } as JaiSdkStartResult,
    { ok: false, kind: "error", hostKind: code, message: MARK } as JaiSdkStartResult,
  ]),
  { ok: false, kind: "error", hostKind: "spawn", message: MARK },
  { ok: false, kind: "error", hostKind: "internal", message: `${MARK} credential` },
  { ok: false, kind: "error", hostKind: "internal", code: `${MARK}`, message: MARK },
  ...(["sdk_missing", "sdk_broken", "sdk_version", "platform", "addon", "addon_arch", "auth", "auth_config", "auth_project", "session", "cwd", "spawn", "lost"] as const).map(
    (cause) => ({ ok: false, kind: "error", hostKind: "internal", message: MARK, cause }) as JaiSdkStartResult,
  ),
];

test("start の失敗: どの code・原因でも SDK の文は notice・onFail・結果・log に出ない", async () => {
  for (const r of STARTS) {
    const t = run(r, { kind: "internal", code: MARK, message: MARK });
    const res = await t.s.start();
    assert.equal(res.ok, false);
    const all = JSON.stringify([res, t.out, t.fails, t.logs]);
    assert.ok(!all.includes("LEAKMARK") && !all.includes("victim"), `${JSON.stringify(r)} → ${all}`);
    assert.ok(t.fails.length === 1);
    if (res.ok === false) assert.match(res.message ?? "", /^start: \S+ \S/, "決まった文が付く");
  }
});

test("run の途中の失敗（run.failed）の文と limit は、notice に出ない", () => {
  const n = createJaiNormalizer({ sessionId: "s" });
  for (const errors of [[MARK], [`${MARK} Invalid API key`]]) {
    const out = n.push({ type: "run.failed", runId: "r", seq: 1, errors } as never);
    assert.ok(!JSON.stringify(out).includes("LEAKMARK"), JSON.stringify(out));
  }
  const lim = createJaiNormalizer({ sessionId: "s" }).push({ type: "run.limitReached", runId: "r", seq: 1, limit: MARK } as never);
  assert.ok(!JSON.stringify(lim).includes("LEAKMARK"), JSON.stringify(lim));
});
