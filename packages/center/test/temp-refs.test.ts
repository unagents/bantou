/** 参照フォルダの plugin の写し（遅い mount を claude に読ませない）と、起動の失敗の理由。 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createReferencePlugins } from "../src/agents/claude/reference-plugins.js";
import { buildClaudeStreamArgs } from "../src/agents/claude/launch.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createTempChats, type TempChatsDeps } from "../src/temp/temp-chats.js";
import { createTempRefs, pluginDirsOf, TEMP_REFS_DIRNAME, withPluginCopies } from "../src/temp/temp-refs.js";
import { parseDenials } from "../src/temp/temp-sandbox.js";
import { testTmp } from "./helpers/test-tmp.js";

const ROOT = realpathSync(mkdtempSync(join(testTmp(), "tmp-refs-")));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let seq = 0;
/** 参照フォルダ（skills に alpha と、md でない file）と、その plugin の置き場。 */
function world() {
  const state = join(ROOT, `w${++seq}`);
  const folder = join(state, "docs");
  const alpha = join(folder, ".claude/skills/alpha");
  mkdirSync(join(alpha, "agents"), { recursive: true });
  writeFileSync(join(alpha, "SKILL.md"), "v1");
  writeFileSync(join(alpha, "agents/a.md"), "agent");
  writeFileSync(join(alpha, "big.bin"), "x");
  const logs: string[] = [];
  const rp = createReferencePlugins(join(state, "reference-plugins"), (m) => void logs.push(m));
  const [dir] = rp.sync("Bantou", [folder]).pluginDirs;
  return { state, folder, alpha, rp, dir: dir!, logs, copy: join(state, TEMP_REFS_DIRNAME, "+bantou", "ref-docs") };
}

test("写し: *.md と plugin.json だけを state dir の下へ写し、引数を写しに替える。元の更新は次の写しに出る", async () => {
  const w = world();
  const refs = createTempRefs({ stateDir: w.state, log: (m) => void w.logs.push(m) });
  const p = await refs.prepare([w.dir]);
  assert.deepEqual([p.map.get(w.dir), p.stale, p.dropped], [w.copy, [], []]);
  assert.equal(readFileSync(join(w.copy, "skills/alpha/SKILL.md"), "utf8"), "v1");
  assert.equal(readFileSync(join(w.copy, "skills/alpha/agents/a.md"), "utf8"), "agent");
  assert.equal(existsSync(join(w.copy, "skills/alpha/big.bin")), false);
  assert.equal(JSON.parse(readFileSync(join(w.copy, ".claude-plugin/plugin.json"), "utf8")).name, "ref-docs");
  writeFileSync(join(w.alpha, "SKILL.md"), "v2");
  await refs.prepare([w.dir]);
  assert.equal(readFileSync(join(w.copy, "skills/alpha/SKILL.md"), "utf8"), "v2");
  assert.deepEqual(readdirSync(join(w.state, TEMP_REFS_DIRNAME)), ["+bantou"], "作りかけ・古い物を残さない");
  const args = ["-p", "--plugin-dir", w.dir, "--plugin-dir", "/gone", "--model", "opus"];
  assert.deepEqual(pluginDirsOf(args), [w.dir, "/gone"]);
  assert.deepEqual(withPluginCopies(args, new Map([[w.dir, w.copy], ["/gone", undefined]])), ["-p", "--plugin-dir", w.copy, "--model", "opus"]);
  assert.deepEqual(w.logs, []);
});

test("写し: 間に合わない時は待たずに、写しが無ければ外し、在れば前の写しを渡す。裏の写しは続き、同じ物の process は重ねない", async () => {
  const w = world();
  const go = join(w.state, "go"), runs = join(w.state, "runs"), sh = join(w.state, "sh");
  writeFileSync(sh, `#!/bin/sh\necho x >> "${runs}"\nwhile [ ! -f "${go}" ]; do /bin/sleep 0.05; done\nexec /bin/sh "$@"\n`, { mode: 0o755 });
  const refs = createTempRefs({ stateDir: w.state, waitMs: 300, sh });
  const a = await refs.prepare([w.dir]);
  assert.deepEqual([a.map.get(w.dir), a.dropped, a.stale], [undefined, ["ref-docs"], []]);
  // まだ走っている物を待つ（2 つ目を起こさない）。ここは写しの終わりを受け取る側なので上限を長くする（300ms だと、並べて流して重い時に門を開けた後の写しが間に合わない）
  const b = refs.prepare([w.dir], 10_000);
  writeFileSync(go, "");
  assert.equal((await b).map.get(w.dir), w.copy);
  assert.equal(readFileSync(runs, "utf8"), "x\n");
  rmSync(go);
  const c = await refs.prepare([w.dir]);
  assert.deepEqual([c.map.get(w.dir), c.dropped, c.stale], [w.copy, [], ["ref-docs"]]);
  writeFileSync(go, "");
  await refs.prepare([w.dir]); // 残した process の終わりを待つ
});

test("写し: 終わらない物は giveUpMs で止めて log に残し、作りかけを消す。消えた plugin も投げない", async () => {
  const w = world();
  const refs = createTempRefs({ stateDir: w.state, giveUpMs: 1, log: (m) => void w.logs.push(m) });
  const p = await refs.prepare([w.dir]);
  assert.deepEqual(p.dropped, ["ref-docs"]);
  assert.match(w.logs.join("\n"), /写せない: ref-docs .*秒で終わらない/);
  assert.deepEqual(readdirSync(join(w.state, TEMP_REFS_DIRNAME)), []);
  const q = await createTempRefs({ stateDir: w.state }).prepare([join(w.state, "reference-plugins/none/ref-x")]);
  assert.deepEqual(q.dropped, ["ref-x"]);
});

