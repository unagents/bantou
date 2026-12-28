// 配布する形の Server（npm pack の中身を別の dir に展開した物）の検査。公開しない。説明は docs/ops/ci.md。
//   node .github/smoke/server-artifact.mjs <tgz> [--mutate drop-model|protocol-version|double-failure] [--sigterm-runs N]
// 全部 loopback と作業 dir の中。偽の claude・codex を PATH の先頭に置き、本物へは問い合わせない。この host の既定の broker（7901）へは、つながない（起こす前に確かめる）。
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { makeFakeAgents } from "./fake-agents.mjs";
import { assert, checkTarget, fakeBroker, freePort, main, ok } from "./lib.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
const tgz = resolve(argv[0] ?? "");
const opt = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
const mutate = opt("--mutate");
const sigtermRuns = Number(opt("--sigterm-runs") ?? 5);
if (!argv[0] || !existsSync(tgz)) {
  console.error("usage: node .github/smoke/server-artifact.mjs <tgz> [--mutate drop-model|protocol-version|double-failure] [--sigterm-runs N]");
  process.exit(2);
}
// 置き場: BANTOU_ARTIFACT_DIR（run.sh が $WORK の中に決める）。無ければ $TMPDIR の下
const WORK = resolve(process.env.BANTOU_ARTIFACT_DIR ?? join(process.env.TMPDIR ?? tmpdir(), "bantou-artifact"));
mkdirSync(WORK, { recursive: true });
const root = mkdtempSync(join(WORK, "run-"));
// 自分が起こした process の番号 → 起こした時に控えた起動時刻（/proc/<pid>/stat の starttime）。終わりに全部終わった事を確かめ、残っていれば、番号と起動時刻が合う物だけ止める。名前・path では探さない。
const pids = new Map();
const startOf = (p) => { try { const t = readFileSync(`/proc/${p}/stat`, "utf8"); return t.slice(t.lastIndexOf(")") + 2).split(" ")[19] ?? ""; } catch { return ""; } };
const isAlive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
const PIDLOG = process.env.BANTOU_ARTIFACT_PIDLOG; // 確かめ用: 控えた番号を 1 行ずつ残す（SIGINT の後に全部終わった事を外から確かめる）
const track = (p, start = startOf(p)) => {
  pids.set(p, start);
  if (PIDLOG) appendFileSync(PIDLOG, `${p} ${start}\n`);
};
// 偽の CLI は起きた時に <counts>/<名前>.pid へ「番号 起動時刻」を自分で書く。それも番号で止める
const fakePids = () => {
  const out = [];
  try {
    for (const d of readdirSync(root)) if (d.startsWith("counts-")) for (const f of readdirSync(join(root, d))) if (f.endsWith(".pid")) for (const l of readFileSync(join(root, d, f), "utf8").split("\n")) { const [p, st] = l.split(" "); if (p && st) out.push([Number(p), st]); }
  } catch { /* 無い */ }
  return out;
};
let cleaned = false;
const cleanup = () => {
  if (cleaned) return;
  cleaned = true;
  for (const [p, st] of [...pids, ...fakePids()]) if (st !== "" && startOf(p) === st) try { process.kill(p, "SIGKILL"); } catch { /* 終わった */ }
  for (const p of pids.keys()) if (isAlive(p) && startOf(p) === "") try { process.kill(p, "SIGKILL"); } catch { /* 終わった */ } // /proc の無い host: 起こした番号そのもの
  rmSync(root, { recursive: true, force: true });
};
process.once("exit", cleanup);
for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) process.on(sig, () => { console.error(`${sig}: 起こした process を止めて終わる`); cleanup(); process.exit(code); });
const fail = (why) => { throw new Error(why); };
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const waitUntil = async (what, ms, cond) => {
  const limit = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > limit) fail(`${what} を ${ms}ms 待ったが来ない`);
    await new Promise((r) => setTimeout(r, 25));
  }
};

