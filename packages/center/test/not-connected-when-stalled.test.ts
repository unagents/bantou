/**
 * fix-session-progress-subagent-only 1.2: claude の端末に、利用者の返事を待つ画面（フォルダの信頼の確認・login・続きの会話の持ち主の確認）が
 * 出ている間は、state を connected にせず（starting のまま）、一覧への知らせ（onStateChange）も connected では出さない。
 * 画面が解けて本当に接続した時は connected になり、connected の知らせが 1 回出る。
 * 画面の文は、今の test（setup-screens.test.ts・startup-prompt-supervisor.test.ts・remote-control-wrapper.test.ts・agent-claude-golden.test.ts）と
 * 読み取りの部品（src/agents/claude/setup-screens.ts・screen.ts）が知っている形を使う。
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createRemoteControlSupervisor, type ChildLike, type RcStatus, type SpawnImpl } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, what: string, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`until: タイムアウト（${what}）`);
    await sleep(10);
  }
}

/** wrapper 経由の偽の claude（pty の text を JSON 行で渡す）。 */
class Fake extends EventEmitter implements ChildLike {
  pid = 3000 + Math.floor(Math.random() * 1000);
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin: Writable = new Writable({
    write: (chunk, _e, cb) => {
      for (const l of String(chunk).split("\n")) if (l && (JSON.parse(l) as { t?: string }).t === "stop") setImmediate(() => this.finish(143));
      cb();
    },
  });
  kill(): boolean {
    return true;
  }
  text(data: string): void {
    this.stdout.write(`${JSON.stringify({ t: "text", data })}\n`);
  }
  finish(code: number): void {
    this.stdout.write(`${JSON.stringify({ t: "exit", code, signal: null })}\n`);
    this.emit("exit", 0, null);
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => this.emit("close", 0, null));
  }
}

// ---- 画面の文（出所は各行の注を見る） ----
/** フォルダの信頼の確認（setup-screens.test.ts「フォルダの確認は今まで通り」・setup-screens.ts の TRUST_PROMPT_TEXT）。 */
const TRUST = "Accessing workspace:\n❯ 1. Yes, I trust this folder\n  2. No, exit\n";
/** login を求める文（startup-prompt-supervisor.test.ts・remote-control-wrapper.test.ts の 401 の行。screen.ts の LOGIN_REQUIRED_TEXT）。 */
const LOGIN_REQUIRED = "⏺ Please run /login · APIError: 401 OAuth access token has expired.\n";
/** login の URL（agent-claude-golden.test.ts の作り物の id の形）と、その画面（remote-control-wrapper.test.ts の折返しの形）。 */
const LOGIN_URL = "https://claude.com/cai/oauth/authorize?code=true&client_id=FAKE-ID&response_type=code&state=FAKE_STATE";
const LOGIN_SCREEN = `Browser didn't open? Use the url below to sign in (c to copy)\n${LOGIN_URL}\n\n\nPaste code here if prompted >\n`;
/** 続きの会話の持ち主の確認（2.1.339〜。setup-screens.test.ts の ACCOUNT / ORG）。 */
const ACCOUNT = "  This session belongs to another account\n\n  Started as    another account\n  Logged in as  user@example.com\n\n  ❯ Exit Claude Code\n    Change login\n    Copy to user@example.com and continue\n\n  Enter to confirm · Esc to exit\n";
const ORG = "  This session belongs to another organization\n\n  Started as    another organization\n  Logged in as  user@example.com\n\n  ❯ Exit Claude Code\n    Change login\n    Copy to user@example.com and continue\n    Continue, and don't ask again for acme\n\n  Enter to confirm · Esc to exit\n";
/** 本当に接続した時の表示（setup-screens.test.ts「確定の前に準備完了が来れば出さない」）。 */
const READY = "Remote Control active https://claude.ai/code/session_abc123\n";

let dir: string;
let cfg: Config;
let launches: { args: string[]; child: Fake }[];
let spawnImpl: SpawnImpl;
const project: ProjectConfig = { name: "pm1", path: "/work/pm1", spawn: "same-dir", permissionMode: "plan", autostart: false };

