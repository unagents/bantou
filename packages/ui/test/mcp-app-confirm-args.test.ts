import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { mcpAppArgsForConfirm } from "../api/mcp-app-util";

describe("mcpAppArgsForConfirm: 確認画面用の引数伏せ表示", () => {
  test("目印 DUMMY-REDACT-TOKEN-XXXX を token という key に入れると出力に目印が含まれず、url は出力に残る", () => {
    const marker = "DUMMY-REDACT-TOKEN-XXXX";
    const url = "https://example.com/api/register";
    const text = mcpAppArgsForConfirm({ token: marker, url });
    assert.ok(!text.includes(marker), "出力に目印が含まれてはいけない");
    assert.ok(text.includes(url), "url は出力に残る必要がある");
    assert.ok(text.includes("（非表示）"), "伏せ文字が含まれる必要がある");
  });

  test("入れ子と配列の中の secret も伏せる", () => {
    const marker = "DUMMY-REDACT-TOKEN-XXXX";
    const input = {
      nested: { secret: marker, publicName: "demo" },
      list: [{ secret: marker }, { harmless: "ok" }],
    };
    const text = mcpAppArgsForConfirm(input);
    assert.ok(!text.includes(marker));
    assert.ok(text.includes("demo"));
    assert.ok(text.includes("harmless"));
    assert.ok(text.includes("ok"));
    const parsed = JSON.parse(text);
    assert.equal(parsed.nested.secret, "（非表示）");
    assert.equal(parsed.list[0].secret, "（非表示）");
  });

  test("各種秘密キー名（大文字小文字区別なし）を伏せる", () => {
    const input = {
      password: "val1",
      Passwd: "val2",
      apiKey: "val3",
      api_key: "val4",
      "api-key": "val5",
      "api key": "val6",
      Authorization: "val7",
      clientCredential: "val8",
      sessionCookie: "val9",
      privateKey: "val10",
      private_key: "val11",
    };
    const text = mcpAppArgsForConfirm(input);
    for (let i = 1; i <= 11; i++) {
      assert.ok(!text.includes(`val${i}`));
    }
    const parsed = JSON.parse(text);
    for (const k of Object.keys(input)) {
      assert.equal(parsed[k], "（非表示）");
    }
  });

  test("schema の format password や writeOnly true の property は key 名が秘密らしくなくても伏せる", () => {
    const schema = {
      type: "object",
      properties: {
        pin: { type: "string", format: "password" },
        writeOnlyField: { type: "string", writeOnly: true },
        normalField: { type: "string" },
      },
    };
    const args = {
      pin: "SECRET-PIN-9999",
      writeOnlyField: "SECRET-WRITE-ONLY",
      normalField: "visible-value",
    };
    const text = mcpAppArgsForConfirm(args, schema);
    assert.ok(!text.includes("SECRET-PIN-9999"));
    assert.ok(!text.includes("SECRET-WRITE-ONLY"));
    assert.ok(text.includes("visible-value"));
    const parsed = JSON.parse(text);
    assert.equal(parsed.pin, "（非表示）");
    assert.equal(parsed.writeOnlyField, "（非表示）");
    assert.equal(parsed.normalField, "visible-value");
  });

  test("args が undefined・null・object でない値でも例外にならない", () => {
    assert.equal(mcpAppArgsForConfirm(undefined), "{}");
    assert.equal(mcpAppArgsForConfirm(null), "{}");
    assert.equal(mcpAppArgsForConfirm("primitive-string"), JSON.stringify("primitive-string", null, 2));
    assert.equal(mcpAppArgsForConfirm(12345), "12345");
    assert.equal(mcpAppArgsForConfirm(true), "true");
  });

  test("循環参照や深い入れ子でも例外にならない", () => {
    const circular: Record<string, unknown> = { name: "safe" };
    circular.self = circular;
    const text = mcpAppArgsForConfirm(circular);
    assert.ok(text.includes("[Circular]"));

    let deep: Record<string, unknown> = { leaf: "val" };
    for (let i = 0; i < 40; i++) {
      deep = { next: deep };
    }
    const deepText = mcpAppArgsForConfirm(deep);
    assert.ok(deepText.includes("（省略）"));
  });
});
