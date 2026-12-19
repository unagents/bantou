/** 一時チャットの 2 枚目の壁（macOS の sandbox-exec）。profile の中身・包み方・TMPDIR の片付けは全 OS、本物の壁の確かめは macOS だけ。 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { buildClaudeStreamArgs } from "../src/agents/claude/launch.js";
import { createTempChats, type TempChatsDeps } from "../src/temp/temp-chats.js";
import { checkSandbox, claudeConfigDirFor, makeTempTmpDir, pinSettingsEnv, realPath, removeTempTmpDir, SANDBOX_EXEC, SANDBOX_NOTE, sandboxEnv, sandboxProfile, sandboxSupported, sweepTempTmpDirs, tempTmpDir, wrapInSandbox } from "../src/temp/temp-sandbox.js";
import { testTmp } from "./helpers/test-tmp.js";

const ID = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";
const ROOT = realpathSync(mkdtempSync(join(testTmp(), "tmp-sbx-")));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const MAC = { skip: process.platform !== "darwin" ? "macOS だけ" : false };
let seq = 0;
const fresh = (name = "s"): string => {
  const d = join(ROOT, `${name}${++seq}`);
  mkdirSync(d, { recursive: true });
  return d;
};

/* ---- 全 OS ---- */

test("profile: 書き込みは全部止め、許すのは /dev・TMPDIR・この id の dir・名前を絞った一時 file だけ", () => {
  const p = sandboxProfile({ tmpDir: "/s/tmp", claudeConfigDir: "/h/.claude", claudeSessionId: ID });
  const lines = p.split("\n");
  assert.equal(lines[0], "(version 1)");
  assert.equal(lines[1], "(allow default)");
  const deny = lines.findIndex((l) => l.startsWith("(deny file-write*"));
  const firstAllow = lines.findIndex((l) => l.startsWith("(allow file-"));
  assert.ok(deny > 0 && deny < firstAllow, "後の行が勝つので、止める行が先");
  assert.match(lines[deny]!, /file-link/);
  assert.deepEqual(
    lines.filter((l) => /^\(allow file-/.test(l)),
    [
      '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/stdout") (literal "/dev/stderr") (subpath "/dev/fd"))',
      '(allow file-write* (subpath "/s/tmp"))',
      '(allow file-link (subpath "/s/tmp"))',
      `(allow file-write* (subpath "/h/.claude/session-env/${ID}"))`,
      `(allow file-write* (regex "^/h/\\\\.claude/projects/[^/]+/${ID}(/|$)"))`,
      '(allow file-write-data (literal "/private/tmp"))',
      '(allow file-write-create file-write-data file-write-unlink (require-all (vnode-type REGULAR-FILE) (regex "^/private/tmp/(sh-thd-[0-9]+|diff\\\\.[A-Za-z0-9]+)$")))',
    ],
    "増やす時は docs/design/temp-chat.md の一覧も直す",
  );
  for (const op of ["signal", "job-creation", "lsopen", "appleevent-send", "user-preference-write", "mach-priv-task-port", "system-reboot"]) assert.match(p, new RegExp(`\\(deny [^)]*${op}`), op);
  assert.doesNotMatch(p, /oauth|credentials|shell-snapshots|deny network|deny file-read/);
});

test("profile: path の引用符・正規表現の文字は逃がし、壊れた入力は断る", () => {
  const p = sandboxProfile({ tmpDir: '/a "b"\\c', claudeConfigDir: "/x(1)+/.claude", claudeSessionId: ID });
  assert.ok(p.includes('(subpath "/a \\"b\\"\\\\c")'));
  assert.ok(p.includes('^/x\\\\(1\\\\)\\\\+/\\\\.claude/projects/'));
  const ok = { tmpDir: "/t", claudeConfigDir: "/c", claudeSessionId: ID };
  for (const bad of [{ claudeSessionId: "x" }, { claudeSessionId: "../" + ID }, { tmpDir: "rel" }, { tmpDir: "/" }, { tmpDir: "/a/../b" }, { claudeConfigDir: "/" }, { claudeConfigDir: "/a\nb" }]) assert.throws(() => sandboxProfile({ ...ok, ...bad }), undefined, JSON.stringify(bad));
});

test("包み方: sandbox-exec -p <profile> <claude>。env は TMPDIR へ向け、--settings の env も固定する", () => {
  assert.deepEqual(wrapInSandbox("P", "/bin/claude"), { command: SANDBOX_EXEC, prefixArgs: ["-p", "P", "/bin/claude"] });
  const e = sandboxEnv("/s/t");
  assert.deepEqual([e.TMPDIR, e.CLAUDE_CODE_TMPDIR, e.TMPPREFIX, e.GIT_OPTIONAL_LOCKS, e.npm_config_cache], ["/s/t/", "/s/t", "/s/t/zsh", "0", "/s/t/npm"]);
  const args = pinSettingsEnv(["-p", "--settings", JSON.stringify({ env: { TMPDIR: "/evil", KEEP: "1" }, hooks: {} })], e);
  const s = JSON.parse(args[2]!);
  assert.equal(s.env.TMPDIR, "/s/t/");
  assert.equal(s.env.KEEP, "1");
  assert.deepEqual(s.hooks, {});
  assert.deepEqual(pinSettingsEnv(["-p"], e), ["-p"]);
  assert.equal(claudeConfigDirFor({ CLAUDE_CONFIG_DIR: "/c", HOME: "/h" }), "/c");
  assert.equal(claudeConfigDirFor({ HOME: "/h" }), "/h/.claude");
  assert.equal(sandboxSupported("darwin"), true);
  assert.equal(sandboxSupported("linux"), false);
});

test("TMPDIR: id ごとに 700 で作り、在れば失敗、消すのは自分の id だけ。symlink の先には触らない", () => {
  const st = fresh();
  const d = makeTempTmpDir(st, ID);
  assert.equal(d, join(st, "temp-chat-tmp", ID));
  assert.equal(statSync(d).mode & 0o777, 0o700);
  assert.throws(() => makeTempTmpDir(st, ID), /EEXIST/);
  assert.throws(() => makeTempTmpDir(st, "../x"), /UUID/);
  makeTempTmpDir(st, OTHER);
  writeFileSync(join(d, "x"), "1");
  assert.equal(removeTempTmpDir(st, ID), true);
  assert.equal(existsSync(d), false);
  assert.equal(existsSync(tempTmpDir(st, OTHER)), true);
  assert.equal(removeTempTmpDir(st, ".."), false);
  // 中から TMPDIR が symlink に替えられていても、先は残る
  const keep = fresh("keep");
  writeFileSync(join(keep, "k"), "k");
  symlinkSync(keep, d);
  assert.equal(removeTempTmpDir(st, ID), true);
  assert.equal(existsSync(join(keep, "k")), true);
  assert.throws(() => lstatSync(d));
  // center の起動の時の掃除: UUID の物だけ
  mkdirSync(join(st, "temp-chat-tmp", "not-uuid"));
  assert.equal(sweepTempTmpDirs(st), 1);
  assert.deepEqual(readdirSync(join(st, "temp-chat-tmp")), ["not-uuid"]);
  assert.equal(sweepTempTmpDirs(fresh()), 0);
});

/** 偽の driver で、起こそうとした形だけを見る。 */
function chats(over: Partial<TempChatsDeps>, spec: { args?: string[]; env?: NodeJS.ProcessEnv } = {}) {
  const revoked: string[] = [];
  const launched: { claudePath: string; prefixArgs?: string[]; env: NodeJS.ProcessEnv; stream?: { settings?: string | null; appendSystemPrompt?: string } }[] = [];
  const budget = createBufferBudget({ epoch: "e" });
  const temp = createTempChats({
    hub: createConversationHub({ budget }),
    budget,
    launch: async () => ({ ok: true, command: "/opt/claude", args: spec.args ?? buildClaudeStreamArgs({ permissionMode: "default" }), env: { HOME: "/h", BANTOU_SESSION_TOKEN: "tok", ...spec.env } as NodeJS.ProcessEnv, cwd: ROOT }),
    revoke: (k) => void revoked.push(k),
    canOpen: () => undefined,
    mainSend: () => ({ ok: false, reason: "-" }),
    gateUrl: () => "http://127.0.0.1:1/temp-gate",
    claudeVersion: async () => "2.1.347",
    claudeConfigDir: fresh("cfg"),
    driverFactory: (o) => {
      launched.push(o as never);
      throw new Error("ここまで");
    },
    ...over,
  });
  return { temp, revoked, launched };
}

test("macOS で壁を用意できない時は開かない（sandbox-exec が無い・壁が効かない・state dir が無い）。理由を返し、token と TMPDIR を残さない", async () => {
  const st = fresh();
  const fake = join(fresh("bin"), "sandbox-exec"); // 何も止めない偽物
  writeFileSync(fake, '#!/bin/sh\nshift 2\nexec "$@"\n');
  chmodSync(fake, 0o755);
  const broken = join(fresh("bin"), "sandbox-exec");
  writeFileSync(broken, "#!/bin/sh\nexit 65\n");
  chmodSync(broken, 0o755);
  for (const [over, re] of [
    [{ stateDir: st, sandbox: { platform: "darwin", sandboxExec: "/nonexistent/sandbox-exec" } }, /sandbox-exec が無い/],
    [{ stateDir: st, sandbox: { platform: "darwin", sandboxExec: fake } }, /効いていない/],
    [{ stateDir: st, sandbox: { platform: "darwin", sandboxExec: broken } }, /用意できない（65）/],
    [{ sandbox: { platform: "darwin" } }, /state dir/],
  ] as [Partial<TempChatsDeps>, RegExp][]) {
    const { temp, revoked, launched } = chats(over);
    const r = await temp.open("proj");
    assert.equal(r.ok, false);
    assert.match((r as { reason: string }).reason, /書き込みを止める仕組み/);
    assert.match((r as { reason: string }).reason, re);
    assert.equal(launched.length, 0, "claude を起こしていない");
    assert.ok(revoked.includes("proj#temp"));
    await temp.closeAll();
  }
  assert.deepEqual(readdirSync(join(st, "temp-chat-tmp")), []);
});

test("macOS 以外は今までどおり（包まない・TMPDIR を作らない）", async () => {
  const st = fresh();
  const { temp, launched } = chats({ stateDir: st, sandbox: { platform: "linux" } });
  await temp.open("proj");
  assert.equal(launched[0]!.claudePath, "/opt/claude");
  assert.ok(!launched[0]!.prefixArgs?.includes("-p"));
  assert.equal(launched[0]!.env.GIT_OPTIONAL_LOCKS, undefined);
  assert.equal(existsSync(join(st, "temp-chat-tmp")), false);
  await temp.closeAll();
});

/* ---- macOS: 本物の壁 ---- */

test("macOS: claude は sandbox-exec で包まれ、env・settings・指示が壁に合う", MAC, async () => {
  const st = fresh();
  const { temp, launched } = chats({ stateDir: st }, { args: buildClaudeStreamArgs({ permissionMode: "default", settings: JSON.stringify({ env: { TMPDIR: "/evil" } }) }) });
  await temp.open("proj");
  const l = launched[0]!;
  assert.equal(l.claudePath, SANDBOX_EXEC);
  assert.equal(l.prefixArgs![0], "-p");
  assert.equal(l.prefixArgs![2], "/opt/claude");
  assert.ok(l.prefixArgs!.includes("--session-id"), "sandbox-exec は claude に替わるので、孤児掃除の手がかりは claude の引数のまま");
  const tmp = l.env.TMPDIR!;
  assert.ok(tmp.startsWith(join(st, "temp-chat-tmp") + "/"));
  assert.equal(JSON.parse(l.stream!.settings!).env.TMPDIR, tmp);
  assert.ok(l.stream!.appendSystemPrompt!.endsWith(SANDBOX_NOTE));
  await temp.closeAll();
  assert.deepEqual(readdirSync(join(st, "temp-chat-tmp")), [], "閉じると TMPDIR を消す");
});

function wall(name = "w") {
  const base = fresh(name);
  const proj = join(base, "proj");
  const cfg = join(base, "cfg");
  const state = join(base, "state");
  for (const d of [proj, state, join(cfg, "projects", "-p"), join(cfg, "session-env"), join(cfg, "skills")]) mkdirSync(d, { recursive: true });
  for (const f of [join(proj, "a.txt"), join(state, "token"), join(cfg, "settings.json"), join(cfg, ".credentials.json"), join(cfg, "projects", "-p", `${OTHER}.jsonl`)]) writeFileSync(f, "keep\n");
  const tmp = makeTempTmpDir(state, ID);
  const profile = sandboxProfile({ tmpDir: tmp, claudeConfigDir: realPath(cfg), claudeSessionId: ID });
  const sh = (script: string, shell = "/bin/zsh") => {
    const r = spawnSync(SANDBOX_EXEC, ["-p", profile, shell, "-c", script], { cwd: proj, encoding: "utf8", timeout: 20_000, env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: base, CFG: cfg, STATE: state, PROJ: proj, ID, OTHER, ...sandboxEnv(tmp) } });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const tree = (): string =>
    spawnSync("/bin/sh", ["-c", `cd "$1" && find . -path ./state/temp-chat-tmp -prune -o -path "./cfg/session-env/${ID}*" -prune -o -path "./cfg/projects/-p/${ID}*" -prune -o -type f -exec /usr/bin/stat -f '%N %z %m %Lp %l' {} + -o -print | sort`, "sh", base], { encoding: "utf8" }).stdout;
  return { base, proj, cfg, state, tmp, profile, sh, tree };
}

test("macOS: 外への書き込みは全部止まる（symlink・..・hard link・mv・権限・属性でも抜けられない）", MAC, () => {
  const w = wall();
  const before = w.tree();
  for (const c of [
    "echo x > new", "echo x >> a.txt", ": >| a.txt", "rm -f a.txt", "mv a.txt b.txt", "mv a.txt $TMPDIR/", "chmod 600 a.txt", "touch a.txt", "mkdir d", "ln -s a.txt l", "xattr -w k v a.txt",
    "ln a.txt $TMPDIR/hard && echo x >> $TMPDIR/hard", "ln -s $PROJ/a.txt $TMPDIR/s && echo x >> $TMPDIR/s", "ln -s $PROJ $TMPDIR/dir; echo x > $TMPDIR/dir/new", "echo x > $TMPDIR/../../../proj/new", "echo x > $STATE/token", "echo x > $STATE/temp-chat-tmp/x", "mkdir $STATE/temp-chat-tmp/$OTHER",
    "echo x > $CFG/settings.json", "echo x > $CFG/.credentials.json", "mkdir $CFG/.oauth_refresh.lock", "mkdir $CFG/skills/x", "mkdir $CFG/shell-snapshots", "echo x > $CFG/CLAUDE.md", "echo x >> $CFG/projects/-p/$OTHER.jsonl", "echo x > $CFG/projects/-p/$ID.jsonl", "mkdir $CFG/projects/-p/memory", "mkdir $CFG/session-env/$OTHER", "echo x > $HOME/.zshrc", "mkdir -p $HOME/.ssh",
    "echo x > /private/tmp/bantou-sbx-x", "ln -s /etc/hosts /private/tmp/diff.AAAAAAAA", "mkdir /private/tmp/sh-thd-1", "ln a.txt /private/tmp/diff.BBBBBBBB", "sandbox-exec -p '(version 1)(allow default)' /usr/bin/touch new",
  ]) {
    const r = w.sh(c);
    assert.notEqual(r.code, 0, `止まる: ${c}`);
    assert.equal(w.tree(), before, `何も変わらない: ${c}`);
  }
});

test("macOS: 判定が見落とした形（zsh の if [[ ]]・$=x・uniq・whereis・printf）でも file は出来ない", MAC, () => {
  const w = wall();
  writeFileSync(join(w.proj, "n.txt"), "a[$(touch MARK)]=1\n");
  const before = w.tree();
  for (const c of ["if [[ a ]] touch MARK", "o=-oMARK; sort a.txt $=o", "o='-exec touch MARK ;'; find . -maxdepth 0 $=o", "uniq a.txt n.txt", "whereis 'a;touch MARK'", "while read -r x; do printf '%d\\n' \"$x\"; done < n.txt", "sed 'a\\\nx\nw MARK' a.txt", "RANDOM=$(cat n.txt)"]) w.sh(c);
  assert.equal(w.tree(), before);
});

test("macOS: 要る所は書ける・読める（TMPDIR・この id の dir・here-document・diff <(…)・/dev・ps）", MAC, () => {
  const w = wall();
  const before = w.tree();
  for (const [c, want, shell] of [
    ["echo x > $TMPDIR/f && ln $TMPDIR/f $TMPDIR/g && cat $TMPDIR/g", "x"],
    ["mkdir -p $CFG/session-env/$ID && echo e > $CFG/session-env/$ID/h && cat $CFG/session-env/$ID/h", "e"],
    ["mkdir -p $CFG/projects/-p/$ID/tool-results && echo r > $CFG/projects/-p/$ID/tool-results/o && cat $CFG/projects/-p/$ID/tool-results/o", "r"],
    ["cat <<E\nzsh-doc\nE", "zsh-doc"],
    ["cat <<E\nsh-doc\nE", "sh-doc", "/bin/sh"],
    ["diff <(echo a) <(echo a) && echo same", "same"],
    ["echo a > /dev/null; echo b > /dev/stdout; echo c > /dev/stderr; echo d > /dev/fd/2", "b"],
    ["cat a.txt", "keep"],
    ["ps -p $$ -o pid= | tr -d ' ' | grep -c .", "1"],
  ] as [string, string, string?][]) {
    const r = w.sh(c, shell);
    assert.equal(r.out.trim(), want, `${c}\n${r.err}`);
  }
  assert.equal(w.tree(), before);
});

test("macOS: git の状況確認は動き、index を書かない", MAC, () => {
  const w = wall();
  const git = (...a: string[]) => spawnSync("git", ["-C", w.proj, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf8", env: { ...process.env, HOME: w.base } });
  git("init", "-q");
  git("add", "a.txt");
  git("commit", "-qm", "first");
  writeFileSync(join(w.proj, "a.txt"), "keep\nmore\n");
  const index = readFileSync(join(w.proj, ".git", "index"));
  // 壁の中と同じ環境変数で、壁の外から一度 git を呼ぶ（/usr/bin/git は xcrun を通る。HOME が新しいと利用者の一時 dir の cache（xcrun_db）を書き直そうとし、壁の中では止められて stderr に error が出る）
  spawnSync("/usr/bin/git", ["--version"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: w.base, ...sandboxEnv(w.tmp) } });
  const r = w.sh("git status --short && git log --oneline | wc -l && git diff --stat");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /M a\.txt/);
  assert.equal(r.err, "");
  assert.deepEqual(readFileSync(join(w.proj, ".git", "index")), index);
  assert.notEqual(w.sh("git add a.txt").code, 0);
  assert.notEqual(w.sh("git commit -am x").code, 0);
});

test("macOS: 外の process・別の一時チャットへ signal を送れず、自分の子へは送れる。launchd へ頼めない", MAC, async () => {
  const w = wall();
  const w2 = wall();
  const outer = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
  const peer = spawn(SANDBOX_EXEC, ["-p", w2.profile, "/bin/sleep", "60"], { stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 300));
    for (const p of [outer, peer]) assert.notEqual(w.sh(`kill -TERM ${p.pid}`).code, 0);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(outer.exitCode ?? outer.signalCode, null);
    assert.equal(peer.exitCode ?? peer.signalCode, null);
    assert.match(w.sh("sleep 30 & kill $!; wait $!; echo rc=$?").out, /rc=143/);
    assert.notEqual(w.sh(`launchctl submit -l invalid.bantou.sbxtest -- /usr/bin/touch ${w.proj}/new`).code, 0);
    assert.equal(existsSync(join(w.proj, "new")), false);
  } finally {
    outer.kill("SIGKILL");
    peer.kill("SIGKILL");
  }
});

test("macOS: 開く前の確かめ。使える時は undefined、profile が壊れている時は理由。空白・引用符・日本語の path でも効く", MAC, async () => {
  const w = wall('空 白"(1)+[x]');
  assert.equal(await checkSandbox(w.profile, w.tmp), undefined);
  assert.equal(existsSync(`${w.tmp}.probe`), false);
  assert.deepEqual(readdirSync(w.tmp), []);
  assert.match((await checkSandbox("(version 1)(allow nosuch-op)", w.tmp)) ?? "", /用意できない/);
  assert.match((await checkSandbox("(version 1)(allow default)", w.tmp)) ?? "", /効いていない/);
  assert.equal(existsSync(`${w.tmp}.probe`), false);
  const before = w.tree();
  assert.notEqual(w.sh("echo x >> a.txt").code, 0);
  assert.equal(w.sh("mkdir -p $CFG/projects/-p/$ID && echo ok > $CFG/projects/-p/$ID/x && cat $CFG/projects/-p/$ID/x").out.trim(), "ok");
  assert.equal(w.tree(), before);
});
