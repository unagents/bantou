/**
 * turn の開始で、中断の印（afterAbort）と書きかけの基準（draftBase / draftLeft）が消える事を、偽の child（wrapper を使わない）で確かめる。
 * 知らせを会話へ入れる口（enqueueNotice）に渡る session の値で見る。
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { test } from "node:test";
import { createClaudeAdapter } from "../src/agents/claude/adapter.js";
import type { AgentAdapter, AgentEvent, NoticeSession } from "../src/agents/types.js";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createRemoteControlSupervisor, type ChildLike } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";

class Child extends EventEmitter implements ChildLike {
  pid = 4242;
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin: Writable = new Writable({ write: (_c, _e, cb) => cb() });
  kill(): boolean {
    return true;
  }
}

test("turn が error で終わる → 理由が status.lastError に出る → 次の turn の始まりで消える（supervisor 経由）", async () => {
  const dir = await mkdtemp(join(tmpdir(), "center-turn-err-"));
  try {
    const cfg = parseConfig({ remoteControl: { claude: "fake-claude", restartDelayMs: 30, maxRestarts: 1, stopGraceMs: 100 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
    await mkdir(join(dir, "p"), { recursive: true });
    let emit: (events: readonly AgentEvent[]) => void = () => {};
    const base = createClaudeAdapter({ log: () => {}, mcpUrl: () => null });
    const adapter: AgentAdapter = {
      ...base,
      createSignals: (...a) => {
        const s = base.createSignals(...a);
        return { ...s, source: { ...s.source, start: (ctx) => void (emit = ctx.onEvents) } };
      },
    };
    const project: ProjectConfig = { name: "pe1", path: join(dir, "p"), spawn: "same-dir", permissionMode: "plan", autostart: false };
    const sup = createRemoteControlSupervisor({
      config: cfg,
      log: () => {},
      spawnImpl: () => new Child(),
      adapters: { claude: adapter },
      wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/wrapper", mcpUrl: () => null },
    });
    sup.add(project, { wrapper: true });
    await sup.start("pe1");
    emit([{ type: "turn-started", at: 1 }, { type: "turn-ended", at: 2, outcome: "error", lastMessage: null, errorKind: "usage_limit_exceeded", errorClass: "usage-limit" }] as unknown as AgentEvent[]);
    const err = sup.status("pe1").lastError ?? "";
    assert.match(err, /usage-limit/);
    assert.doesNotMatch(err, /https:\/\//, "元の文は出さない");
    emit([{ type: "turn-started", at: 3 }] as AgentEvent[]);
    assert.equal(sup.status("pe1").lastError, undefined, "次の turn で消える");
    // errorClass が無い error（claude）は今までどおり lastError に出さない
    emit([{ type: "turn-ended", at: 4, outcome: "error", lastMessage: null, errorKind: "x" }] as unknown as AgentEvent[]);
    assert.equal(sup.status("pe1").lastError, undefined);
    await sup.stop("pe1");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