beforeEach(async () => {
  await mkdir(".test-tmp", { recursive: true });
  dir = resolve(await mkdtemp(join(".test-tmp", "ncs-")));
  cfg = parseConfig(
    { remoteControl: { claude: "fake-claude", restartDelayMs: 30, maxRestarts: 2, stopGraceMs: 200, env: { CLAUDE_CONFIG_DIR: join(dir, "cc") } }, logDir: join(dir, "logs") },
    join(dir, "c.json"),
  );
  launches = [];
  spawnImpl = (_c, args) => {
    const child = new Fake();
    launches.push({ args, child });
    return child;
  };
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function make() {
  const notes: string[] = [];
  const sup = createRemoteControlSupervisor({
    config: cfg,
    log: () => {},
    spawnImpl,
    onStateChange: (_n: string, st: RcStatus) => void notes.push(st.state),
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/w", mcpUrl: () => null, statusLineSelf: ["/fake/c"] },
  });
  sup.add(project, { wrapper: true });
  return { sup, notes };
}
const connectedNotes = (notes: string[]): number => notes.filter((s) => s === "connected").length;

/**
 * 画面を出して、確認の待ち（300 ms）を越えるまで待ち、state が connected でない（starting のまま）・connected の知らせが無い事を見る。
 * その後、画面が解けて準備完了の表示が来たら connected になり、connected の知らせがちょうど 1 回出る事を見る。
 */
async function stallThenConnect(what: string, screen: string[], opts: { resume?: boolean; extra?: (sup: ReturnType<typeof make>["sup"]) => void } = {}): Promise<void> {
  const { sup, notes } = make();
  try {
    await sup.start("pm1", opts.resume ? { resume: true } : {});
    const child = launches[0].child;
    for (const c of screen) child.text(c);
    await sleep(600);
    // 描き直しで同じ画面が重ねて来ても変わらない
    for (const c of screen) child.text(c);
    await sleep(400);
    const st = sup.status("pm1");
    assert.equal(st.state, "starting", `${what}: 画面が出ている間は starting のまま（${st.state}）`);
    assert.notEqual(st.ready, true, `${what}: 準備完了にしない`);
    assert.equal(connectedNotes(notes), 0, `${what}: connected の知らせを出さない（${notes.join(",")}）`);
    opts.extra?.(sup);
    // 画面が解けて、本当に接続した
    child.text(READY);
    await until(() => sup.status("pm1").state === "connected", `${what}: connected`);
    await sleep(150);
    assert.equal(connectedNotes(notes), 1, `${what}: connected の知らせは 1 回（${notes.join(",")}）`);
    // 同じ表示が重ねて来ても増えない
    child.text(READY);
    await sleep(100);
    assert.equal(connectedNotes(notes), 1, `${what}: 重ねての表示で知らせは増えない（${notes.join(",")}）`);
  } finally {
    await sup.shutdown();
  }
}

test("フォルダの信頼の確認の画面の間は connected にせず知らせない。解けて接続したら connected の知らせが 1 回", async () => {
  await stallThenConnect("trust", [TRUST]);
  // 字抜け・chunk の分割（startup-prompt-supervisor.test.ts の字抜けの形）
  launches = [];
  await stallThenConnect("trust（字抜け・分割）", ["❯ 1. Yes, I trus", "t this folder\n  2. No, exit\n"]);
});

test("login を求める画面（login の URL が出る画面）の間は connected にせず知らせない。login の後に接続したら connected の知らせが 1 回", async () => {
  await stallThenConnect("login", [LOGIN_REQUIRED, LOGIN_SCREEN], {
    extra: (sup) => {
      const st = sup.status("pm1");
      assert.equal(st.auth, "login_required", "login が要る事は拾っている");
      assert.equal(st.loginUrl, null, "bantou が /login を始めていないので login の URL は loginUrl に載せない");
      assert.equal(st.sessionUrl ?? null, null, "login の URL を session の URL と取り違えない");
    },
  });
});

test("続きの会話の持ち主の確認（account・organization）の画面の間は connected にせず知らせない。解けて接続したら connected の知らせが 1 回", async () => {
  await stallThenConnect("account", [ACCOUNT], { resume: true });
  launches = [];
  // 分割して届く形（setup-screens.test.ts の分割）
  await stallThenConnect("organization（分割）", ORG.match(/[\s\S]{1,23}/g)!, { resume: true });
});
