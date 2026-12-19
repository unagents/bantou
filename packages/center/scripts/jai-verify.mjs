#!/usr/bin/env node
// JAI の session を画面を通さずに 1 回起動して確かめる（docs/ops/jai-setup.md 6 節）。
// 動いている center（desktop の sidecar）へ、center.json の port と鍵で繋ぐ。鍵は表示しない。
// する事: JAI の agent の行を引く（無ければ作る）→ session を作る → 起動を待つ → 1 回話す → 返事と turn の終わりを待つ → session を消す。
// 終了コード: 0 = 通った、1 = 通らなかった（理由を出す）、2 = 通ったが後始末が残った。
// 使い方: node packages/center/scripts/jai-verify.mjs [--config <center.json>] [--timeout <秒>] [--delete <session 名>]
// 依存: node 18 以降だけ（npm の package は使わない）。
import { readFileSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const opt = (k) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : undefined;
};
const say = (s) => console.log(`jai-verify: ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const configPath = opt("--config") ?? join(homedir(), ".local/share/bantou/center.json");
const timeoutSec = Number(opt("--timeout") ?? 180);
let base = process.env.BANTOU_CENTER_URL;
let token = process.env.BANTOU_CENTER_TOKEN;
if (!base || !token) {
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (e) {
    say(`NG: center の config を読めない: ${configPath}（${e.message}）。desktop で center を 1 回起こすと作られる`);
    process.exit(1);
  }
  if (!cfg.token) {
    say(`NG: ${configPath} に token が無い`);
    process.exit(1);
  }
  base = base ?? `http://127.0.0.1:${cfg.port ?? 7910}`;
  token = token ?? cfg.token;
}
base = base.replace(/\/+$/, "");
const auth = { authorization: `Bearer ${token}` };

async function gql(query, variables = {}) {
  let res;
  try {
    res = await fetch(`${base}/graphql`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ query, variables }) });
  } catch (e) {
    throw new Error(`center に繋がらない: ${base}（${e.cause?.code ?? e.message}）。desktop が起きていて center が動いているかを見る`);
  }
  if (res.status === 401) throw new Error("center が鍵を断った（401）。center.json の token が動いている center の物と違う");
  const body = await res.json().catch(() => null);
  if (!body) throw new Error(`center の応答が JSON でない（HTTP ${res.status}）`);
  if (body.errors?.length) throw new Error(body.errors.map((x) => x.message).join(" / "));
  return body.data;
}

// MCP（/mcp）: session を消す口は MCP の道具 session_delete だけ
async function mcpDelete(name) {
  const h = { ...auth, "content-type": "application/json", accept: "application/json, text/event-stream" };
  const read = async (res) => {
    const t = await res.text();
    if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
      const msgs = t.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => { try { return JSON.parse(l.slice(5)); } catch { return null; } }).filter(Boolean);
      return msgs.find((m) => m.id !== undefined) ?? null;
    }
    try { return JSON.parse(t); } catch { return null; }
  };
  const init = await fetch(`${base}/mcp`, { method: "POST", headers: h, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "jai-verify", version: "1" } } }) });
  const sid = init.headers.get("mcp-session-id");
  const ir = await read(init);
  if (!init.ok || !sid) throw new Error(`MCP の initialize に失敗（HTTP ${init.status}）`);
  const h2 = { ...h, "mcp-session-id": sid, "mcp-protocol-version": ir?.result?.protocolVersion ?? "2025-03-26" };
  try {
    await fetch(`${base}/mcp`, { method: "POST", headers: h2, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }).then((r) => r.text());
    const res = await fetch(`${base}/mcp`, { method: "POST", headers: h2, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "session_delete", arguments: { name } } }) });
    const r = await read(res);
    if (!r || r.error) throw new Error(r?.error?.message ?? `HTTP ${res.status}`);
    if (r.result?.isError) throw new Error((r.result.content ?? []).map((c) => c.text ?? "").join(" ").slice(0, 300));
  } finally {
    await fetch(`${base}/mcp`, { method: "DELETE", headers: h2 }).then((r) => r.text()).catch(() => {});
  }
}

const page = async (session) => (await gql("query($s:String!){conversationPage(session:$s,limit:200){headSeq events{kind seq data}}}", { s: session })).conversationPage;
const errorsOf = (events) => events.filter((e) => e.kind === "notice" && e.data?.level === "error").map((e) => `${e.data.code}: ${e.data.text}`);

// 起動前の関門（作業フォルダの信頼の問い）に答える。答えるのは、この script が作った一時の directory への問いだけ。
// 他の問いには答えない（通らなかった扱いにして理由を出す）。
const real = (p) => { try { return realpathSync(p); } catch { return p; } };
const answered = new Set();
async function answerTrust(session, dir) {
  const events = (await page(session)).events;
  const resolved = new Set(events.filter((e) => e.kind === "ask_resolved").map((e) => e.data?.askId));
  for (const e of events) {
    if (e.kind !== "ask") continue;
    const id = e.data?.askId;
    if (!id || answered.has(id) || resolved.has(id)) continue;
    if (e.data?.toolName !== "center:trust_folder" || real(String(e.data?.input?.path ?? "")) !== real(dir)) {
      throw new Error(`起動の途中で、この script が答えない問いが出た（${e.data?.toolName ?? "名前なし"}）`);
    }
    const r = (await gql("mutation($s:String!,$i:String!){answerAsk(session:$s,askId:$i,reply:{decision:\"allow\"}){result decision message}}", { s: session, i: id })).answerAsk;
    answered.add(id);
    if (r.result !== "ok" && r.result !== "already_resolved") throw new Error(`作業フォルダの信頼の問いに答えられなかった（result ${r.result}${r.message ? `: ${r.message}` : ""}）`);
    say("作業フォルダの信頼の問い: 一時の directory なので allow と答えた");
  }
}

