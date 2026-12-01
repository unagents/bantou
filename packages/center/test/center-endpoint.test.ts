import assert from "node:assert/strict";
import { test } from "node:test";
import { isCenterEndpoint } from "@agent-hand/bantou-protocol";
import { centerEndpointOf, collectHosts, describeEndpoint, sameEndpoint, type Interfaces } from "../src/center-endpoint.js";

const IFACES: Interfaces = () => ({
  lo0: [
    { address: "127.0.0.1", family: "IPv4", internal: true },
    { address: "::1", family: "IPv6", internal: true },
  ],
  utun4: [{ address: "100.64.0.9", family: "IPv4", internal: false }],
  en0: [
    { address: "fe80::1c2d:3e4f:5a6b:7c8d", family: "IPv6", internal: false },
    { address: "192.168.1.200", family: "IPv4", internal: false },
    { address: "2001:db8::200", family: "IPv6", internal: false },
    { address: "fd12:3456::200", family: "IPv6", internal: false },
  ],
  bridge0: [{ address: "169.254.10.20", family: "IPv4", internal: false }],
  en5: [{ address: "10.0.0.7", family: 4, internal: false }],
});

test("collectHosts: wildcard の bind は interface から集める。loopback・link-local を除き、LAN の private address が先、その他が後", () => {
  // 0.0.0.0 は IPv4 だけ
  assert.deepEqual(collectHosts({ bind: "0.0.0.0", interfaces: IFACES }), ["192.168.1.200", "10.0.0.7", "100.64.0.9"]);
  // :: は両方の family
  assert.deepEqual(collectHosts({ bind: "::", interfaces: IFACES }), ["192.168.1.200", "fd12:3456::200", "10.0.0.7", "100.64.0.9", "2001:db8::200"]);
  assert.deepEqual(collectHosts({ bind: "[::]", interfaces: IFACES }), collectHosts({ bind: "::", interfaces: IFACES }));
  assert.deepEqual(collectHosts({ bind: "0.0.0.0", interfaces: () => ({}) }), []);
});

test("collectHosts: 特定の address の bind はその 1 個。loopback の bind は interface からは 0 個", () => {
  assert.deepEqual(collectHosts({ bind: "192.168.1.9", interfaces: IFACES }), ["192.168.1.9"]);
  assert.deepEqual(collectHosts({ bind: "[fd00::5]", interfaces: IFACES }), ["fd00::5"]);
  for (const bind of ["127.0.0.1", "localhost", "::1", "[::1]"]) assert.deepEqual(collectHosts({ bind, interfaces: IFACES }), [], bind);
});

test("collectHosts: publicHost（手で足す候補）は先頭に足すだけ。他の候補は消さない。重複は 1 個。無くても動く", () => {
  assert.deepEqual(collectHosts({ bind: "0.0.0.0", publicHost: "center.example", interfaces: IFACES }), ["center.example", "192.168.1.200", "10.0.0.7", "100.64.0.9"]);
  // desktop が「接続設定の IP」（Tailscale の IP）を publicHost に書いている形: LAN の IP も候補に残る
  assert.deepEqual(collectHosts({ bind: "0.0.0.0", publicHost: "100.64.0.9", interfaces: IFACES }), ["100.64.0.9", "192.168.1.200", "10.0.0.7"]);
  assert.deepEqual(collectHosts({ bind: "127.0.0.1", publicHost: "10.0.0.5", interfaces: IFACES }), ["10.0.0.5"]);
});

test("centerEndpointOf: hosts・port・派生 token。候補が 0 個なら undefined。protocol の guard を通る", () => {
  const c = centerEndpointOf({ bind: "0.0.0.0", port: 7910, workerToken: "derived", interfaces: IFACES });
  assert.deepEqual(c, { hosts: ["192.168.1.200", "10.0.0.7", "100.64.0.9"], port: 7910, token: "derived" });
  assert.ok(isCenterEndpoint(c));
  assert.equal(centerEndpointOf({ bind: "127.0.0.1", port: 7910, workerToken: "derived", interfaces: IFACES }), undefined);
  assert.equal(centerEndpointOf({ bind: "0.0.0.0", port: 7910, workerToken: "derived", interfaces: () => ({}) }), undefined);
});

test("centerEndpointOf: interface を渡さなければこの機械の実際の address から集める（loopback・link-local は入らない）", () => {
  for (const h of collectHosts({ bind: "::" })) {
    assert.ok(!h.startsWith("127.") && h !== "::1" && !h.startsWith("169.254.") && !/^fe[89ab]/i.test(h) && !h.includes("%"), "除く address が入っている");
  }
});

test("sameEndpoint / describeEndpoint: 並びも含めて比べる。log 用の文字列に token は出さない", () => {
  const a = { hosts: ["a", "b"], port: 1, token: "secret-token" };
  assert.ok(sameEndpoint(a, { ...a, hosts: ["a", "b"] }));
  assert.ok(!sameEndpoint(a, { ...a, hosts: ["b", "a"] }));
  assert.ok(!sameEndpoint(a, { ...a, hosts: ["a"] }));
  assert.ok(!sameEndpoint(a, { ...a, port: 2 }));
  assert.ok(!sameEndpoint(a, { ...a, token: "x" }));
  assert.ok(sameEndpoint(undefined, undefined) && !sameEndpoint(a, undefined) && !sameEndpoint(undefined, a));
  assert.equal(describeEndpoint(a), "hosts=[a, b] port=1");
  assert.ok(!describeEndpoint(a).includes("secret-token"));
});
