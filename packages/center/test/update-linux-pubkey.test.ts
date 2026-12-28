// Linux の更新の公開鍵の経路（docs/ops/update-contract.md 8.9）: 埋め込みの値の受け方と、release から取る条件（公開鍵・版・arch）を確かめる。
// network は使わない（取得の関数は作るだけで、呼ばない）。公開鍵は fixture の値で、本番の鍵ではない。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { linuxUpdateOptions } from "../src/update-linux.js";
import { updatePubkey } from "../src/version.js";

const FIXTURE_PUBKEY = Buffer.from("fixture の公開鍵（本番の鍵ではない）").toString("base64");

test("updatePubkey: base64 の 1 行だけを受ける", () => {
  assert.equal(updatePubkey({ envValue: FIXTURE_PUBKEY }), FIXTURE_PUBKEY);
  assert.equal(updatePubkey({ envValue: "QUJD" }), "QUJD");
  for (const v of [undefined, "", "QUJD\nQUJD", "QUJD QUJD", "鍵", "=QUJD", "A".repeat(4097)]) {
    assert.equal(updatePubkey({ envValue: v }), undefined, String(v).slice(0, 20));
  }
});

function wire(over: { appVersion?: string; pubkey?: string | undefined; arch?: string | undefined }): { logs: string[]; check: () => Promise<Record<string, unknown>>; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "bantou-ulp-"));
  const logs: string[] = [];
  const o = linuxUpdateOptions({
    appVersion: over.appVersion ?? "1.2.3",
    centerStateDir: dir,
    platform: "linux",
    env: { BANTOU_UPDATE_SCRIPT: "/x/s.sh" },
    exists: () => true,
    pubkey: over.pubkey,
    arch: over.arch,
    log: (m) => logs.push(m),
  });
  assert.ok(o.request, "request が返る");
  return { logs, check: () => o.request!({ op: "check" }, 1000), done: () => rmSync(dir, { recursive: true, force: true }) };
}

const noFetchLog = (logs: string[]): string | undefined => logs.find((m) => m.includes("release から取らない"));

test("公開鍵が無ければ release から取らず、check は断られる", async () => {
  const w = wire({ pubkey: undefined, arch: "x64" });
  try {
    assert.ok(noFetchLog(w.logs)?.includes("公開鍵が埋め込まれていない"), w.logs.join(" / "));
    const chk = await w.check();
    assert.equal(chk.ok, false);
  } finally {
    w.done();
  }
});

test("今の版が分からなければ release から取らず、check は断られる", async () => {
  const w = wire({ appVersion: "不明", pubkey: FIXTURE_PUBKEY, arch: "x64" });
  try {
    assert.ok(noFetchLog(w.logs)?.includes("今の版が分からない"), w.logs.join(" / "));
    const chk = await w.check();
    assert.equal(chk.ok, false);
  } finally {
    w.done();
  }
});

test("対象でない arch なら release から取らず、check は断られる", async () => {
  // linux-arm64 は実機で未検証なので、対象でない arch として断る。
  for (const arch of [undefined, "ia32", "riscv64", "arm64"]) {
    const w = wire({ pubkey: FIXTURE_PUBKEY, arch });
    try {
      assert.ok(noFetchLog(w.logs)?.includes("対象でない arch"), w.logs.join(" / "));
      const chk = await w.check();
      assert.equal(chk.ok, false);
    } finally {
      w.done();
    }
  }
});

test("公開鍵・版・arch が揃えば、release から取らないという記録は出ない", () => {
  for (const arch of ["x64"]) {
    const w = wire({ pubkey: FIXTURE_PUBKEY, arch });
    try {
      assert.equal(noFetchLog(w.logs), undefined, w.logs.join(" / "));
    } finally {
      w.done();
    }
  }
});
