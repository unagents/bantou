/**
 * #11 AP11-16 / #13 AP13-15: 定義の削除の引き継ぎの後の操作の表（操作 × 行の種類）の部品。
 * ops.test.ts が 46 秒かかったので、組を file ごとに分けて流す（題・確かめる中身は同じ。登録だけ registerOpsTable を通す）。
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { def, HandoverCenter, until, type Row } from "./handover-center.js";
import { JOURNAL_FILE } from "../../src/agent-delete-handover.js";
const A1 = def("a-1", "claude", 1, { defaultModelId: "opus" });
const A2 = def("a-2", "claude", 2, { defaultModelId: "sonnet" });
const A3 = def("a-3", "claude", 3);
const OLD = { conversationId: "c-old", modelId: "sonnet", agentConfig: { model: "sonnet", other: "keep" } };

/** 行の種類。awake = 操作の前に起きている（動いている行は、daemon と同じく保留になり、止まった後に移る）。 */
export const KINDS = {
  動いた行: {
    seed: (awake: boolean) => ({ agents: [A1, A2, A3], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", ...OLD, ...(awake ? {} : { sleeping: true }) }] }),
    act: (c: Row) => c.port.remove("a-2"),
    agentId: "a-1", model: "opus", history: true, unassigned: false,
  },
  動いていない行: {
    seed: (awake: boolean) => ({ agents: [A1, A2, A3], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-1", ...OLD, ...(awake ? {} : { sleeping: true }) }, { name: "x", agentId: "a-2", sleeping: true }] }),
    act: (c: Row) => c.port.remove("a-2"),
    agentId: "a-1", model: "sonnet", history: false, unassigned: false,
  },
  未割当にされた行: {
    seed: (awake: boolean) => ({ agents: [A2], defaultAgentId: "a-2", main: [{ name: "s", agentId: "a-2", ...OLD, ...(awake ? {} : { sleeping: true }) }] }),
    act: (c: Row) => c.port.remove("a-2"),
    agentId: "a-2", model: "sonnet", history: true, unassigned: true,
  },
  割り当て直された行: {
    seed: (awake: boolean) => ({ agents: [A1], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", modelId: "sonnet", agentConfig: OLD.agentConfig, sleeping: true, unassignedBy: { agentId: "a-2", at: "t", wasSleeping: !awake }, previousSessions: [{ agentId: "a-2", kind: "claude", providerSessionId: "c-old", at: "t" }] }] }),
    act: (c: Row) => c.port.assignUnassigned("a-1"),
    agentId: "a-1", model: "opus", history: true, unassigned: false,
  },
} as const;
export type Kind = keyof typeof KINDS;

const isUnassigned = (r: Row | undefined): boolean => r?.unassignedBy?.agentId === "a-2" && r.sleeping === true && r.conversationId === undefined;
const prevIds = (r: Row | undefined): string[] => (r?.previousSessions ?? []).map((p: Row) => p.providerSessionId);

/** 引き継ぎの結果のうち、どの操作でも変わらない所。 */
function checkHandover(kind: Kind, r: Row | undefined, where: string): void {
  const k = KINDS[kind];
  assert.ok(r, `${where}: 行が在る`);
  assert.equal(r.agentId, k.agentId, `${where}: 定義`);
  assert.equal(r.unassignedBy?.agentId, k.unassigned ? "a-2" : undefined, `${where}: 未割当の印`);
  assert.equal(r.agentConfig?.other, "keep", `${where}: ほかの設定`);
  assert.notEqual(k.history ? r.conversationId : undefined, "c-old", `${where}: 旧い会話を再開用に残さない`);
}

interface Op {
  awake: boolean;
  run: (c: Row, kind: Kind, h: HandoverCenter) => Promise<unknown>;
  /** 操作の後の file（s。改名なら新しい名前）。 */
  check: (h: HandoverCenter, kind: Kind, where: "操作の後" | "起動し直した後", c: Row) => void;
}
const started = (c: Row): Promise<void> => until(() => c.mgr.list().find((s: Row) => s.name === "s")?.state === "connected", "s が起きる");
const OPS: Record<string, Op> = {
  wake: {
    awake: false,
    async run(c, kind) {
      if (KINDS[kind].unassigned) return assert.rejects(c.mgr.wake("s"), /エージェントが割り当てられていない/);
      await c.mgr.wake("s");
    },
    check(h, kind, where) {
      const r = h.row("s");
      checkHandover(kind, r, where);
      assert.equal(r!.sleeping === true, KINDS[kind].unassigned, `${where}: 起きた（未割当は眠ったまま）`);
      if (KINDS[kind].history) assert.ok(prevIds(r).includes("c-old"), `${where}: 履歴`);
      assert.equal(r!.agentConfig.model, KINDS[kind].model, `${where}: モデル`);
    },
  },
  sleep: {
    awake: true,
    run: (c) => c.mgr.sleep("s"),
    check(h, kind, where) {
      const r = h.row("s");
      assert.equal(r?.sleeping, true, `${where}: 眠り`);
      if (where === "起動し直した後") { checkHandover(kind, r, where); if (KINDS[kind].history) assert.ok(prevIds(r).includes("c-old"), `${where}: 履歴`); }
    },
  },
  リセッション: {
    awake: true,
    async run(c, kind) {
      if (KINDS[kind].unassigned) return assert.rejects(c.mgr.restartFresh("s"), /エージェントが割り当てられていない/);
      await c.mgr.restartFresh("s");
      await started(c);
    },
    check(h, kind, where) {
      const r = h.row("s");
      checkHandover(kind, r, where);
      if (KINDS[kind].unassigned) assert.ok(isUnassigned(r), `${where}: 未割当の形`);
      else assert.equal(r!.sleeping, undefined, `${where}: 起きている`);
      if (KINDS[kind].history) assert.ok(prevIds(r).includes("c-old"), `${where}: 履歴`);
    },
  },
  "/clear の新しい id だけが届いて終わる": {
    awake: true,
    async run(c) {
      await c.mgr.conversationSend("s", "/clear");
      await until(() => c.mgr.conversationOf("s")?.supervisor?.sessionId === "s-clear", "/clear の id");
    },
    check(h, kind, where) {
      const r = h.row("s");
      if (where === "操作の後") return assert.equal(r?.conversationId, "s-clear", `${where}: 新しい id`);
      checkHandover(kind, r, where);
      // 定義が替わる行（保留だった行）は、起こし直す前に移る。新しい id は旧い定義の会話なので、履歴に残る
      if (kind === "動いた行" || kind === "未割当にされた行") assert.ok(prevIds(r).includes("s-clear"), `${where}: 履歴に新しい id`);
      else assert.equal(r!.conversationId, "s-clear", `${where}: 同じ会話の続き`);
    },
  },
  "turn の途中で終わる": {
    awake: true,
    async run(c) {
      await c.mgr.conversationSend("s", "midturn");
      await until(() => c.mgr.conversationOf("s")?.supervisor?.state === "busy", "turn の途中");
    },
    check(h, kind, where) {
      const r = h.row("s");
      if (where === "操作の後") return assert.equal(r?.turnCut, true, `${where}: 切れた印`);
      checkHandover(kind, r, where);
      assert.equal(r!.turnCut, undefined, `${where}: 印は使い終わる・移ると外れる`);
    },
  },
};
/** 眠っている行・起きている行の両方で見る操作。 */
for (const awake of [false, true]) {
  const when = awake ? "（起きている）" : "（眠り）";
  OPS[`setModel${when}`] = {
    awake,
    async run(c, kind) {
      const r = await c.mgr.setModel("s", "haiku", { restart: awake, interrupt: true });
      if (!awake || KINDS[kind].unassigned) return;
      // 起こし直しまで済む（消した定義のまま起こそうとして止まらない）
      assert.equal(r.modelRestarted, true, r.modelRestartReason);
      await started(c);
      assert.equal(c.mgr.list().find((x: Row) => x.name === "s").agentId, KINDS[kind].agentId, "起こし直した定義");
    },
    check(h, kind, where) {
      const r = h.row("s");
      assert.equal(r?.agentConfig?.model, "haiku", `${where}: 選んだモデル`);
      if (where === "起動し直した後") checkHandover(kind, r, where);
    },
  };
  OPS[`setAgent${when}`] = {
    awake,
    async run(c, kind, h) {
      if (kind === "未割当にされた行" || kind === "割り当て直された行") h.writeAgents([...h.agents(), A3], h.agents()[0]?.id ?? "a-3");
      const r = await c.mgr.setAgent("s", "a-3", { refusal: () => null });
      assert.equal(r.changed, true);
      assert.equal(r.info.agentId, "a-3", "返り値と中身が同じ");
    },
    check(h, kind, where) {
      const r = h.row("s");
      assert.equal(r?.agentId, "a-3", `${where}: 選んだ定義`);
      assert.equal(r!.unassignedBy, undefined, `${where}: 印は外れる`);
      assert.equal(r!.agentConfig?.other, "keep", `${where}: ほかの設定`);
      // 眠っている行は削除の時に移っているので、旧い会話は履歴。起きている行は、利用者が選んだ定義で今の会話を続ける
      if (!awake && KINDS[kind].history) assert.ok(prevIds(r).includes("c-old"), `${where}: 履歴`);
    },
  };
  OPS[`設定の変更${when}`] = {
    awake,
    run: (c) => c.mgr.updateSettings("s", { instructions: "hello" }),
    check(h, kind, where) {
      const r = h.row("s");
      assert.equal(r?.settings?.instructions, "hello", `${where}: 設定`);
      if (where === "起動し直した後") checkHandover(kind, r, where);
    },
  };
  OPS[`rename${when}`] = {
    awake,
    run: (c) => c.mgr.update({ name: "s", newName: "s-new" }),
    check(h, kind, where) {
      assert.equal(h.row("s"), undefined, `${where}: 旧い名前は無い`);
      const r = h.row("s-new");
      checkHandover(kind, r, where);
      if (KINDS[kind].unassigned) assert.ok(isUnassigned(r), `${where}: 未割当の形`);
      if (KINDS[kind].history) assert.ok(prevIds(r).includes("c-old"), `${where}: 履歴`);
      else assert.equal(r!.conversationId, "c-old", `${where}: 同じ会話の続き`);
    },
  };
  OPS[`削除${when}`] = {
    awake,
    run: (c) => c.mgr.delete("s"),
    check: (h, _kind, where) => assert.equal(h.row("s"), undefined, `${where}: 消えたまま`),
  };
  OPS[`削除 → 同じ名前で作成${when}`] = {
    awake,
    async run(c, _kind, h) {
      await c.mgr.delete("s");
      if (!h.agents().some((a) => a.id === "a-3")) h.writeAgents([...h.agents(), A3], h.agents()[0]?.id ?? "a-3");
      await c.mgr.create({ name: "s", path: join(h.dir, "work", "s2"), agentId: "a-3", start: false });
    },
    check(h, _kind, where) {
      const r = h.row("s");
      assert.equal(r?.agentId, "a-3", `${where}: 作った行の定義`);
      assert.deepEqual([r!.unassignedBy, r!.previousSessions], [undefined, undefined], `${where}: 前の行の物が混ざらない`);
    },
  };
}


/** unreadable・kinds で選んだ組を登録する。 */
export function registerOpsTable(unreadable: boolean, kinds: readonly Kind[]): void {
  for (const kind of kinds) {
    for (const [name, op] of Object.entries(OPS)) {
      // 動いている行は保留になり、移す時に file を読む（引き継ぎの直後ではない）ので、読めない組には入れない
      if (unreadable && op.awake && (kind === "動いた行" || kind === "未割当にされた行")) continue;
      test(`${unreadable ? "引き継ぎの直後に記録の file を読めない: " : ""}${kind} × ${name}`, async () => {
        const h = new HandoverCenter();
        try {
          const k = KINDS[kind];
          h.seed(k.seed(op.awake) as never);
          let armed = false;
          // 最後の書き込み（journal を消す）の後に読めなくする
          const fault = (p: string): void => {
            if (armed && p === `wrote:${JOURNAL_FILE}` && !existsSync(join(h.dir, JOURNAL_FILE))) {
              armed = false;
              for (const f of ["sessions.json", "agent-sessions.json"]) chmodSync(join(h.dir, f), 0o000);
            }
          };
          const c = await h.boot(unreadable ? { fault } : {});
          if (op.awake && kind !== "割り当て直された行") await started(c);
          armed = true;
          await k.act(c);
          if (op.awake && kind === "割り当て直された行") { await c.mgr.start("s"); await started(c); }
          if (unreadable) assert.equal(armed, false, "前提: 読めなくした");
          await op.run(c, kind, h);
          await c.mgr.flushPersists(5000);
          for (const f of ["sessions.json", "agent-sessions.json"]) chmodSync(join(h.dir, f), 0o600);
          op.check(h, kind, "操作の後", c);
          await h.shutdown();
          // 起動し直す（止まった続き・保留もここで終わる）
          const again = await h.boot();
          await again.mgr.flushPersists(5000);
          op.check(h, kind, "起動し直した後", again);
          if (kind === "動いていない行") assert.equal(h.row("x")?.agentId, "a-1", "一緒に動いた行");
        } finally { await h.close(); }
      });
    }
  }
}
