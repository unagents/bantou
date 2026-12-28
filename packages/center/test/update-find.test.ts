// Linux の更新の取得後の検証（docs/ops/update-contract.md 7.1）: 署名 → manifest → 対象の arch・版 → artifact の順で確かめ、
// どれか 1 つでも NG なら更新を始めない事を、通る場合と対照して確かめる。
// 鍵は test の実行時に作る使い捨て。秘密鍵は repo に置かない。
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFindUpdate } from "../src/update-find.js";
import { createLinuxUpdateControl, type LinuxUpdateResponse } from "../src/update-linux.js";
import { MANIFEST_NAME, MANIFEST_SIGNATURE_NAME } from "../src/update-manifest.js";

interface Key {
  pubkey: string;
  sign(data: Uint8Array): string;
}

/** Tauri updater 署名（minisign 形式を base64 で包んだもの）を作る、使い捨ての鍵。 */
function makeKey(): Key {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const id = randomBytes(8);
  const wrap = (lines: string[]) => Buffer.from(lines.join("\n") + "\n").toString("base64");
  return {
    pubkey: wrap(["untrusted comment: test key", Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64")]),
    sign(data) {
      const sig = sign(null, createHash("blake2b512").update(data).digest(), privateKey);
      const trusted = "timestamp:0\tfile:manifest.json";
      const global = sign(null, Buffer.concat([sig, Buffer.from(trusted)]), privateKey);
      return wrap([
        "untrusted comment: test signature",
        Buffer.concat([Buffer.from("ED"), id, sig]).toString("base64"),
        `trusted comment: ${trusted}`,
        global.toString("base64"),
      ]);
    },
  };
}

const NEXT = "0.2.0";
const NAME = `bantou-center-${NEXT}-linux-x64`;
const ARTIFACT = Buffer.from("#!/bin/sh\necho bantou-center 0.2.0\n");
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

function manifestOf(): Buffer {
  const m = {
    version: NEXT,
    commit: "0123456789abcdef0123456789abcdef01234567",
    files: [{ os: "linux", arch: "x64", filename: NAME, sha256: sha(ARTIFACT), size: ARTIFACT.length }],
  };
  return Buffer.from(JSON.stringify(m, null, 2) + "\n");
}

/** dir に置く物。null は「置かない」。 */
interface Stage {
  key: Key;
  /** center が持っている公開鍵。 */
  pubkey: string;
  manifest: Buffer;
  signature: string | null;
  artifact: Buffer | null;
}

function put(dir: string, s: Stage): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, MANIFEST_NAME), s.manifest);
  rmSync(join(dir, MANIFEST_SIGNATURE_NAME), { force: true });
  if (s.signature !== null) writeFileSync(join(dir, MANIFEST_SIGNATURE_NAME), s.signature);
  rmSync(join(dir, NAME), { force: true });
  if (s.artifact !== null) writeFileSync(join(dir, NAME), s.artifact);
}

function good(): Stage {
  const key = makeKey();
  const manifest = manifestOf();
  return { key, pubkey: key.pubkey, manifest, signature: key.sign(manifest), artifact: ARTIFACT };
}

interface Outcome {
  check: LinuxUpdateResponse;
  start: LinuxUpdateResponse;
  launched: string[][];
  incoming: string;
}

