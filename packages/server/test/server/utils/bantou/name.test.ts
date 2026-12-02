import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { buildServerName, nameKey, readMachineId, resolveServerName } from "../../../../server/utils/bantou/name";
import { NAME_PREFIX_PATTERN, assertNamePrefix } from "../../../../server/utils/bantou/config";
import * as binName from "../../../../bin/name.mjs";
import { messengerEnv, prepareServe } from "../../../../bin/serve.mjs";

const sha10 = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 10);

test("nameKey: sha256('bantou-name/v1:' + 小文字・前後の空白を除いた ID) の hex の先頭 10 桁", () => {
  assert.equal(nameKey("abc123"), sha10("bantou-name/v1:abc123"));
  assert.equal(nameKey("  ABC123\n"), sha10("bantou-name/v1:abc123"));
  assert.equal(nameKey("ABC123").length, 10);
  assert.match(nameKey("x"), /^[0-9a-f]{10}$/);
  assert.notEqual(nameKey("a"), nameKey("b"));
});

test("nameKey: 空の ID は投げる", () => {
  assert.throws(() => nameKey(""), /空/);
  assert.throws(() => nameKey(" \n"), /空/);
});

test("buildServerName: [<prefix>-]bantou-server-<key>", () => {
  const key = nameKey("m1");
  assert.equal(buildServerName("m1"), `bantou-server-${key}`);
  assert.equal(buildServerName("m1", "prod"), `prod-bantou-server-${key}`);
  assert.equal(buildServerName("m1", "a1b2c3d4e5f6g7h8"), `a1b2c3d4e5f6g7h8-bantou-server-${key}`);
});

test("buildServerName: prefix は英小文字・数字 1〜16 文字", () => {
  for (const bad of ["", "Prod", "a-b", "a_b", "a b", "a".repeat(17)]) {
    assert.throws(() => buildServerName("m1", bad), /prefix/, JSON.stringify(bad));
  }
});

test("readMachineId: この host で読めるか、読めなければ投げる（darwin は ioreg が無ければ投げる）", () => {
  let id: string | undefined;
  try {
    id = readMachineId("linux");
  } catch (e) {
    assert.match((e as Error).message, /機械の ID を読めない/);
  }
  if (id !== undefined) assert.ok(id.trim().length > 0);
  if (process.platform !== "darwin") assert.throws(() => readMachineId("darwin"), /機械の ID を読めない/);
});

test("名前の算法は 1 か所（bin/name.mjs）: server の TS 側は同じ関数を使い、値も食い違わない", () => {
  assert.equal(nameKey, binName.nameKey);
  assert.equal(buildServerName, binName.buildServerName);
  assert.equal(resolveServerName, binName.resolveServerName);
  assert.equal(readMachineId, binName.readMachineId);
  assert.equal(assertNamePrefix, binName.assertNamePrefix);
  assert.equal(NAME_PREFIX_PATTERN, binName.NAME_PREFIX_PATTERN);
  for (const id of ["abc123", "  ABC123\n", "4c4c4544-0042-3510-8051-b4c04f4e4d32"]) {
    assert.equal(binName.buildServerName(id, "p1"), `p1-bantou-server-${sha10("bantou-name/v1:" + id.trim().toLowerCase())}`);
  }
});

test("prepareServe（bin の --serve の経路）: 名前は TS 側と同じ値。prefix は --name-prefix が config より優先、summary は <hostname> <workspace>", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-serve-prep-"));
  try {
    const configPath = join(dir, "config.json");
    const ws = join(dir, "ws");
    await writeFile(configPath, JSON.stringify({ workspace: ws, namePrefix: "cfg" }));
    const m = () => "machine-x";
    const a = prepareServe({ configPath, workspace: ws, machineId: m });
    assert.equal(a.name, resolveServerName({ machineId: m, configPrefix: "cfg" }));
    assert.equal(a.name, `cfg-bantou-server-${nameKey("machine-x")}`);
    assert.equal(a.summary, `${hostname()} ${ws}`);
    assert.deepEqual(messengerEnv(a), { NUXT_MESSENGER_NAME: a.name, NUXT_MESSENGER_SUMMARY: a.summary });
    assert.equal(prepareServe({ configPath, workspace: ws, machineId: m, optionPrefix: "opt" }).name, `opt-bantou-server-${nameKey("machine-x")}`);
    await writeFile(configPath, JSON.stringify({ workspace: ws }));
    assert.equal(prepareServe({ configPath, workspace: ws, machineId: m }).name, `bantou-server-${nameKey("machine-x")}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("prepareServe: 機械の ID が読めない・prefix が不正・config が読めない時は投げる（起動しない）", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-serve-prep-bad-"));
  try {
    const configPath = join(dir, "config.json");
    const ws = join(dir, "ws");
    await writeFile(configPath, JSON.stringify({ workspace: ws }));
    const noId = () => {
      throw new Error("機械の ID を読めない（テスト）");
    };
    assert.throws(() => prepareServe({ configPath, workspace: ws, machineId: noId }), /機械の ID を読めない/);
    assert.throws(() => prepareServe({ configPath, workspace: ws, machineId: () => "m", optionPrefix: "Bad" }), /--name-prefix は英小文字・数字 1〜16 文字/);
    await writeFile(configPath, JSON.stringify({ workspace: ws, namePrefix: "a-b" }));
    assert.throws(() => prepareServe({ configPath, workspace: ws, machineId: () => "m" }), /namePrefix.*英小文字・数字 1〜16 文字/);
    assert.throws(() => prepareServe({ configPath: join(dir, "none.json"), workspace: ws, machineId: () => "m" }), /config を読めない/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
