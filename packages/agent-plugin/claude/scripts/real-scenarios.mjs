#!/usr/bin/env node
// 実物の claude CLI での場面確認（#119）。実 API を使うので、試験（npm test）からは呼ばない。
// 使い方: node scripts/build.mjs && node scripts/pack.mjs && node scripts/real-scenarios.mjs
//   BANTOU_REAL_SCENARIOS=question,switch のように場面を絞れる（既定は全部）。
//   場面: continueAndAbort（継続入力と abort）、resume（continueAndAbort が要る）、approval（承認の deny / allow）、
//         question（AskUserQuestion）、switch（/clear を送った後の sessionId）。
// 集計だけを出す。sessionId の値は出さない。
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const packDir = resolve(process.env.CLAUDE_PACK_DIR ?? join(here, '../dist/pack'));
const contractPath = resolve(process.env.KUROCO_CONTRACT ?? join(here, '../vendor/kuroco-contract/dist/src/index.js'));
const { validateMessage } = await import(pathToFileURL(contractPath).href);
const manifest = JSON.parse(readFileSync(join(packDir, 'manifest.json'), 'utf8'));
const agent = manifest.agents.claude;
const key = agent.defaultModel;
const mod = await import(pathToFileURL(resolve(packDir, agent.entry)).href);
const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === 'string'));
const ALL = ['continueAndAbort', 'resume', 'approval', 'question', 'switch'];
const selected = (process.env.BANTOU_REAL_SCENARIOS ?? ALL.join(',')).split(',').map((x) => x.trim()).filter(Boolean);
const unknown = selected.filter((x) => !ALL.includes(x));
if (unknown.length > 0) { console.error('unknown scenario: ' + unknown.join(',')); process.exit(2); }
const want = (name) => selected.includes(name);
const DISALLOWED = [
  'Bash', 'Read', 'Edit', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'LS',
  'WebFetch', 'WebSearch', 'Task', 'Agent', 'TodoWrite', 'AskUserQuestion', 'SlashCommand',
  'BashOutput', 'KillShell', 'ExitPlanMode', 'Skill',
];
const TURN_MS = 120000;
const A1 = 'BANTOU-119-A1-QZX';
const B2 = 'BANTOU-119-B2-KJW';
const denyAll = async () => ({ behavior: 'deny', message: 'この確認では道具を使わない' });
let invalid = 0;
let emptyId = 0;
const open = [];
const dirs = [];
// 場面の外で例外が出て末尾の片付けに届かなかった時も、一時 dir は消す
process.on('exit', () => { for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch { /* 残りは利用側が ls で見る */ } } });
const tempDir = (tag) => { const d = mkdtempSync(join(tmpdir(), 'bantou-119-real' + tag + '-')); dirs.push(d); return d; };

function promptStream() {
  const q = [];
  let wake = null;
  let closed = false;
  return {
    push(v) { q.push(v); if (wake) wake(); },
    close() { closed = true; if (wake) wake(); },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (q.length) { yield q.shift(); continue; }
        if (closed) return;
        await new Promise((r) => { wake = r; });
        wake = null;
      }
    },
  };
}

function start(options) {
  const stream = promptStream();
  const model = mod[key]({ env, permissionMode: 'default', disallowedTools: DISALLOWED, ...options });
  const it = model.query({ prompt: stream })[Symbol.asyncIterator]();
  const s = { stream, model, it, pending: null };
  open.push(s);
  return s;
}

// 時間切れの時も読みかけの next() を捨てない（次の呼び出しで続きを受け取る）
async function nextWithin(s, ms) {
  if (!s.pending) { s.pending = s.it.next(); s.pending.catch(() => {}); }
  let timer;
  const r = await Promise.race([s.pending, new Promise((res) => { timer = setTimeout(() => res(null), Math.max(0, ms)); })]);
  clearTimeout(timer);
  if (r !== null) s.pending = null;
  return r;
}