/** 置く → check → start。入れ替え役は起こさず、起こそうとした引数だけ記録する。 */
async function attempt(change?: (s: Stage) => void, opts: { arch?: string; current?: string } = {}): Promise<Outcome> {
  const root = mkdtempSync(join(tmpdir(), "update-find-"));
  try {
    const s = good();
    change?.(s);
    const incoming = join(root, "incoming");
    put(incoming, s);
    const current = opts.current ?? "0.1.0";
    const launched: string[][] = [];
    const control = createLinuxUpdateControl({
      appVersion: current,
      script: "/nonexistent/update-center-linux.sh",
      stateDir: join(root, "state"),
      findUpdate: createFindUpdate({ pubkey: s.pubkey, dir: incoming, os: "linux", arch: opts.arch ?? "x64", currentVersion: current }),
      launch: async (_script, args) => {
        launched.push(args);
        return { exited: Promise.resolve(0) };
      },
      alive: () => false,
    });
    const check = await control.handle({ op: "check" });
    const start = await control.handle({ op: "start", version: NEXT });
    return { check, start, launched, incoming };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function refusal(r: LinuxUpdateResponse): { code: string; message: string } {
  assert.equal(r.ok, false);
  return r as { ok: false; code: string; message: string };
}

/** 検証 NG: check は failed で理由を返し、start は not_checked で、入れ替え役は起きない。 */
function assertNotStarted(o: Outcome, reason: RegExp): void {
  const c = refusal(o.check);
  assert.equal(c.code, "failed");
  assert.match(c.message, reason);
  assert.equal(refusal(o.start).code, "not_checked");
  assert.deepEqual(o.launched, []);
}

test("対照: 全部正しければ check が通り、start は検証した binary と sha256 で入れ替え役を起こす", async () => {
  const o = await attempt();
  assert.deepEqual(o.check.ok, true);
  assert.deepEqual(o.start, { ok: true });
  assert.deepEqual(o.launched, [["apply", "--version", NEXT, "--binary", join(o.incoming, NAME), "--sha256", sha(ARTIFACT)]]);
});

test("署名の後で manifest を 1 byte 変えると始めない", async () => {
  const o = await attempt((s) => {
    s.manifest = Buffer.from(s.manifest.toString("utf8").replace("0123456789abcdef", "1123456789abcdef"));
  });
  assertNotStarted(o, /manifest の署名が合わない/);
});

test("持っている公開鍵と違う鍵の署名では始めない", async () => {
  const o = await attempt((s) => {
    s.signature = makeKey().sign(s.manifest);
  });
  assertNotStarted(o, /署名の鍵が、持っている公開鍵と違う/);
});

test("署名の file が無ければ始めない", async () => {
  const o = await attempt((s) => {
    s.signature = null;
  });
  assertNotStarted(o, /manifest か署名を読めない/);
});

test("署名の形が崩れていれば始めない", async () => {
  const o = await attempt((s) => {
    s.signature = "AAAA";
  });
  assertNotStarted(o, /署名を検証できない/);
});

test("順序: 署名が NG なら、manifest の中身を読む前に止まる", async () => {
  const o = await attempt((s) => {
    s.manifest = Buffer.from("JSON でない");
  });
  assertNotStarted(o, /manifest の署名が合わない/);
});

test("署名が正しくても、manifest が契約の形でなければ始めない", async () => {
  const o = await attempt((s) => {
    s.manifest = Buffer.from("JSON でない");
    s.signature = s.key.sign(s.manifest);
  });
  assertNotStarted(o, /manifest が JSON でない/);
});

test("manifest に自分の arch の file が無ければ始めない（artifact より先に見る）", async () => {
  const o = await attempt(
    (s) => {
      s.artifact = null;
    },
    { arch: "arm64" },
  );
  assertNotStarted(o, /linux\/arm64 の file が無い/);
});

test("版が今と同じなら始めない", async () => {
  assertNotStarted(await attempt(undefined, { current: NEXT }), /より新しくない/);
});

test("版が今より古ければ始めない", async () => {
  assertNotStarted(await attempt(undefined, { current: "0.3.0" }), /より新しくない/);
});

test("今の版を読めなければ始めない", async () => {
  assertNotStarted(await attempt(undefined, { current: "dev" }), /今の版（dev）を読めない/);
});

test("artifact の byte 数が manifest と違えば始めない", async () => {
  const o = await attempt((s) => {
    s.artifact = Buffer.concat([ARTIFACT, Buffer.from("x")]);
  });
  assertNotStarted(o, /byte 数が manifest と違う/);
});

test("artifact の sha256 が manifest と違えば始めない（byte 数は同じ）", async () => {
  const o = await attempt((s) => {
    const b = Buffer.from(ARTIFACT);
    b[b.length - 2] = b[b.length - 2] ^ 1;
    s.artifact = b;
  });
  assertNotStarted(o, /sha256 が manifest と違う/);
});

test("artifact が無ければ始めない", async () => {
  const o = await attempt((s) => {
    s.artifact = null;
  });
  assertNotStarted(o, /が無い/);
});

test("artifact が symlink なら始めない", async () => {
  const root = mkdtempSync(join(tmpdir(), "update-find-"));
  try {
    const s = good();
    s.artifact = null;
    const incoming = join(root, "incoming");
    put(incoming, s);
    writeFileSync(join(root, "real"), ARTIFACT);
    symlinkSync(join(root, "real"), join(incoming, NAME));
    const find = createFindUpdate({ pubkey: s.pubkey, dir: incoming, os: "linux", arch: "x64", currentVersion: "0.1.0" });
    await assert.rejects(find(), /通常の file でない/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("一度通った後の check が NG なら、前の候補では始めない", async () => {
  const root = mkdtempSync(join(tmpdir(), "update-find-"));
  try {
    const s = good();
    const incoming = join(root, "incoming");
    put(incoming, s);
    const launched: string[][] = [];
    const control = createLinuxUpdateControl({
      appVersion: "0.1.0",
      script: "/nonexistent/update-center-linux.sh",
      stateDir: join(root, "state"),
      findUpdate: createFindUpdate({ pubkey: s.pubkey, dir: incoming, os: "linux", arch: "x64", currentVersion: "0.1.0" }),
      launch: async (_script, args) => {
        launched.push(args);
        return { exited: Promise.resolve(0) };
      },
      alive: () => false,
    });
    assert.equal((await control.handle({ op: "check" })).ok, true);
    s.artifact = Buffer.concat([ARTIFACT, Buffer.from("x")]);
    put(incoming, s);
    assert.equal(refusal(await control.handle({ op: "check" })).code, "failed");
    assert.equal(refusal(await control.handle({ op: "start", version: NEXT })).code, "not_checked");
    assert.deepEqual(launched, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
