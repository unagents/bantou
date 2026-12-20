import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { formatJaiContextTokens, jaiContextAccessibleName, jaiContextLabel, jaiContextView, jaiMeasuredTokens } from "../composables/jaiContext";

describe("JAI context format", () => {
  test("compacts by 1,000 with at most one decimal and no trailing .0", () => {
    assert.equal(formatJaiContextTokens(0), "0K");
    assert.equal(formatJaiContextTokens(500), "0.5K");
    assert.equal(formatJaiContextTokens(999), "1K");
    assert.equal(formatJaiContextTokens(1_000), "1K");
    assert.equal(formatJaiContextTokens(1_049), "1K");
    assert.equal(formatJaiContextTokens(1_050), "1.1K");
    assert.equal(formatJaiContextTokens(12_440), "12.4K");
    assert.equal(formatJaiContextTokens(12_450), "12.5K");
    assert.equal(formatJaiContextTokens(999_949), "999.9K");
    assert.equal(formatJaiContextTokens(999_950), "1000K");
  });

  test("missing or invalid values stay empty and are not replaced with 0", () => {
    for (const value of [null, undefined, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, "12440", "0"]) {
      assert.equal(jaiMeasuredTokens(value), null);
      assert.equal(formatJaiContextTokens(value), null);
      assert.equal(jaiContextLabel(value), null);
    }
  });

  test("label and accessible name keep the measured count", () => {
    assert.equal(jaiContextLabel(12_440), "ctx 12.4K");
    assert.equal(jaiContextAccessibleName(12_440), "JAIの直近の入力: 12,440トークン");
    assert.equal(jaiContextAccessibleName(0), "JAIの直近の入力: 0トークン");
  });

  test("view is empty unless the window and percent are both absent", () => {
    const ok = jaiContextView({ usedTokens: 12_440, windowTokens: null, percent: null });
    assert.equal(ok?.label, "ctx 12.4K");
    assert.equal(ok?.name, "JAIの直近の入力: 12,440トークン");
    assert.equal(jaiContextView({ usedTokens: 12_440, windowTokens: 200_000, percent: null }), null);
    assert.equal(jaiContextView({ usedTokens: 12_440, windowTokens: null, percent: 12 }), null);
    assert.equal(jaiContextView({ usedTokens: 1.5, windowTokens: null, percent: null }), null);
    assert.equal(jaiContextView(null), null);
  });
});

describe("Claude / Codex format is unchanged", () => {
  // ContextUsage.vue's non-JAI path (the compact() + label rules); read the source so a change is caught.
  const src = readFileSync(new URL("../components/ContextUsage.vue", import.meta.url), "utf8");
  test("compact() and the Claude / Codex label lines are kept as before", () => {
    assert.ok(src.includes("if (n >= 1000) return `${Math.round((n / 1000) * 10) / 10}k`;"));
    assert.ok(src.includes("return `ctx ${compact(u.usedTokens)}`;"));
    assert.ok(src.includes("return `ctx ${Math.round(u.percent)}% ${compact(u.usedTokens)}/${compact(u.windowTokens)}`;"));
    assert.ok(src.includes("const WARN_PERCENT = 80;"));
  });
  test("JAI formatting is separate from Claude's lowercase k", () => {
    assert.equal(jaiContextLabel(84_000), "ctx 84K");
    assert.notEqual(jaiContextLabel(84_000), "ctx 84k");
  });
});