test("warm: 今在る plugin を写し、消えた session の写しと作りかけを消す", async () => {
  const w = world();
  const root = join(w.state, TEMP_REFS_DIRNAME);
  for (const n of ["gone/ref-x", ".new-1"]) mkdirSync(join(root, n), { recursive: true });
  const p = await createTempRefs({ stateDir: w.state }).warm(join(w.state, "reference-plugins"));
  assert.equal(p.map.get(w.dir), w.copy);
  assert.deepEqual(readdirSync(root), ["+bantou"]);
  assert.equal((await createTempRefs({ stateDir: w.state }).warm(join(w.state, "nothing"))).map.size, 0);
});

test("参照フォルダの置き場 current: 作り直さず、参照フォルダ（遅い mount かもしれない）に触らずに今の物を返す", () => {
  const w = world();
  rmSync(w.folder, { recursive: true });
  assert.deepEqual(w.rp.current("Bantou", [w.folder]).pluginDirs, [w.dir]);
  assert.deepEqual(w.rp.current("none", [w.folder]), { dir: null, pluginDirs: [] });
});

test("壁の拒否の読み取り: 重なりと dtracehelper を除く", () => {
  const l = (op: string) => `x E kernel[0:1] [r] Sandbox: 2.1.347(12) deny(1) ${op}\n`;
  assert.deepEqual(parseDenials(l("file-write-data /dev/dtracehelper") + l("file-write-create /a b") + l("file-write-create /a b") + l("file-write-unlink /c")), ["file-write-create /a b", "file-write-unlink /c"]);
});

function chats(w: ReturnType<typeof world>, script: string, over: Partial<TempChatsDeps> = {}) {
  const budget = createBufferBudget({ epoch: "e" });
  const bin = join(w.state, "claude");
  writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return createTempChats({
    hub: createConversationHub({ budget }),
    budget,
    launch: async () => ({ ok: true, command: bin, args: buildClaudeStreamArgs({ permissionMode: "default", pluginDirs: [w.dir] }), env: { HOME: w.state, PATH: "/usr/bin:/bin", BANTOU_SESSION_TOKEN: "tok" } as NodeJS.ProcessEnv, cwd: w.state }),
    revoke: () => {},
    canOpen: () => undefined,
    mainSend: () => ({ ok: false, reason: "-" }),
    gateUrl: () => "http://127.0.0.1:1/temp-gate",
    claudeVersion: async () => "2.1.347",
    claudeConfigDir: join(w.state, "cfg"),
    stateDir: w.state,
    log: (m) => void w.logs.push(m),
    ...over,
  });
}

test("起動の失敗: 時間切れと途中の終了で、利用者に読める理由を返し、log に段・秒数・伏せた stderr を残す", async () => {
  const w = world();
  const slow = await chats(w, "echo 'stuck on sk-ant-abcdefghijklmnopqrstuvwxyz012345' >&2; exec /bin/cat >/dev/null", { initializeTimeoutMs: 1000 }).open("bantou");
  assert.ok(!slow.ok && /1 秒以内に準備を終えませんでした/.test(slow.reason), JSON.stringify(slow));
  const log1 = w.logs.join("\n");
  assert.match(log1, /準備を終えない: session=bantou 段=initialize 1000ms pid=\d+ .*stderr=stuck on/);
  assert.match(log1, /起動に失敗: session=bantou 一時|起動に失敗: session=bantou claude が/);
  const dead = await chats(w, "echo 'boom: bad option' >&2; exit 3").open("bantou");
  assert.ok(!dead.ok && /準備の途中で終わりました（boom: bad option）/.test(dead.reason), JSON.stringify(dead));
  assert.doesNotMatch(JSON.stringify([slow, dead, w.logs]), /sk-ant-abc|"tok"/);
});

test("結線: claude に渡る --plugin-dir は写し。遅くて外した時は、指示に書き、log に残す", async () => {
  const w = world();
  const seen: { pluginDirs?: string[]; appendSystemPrompt?: string }[] = [];
  const driverFactory: TempChatsDeps["driverFactory"] = (o) => {
    seen.push(o.stream as never);
    throw new Error("ここまで");
  };
  await chats(w, "exit 0", { driverFactory }).open("bantou");
  assert.deepEqual(seen[0]!.pluginDirs, [w.copy]);
  rmSync(join(w.state, TEMP_REFS_DIRNAME), { recursive: true });
  await chats(w, "exit 0", { driverFactory, refs: createTempRefs({ stateDir: w.state, waitMs: 0, sh: "/usr/bin/false" }) }).open("bantou");
  assert.equal(seen[1]!.pluginDirs, undefined);
  assert.match(seen[1]!.appendSystemPrompt!, /ref-docs.*読み込んでいない/);
  assert.match(w.logs.join("\n"), /読まずに開く: session=bantou ref-docs/);
});

test("selfCheck: center の起動の時に、壁と写しの結果を 1 行残す。壁が使えなければその理由", async () => {
  const w = world();
  await chats(w, "exit 0").selfCheck(join(w.state, "reference-plugins"));
  assert.match(w.logs.at(-1)!, /一時チャットの準備: 壁 .*写し 1 件/);
  assert.deepEqual(readdirSync(join(w.state, "temp-chat-tmp")), []);
  await chats(w, "exit 0", { sandbox: { platform: "darwin", sandboxExec: "/none" } }).selfCheck(join(w.state, "reference-plugins"));
  assert.match(w.logs.at(-1)!, /開けない見込み: sandbox-exec が無い/);
});
