import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeCodexConfig } from "../src/codex-config-sanitize.js";

test("名前に token / auth が入るだけの key・table は残る", () => {
  const src = [
    'model_auto_compact_token_limit = 100',
    'tool_output_token_limit = 5',
    '[mcp_servers.auth0]',
    'command = "x"',
    '[projects."/x/auth-svc"]',
    'trust_level = "trusted"',
    '[mcp_servers.gh.env]',
    'GITHUB_TOKEN = "ghp_dummy"',
  ].join("\n");
  assert.equal(sanitizeCodexConfig(src), src);
});

test("ログインの道を替える key だけが落ち、名前だけが通知される", () => {
  const dropped: string[] = [];
  const src = 'forced_login_method = "api"\nforced_chatgpt_workspace_id = "w"\ncli_auth_credentials_store = "file"\nmodel = "m"\n[profiles.p]\nforced_login_method = "chatgpt"\nmodel = "n"\n[other]\nforced_login_method = "keep"\n';
  const out = sanitizeCodexConfig(src, (k) => dropped.push(k));
  assert.equal(out, 'model = "m"\n[profiles.p]\nmodel = "n"\n[other]\nforced_login_method = "keep"\n');
  assert.deepEqual(dropped, ["forced_login_method", "forced_chatgpt_workspace_id", "cli_auth_credentials_store", "forced_login_method"]);
});

test("複数行の文字列・配列・inline table・注釈の中の同じ語で壊れない", () => {
  const src = [
    'a = """',
    'forced_login_method = "api"',
    '"""',
    'b = [',
    '  "x", # forced_login_method = 1',
    '  "forced_login_method = y",',
    ']',
    "c = { forced_login_method = 'z', d = [1, 2] }",
    '# forced_login_method = "api"',
    "e = '''",
    'cli_auth_credentials_store = 1',
    "'''",
    'forced_login_method = [',
    '  "api",',
    '  "]",',
    ']',
    'after = 1',
  ].join("\n");
  const out = sanitizeCodexConfig(src);
  assert.equal(out, src.split("\n").slice(0, 12).concat(["after = 1"]).join("\n"));
});
