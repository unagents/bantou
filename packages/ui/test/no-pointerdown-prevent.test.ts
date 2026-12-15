import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// WebKit は pointerdown の preventDefault が付いた釦で tap の click が来ない。focus を奪わない為には mousedown.prevent だけを使う。
const files = ["components/conversation/Composer.vue", "components/conversation/ImageBig.vue", "components/conversation/MessageUser.vue"];
for (const f of files) {
  test(`${f} に pointerdown/touchstart の preventDefault が無い`, () => {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    expect(src).not.toMatch(/@(pointerdown|touchstart)\.[a-z.]*prevent/);
    expect(src).not.toMatch(/(pointerdown|touchstart)[^\n]*preventDefault/);
  });
}