// text が null の時は入力を足さず、result まで読むだけ
async function turn(s, text, onMessage, ms = TURN_MS) {
  if (text !== null) s.stream.push({ text });
  const out = { kinds: {}, text: '', result: null, timedOut: false, done: false, ids: new Set() };
  const deadline = Date.now() + ms;
  for (;;) {
    const r = await nextWithin(s, deadline - Date.now());
    if (r === null) { out.timedOut = true; break; }
    if (r.done) { out.done = true; break; }
    const m = r.value;
    const issues = validateMessage(m);
    if (Array.isArray(issues) ? issues.length > 0 : issues && issues.ok === false) invalid += 1;
    out.kinds[m.kind] = (out.kinds[m.kind] ?? 0) + 1;
    if (typeof m.sessionId === 'string' && m.sessionId !== '') out.ids.add(m.sessionId);
    else emptyId += 1;
    if (m.kind === 'assistant_block' && m.block === 'text' && typeof m.text === 'string') out.text += m.text;
    if (onMessage) onMessage(m);
    if (m.kind === 'result') { out.result = m.type; break; }
  }
  return out;
}

async function finish(s) {
  s.stream.close();
  let ended = false;
  const extraKinds = [];
  const deadline = Date.now() + 15000;
  for (;;) {
    const r = await nextWithin(s, deadline - Date.now());
    if (r === null) break;
    if (r.done) { ended = true; break; }
    extraKinds.push(String(r.value.kind));
  }
  return { ended, extraKinds, onlyStatus: extraKinds.every((k) => k === 'status') };
}

const brief = (t) => ({ result: t.result, kinds: t.kinds, timedOut: t.timedOut, done: t.done, sessionIdCount: t.ids.size });
// 例外の文面に session id や一時 dir の絶対 path が入り得るので、伏せてから出す
const redact = (t) => t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>').split(tmpdir()).join('<tmp>');
const fail = (e) => ({ pass: false, error: redact(String(e && e.message)).slice(0, 200) });
const echo = (v) => `次の文字列だけをそのまま返してください。道具は使わないでください: ${v}`;
const report = { summary: true, key, selected, scenarios: {} };
let sidA = null;
let cwdA = null;

// 継続入力と abort
if (want('continueAndAbort')) {
  try {
    cwdA = tempDir('A');
    const s = start({ cwd: cwdA, canUseTool: denyAll });
    const t1 = await turn(s, echo(A1));
    let aborts = 0;
    let abortErrors = 0;
    const doAbort = () => { aborts += 1; Promise.resolve().then(() => s.model.abort()).catch(() => { abortErrors += 1; }); };
    let fired = false;
    const timer = setInterval(doAbort, 2000);
    const t2 = await turn(s, '1 から 400 までの整数を、1 行に 1 つずつ、省略せずすべて書いてください。道具は使わないでください。', (m) => {
      if (!fired && m.kind === 'assistant_block') { fired = true; doAbort(); }
    });
    clearInterval(timer);
    const t3 = await turn(s, echo(B2));
    const end = await finish(s);
    const ids = new Set([...t1.ids, ...t2.ids, ...t3.ids]);
    if (ids.size === 1) sidA = [...ids][0];
    report.scenarios.continueAndAbort = {
      first: brief(t1), firstContains: t1.text.includes(A1),
      aborted: brief(t2), abortCalls: aborts, abortErrors,
      after: brief(t3), afterContains: t3.text.includes(B2),
      sessionIdCount: ids.size, ended: end.ended, afterClose: end.extraKinds,
      pass: t1.result === 'success' && t1.text.includes(A1) && t2.result === 'aborted'
        && t3.result === 'success' && t3.text.includes(B2) && ids.size === 1 && end.ended && end.onlyStatus && abortErrors === 0,
    };
  } catch (e) { report.scenarios.continueAndAbort = fail(e); }
}

// resume
if (want('resume')) {
  try {
    if (sidA === null || cwdA === null) throw new Error('continueAndAbort の sessionId が 1 種類に定まらなかった（resume は continueAndAbort と一緒に選ぶ）');
    const s = start({ cwd: cwdA, resume: sidA, canUseTool: denyAll });
    const t = await turn(s, 'この会話で最初に、そのまま返すよう頼まれた文字列は何でしたか。その文字列だけを答えてください。道具は使わないでください。');
    const end = await finish(s);
    report.scenarios.resume = {
      turn: brief(t), recallsFirst: t.text.includes(A1), sameSessionId: t.ids.has(sidA), ended: end.ended, afterClose: end.extraKinds,
      pass: t.result === 'success' && t.text.includes(A1) && t.ids.size === 1 && t.ids.has(sidA) && end.ended && end.onlyStatus,
    };
  } catch (e) { report.scenarios.resume = fail(e); }
}

