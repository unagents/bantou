import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

// WebKit は pointerdown の preventDefault が付いた釦で tap の click が来ない。focus を奪わない為には mousedown.prevent だけを使う。
const files = ["components/conversation/Composer.vue", "components/conversation/ImageBig.vue", "components/conversation/MessageUser.vue"];
for (const f of files) {
  test(`${f} に pointerdown/touchstart の preventDefault が無い`, () => {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /@(pointerdown|touchstart)\.[a-z.]*prevent/);
    assert.doesNotMatch(src, /(pointerdown|touchstart)[^\n]*preventDefault/);
  });
}
