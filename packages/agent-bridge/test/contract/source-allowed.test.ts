// 取得してよい URL の判定（Bantou のカタログ共通。Center の配置と Server の準備が使う）。
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isAllowedSourceUrl } from "../../src/contract/index.ts";

const ALLOWED = ["https://example.test/demo/versions.json"];

describe("isAllowedSourceUrl", () => {
  it("許した URL と同じ origin の https は通す（path・query は問わない）", () => {
    assert.ok(isAllowedSourceUrl("https://example.test/demo/1.0.0/a.tar.gz", ALLOWED));
    assert.ok(isAllowedSourceUrl("https://example.test/other?x=1", ALLOWED));
    assert.ok(isAllowedSourceUrl("https://example.test:443/demo/a.tar.gz", ALLOWED));
  });

  it("別の origin（host・port・subdomain）は断る", () => {
    assert.ok(!isAllowedSourceUrl("https://cdn.test/x/a.tar.gz", ALLOWED));
    assert.ok(!isAllowedSourceUrl("https://example.test:8443/demo/a.tar.gz", ALLOWED));
    assert.ok(!isAllowedSourceUrl("https://sub.example.test/demo/a.tar.gz", ALLOWED));
    assert.ok(!isAllowedSourceUrl("https://example.test.evil.test/demo/a.tar.gz", ALLOWED));
  });

  it("https 以外・userinfo つき（空の userinfo も）・URL でない物は断る", () => {
    assert.ok(!isAllowedSourceUrl("http://example.test/demo/a.tar.gz", ALLOWED));
    assert.ok(!isAllowedSourceUrl("file:///etc/passwd", ALLOWED));
    assert.ok(!isAllowedSourceUrl("https://user:pw@example.test/demo/a.tar.gz", ALLOWED));
    assert.ok(!isAllowedSourceUrl("https://user@example.test/demo/a.tar.gz", ALLOWED));
    assert.ok(!isAllowedSourceUrl("https://@example.test/demo/a.tar.gz", ALLOWED));
    assert.ok(!isAllowedSourceUrl("not a url", ALLOWED));
    assert.ok(!isAllowedSourceUrl("", ALLOWED));
  });

  it("許す側: 空なら全て断る。不正な URL・https でない URL は許す origin にならない", () => {
    assert.ok(!isAllowedSourceUrl("https://example.test/a", []));
    assert.ok(!isAllowedSourceUrl("https://example.test/a", ["not a url", "http://example.test/"]));
    assert.ok(isAllowedSourceUrl("https://example.test/a", ["not a url", "https://example.test/"]));
  });
});
