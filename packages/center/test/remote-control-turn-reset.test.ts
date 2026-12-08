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

test("turn の開始で、中断の印は消えるが、書きかけは残る。利用者の発言（Enter）が記録に出た時だけ書きかけが消える", async () => {
  const dir = await mkdtemp(join(tmpdir(), "center-turn-reset-"));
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
      enqueueNotice: async (i) => {
        seen = i.session;
        return { queued: false, reason: "probe" };
      },
    };
    let seen: NoticeSession | undefined;
    const core = createCore();
    const project: ProjectConfig = { name: "pt1", path: join(dir, "p"), spawn: "same-dir", permissionMode: "plan", autostart: false };
    const sup = createRemoteControlSupervisor({
      config: cfg,
      log: () => {},
      spawnImpl: () => new Child(),
      adapters: { claude: adapter },
      wrapper: { core, tokens: createSessionTokens(), path: "/fake/wrapper", mcpUrl: () => null },
    });
    sup.add(project, { wrapper: true });
    await sup.start("pt1");
    const probe = async (): Promise<NoticeSession> => {
      seen = undefined;
      await sup.enqueueNotice("pt1", "x", "idle");
      assert.ok(seen);
      return seen;
    };
    // 中断で終わった turn → 印が立つ。書きかけも在る
    emit([{ type: "turn-started", at: 1 }, { type: "turn-ended", at: 2, outcome: "aborted" }] as AgentEvent[]);
    assert.equal(core.userInput("pt1", Buffer.from("a")), "ok"); // 利用者が端末に打った（draftBase より増える）
    let s = await probe();
    assert.equal(s.afterAbort, true);
    assert.equal(s.hasDraft(), true, "turn の外で打った入力は書きかけ");
    s.markDraft();
    // 次の turn が center の知らせで始まる → 印は消えるが、入力欄の文は残る
    emit([{ type: "turn-started", at: 3 }] as AgentEvent[]);
    s = await probe();
    assert.equal(s.afterAbort, false, "中断の印が消える");
    assert.equal(s.hasDraft(), true, "turn の開始では書きかけを戻さない");
    assert.equal(s.firstTurnStarted, true);
    // 利用者が Enter で送り、その発言が記録に出た turn で消える
    core.userInput("pt1", Buffer.from("\r"));
    emit([{ type: "turn-started", at: 4 }] as AgentEvent[]);
    s = await probe();
    assert.equal(s.hasDraft(), false, "利用者の発言が記録に出たら、書きかけと残った文が消える");
    await sup.stop("pt1");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