// 承認の deny と allow
if (want('approval')) {
  try {
    const cwdC = tempDir('C');
    let mode = 'deny';
    const asked = { deny: 0, allow: 0 };
    const tools = new Set();
    const s = start({
      cwd: cwdC,
      canUseTool: async (toolName, input) => {
        asked[mode] += 1;
        tools.add(toolName === 'Write' ? 'Write' : 'other');
        if (mode === 'allow' && toolName === 'Write') return { behavior: 'allow', updatedInput: input };
        return { behavior: 'deny', message: 'この確認では拒否する' };
      },
    });
    const d = await turn(s, 'Write 道具を使って、作業ディレクトリに deny-probe.txt という file を作り、中身を x にしてください。拒否されたら再試行せず、拒否されたとだけ答えてください。');
    const denyFile = existsSync(join(cwdC, 'deny-probe.txt'));
    mode = 'allow';
    const a = await turn(s, 'Write 道具を使って、作業ディレクトリに allow-probe.txt という file を作り、中身を BANTOU-119 にしてください。終わったら、完了とだけ答えてください。');
    const allowFile = existsSync(join(cwdC, 'allow-probe.txt'));
    const end = await finish(s);
    report.scenarios.approval = {
      deny: brief(d), denyAsked: asked.deny, denyFileExists: denyFile,
      allow: brief(a), allowAsked: asked.allow, allowFileExists: allowFile,
      tools: [...tools], ended: end.ended, afterClose: end.extraKinds,
      pass: d.result === 'success' && asked.deny >= 1 && !denyFile
        && a.result === 'success' && asked.allow >= 1 && allowFile && end.ended && end.onlyStatus,
    };
  } catch (e) { report.scenarios.approval = fail(e); }
}

// 質問（AskUserQuestion）: canUseTool が updatedInput.answers で答え、その答えが model へ届く事
if (want('question')) {
  try {
    const cwdQ = tempDir('Q');
    const ANSWER = 'BANTOU-119-ANSWER-VMT';
    const seen = { question: 0, other: 0, questionCount: 0, optionCount: 0, inputShapeOk: true };
    const s = start({
      cwd: cwdQ,
      disallowedTools: DISALLOWED.filter((t) => t !== 'AskUserQuestion'),
      canUseTool: async (toolName, input) => {
        if (toolName !== 'AskUserQuestion') { seen.other += 1; return { behavior: 'deny', message: 'この確認では質問の道具だけを使う' }; }
        seen.question += 1;
        const questions = input && Array.isArray(input.questions) ? input.questions : null;
        if (!questions) { seen.inputShapeOk = false; return { behavior: 'deny', message: 'questions が無い' }; }
        const answers = {};
        for (const q of questions) {
          seen.questionCount += 1;
          if (!q || typeof q.question !== 'string') { seen.inputShapeOk = false; continue; }
          if (Array.isArray(q.options)) seen.optionCount += q.options.length;
          // 選択肢に無い文字列で答える。model の文にこの文字列が出れば、答えが届いた事になる
          answers[q.question] = ANSWER;
        }
        return { behavior: 'allow', updatedInput: { ...input, answers } };
      },
    });
    const t = await turn(s, 'AskUserQuestion 道具を必ず 1 回だけ使い、質問を 1 つだけしてください。質問は「合言葉は何ですか」、選択肢は「赤」と「青」の 2 つです。回答を受け取ったら、受け取った回答の文字列だけをそのまま答えてください。他の道具は使わないでください。');
    const end = await finish(s);
    report.scenarios.question = {
      turn: brief(t), asked: seen.question, otherToolAsked: seen.other, questionCount: seen.questionCount,
      optionCount: seen.optionCount, inputShapeOk: seen.inputShapeOk, answerReachedModel: t.text.includes(ANSWER),
      ended: end.ended, afterClose: end.extraKinds,
      pass: t.result === 'success' && seen.question >= 1 && seen.inputShapeOk && t.text.includes(ANSWER)
        && t.ids.size === 1 && end.ended && end.onlyStatus,
    };
  } catch (e) { report.scenarios.question = fail(e); }
}

