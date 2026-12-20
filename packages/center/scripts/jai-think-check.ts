/**
 * 本物の JAI に 1 問送り、進行中の文（partial）と確定した本文（assistant_block の text）に think タグが出ない事を確かめる。
 * この worktree の code（supervisor・normalizer・session-child）を直に起こす。動いている center には繋がない。
 * 流し方: packages/center で `node --import tsx scripts/jai-think-check.ts [問い]`。要る物: jai-tui の認証と、この platform の addon。
 * 終了コード: 0 = タグ無し、1 = タグが出た、2 = 起動・返事の失敗。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { jaiChildEnv } from "../src/agents/jai/sdk.js";
import { createJaiConversationSupervisor } from "../src/agents/jai/supervisor.js";

// この file にタグをそのまま書かない（JAI の session がこの file を読むと、タグが思考の区切りとして働く）
const TAG = new RegExp("<" + "/?think>", "i");
const QUESTION = process.argv[2] ?? "17 × 23 を、途中の計算を順に考えてから、答えの数字だけを 1 行で答えてください。道具は使わないでください。";
const TIMEOUT_MS = 180_000;
const SESSION = "think-check";

const root = mkdtempSync(join(tmpdir(), "jai-think-check-"));
const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(root, s)) });
const budget = createBufferBudget({ epoch: "think-check" });
const hub = createConversationHub({ budget });
const broker = createAskBroker({ session: SESSION, hub });

let partialText = "";
let partialCount = 0;
let thinkingMarks = 0;
hub.subscribe(SESSION, 0, hub.epoch, (item) => {
  if (item.kind !== "partial") return;
  partialCount++;
  if (item.thinking) thinkingMarks++;
  partialText += item.textDelta;
});

const sup = createJaiConversationSupervisor({
  session: SESSION,
  guard,
  hub,
  budget,
  command: process.execPath,
  args: ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../src/cli.ts", import.meta.url)), "jai-session"],
  cwd: root,
  env: jaiChildEnv(process.env),
  askBroker: broker,
  permissionMode: "auto",
  firstMessage: { text: QUESTION },
  log: (m) => {
    if (process.env.JAI_THINK_CHECK_LOG) console.error(`[sup] ${m}`);
  },
});

const events = () => hub.page(SESSION, { latest: true }, 500).events;
let code = 2;
try {
  const r = await sup.start();
  if (!r.ok) throw new Error(`起動に失敗: ${JSON.stringify(r)}`);
  const end = Date.now() + TIMEOUT_MS;
  while (!events().some((e) => e.kind === "turn_end")) {
    if (Date.now() > end) throw new Error("返事が時間切れ");
    if (sup.state === "stopped") throw new Error("会話が止まった");
    await new Promise((res) => setTimeout(res, 200));
  }
  const ev = events();
  const texts = ev.flatMap((e) => (e.kind === "assistant_block" && e.block === "text" ? [e.text] : []));
  const thinks = ev.flatMap((e) => (e.kind === "assistant_block" && e.block === "thinking" ? [e.text] : []));
  const turnEnd = ev.find((e) => e.kind === "turn_end");
  const notices = ev.flatMap((e) => (e.kind === "notice" ? [e.code] : []));
  const tagInText = texts.some((t) => TAG.test(t));
  const tagInPartial = TAG.test(partialText);
  const tagInThinking = thinks.some((t) => TAG.test(t));
  console.log(`jai-think-check: turn_end=${turnEnd && "result" in turnEnd ? String(turnEnd.result) : "?"} notices=${JSON.stringify(notices)}`);
  console.log(`jai-think-check: 本文の block=${texts.length}（${texts.reduce((a, t) => a + t.length, 0)} 文字） 思考の block=${thinks.length}（${thinks.reduce((a, t) => a + t.length, 0)} 文字）`);
  console.log(`jai-think-check: partial=${partialCount} 件（うち「考え中」の印 ${thinkingMarks} 件、文 ${partialText.length} 文字）`);
  console.log(`jai-think-check: 本文の先頭: ${JSON.stringify(texts.join(" / ").slice(0, 200))}`);
  console.log(`jai-think-check: タグ: 本文=${tagInText} partial=${tagInPartial} 思考の block の中=${tagInThinking}`);
  if (texts.length === 0) throw new Error("本文の block が無い");
  code = tagInText || tagInPartial ? 1 : 0;
  console.log(code === 0 ? `jai-think-check: RESULT: OK${thinks.length === 0 ? "（ただし今回の返事に思考は無かった）" : ""}` : "jai-think-check: RESULT: NG（タグが出た）");
} catch (e) {
  console.log(`jai-think-check: NG: ${e instanceof Error ? e.message : String(e)}`);
  const ev = events();
  console.log(`jai-think-check: event の種類: ${JSON.stringify(ev.map((x) => x.kind))}`);
  console.log(`jai-think-check: notice: ${JSON.stringify(ev.flatMap((x) => (x.kind === "notice" ? [`${x.code}: ${x.text}`] : [])))}`);
} finally {
  await sup.stop();
  rmSync(root, { recursive: true, force: true });
}
process.exit(code);
