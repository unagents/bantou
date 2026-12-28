import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { adoptedPath, fixedSpec, readAdopted, resolveSuperviseCommand, specTemplate, writeAdopted } from "../../../../bin/adopted.mjs";
import { isAlive, readLock, runSupervisor } from "../../../../bin/supervisor.mjs";
import { runLauncher } from "../../../../bin/launcher.mjs";

const serve = fileURLToPath(new URL("../../../fixtures/fake-serve.mjs", import.meta.url));
const next = fileURLToPath(new URL("../../../fixtures/fake-next.mjs", import.meta.url));
const fakeSupervise = fileURLToPath(new URL("../../../fixtures/fake-supervise.mjs", import.meta.url));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const exists = (p: string): Promise<boolean> => stat(p).then(() => true, () => false);

async function withWs(fn: (ws: string, configPath: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "bantou-adopted-test-"));
  try {
    const ws = join(dir, "ws");
    const configPath = join(dir, "config.json");
    await writeFile(configPath, JSON.stringify({ workspace: ws }));
    await fn(ws, configPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function until(what: string, fn: () => Promise<boolean> | boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`タイムアウト: ${what}`);
    await sleep(50);
  }
}

async function starts(ws: string): Promise<Array<{ pid: number; mode: string }>> {
  const text = await readFile(join(ws, "starts.log"), "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

async function killAll(ws: string): Promise<void> {
  const lock = readLock(ws);
  for (const p of [lock?.pid, lock?.child, lock?.next?.pid, lock?.next?.child, ...(await starts(ws)).map((s) => s.pid)]) {
    if (typeof p === "number" && p !== process.pid && isAlive(p)) {
      try {
        process.kill(p, "SIGKILL");
      } catch {
        // 消えた
      }
    }
  }
}

/** 偽の子（fake-serve）で動く supervisor。handoff が true なら偽の次期 supervisor（fake-next）へ引き継ぐ。 */
function run(ws: string, configPath: string, plan: string[], handoff: false | string = false): Promise<number> {
  return runSupervisor({
    configPath,
    selfBin: "unused",
    version: "0.0.0-test",
    command: (spec) => ({ cmd: process.execPath, args: [serve, String(spec)] }),
    nextCommand: (spec) => ({ cmd: process.execPath, args: [next, spec, configPath] }),
    env: { ...process.env, FAKE_WS: ws, FAKE_PLAN: JSON.stringify(plan), ...(handoff ? { FAKE_NEXT_MODE: handoff } : {}) },
    log: () => {},
    probe: async () => handoff !== false,
    readyTimeoutMs: 8000,
    handoffSlackMs: 0,
  });
}

test("adopted: 記録が無ければ undefined、書いた記録を読める、場所は config と同じ dir", async () => {
  await withWs(async (ws, configPath) => {
    assert.equal(readAdopted(configPath), undefined);
    writeAdopted(configPath, { spec: "bantou@1.2.3", version: "1.2.3" });
    const rec = readAdopted(configPath);
    assert.equal(rec?.spec, "bantou@1.2.3");
    assert.equal(rec?.version, "1.2.3");
    assert.equal(typeof rec?.at, "string");
    assert.equal(adoptedPath(configPath), join(configPath, "..", "adopted.json"));
    assert.equal(await exists(join(ws, "adopted.json")), false, "workspace には置かない");
  });
});

test("adopted: 壊れた記録・固定でない spec は投げる（latest へ戻さない）", async () => {
  await withWs(async (_ws, configPath) => {
    await writeFile(adoptedPath(configPath), "{not json");
    assert.throws(() => readAdopted(configPath), /壊れている/);
    await writeFile(adoptedPath(configPath), JSON.stringify({ spec: "bantou@latest", version: "latest" }));
    assert.throws(() => readAdopted(configPath), /壊れている/);
    await writeFile(adoptedPath(configPath), JSON.stringify({ spec: "bantou@{version}", version: "1.0.0" }));
    assert.throws(() => readAdopted(configPath), /壊れている/);
    assert.throws(() => writeAdopted(configPath, { spec: "bantou@latest", version: "1.0.0" }), /記録できない/);
    assert.throws(() => resolveSuperviseCommand({ configPath, selfVersion: "1.0.0", fetch: () => ({ ok: true, version: "1.0.0" }) }), /壊れている/);
  });
});

test("adopted: specTemplate は config の update.spec、無ければ既定", async () => {
  await withWs(async (ws, configPath) => {
    assert.equal(specTemplate(configPath), "bantou@{version}");
    await writeFile(configPath, JSON.stringify({ workspace: ws, update: { spec: "/pkgs/bantou-{version}.tgz" } }));
    assert.equal(specTemplate(configPath), "/pkgs/bantou-{version}.tgz");
    assert.equal(fixedSpec(specTemplate(configPath), "0.4.0"), "/pkgs/bantou-0.4.0.tgz");
  });
});

test("起動入口: 記録が無い・自分の版なら自分の bin、違う版ならその固定 spec の supervisor を npx で起動", async () => {
  await withWs(async (_ws, configPath) => {
    const calls: string[] = [];
    const fetch = (spec: string): { ok: true; version: string } => {
      calls.push(spec);
      return { ok: true, version: "0.5.0" };
    };
    assert.equal(resolveSuperviseCommand({ configPath, selfVersion: "0.4.0", fetch }), undefined);
    writeAdopted(configPath, { spec: "bantou@0.4.0", version: "0.4.0" });
    assert.equal(resolveSuperviseCommand({ configPath, selfVersion: "0.4.0", fetch }), undefined);
    assert.deepEqual(calls, [], "自分の版なら取得しない");
    writeAdopted(configPath, { spec: "bantou@0.5.0", version: "0.5.0" });
    const c = resolveSuperviseCommand({ configPath, selfVersion: "0.4.0", fetch });
    assert.deepEqual(calls, ["bantou@0.5.0"]);
    assert.equal(c?.cmd, "npx");
    assert.deepEqual(c?.args, ["-y", "--package=bantou@0.5.0", "--", "bantou", "--supervise", "--config", configPath]);
  });
});

test("起動入口: 採用済みの版を取得できない・版が合わない時は投げる（別の版で起動しない）", async () => {
  await withWs(async (_ws, configPath) => {
    writeAdopted(configPath, { spec: "bantou@0.5.0", version: "0.5.0" });
    assert.throws(() => resolveSuperviseCommand({ configPath, selfVersion: "0.4.0", fetch: () => ({ ok: false, error: "E404" }) }), /取得できない.*E404/);
    assert.throws(() => resolveSuperviseCommand({ configPath, selfVersion: "0.4.0", fetch: () => ({ ok: true, version: "0.6.0" }) }), /合わない/);
  });
});

test("supervisor: 記録が無い初回は、子が ready になった自分の版を採用版にする", async () => {
  await withWs(async (ws, configPath) => {
    try {
      const code = await run(ws, configPath, ["exit:0"]);
      assert.equal(code, 0);
      assert.deepEqual({ spec: readAdopted(configPath)?.spec, version: readAdopted(configPath)?.version }, { spec: "bantou@0.0.0-test", version: "0.0.0-test" });
    } finally {
      await killAll(ws);
    }
  });
});

test("supervisor: ready にならない初回の子は採用版にしない", async () => {
  await withWs(async (ws, configPath) => {
    try {
      const code = await run(ws, configPath, ["crash"]);
      assert.equal(code, 3);
      assert.equal(readAdopted(configPath), undefined);
    } finally {
      await killAll(ws);
    }
  });
});

test("supervisor: 記録が在る時の通常の起動は記録を書き換えない", async () => {
  await withWs(async (ws, configPath) => {
    try {
      writeAdopted(configPath, { spec: "bantou@9.9.9", version: "9.9.9" });
      const before = await readFile(adoptedPath(configPath), "utf8");
      assert.equal(await run(ws, configPath, ["exit:0"]), 0);
      assert.equal(await readFile(adoptedPath(configPath), "utf8"), before);
    } finally {
      await killAll(ws);
    }
  });
});

test("supervisor: 更新（子だけ入れ替え）の子が ready になったら、その固定 spec を採用版にする", async () => {
  await withWs(async (ws, configPath) => {
    try {
      assert.equal(await run(ws, configPath, ["update:specB", "exit:0"]), 0);
      assert.deepEqual((await starts(ws)).map((s) => s.mode), ["update:specB", "exit:0"]);
      assert.deepEqual({ spec: readAdopted(configPath)?.spec, version: readAdopted(configPath)?.version }, { spec: "specB", version: "v-specB" });
    } finally {
      await killAll(ws);
    }
  });
});

test("supervisor: 更新の子が起動に失敗したら巻き戻し、採用版は旧版のまま", async () => {
  await withWs(async (ws, configPath) => {
    try {
      assert.equal(await run(ws, configPath, ["update:specB", "crash", "exit:0"]), 0);
      assert.deepEqual((await starts(ws)).map((s) => s.mode), ["update:specB", "crash", "exit:0"]);
      assert.equal(JSON.parse(await readFile(join(ws, "update.json"), "utf8")).state, "failed");
      assert.equal(readAdopted(configPath)?.spec, "bantou@0.0.0-test");
    } finally {
      await killAll(ws);
    }
  });
});

test("supervisor: 引き継ぎの成功で、新 supervisor が自分の版を採用版にする", async () => {
  await withWs(async (ws, configPath) => {
    try {
      assert.equal(await run(ws, configPath, ["update:specB", "serve"], "good"), 0);
      await until("採用版が新版になる", () => readAdopted(configPath)?.version === "next-specB");
      assert.equal(readAdopted(configPath)?.spec, "bantou@next-specB");
      const lock = readLock(ws);
      assert.ok(lock);
      process.kill(lock.pid, "SIGTERM");
      await until("新 supervisor の終了", () => !isAlive(lock.pid));
    } finally {
      await killAll(ws);
    }
  });
});

test("supervisor: 引き継ぎの失敗では巻き戻し、採用版は旧版のまま", async () => {
  await withWs(async (ws, configPath) => {
    try {
      assert.equal(await run(ws, configPath, ["update:specB", "exit:0"], "crash-early"), 0);
      assert.equal(JSON.parse(await readFile(join(ws, "update.json"), "utf8")).state, "failed");
      assert.equal(readAdopted(configPath)?.spec, "bantou@0.0.0-test");
    } finally {
      await killAll(ws);
    }
  });
});

test("launcher: superviseCommand が在れば selfBin でなくそれで supervisor を起動する", async () => {
  await withWs(async (ws, configPath) => {
    try {
      const code = await runLauncher({
        configPath,
        selfBin: "/nonexistent/bantou.mjs",
        superviseCommand: { cmd: process.execPath, args: [fakeSupervise, "--config", configPath] },
        pollMs: 50,
        log: () => {},
        env: { ...process.env, FAKE_WS: ws, FAKE_PLAN: JSON.stringify(["exit:0"]) },
      });
      assert.equal(code, 0);
      assert.equal((await starts(ws)).length, 1);
      assert.equal(readAdopted(configPath)?.spec, "bantou@sup-1");
    } finally {
      await killAll(ws);
    }
  });
});

test("supervisor: to（版）の無い restart は拒否し、採用版を変えず直前の版で続ける", async () => {
  await withWs(async (ws, configPath) => {
    try {
      writeAdopted(configPath, { spec: "bantou@9.9.9", version: "9.9.9" });
      const before = await readFile(adoptedPath(configPath), "utf8");
      const p = run(ws, configPath, ["update-no-to:specB", "serve"]);
      await until("2 本目の子", async () => (await starts(ws)).length === 2);
      await until("2 本目が ready", async () => {
        const r = await readFile(join(ws, "server.ready"), "utf8").catch(() => "");
        return r !== "" && JSON.parse(r).pid === (await starts(ws))[1].pid;
      });
      const s = (await starts(ws)) as Array<{ pid: number; mode: string; spec?: string }>;
      assert.equal(s[1].spec, "null", "specB では起動せず、直前の版（自分）で起動する");
      const f = JSON.parse(await readFile(join(ws, "update.json"), "utf8"));
      assert.equal(f.state, "failed");
      assert.match(f.error, /to（版）が無い/);
      assert.equal(await readFile(adoptedPath(configPath), "utf8"), before, "採用版は変えない");
      process.emit("SIGTERM");
      assert.equal(await p, 0);
    } finally {
      await killAll(ws);
    }
  });
});