// ---- 展開 -------------------------------------------------------------
const ext = join(root, "ext");
mkdirSync(ext);
const tar = spawnSync("tar", ["-xzf", tgz, "-C", ext, "--strip-components=1"], { encoding: "utf8" });
if (tar.status !== 0) fail(`tgz を展開できない: ${tar.stderr}`);
const pkgFile = (...p) => join(ext, ...p);
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const srcModels = (id) => JSON.parse(readFileSync(join(REPO, `packages/agent-bridge/src/plugins/${id}/models.json`), "utf8"));
const srcProtocol = JSON.parse(readFileSync(join(REPO, "packages/protocol/messenger/protocol.json"), "utf8"));
const bundle = pkgFile(".output/server/chunks/nitro/nitro.mjs");

if (mutate === "drop-model") writeFileSync(bundle, readFileSync(bundle, "utf8").replace(/\{\s*id: "opus",[^}]*\},?/, ""));
// 起こし直した後の「失敗」の知らせを、別の id で 2 回、送信箱に置く（固定の id は送信箱が同じ物として畳むので、id を替えて 2 件にする）
if (mutate === "double-failure") {
  const t = readFileSync(bundle, "utf8");
  const from = "await outbox.enqueue({ id, to, worker_id: n.worker_id, body: { ...body, \"report-id\": id, \"worker-id\": n.worker_id } });";
  if (!t.includes(from)) fail("--mutate double-failure: 壊す場所が成果物に無い");
  writeFileSync(bundle, t.replace(from, `await outbox.enqueue({ id: id + "-dup", to, worker_id: n.worker_id, body: { ...body, "report-id": id + "-dup", "worker-id": n.worker_id } });\n      ${from}`));
}
if (mutate === "protocol-version") writeFileSync(pkgFile("protocol/protocol.json"), JSON.stringify({ ...JSON.parse(readFileSync(pkgFile("protocol/protocol.json"), "utf8")), version: "0.0.1" }, null, 2));

// 結果を待つ上限は製品の決まりから導く: 古い登録が残っていた時、最初の送信は「送った」と成功し、OUTBOX_VERIFY_MS の後の確かめで送り直されて届く。その送り直しの間隔の上限（OUTBOX_RETRY_MAX_MS）と余裕を足す。普段は約 6 秒で届き、待ちは条件で終わる
const outboxSrc = readFileSync(join(REPO, "packages/server/server/stores/outbox.ts"), "utf8");
const outboxConst = (n) => { const m = new RegExp(`export const ${n} = ([0-9_]+);`).exec(outboxSrc); if (!m) fail(`outbox.ts に ${n} が読めない`); return Number(m[1].replaceAll("_", "")); };
const DELIVER_MS = outboxConst("OUTBOX_VERIFY_MS") + outboxConst("OUTBOX_RETRY_MAX_MS") + 30_000;

const claudeModels = srcModels("claude");
const codexModels = srcModels("codex");