async function main() {
  const del = opt("--delete");
  if (del) {
    await mcpDelete(del);
    say(`OK: session を消した: ${del}`);
    return 0;
  }

  // 1. JAI の agent の行
  const agents = (await gql("{namedAgents{id name kind}}")).namedAgents;
  let row = agents.find((a) => a.kind === "jai");
  if (row) say(`agent: 在る行を使う「${row.name}」（id ${row.id}）`);
  else {
    const kinds = (await gql("{agents{kind}}").catch(() => ({ agents: [] }))).agents.map((a) => a.kind);
    if (kinds.length && !kinds.includes("jai")) throw new Error(`この center は agent の種類に jai を持たない（在る種類: ${kinds.join(", ")}）。center（desktop）の版が古い`);
    row = (await gql('mutation{createNamedAgent(name:"JAI",kind:"jai"){id name kind}}')).createNamedAgent;
    say(`agent: 行が無かったので作った「${row.name}」（id ${row.id}）。この行は残す（画面で JAI を選ぶ時に使う）`);
  }

  // 2. session を作る（置き場は一時の directory。終わりに消す）
  const name = `jai-verify-${Date.now().toString(36)}`;
  const dir = mkdtempSync(join(tmpdir(), "bantou-jai-verify-"));
  let created = false;
  let ok = false;
  let leftover = false;
  try {
    const s = (await gql("mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agentId:$a){name state lastError agent}}", { n: name, p: dir, a: row.id })).createSession;
    created = true;
    say(`session を作った: ${name}（agent ${s.agent}、state ${s.state}）`);

    // 3. 起動を待つ
    const until = Date.now() + timeoutSec * 1000;
    let st = s;
    while (st.state !== "connected") {
      if (st.state === "error" || st.state === "stopped") {
        const errs = errorsOf((await page(name)).events);
        throw new Error(`JAI が起動しなかった（state ${st.state}）: ${[st.lastError, ...errs].filter(Boolean).join(" / ") || "理由の記録なし"}`);
      }
      if (Date.now() > until) throw new Error(`JAI の起動が ${timeoutSec} 秒で終わらない（state ${st.state}）`);
      await answerTrust(name, dir);
      await sleep(1000);
      st = (await gql("query($n:String!){session(name:$n){state lastError}}", { n: name })).session ?? { state: "stopped" };
    }
    say("起動: OK（state connected）");

    // 4. 1 回話す
    const before = (await page(name)).headSeq;
    for (;;) {
      const r = (await gql("mutation($s:String!,$t:String!){sendMessage(session:$s,text:$t){result}}", { s: name, t: "確かめの発言。「OK」とだけ返して。道具は使わない。" })).sendMessage.result;
      if (r === "ok") break;
      if (r !== "locked" || Date.now() > until) throw new Error(`発言を送れなかった（result ${r}）`);
      await sleep(1000);
    }
    say("発言: 送った");

    // 5. 返事と turn の終わりを待つ
    for (;;) {
      const ev = (await page(name)).events.filter((e) => (e.seq ?? 0) > before);
      const end = ev.find((e) => e.kind === "turn_end");
      const errs = errorsOf(ev);
      if (end) {
        const text = ev.filter((e) => e.kind === "assistant_block" && e.data?.block === "text").map((e) => e.data.text).join("").trim();
        if (end.data?.result !== "success") throw new Error(`turn が ${end.data?.result} で終わった: ${[end.data?.reason, ...errs].filter(Boolean).join(" / ") || "理由の記録なし"}`);
        if (!text) throw new Error("turn は success で終わったが、返事の文が無い");
        say(`返事: OK（${text.length} 文字）「${text.slice(0, 60).replace(/\s+/g, " ")}」`);
        ok = true;
        break;
      }
      if (errs.length) throw new Error(`JAI が error を出した: ${errs.join(" / ")}`);
      if (Date.now() > until) throw new Error(`返事が ${timeoutSec} 秒で終わらない`);
      await sleep(1000);
    }
  } catch (e) {
    say(`NG: ${e.message}`);
  } finally {
    if (created) {
      try {
        await mcpDelete(name);
        say(`後始末: session を消した: ${name}`);
      } catch (e) {
        leftover = true;
        say(`後始末: session を消せなかった（${e.message}）。消す: node packages/center/scripts/jai-verify.mjs --delete ${name}`);
      }
    }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* 一時の directory。残っても害は無い */ }
  }
  if (!ok) return 1;
  say("RESULT: OK（bantou の center で JAI が起動し、返事を返した）");
  return leftover ? 2 : 0;
}

main().then((c) => process.exit(c), (e) => {
  say(`NG: ${e.message}`);
  process.exit(1);
});
