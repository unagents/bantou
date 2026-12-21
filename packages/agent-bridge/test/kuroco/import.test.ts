import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Kuroco } from "@kuroco/contract";
import { createKuroco } from "@kuroco/runtime";

// 取り込みの確かめ: createKuroco を呼んでも通信せず、プラグインのコードも実行せず、store も作らない。
test("createKuroco は呼んだだけでは通信・コード実行・store 作成をしない", () => {
  const dir = join(import.meta.dirname, ".kuroco-never-created");
  let resolved = 0;
  const kuroco: Kuroco = createKuroco({
    store: { dir, limits: { maxVersionListBytes: 1, maxArchiveBytes: 1, maxExtractedBytes: 1, maxEntries: 1 } },
    resolveSourceAccess: () => { resolved++; return { allowed: false }; },
    log: () => {},
  });
  assert.equal(typeof kuroco.inspectSource, "function");
  assert.equal(typeof kuroco.preparePlugin, "function");
  assert.equal(typeof kuroco.listModels, "function");
  assert.equal(typeof kuroco.createAgent, "function");
  assert.equal(resolved, 0);
  assert.equal(existsSync(dir), false);
});