await main(async () => {
  // ---- 中身 -----------------------------------------------------------
  const top = readdirSync(ext).sort();
  assert(["bin", ".output", "protocol", "package.json"].every((n) => top.includes(n)), `中身の最上位に bin・.output・protocol・package.json（${top.join(" ")}）`);
  const text = readFileSync(bundle, "utf8");
  const flat = text.replace(/\s+/g, "");
  for (const [id, m] of [["claude", claudeModels], ["codex", codexModels]]) {
    // flat は空白を全部除いた成果物。探す側も同じ除き方にする（label は "Opus 4.8" のように空白を含む）
    const missing = m.models.filter((x) => !flat.includes(`id:${JSON.stringify(x.id)},label:${JSON.stringify(x.label)},value:${JSON.stringify(x.value)}`.replace(/\s+/g, ""))).map((x) => x.id);
    assert(missing.length === 0, `モデルの定義（${id} ${m.models.length} 件、source の models.json と同じ）が成果物に在る${missing.length ? `: 無い=${missing.join(",")}` : ""}`);
    assert(new RegExp(`recommendedModelId(\\$\\d+)?=${JSON.stringify(m.recommendedModelId)}`).test(flat), `${id} の既定のモデル（${m.recommendedModelId}）が成果物に在る`);
  }
  assert(text.includes("catalog.recommendedModelId must be one of models") && /schemaVersion:CATALOG_SCHEMA_VERSION/.test(flat), "共通の schema の検査（catalog）が成果物に在る");
  const deps = { ...JSON.parse(readFileSync(pkgFile("package.json"), "utf8")).dependencies };
  const local = Object.entries(deps).filter(([, v]) => /^(workspace|file|link):/.test(String(v))).map(([k, v]) => `${k}@${v}`);
  assert(local.length === 0, `package.json の dependencies に workspace:・file:・link: が無い${local.length ? `: ${local.join(", ")}` : ""}`);
  const pj = pkgFile("protocol/protocol.json");
  assert(JSON.parse(readFileSync(pj, "utf8")).version === srcProtocol.version, `protocol.json の版が packages/protocol と同じ（${srcProtocol.version}）`);
  assert(sha(pj) === sha(join(REPO, "packages/protocol/messenger/protocol.json")), "protocol.json の hash が packages/protocol と同じ");
  const check = spawnSync(process.execPath, [join(REPO, ".github/smoke/check-artifact.mjs"), ext], { encoding: "utf8" });
  assert(check.status === 0, `秘密・非公開の SDK が無い${check.status === 0 ? "" : `: ${check.stderr.trim().split("\n")[0]}`}`);
  const files = walk(ext);
  const bad = files.filter((f) => /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/.test(f.slice(ext.length)));
  assert(bad.length === 0, `test の file が無い${bad.length ? `: ${bad[0].slice(ext.length)}` : ""}`);
  // 絶対 path（作った人の home・作業 dir）。自分の home と repo の path、home の dir の形（作った人の user 名）を探す。展開した所の path は含めない
  const home = process.env.HOME ?? "";
  const needles = [REPO, home.length > 5 ? home : null, `/home/${userInfo().username}/`, `/Users/${userInfo().username}/`].filter(Boolean);
  const leaks = [];
  for (const f of files) {
    if (/\.map$/.test(f)) continue;
    const t = readFileSync(f, "latin1");
    const hit = needles.find((n) => t.includes(n));
    if (hit) leaks.push(f.slice(ext.length));
  }
  assert(leaks.length === 0, `絶対 path（作った人の home・作業 dir）が入っていない${leaks.length ? `: ${leaks.slice(0, 3).join(" / ")}` : ""}`);

  // ---- 起動 -----------------------------------------------------------
  // test 用の peer（messenger の client が要る）。導入済みの置き場の物を BANTOU_ARTIFACT_PEER で渡せる（公開の runner は repo の checkout に node_modules が無い）
  const messengerPeer = resolve(process.env.BANTOU_ARTIFACT_PEER ?? join(REPO, "packages/server/test/fixtures/peer.mjs"));
  const version = JSON.parse(readFileSync(pkgFile("package.json"), "utf8")).version;
  const fakebin = (name, which) => {
    const d = join(root, `bin-${name}`);
    const counts = join(root, `counts-${name}`);
    mkdirSync(d, { recursive: true });
    mkdirSync(counts, { recursive: true });
    makeFakeAgents(d, counts);
    for (const n of ["claude", "codex"]) if (!which.includes(n)) rmSync(join(d, n));
    return { d, counts };
  };
  // 偽の claude が「待ちに入った」（門が開くまで動いている）と記録に書いた事
  const claudeWaiting = (counts) => existsSync(join(counts, "claude.log")) && readFileSync(join(counts, "claude.log"), "utf8").includes("待ちに入った");
  const countOf = (counts, n) => (existsSync(join(counts, n)) ? readFileSync(join(counts, n), "utf8").split("\n").filter(Boolean).length : 0);

  const v = spawnSync(process.execPath, [pkgFile("bin/bantou.mjs"), "--version"], { encoding: "utf8", env: { PATH: dirname(process.execPath), HOME: root } });
  assert(v.status === 0 && v.stdout.trim() === version, `--version が ${version}`);

  /** 台の broker で起こす。つなぐ先は、起こす前に確かめる（指定が無い・既定の port・loopback でない時は起こさない）。 */
  async function boot(name, { which, gate, maxParallel, keep, dir, messengerPort } = {}) {
    const ws = join(root, `ws-${dir ?? name}`);
    mkdirSync(ws, { recursive: true });
    const fb = which ? fakebin(name, which) : keep;
    const brokerPort = keep?.brokerPort ?? (await freePort());
    const env = {
      PATH: `${fb.d}:${dirname(process.execPath)}`, LANG: "en_US.UTF-8", HOME: ws, TMPDIR: ws,
      AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(messengerPort ?? brokerPort), AGENT_MESSENGER_DISCOVERY: "off",
      BANTOU_SERVER_HOST_LOCK: join(ws, "host.lock"), ...(gate ? { FAKE_GATE: gate } : {}),
    };
    checkTarget(env); // つなぐ先が台の broker でなければ、起こさない
    writeFileSync(join(ws, "config.json"), JSON.stringify({
      broker: { port: brokerPort, bind: "127.0.0.1", discovery: "off" }, mcp: { port: 0, bind: "127.0.0.1" },
      session: { claude: "claude", ...(maxParallel ? { maxParallel } : {}) }, agents: { allowed: ["claude", "codex"] }, update: { checkIntervalMs: 86_400_000 },
    }));
    const child = spawn(process.execPath, [pkgFile("bin/bantou.mjs"), "--config", join(ws, "config.json")], { cwd: ws, env, stdio: ["ignore", "pipe", "pipe"] });
    track(child.pid);
    let out = "";
    for (const s of [child.stdout, child.stderr]) s.setEncoding("utf8").on("data", (d) => (out += d));
    const exited = new Promise((r) => child.once("exit", (code, signal) => r({ code, signal, at: performance.now() })));
    const srv = { name, ws, fb, brokerPort, child, out: () => out, exited, launcher: child.pid, supervise: 0, serve: 0, url: `http://127.0.0.1:${brokerPort}` };
    const ready = join(ws, "server.ready");
    await waitUntil(`${name}: server.ready`, 60_000, () => existsSync(ready) && out.includes("常駐開始"));
    srv.serve = JSON.parse(readFileSync(ready, "utf8")).pid;
    track(srv.serve);
    const ps = spawnSync("ps", ["-o", "ppid=", "-p", String(srv.serve)], { encoding: "utf8" });
    srv.supervise = Number(ps.stdout.trim());
    if (srv.supervise !== child.pid) track(srv.supervise); // launcher の子 = --supervise の親
    ok(`${name}: 起動（launcher=${srv.launcher} supervise=${srv.supervise} serve=${srv.serve}）`);
    return srv;
  }
  const allGone = (s) => ![s.launcher, s.supervise, s.serve].some(isAlive);
  async function stop(s) {
    const t0 = performance.now();
    s.child.kill("SIGTERM");
    await Promise.race([s.exited, new Promise((_, rej) => setTimeout(() => rej(new Error(`${s.name}: SIGTERM から 10s 終わらない`)), 10_000))]);
    await waitUntil(`${s.name}: 3 つの process が終わる`, 10_000, () => allGone(s));
    return performance.now() - t0;
  }

  function peer(srv, name) {
    const child = spawn(process.execPath, [messengerPeer, srv.url, name], { cwd: dirname(messengerPeer), env: { PATH: dirname(process.execPath), HOME: srv.ws }, stdio: ["pipe", "pipe", "inherit"] });
    track(child.pid);
    const p = { name, messages: [], child, send: (to, body, meta) => child.stdin.write(JSON.stringify({ to, text: typeof body === "string" ? body : JSON.stringify(body), meta: meta ?? null }) + "\n") };
    let ready = false;
    createInterface({ input: child.stdout }).on("line", (l) => { const o = JSON.parse(l); if (o.ready) ready = true; else p.messages.push(o); });
    p.ready = waitUntil(`${name}: peer の接続`, 30_000, () => ready);
    p.close = () => { child.stdin.end(); };
    return p;
  }
  const serverName = (s) => /name=(bantou-server-\S+)/.exec(s.out())[1];
  const bodies = (p) => p.messages.map((m) => { try { return JSON.parse(m.text); } catch { return { raw: m.text }; } });
  const meta = { protocol: "bantou", version: srcProtocol.version };
  const launchBody = (extra) => ({ protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "cap-1", prompt: "やる", ws: "ws://127.0.0.1:1/ws", ...extra });
  const reports = (cap) => bodies(cap).filter((b) => b.status !== undefined);

  const expectedAgents = (which) => {
    const m = { claude: claudeModels, codex: codexModels };
    // 能力に載せる行の決まり（#160。unit test: agents-claude-model-list.test.ts・agents-capabilities.test.ts）:
    // claude は版つきの実 ID（`claude-` で始まる id）の行だけ。1 行も無ければ default を除いた行。他の plugin は全部の行。
    // defaultModelId は、推奨が載せた行に在る時だけ。
    const shown = (id) => {
      if (id !== "claude") return m[id].models;
      const versioned = m[id].models.filter((x) => x.id.startsWith("claude-"));
      return versioned.length > 0 ? versioned : m[id].models.filter((x) => x.id !== "default");
    };
    return which.map((id) => {
      const models = shown(id);
      const rec = m[id].recommendedModelId;
      return { pluginId: id, models: models.map((x) => ({ modelId: x.id, label: x.label })), ...(models.some((x) => x.id === rec) ? { defaultModelId: rec } : {}) };
    });
  };
  const caps = async (srv, label) => {
    const c = peer(srv, `center-${label}`);
    await c.ready;
    c.send(serverName(srv), { protocol: "bantou", callType: "status", order: "server-info" }, meta);
    await waitUntil(`${label}: server-info の返信`, 20_000, () => bodies(c).some((b) => b.order === "server-info"));
    const info = bodies(c).find((b) => b.order === "server-info");
    c.close();
    return info;
  };

  // ---- 能力の通知（claude・codex の有無ごと）---------------------------
  for (const which of [["claude", "codex"], ["codex"], ["claude"], []]) {
    const label = `caps-${which.join("+") || "none"}`;
    const s = await boot(label, { which });
    const info = await caps(s, label);
    assert(info.version === version, `${label}: server-info の版が ${version}`);
    const got = info.workerCapabilities?.agents ?? [];
    const want = expectedAgents(which);
    assert(JSON.stringify(got) === JSON.stringify(want), `${label}: workerCapabilities が定義と同じ（plugin ${want.map((a) => a.pluginId).join(",") || "なし"}、モデル ${want.reduce((n, a) => n + a.models.length, 0)} 件、既定を含む）${JSON.stringify(got) === JSON.stringify(want) ? "" : ` 実際=${JSON.stringify(got)}`}`);
    await stop(s);
  }

  // ---- 起動の依頼 -------------------------------------------------------
  {
    const s = await boot("launch", { which: ["claude", "codex"] });
    const cap = peer(s, "cap-1");
    const center = peer(s, "center-l");
    await Promise.all([cap.ready, center.ready]);
    const to = serverName(s);
    const step = async (what, extra, want) => {
      center.send(to, launchBody(extra), meta);
      await waitUntil(`${what}: 結果`, 30_000, () => reports(cap).length === want.reports);
    };
    const model = claudeModels.recommendedModelId;
    await step("選択なし", { model }, { reports: 1 });
    assert(countOf(s.fb.counts, "claude") === 1 && countOf(s.fb.counts, "codex") === 0, "選択なし: 偽の claude が 1 回、偽の codex は 0 回");
    await step("codex を選ぶ", { agentSelection: { version: 1, pluginId: "codex", modelId: codexModels.models[0].id } }, { reports: 2 });
    assert(countOf(s.fb.counts, "claude") === 1 && countOf(s.fb.counts, "codex") === 1, "codex を選んだ: 偽の codex が 1 回、偽の claude は増えない");
    await step("知らないモデル", { agentSelection: { version: 1, pluginId: "claude", modelId: "no-such-model" } }, { reports: 3 });
    const last = reports(cap)[2];
    assert(last.status === "failed" && /model|モデル|agentSelection/.test(last.content) && countOf(s.fb.counts, "claude") === 1, `知らないモデル: 起こさず、理由つきの失敗が 1 回（${String(last.content).slice(0, 60)}）`);
    assert(reports(cap).filter((r) => r.status === "success").length === 2, "結果は 1 回ずつ届く（success 2・failed 1）");
    center.close(); cap.close();
    await stop(s);
  }

  // ---- 止める（終わらない作業を持って SIGTERM → 起こし直す）------------
  // 落ちた時に原因が分かる記録（環境変数は出さない）。止める前・後の file の中身の要約と、log の末尾、cap が受けた物、偽の CLI の記録
  const STATE_FILES = ["pending-jobs.json", "pending-plugin-jobs.json", "running-workers.json", "plugin-state.json"];
  const snap = (s) => {
    const out = {};
    let files = [];
    try { files = walk(s.ws); } catch { /* 消えている最中 */ }
    for (const f of files) {
      const rel = f.slice(s.ws.length + 1);
      const base = rel.split("/").pop();
      let j;
      try { j = JSON.parse(readFileSync(f, "utf8")); } catch { j = undefined; }
      if (STATE_FILES.includes(base)) {
        const list = Array.isArray(j) ? j : Object.values(j ?? {}).find(Array.isArray) ?? (j && typeof j === "object" ? Object.keys(j) : []);
        out[rel] = { n: list.length, ids: list.map((x) => (typeof x === "string" ? x : x?.input?.workerId ?? x?.worker_id ?? x?.workerId ?? x?.id ?? "?")) };
      } else if (/(^|\/)outbox\/[^/]+\.json$/.test(rel) && j) {
        out[rel] = { status: j.body?.status, "worker-id": j.worker_id, to: j.to, sent_at: j.sent_at ?? null, verify_at: j.verify_at ?? null };
      }
    }
    return out;
  };
  const dumpStop = (why, ctx) => {
    const tail = (x, n) => x.split("\n").slice(-n).join("\n");
    const L = [`==== 記録（${why}）====`];
    L.push(`止める前の state: ${JSON.stringify(ctx.before ?? null)}`);
    L.push(`止めた後の state: ${JSON.stringify(ctx.after ?? null)}`);
    try { if (ctx.s2) L.push(`今の state: ${JSON.stringify(snap(ctx.s2))}`); } catch (e) { L.push(`今の state を読めない: ${e.message}`); }
    L.push(`止める前の Server の log の末尾:\n${tail(ctx.s.out().slice(0, ctx.cut ?? undefined), 25)}`);
    if (ctx.s2) L.push(`起こし直した Server の log の末尾:\n${tail(ctx.s2.out(), 40)}`);
    for (const [n, c] of Object.entries({ cap1: ctx.cap, cap2: ctx.cap2 })) if (c) L.push(`${n} が受けた物（${c.messages.length} 件）: ${JSON.stringify(bodies(c).map((b) => ({ status: b.status, "worker-id": b["worker-id"], "report-id": b["report-id"], content: String(b.content ?? "").slice(0, 800) })))}`);
    try { L.push(`偽の claude の記録:\n${readFileSync(join(ctx.s.fb.counts, "claude.log"), "utf8")}`); } catch { L.push("偽の claude の記録: 無い"); }
    L.push(`偽の CLI の記録: claude=${countOf(ctx.s.fb.counts, "claude")} codex=${countOf(ctx.s.fb.counts, "codex")}`);
    console.log(L.join("\n"));
  };
  {
    const ctx = {};
    try {
    const gate = join(root, "gate-stop");
    const s = await boot("stop", { which: ["claude", "codex"], gate, maxParallel: 1 });
    ctx.s = s;
    const cap = peer(s, "cap-1");
    const center = peer(s, "center-s");
    ctx.cap = cap;
    await Promise.all([cap.ready, center.ready]);
    const to = serverName(s);
    center.send(to, launchBody({ model: claudeModels.recommendedModelId }), meta); // 終わらない作業（claude）
    await waitUntil("終わらない作業が始まる", 30_000, () => countOf(s.fb.counts, "claude") === 1);
    await waitUntil("偽の claude が門を待っている", 20_000, () => claudeWaiting(s.fb.counts));
    center.send(to, launchBody({ agentSelection: { version: 1, pluginId: "codex", modelId: codexModels.models[0].id } }), meta); // 待ちの作業（codex）
    await waitUntil("待ちの作業が受かる", 20_000, () => (s.out().match(/指示受信: invoke\/launch/g) ?? []).length >= 2);
    // 止める前に、途中の作業と待ちの作業が「本当に在る」事を、file で確かめる（log の「受信」だけでは、待ちの file に書かれる前に止めうる）
    await waitUntil("途中の作業が running-workers.json に在る", 20_000, () => { const x = snap(s); return Object.entries(x).some(([k, v]) => k.endsWith("running-workers.json") && v.n >= 1); });
    await waitUntil("待ちの作業が pending-plugin-jobs.json に在る", 20_000, () => { const x = snap(s); return Object.entries(x).some(([k, v]) => k.endsWith("pending-plugin-jobs.json") && v.n >= 1); });
    ctx.before = snap(s);
    // cap を先に閉じ、broker の一覧から cap-1 が消えた事を確かめてから Server を止める。理由: 利用者の実際は「Center はつないだまま、Server だけが起こし直される」が、この台の cap（test/fixtures/peer.mjs の client）は、broker が替わってもつなぎ直さない。つないだままにすると、一覧に残る古い登録（約 2 分後に broker が掃除する）を「つなぎ直した」と取り違え、結果は 120s 後の送り直しまで届かない（実測: 210s 待って 0 件）。古い登録を残さない止め方なら、起こし直した後の cap が新しい接続だと言える
    center.close(); cap.close();
    const listIncludes = async (url, name) => { try { const r = await fetch(`${url}/list-peers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope: "all" }) }); return (await r.json()).some((x) => x.name === name); } catch { return false; } };
    await waitUntil("cap-1 の登録が消える", 20_000, async () => !(await listIncludes(s.url, "cap-1")));
    ctx.cut = s.out().length;
    const ms = await stop(s);
    ctx.after = snap(s);
    assert(ms < 2000, `終わらない作業を持って SIGTERM: ${ms.toFixed(0)}ms で 3 つとも終わる（< 2000ms）`);
    // 起こし直す（同じ state・同じ port）。gate を開けて、待ちの作業が動けるようにする
    writeFileSync(gate, "");
    const s2 = await boot("stop-restart", { keep: s.fb, dir: "stop", gate });
    ctx.s2 = s2;
    const t0 = performance.now();
    const cap2 = peer(s2, "cap-1");
    ctx.cap2 = cap2;
    await cap2.ready;
    // cap がつなぎ直した事: 起こし直した broker の一覧に、今の接続の cap-1 が在る（直前に消えた事を確かめてあるので、古い登録ではない）
    await waitUntil("cap のつなぎ直し（broker の一覧に cap-1）", 30_000, () => listIncludes(s2.url, "cap-1"));
    ok(`cap がつなぎ直した（起こし直しから ${((performance.now() - t0) / 1000).toFixed(1)}s）`);
    await waitUntil(`起こし直した後の結果（上限 ${DELIVER_MS / 1000}s = VERIFY + RETRY_MAX + 30s。普段は約 6s）`, DELIVER_MS, () => reports(cap2).length >= 2);
    const deliveredS = (performance.now() - t0) / 1000;
    console.log(`測定 起こし直しから結果が届くまで ${deliveredS.toFixed(1)}s`);
    await waitUntil("待ちの作業が動いた", 20_000, () => countOf(s.fb.counts, "codex") >= 1);
    // 送信箱の物が全部「送った」になるまで待ってから数える（確かめの 120s までは待たない）。同じ時に置かれた 2 件目を取りこぼさない
    await waitUntil("送信箱の物が全部送られる", DELIVER_MS, () => Object.entries(snap(s2)).every(([k, v]) => !/outbox\//.test(k) || v.sent_at));
    const r2 = reports(cap2);
    assert(cap2.messages.length === 2, `起こし直した後に cap が受けた message は 2 本（${cap2.messages.length} 本）`);
    assert(r2.filter((r) => r.status === "failed").length === 1 && r2.filter((r) => r.status === "success").length === 1, `起こし直した後: 途中の作業の失敗がちょうど 1 件、待ちの作業の成功が 1 件（failed=${r2.filter((r) => r.status === "failed").length} success=${r2.filter((r) => r.status === "success").length}）`);
    assert(countOf(s.fb.counts, "codex") === 1 && countOf(s.fb.counts, "claude") === 1, "待ちの作業は選んだエージェント（codex）で 1 回だけ動き、claude は増えない");
    cap2.close();
    await stop(s2);
    } catch (e) {
      if (ctx.s) dumpStop(String(e.message ?? e).slice(0, 80), ctx);
      throw e;
    }
  }

  // ---- SIGTERM の所要時間（5 回の中央値。測る間はほかの物を流さない: 上の確かめは全部終わっている）----
  const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const summary = (label, a) => console.log(`測定 SIGTERM ${label}: 中央値 ${median(a).toFixed(0)}ms 幅 ${Math.min(...a).toFixed(0)}〜${Math.max(...a).toFixed(0)}ms（${a.length} 回: ${a.map((x) => x.toFixed(0)).join(" ")}）`);
  const LIMIT = 5000;
  const scenes = {
    "終わらない作業を持つ": async (i) => {
      const gate = join(root, `gate-m${i}`);
      const s = await boot(`m-run-${i}`, { which: ["claude"], gate });
      const center = peer(s, "center-m");
      await center.ready;
      center.send(serverName(s), launchBody({ model: claudeModels.recommendedModelId }), meta);
      await waitUntil("作業が始まる", 30_000, () => countOf(s.fb.counts, "claude") === 1);
      await waitUntil("偽の claude が門を待っている", 20_000, () => claudeWaiting(s.fb.counts));
      center.close();
      return stop(s);
    },
    "結果を送った直後": async (i) => {
      const s = await boot(`m-sent-${i}`, { which: ["claude"] });
      const cap = peer(s, "cap-1");
      const center = peer(s, "center-m");
      await Promise.all([cap.ready, center.ready]);
      center.send(serverName(s), launchBody({ model: claudeModels.recommendedModelId }), meta);
      await waitUntil("結果が届く", 30_000, () => reports(cap).length === 1);
      center.close(); cap.close();
      return stop(s);
    },
    "broker に届かない（外の broker が消えた後）": async (i) => {
      const fb = await fakeBroker();
      const s = await boot(`m-nobroker-${i}`, { which: ["claude"], messengerPort: fb.port });
      await fb.close();
      return stop(s);
    },
  };
  for (const [label, run] of Object.entries(scenes)) {
    const ms = [];
    for (let i = 0; i < sigtermRuns; i++) ms.push(await run(i));
    summary(label, ms);
    assert(median(ms) < LIMIT && Math.max(...ms) < LIMIT, `SIGTERM（${label}）が ${LIMIT}ms を越えない（最大 ${Math.max(...ms).toFixed(0)}ms）`);
  }
  const alive = [...pids.keys()].filter(isAlive);
  assert(alive.length === 0, `起こした process（${pids.size} 個の番号。launcher・supervise・serve・peer）が全部終わっている${alive.length ? `: 残り=${alive.join(",")}` : ""}`);
});
