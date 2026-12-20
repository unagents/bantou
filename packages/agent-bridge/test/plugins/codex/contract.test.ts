// 1 つの codex plugin を、両方の mode で、ダミーを挟まずに契約 test に通す（偽の app-server）。
// 許可の答えは、偽の app-server が受けた答え（FAKE_LOG の askAnswer）で「相手に届いたか」を見る。
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { runContractSuite } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { createCodexPlugin } from "../../../src/plugins/codex/index.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-interactive-app-server.mjs", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "codex-contract-"));
after(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;

const labels = (v: string | readonly string[]) => (typeof v === "string" ? [v] : [...v]);

runContractSuite("codex plugin (fake app-server, both modes)", () => createCodexPlugin({ codexPath: process.execPath, prefixArgs: [FAKE], rpcTimeoutMs: 1500 }), {
  askText: (k) => (k === "question" ? "ASKQ" : k === "hang" ? "ASKHANG" : "ASK"),
  suggestions: false,
  answerProbe: () => {
    const log = join(dir, `ask${++n}.jsonl`);
    return {
      env: { PATH: process.env.PATH ?? "", FAKE_LOG: log, FAKE_STATE: dir },
      async reached() {
        for (let i = 0; i < 200; i++) {
          if (existsSync(log)) {
            const hit = readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.askAnswer);
            if (hit) return hit.askAnswer;
          }
          await new Promise((r) => setTimeout(r, 10));
        }
        return undefined;
      },
    };
  },
  expectReached: (d) =>
    d.decision === "allow" ? { decision: d.remember ? "acceptForSession" : "accept" }
    : d.decision === "deny" ? { decision: "decline" }
    // 偽の app-server の問いの id は q1。問い文（Pick?）に当たらない key はそのまま運ぶ。答えは配列のまま
    : { answers: Object.fromEntries(Object.entries(d.answers).map(([k, v]) => [k, { answers: labels(v) }])) },
});