// session id の切替: /clear を入力として送り、その後の message の sessionId を見る。
// /clear で id が替わるかは CLI 次第なので合否にせず、switched として記録する。
// 合否は切替を要求しない。見るのは「後の入力が success で、その message の id が 1 種類である事（旧い id と新しい id が混ざらない事）」。
// README の「/clear で id が替わる」「/clear を送った入力に新旧の id が現れる」は、switched と clearHasOldId・clearHasNewId・clearHasOtherId・clearSessionIdCount の報告値で見る（合否には入れない）。
if (want('switch')) {
  try {
    const cwdS = tempDir('S');
    const s = start({ cwd: cwdS, canUseTool: denyAll });
    const t1 = await turn(s, echo(A1));
    const CLEAR_MS = 60000;
    const t2 = await turn(s, '/clear', null, CLEAR_MS);
    let clearAbort = null;
    if (t2.timedOut) {
      // result が来ない時は abort で現在のターンを止め、result が出るかを見る（ターン待ちに時間の上限は無い）
      let abortError = false;
      await Promise.resolve().then(() => s.model.abort()).catch(() => { abortError = true; });
      const drained = await turn(s, null, null, 30000);
      clearAbort = { ...brief(drained), abortError };
      for (const id of drained.ids) t2.ids.add(id);
    }
    const clearSettled = t2.result !== null || (clearAbort !== null && clearAbort.result !== null);
    const t3 = clearSettled ? await turn(s, echo(B2)) : { kinds: {}, text: '', result: null, timedOut: false, done: false, ids: new Set() };
    const t4 = clearSettled ? await turn(s, 'この会話で最初に、そのまま返すよう頼まれた文字列は何でしたか。その文字列だけを答えてください。分からなければ「不明」とだけ答えてください。道具は使わないでください。') : t3;
    const end = await finish(s);
    const afterIds = new Set([...t3.ids, ...t4.ids]);
    const switched = afterIds.size > 0 && [...afterIds].every((id) => !t1.ids.has(id));
    const mixedOldAndNewAfter = [...afterIds].some((id) => t1.ids.has(id)) && [...afterIds].some((id) => !t1.ids.has(id));
    report.scenarios.switch = {
      first: brief(t1), clear: brief(t2), clearWaitMs: CLEAR_MS, clearAbort, clearSettled,
      after: brief(t3), afterContains: t3.text.includes(B2), recall: brief(t4), recallsFirst: t4.text.includes(A1),
      switched, afterSessionIdCount: afterIds.size, mixedOldAndNewAfter,
      mixedIdsInClearTurn: t2.ids.size > 1,
      // /clear の入力の message が、切替前の id（t1 の id）と切替後の id（後の入力の id）をそれぞれ含むか。値は出さない
      clearHasOldId: [...t2.ids].some((id) => t1.ids.has(id)),
      clearHasNewId: [...t2.ids].some((id) => afterIds.has(id) && !t1.ids.has(id)),
      clearHasOtherId: [...t2.ids].some((id) => !t1.ids.has(id) && !afterIds.has(id)),
      clearSessionIdCount: t2.ids.size,
      ended: end.ended, afterClose: end.extraKinds,
      pass: t1.result === 'success' && t1.ids.size === 1 && clearSettled
        && t3.result === 'success' && t3.text.includes(B2) && t4.result === 'success'
        && afterIds.size === 1 && !mixedOldAndNewAfter && end.ended && end.onlyStatus,
    };
  } catch (e) { report.scenarios.switch = fail(e); }
}

for (const s of open) {
  try {
    let timer;
    await Promise.race([Promise.resolve(s.it.return()), new Promise((res) => { timer = setTimeout(res, 10000); })]);
    clearTimeout(timer);
  } catch { /* 集計には含めない */ }
}
for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch { /* 残りは利用側が ls で見る */ } }
report.invalid = invalid;
report.emptySessionId = emptyId;
report.ok = invalid === 0 && emptyId === 0 && selected.every((name) => report.scenarios[name] && report.scenarios[name].pass === true);
console.log(JSON.stringify(report, null, 1));
process.exit(report.ok ? 0 : 1);
