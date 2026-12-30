import assert from "node:assert";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promptStream } from "./helpers/prompt-stream.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const packDir = resolve(process.env.CLAUDE_PACK_DIR ?? join(here, "../dist/pack"));
const contractPath = resolve(
  process.env.KUROCO_CONTRACT ?? join(here, "../vendor/kuroco-contract/dist/src/index.js"),
);
const fakeClaude = join(here, "fixtures/fake-claude.mjs");
const TIMEOUT_MS = 20000;

const manifestPath = join(packDir, "manifest.json");
if (!existsSync(manifestPath)) {
  console.error("pack が無い: " + packDir + " に manifest.json が無い（CLAUDE_PACK_DIR で pack の根を指定）");
  process.exit(1);
}

const contract = await import(pathToFileURL(contractPath).href);
const { isModelExport, validateAssetManifest, validateMessage } = contract;

const temps = [];
const childPids = new Set();

function notePid(pid) {
  if (typeof pid === "number") childPids.add(pid);
}

function cleanup() {
  for (const dir of temps) {
    try {
      notePid(JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).pid);
    } catch {
      /* state 未書き、または既に消した */
    }
  }
  for (const pid of childPids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
  childPids.clear();
  while (temps.length) {
    try {
      rmSync(temps.pop(), { recursive: true, force: true });
    } catch {
      /* next cleanup */
    }
  }
}

function shQuote(s) {
  return "'" + String(s).split("'").join("'\"'\"'") + "'";
}

/**
 * Fake CLI injection.
 * findClaude path.ts:74-76 = findInPath then findViaLoginShell.
 * findInPath executable/index.ts:71-77 uses absolute PATH entries only.
 * findViaLoginShell executable/index.ts:56-68 uses env.SHELL or /bin/sh.
 * PATH is only the wrapper dir. SHELL is a missing path so login shell cannot find a real claude.
 * HOME is an empty temp dir. findClaude does not use fallback paths.
 */
function injectClaude() {
  const root = mkdtempSync(join(tmpdir(), "bantou-claude-test-"));
  temps.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const wrapper = join(bin, "claude");
  writeFileSync(
    wrapper,
    "#!/bin/sh\nexec " + shQuote(process.execPath) + " " + shQuote(fakeClaude) + " \"$@\"\n",
  );
  chmodSync(wrapper, 0o755);
  const statePath = join(root, "state.json");
  return {
    root,
    statePath,
    env: {
      PATH: bin,
      SHELL: join(root, "no-such-shell"),
      HOME: join(root, "home"),
      BANTOU_FAKE_STATE: statePath,
    },
  };
}

async function readState(statePath) {
  const start = Date.now();
  while (Date.now() - start < 5000) {
    try {
      const data = JSON.parse(readFileSync(statePath, "utf8"));
      if (typeof data.pid === "number") childPids.add(data.pid);
      return data;
    } catch {
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  throw new Error("fake CLI state was not written: " + statePath);
}

function errorCode(err) {
  let cur = err;
  for (let i = 0; i < 5 && cur; i += 1) {
    if (typeof cur.code === "string") return cur.code;
    cur = cur.cause;
  }
  return undefined;
}

function assertValid(messages) {
  assert.ok(Array.isArray(messages));
  for (const message of messages) {
    const checked = validateMessage(message);
    assert.equal(checked.ok, true, "validateMessage failed: " + JSON.stringify(checked.ok ? null : checked.issues));
  }
}

async function closeIter(iter) {
  if (iter && typeof iter.return === "function") {
    // 後始末が hang しても全体が終わるよう、5 秒で打ち切る
    let timer;
    try {
      await Promise.race([
        iter.return(),
        new Promise((r) => { timer = setTimeout(r, 5000); }),
      ]);
    } catch {
      /* ignore */
    } finally {
      clearTimeout(timer);
    }
  }
}

async function pullUntil(iter, pred) {
  const messages = [];
  while (true) {
    const next = await iter.next();
    if (next.done) return { messages, done: true };
    messages.push(next.value);
    if (pred(next.value, messages)) return { messages, done: false };
  }
}

function resultsOf(messages) {
  return messages.filter((m) => m && m.kind === "result");
}

function textOf(messages) {
  return messages
    .filter((m) => m && m.kind === "assistant_block" && typeof m.text === "string")
    .map((m) => m.text)
    .join("\n");
}

const rawManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const manifestCheck = validateAssetManifest(rawManifest);
if (!manifestCheck.ok) {
  console.error("pack manifest failed validateAssetManifest: " + JSON.stringify(manifestCheck.issues));
  process.exit(1);
}
const agent = manifestCheck.value.agents.claude;
if (!agent) {
  console.error("pack manifest has no agents.claude");
  process.exit(1);
}
const entryUrl = pathToFileURL(resolve(packDir, agent.entry)).href;
const mod = await import(entryUrl);
const modelKeys = agent.models.map((m) => m.key);
const primaryKey = modelKeys[0];

let passed = 0;
let failed = 0;

async function test(name, fn) {
  const iters = [];
  let timer;
  try {
    await Promise.race([
      fn({
        track(iter) {
          iters.push(iter);
        },
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout " + TIMEOUT_MS + "ms")), TIMEOUT_MS);
      }),
    ]);
    console.log("ok " + name);
    passed += 1;
  } catch (err) {
    console.log("FAIL " + name);
    console.log("  " + (err && err.stack ? err.stack : err));
    failed += 1;
  } finally {
    clearTimeout(timer);
    for (const iter of iters) await closeIter(iter);
    cleanup();
  }
}

function openQuery(ctx, options, prompt) {
  const model = mod[primaryKey](options);
  const output = model.query({ prompt });
  const iter = output[Symbol.asyncIterator]();
  ctx.track(iter);
  return { model, iter };
}

await test("a manifest exports aliases", async (ctx) => {
  assert.equal(manifestCheck.ok, true);
  assert.ok(agent.models.length >= 2, "need at least two model keys");
  const byValue = new Map();
  for (const item of agent.models) {
    const list = byValue.get(item.value) ?? [];
    list.push(item.key);
    byValue.set(item.value, list);
  }
  const alias = [...byValue.values()].find((keys) => keys.length >= 2);
  assert.ok(alias, "need two keys for the same value");
  assert.equal(mod.default, undefined);
  for (const key of modelKeys) {
    assert.equal(typeof mod[key], "function", "named export " + key);
    assert.equal(isModelExport(mod[key]), true, "isModelExport " + key);
  }
  const injected = injectClaude();
  const seen = [];
  for (const key of alias) {
    const model = mod[key]({ env: injected.env, cwd: injected.root });
    const iter = model.query({ prompt: "alias-" + key })[Symbol.asyncIterator]();
    ctx.track(iter);
    const pulled = await pullUntil(iter, (m) => m.kind === "result");
    assert.equal(pulled.done, false, key + " ended before result");
    assertValid(pulled.messages);
    const result = resultsOf(pulled.messages).at(-1);
    assert.equal(result.type, "success");
    assert.ok(textOf(pulled.messages).includes("alias-" + key));
    const state = await readState(injected.statePath);
    assert.equal(result.sessionId, state.sessionId);
    // manifest の value が CLI の --model に届く
    const value = agent.models.find((m) => m.key === key).value;
    const mi = state.argv.indexOf("--model");
    assert.ok(mi >= 0, "--model is missing: " + JSON.stringify(state.argv));
    assert.equal(state.argv[mi + 1], value, key + " --model");
    seen.push(result.sessionId);
    await closeIter(iter);
  }
  assert.ok(seen.every((id) => id === seen[0]));
});

await test("b string prompt", async (ctx) => {
  const injected = injectClaude();
  const { iter } = openQuery(ctx, { env: injected.env, cwd: injected.root }, "hello");
  const pulled = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(pulled.done, false);
  assert.ok(pulled.messages.some((m) => m.kind === "assistant_block"));
  assert.ok(textOf(pulled.messages).includes("echo:hello"));
  const result = resultsOf(pulled.messages).at(-1);
  assert.equal(result.type, "success");
  const state = await readState(injected.statePath);
  assert.equal(result.sessionId, state.sessionId);
  assert.equal(state.sessionId, "sess-new");
  assertValid(pulled.messages);
  for (const message of pulled.messages) assert.equal(message.sessionId, state.sessionId);
});

await test("c continued prompts", async (ctx) => {
  const injected = injectClaude();
  const stream = promptStream();
  const { iter } = openQuery(ctx, { env: injected.env, cwd: injected.root }, stream);
  stream.push({ text: "one" });
  const first = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(resultsOf(first.messages).at(-1).type, "success");
  assert.ok(textOf(first.messages).includes("echo:one"));
  stream.push({ text: "two" });
  const second = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(resultsOf(second.messages).at(-1).type, "success");
  assert.ok(textOf(second.messages).includes("echo:two"));
  stream.close();
  const rest = await pullUntil(iter, () => false);
  assert.equal(rest.done, true);
  assertValid(first.messages.concat(second.messages, rest.messages));
});

await test("d resume and sessionId", async (ctx) => {
  const resumed = injectClaude();
  const resumeId = "sess-from-resume";
  const first = openQuery(ctx, { env: resumed.env, cwd: resumed.root, resume: resumeId }, "__argv__");
  const resumePull = await pullUntil(first.iter, (m) => m.kind === "result");
  const resumeState = await readState(resumed.statePath);
  assert.equal(resultsOf(resumePull.messages).at(-1).type, "success");
  assert.equal(resultsOf(resumePull.messages).at(-1).sessionId, resumeId);
  assert.equal(resumeState.sessionId, resumeId);
  assert.ok(resumeState.argv.includes("--resume"), JSON.stringify(resumeState.argv));
  assert.equal(resumeState.argv[resumeState.argv.indexOf("--resume") + 1], resumeId);
  assert.ok(textOf(resumePull.messages).includes("--resume"));
  await closeIter(first.iter);

  const opted = injectClaude();
  const sessionId = "sess-from-option";
  const second = openQuery(ctx, { env: opted.env, cwd: opted.root, sessionId }, "__argv__");
  const optPull = await pullUntil(second.iter, (m) => m.kind === "result");
  const optState = await readState(opted.statePath);
  assert.equal(resultsOf(optPull.messages).at(-1).sessionId, sessionId);
  assert.equal(optState.sessionId, sessionId);
  assert.ok(optState.argv.includes("--session-id"), JSON.stringify(optState.argv));
  assert.equal(optState.argv[optState.argv.indexOf("--session-id") + 1], sessionId);
  assert.equal(optState.argv.includes("--resume"), false);
});

await test("e canUseTool allow and deny", async (ctx) => {
  const injected = injectClaude();
  const seen = [];
  let calls = 0;
  const stream = promptStream();
  const { iter } = openQuery(ctx, {
    env: injected.env,
    cwd: injected.root,
    canUseTool(toolName, input, info) {
      calls += 1;
      seen.push({
        toolName,
        input,
        suggestions: info && info.suggestions,
        toolUseId: info && info.toolUseId,
      });
      if (calls === 1) {
        return {
          behavior: "allow",
          updatedPermissions: [{ type: "addRules", behavior: "allow", destination: "session" }],
        };
      }
      return { behavior: "deny", message: "no" };
    },
  }, stream);
  stream.push({ text: "ask" });
  const allowPull = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(seen[0].toolName, "Bash");
  assert.deepEqual(seen[0].input, { command: "ls" });
  assert.ok(Array.isArray(seen[0].suggestions) && seen[0].suggestions.length > 0);
  assert.equal(seen[0].suggestions[0].type, "addRules");
  assert.ok(textOf(allowPull.messages).includes("behavior:allow"));
  assert.ok(textOf(allowPull.messages).includes("updatedPermissions:yes"));
  stream.push({ text: "ask" });
  const denyPull = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(seen[1].toolName, "Bash");
  assert.ok(textOf(denyPull.messages).includes("behavior:deny"));
  const state = await readState(injected.statePath);
  const responses = state.controls.filter((c) => c.type === "control_response");
  assert.ok(responses.length >= 2, JSON.stringify(state.controls));
  const raw = JSON.stringify(responses);
  assert.ok(raw.includes("allow"));
  assert.ok(raw.includes("updatedPermissions"));
  assert.ok(raw.includes("deny"));
  stream.close();
});

await test("f question answers", async (ctx) => {
  const injected = injectClaude();
  const answers = { Q1: "yes" };
  const { iter } = openQuery(ctx, {
    env: injected.env,
    cwd: injected.root,
    canUseTool(toolName, input) {
      assert.equal(toolName, "AskUserQuestion");
      assert.ok(input && Array.isArray(input.questions));
      return { behavior: "allow", updatedInput: { answers } };
    },
  }, "question");
  const pulled = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(resultsOf(pulled.messages).at(-1).type, "success");
  assert.ok(textOf(pulled.messages).includes("answers:" + JSON.stringify(answers)));
  const state = await readState(injected.statePath);
  assert.ok(JSON.stringify(state.controls).includes("yes"));
});

await test("g abort then continue", async (ctx) => {
  const injected = injectClaude();
  const stream = promptStream();
  const { model, iter } = openQuery(ctx, { env: injected.env, cwd: injected.root }, stream);
  stream.push({ text: "hold" });
  const held = await pullUntil(iter, (m) => m.kind === "assistant_block" && m.text === "holding");
  assert.equal(held.done, false);
  await model.abort();
  const aborted = await pullUntil(iter, (m) => m.kind === "result");
  const abortedResult = resultsOf(aborted.messages).at(-1);
  assert.equal(abortedResult.type, "aborted");
  const blob = JSON.stringify(held.messages.concat(aborted.messages));
  assert.equal(blob.includes("interrupted"), false, blob);
  stream.push({ text: "after" });
  const next = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(resultsOf(next.messages).at(-1).type, "success");
  assert.ok(textOf(next.messages).includes("echo:after"));
  assert.equal(JSON.stringify(next.messages).includes("interrupted"), false);
  stream.close();
});

await test("h missing resume", async (ctx) => {
  const injected = injectClaude();
  let threw = false;
  let messages = [];
  try {
    const { iter } = openQuery(ctx, { env: injected.env, cwd: injected.root, resume: "missing" }, "hi");
    const pulled = await pullUntil(iter, () => false);
    messages = pulled.messages;
  } catch (err) {
    threw = true;
    assert.ok(err);
  }
  const results = resultsOf(messages);
  assert.equal(results.some((r) => r.type === "success"), false, JSON.stringify(messages));
  const surfaced = threw || results.some((r) => r.type === "error");
  assert.equal(surfaced, true, "failure was silent: " + JSON.stringify(messages));
  if (!threw) {
    assertValid(messages);
    assert.ok(results.some((r) => r.type === "error"));
  }
});

await test("i unknown option", async (ctx) => {
  const injected = injectClaude();
  let caught;
  try {
    const model = mod[primaryKey]({ env: injected.env, cwd: injected.root, notARealOption: true });
    const iter = model.query({ prompt: "x" })[Symbol.asyncIterator]();
    ctx.track(iter);
    await iter.next();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, "unknown option was not rejected");
  assert.equal(errorCode(caught), "invalid_options", "code=" + errorCode(caught) + " " + caught);
});

await test("j usage", async (ctx) => {
  const injected = injectClaude();
  const usageQuery = openQuery(ctx, { env: injected.env, cwd: injected.root }, "usage");
  const usagePull = await pullUntil(usageQuery.iter, (m) => m.kind === "result");
  const usageResult = resultsOf(usagePull.messages).at(-1);
  assert.equal(usageResult.type, "success");
  assert.equal(usageResult.usage.contextTokens, 118);
  assert.equal(usageResult.usage.contextWindow, 200000);
  assertValid(usagePull.messages);
  await closeIter(usageQuery.iter);

  const plain = openQuery(ctx, { env: injected.env, cwd: injected.root }, "plain");
  const plainPull = await pullUntil(plain.iter, (m) => m.kind === "result");
  const plainResult = resultsOf(plainPull.messages).at(-1);
  assert.equal(plainResult.type, "success");
  if (plainResult.usage !== undefined) {
    const tokens = plainResult.usage.contextTokens;
    const window = plainResult.usage.contextWindow;
    assert.ok(tokens === null || typeof tokens === "number");
    assert.ok(window === null || typeof window === "number");
  }
  assertValid(plainPull.messages);
});

function errorText(err) {
  const parts = [];
  let cur = err;
  for (let i = 0; i < 5 && cur; i += 1) {
    parts.push(String(cur.message ?? cur));
    cur = cur.cause;
  }
  return parts.join(" | ");
}

await test("k allowedTools and disallowedTools reach the CLI", async (ctx) => {
  const injected = injectClaude();
  const { iter } = openQuery(ctx, {
    env: injected.env,
    cwd: injected.root,
    allowedTools: ["Read", "Bash(ls:*)"],
    disallowedTools: ["WebFetch"],
  }, "__argv__");
  const pulled = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(resultsOf(pulled.messages).at(-1).type, "success");
  const argv = (await readState(injected.statePath)).argv;
  const a = argv.indexOf("--allowedTools");
  assert.ok(a >= 0, JSON.stringify(argv));
  assert.deepEqual(argv.slice(a + 1, a + 3), ["Read", "Bash(ls:*)"]);
  const d = argv.indexOf("--disallowedTools");
  assert.ok(d >= 0, JSON.stringify(argv));
  assert.deepEqual(argv.slice(d + 1, d + 2), ["WebFetch"]);
  assert.ok(argv.includes("--input-format"), JSON.stringify(argv));
});

await test("l sandbox is rejected, not ignored", async (ctx) => {
  const injected = injectClaude();
  let caught;
  try {
    const { iter } = openQuery(ctx, { env: injected.env, cwd: injected.root, sandbox: true }, "x");
    await iter.next();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, "sandbox:true was accepted");
  assert.ok(errorText(caught).includes("sandbox"), errorText(caught));
  assert.equal(existsSync(injected.statePath), false, "CLI was started");
});

await test("m session id switch", async (ctx) => {
  const injected = injectClaude();
  const stream = promptStream();
  const { iter } = openQuery(ctx, { env: injected.env, cwd: injected.root }, stream);
  stream.push({ text: "hi" });
  const first = await pullUntil(iter, (m) => m.kind === "result");
  assert.ok(first.messages.every((m) => JSON.stringify(m).includes("sess-new")), JSON.stringify(first.messages));
  stream.push({ text: "__newsession__" });
  const sw = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(resultsOf(sw.messages).at(-1).type, "success");
  stream.push({ text: "after" });
  const next = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(resultsOf(next.messages).at(-1).type, "success");
  assert.ok(next.messages.length > 0);
  for (const m of next.messages) {
    const raw = JSON.stringify(m);
    assert.ok(raw.includes("sess-2"), raw);
    assert.equal(raw.includes("sess-new"), false, raw);
  }
  assertValid(first.messages.concat(sw.messages, next.messages));
  stream.close();
});

await test("n updatedPermissions that differ from suggestions are announced", async (ctx) => {
  const injected = injectClaude();
  const { iter } = openQuery(ctx, {
    env: injected.env,
    cwd: injected.root,
    canUseTool(_tool, _input, info) {
      return { behavior: "allow", updatedPermissions: [{ type: "addRules", behavior: "allow", destination: "session" }] };
    },
  }, "ask");
  const differ = await pullUntil(iter, (m) => m.kind === "result");
  assert.ok(differ.messages.some((m) => m.kind === "notice" && m.code === "updated_permissions_replaced"), JSON.stringify(differ.messages));
  await closeIter(iter);

  const same = openQuery(ctx, {
    env: injected.env,
    cwd: injected.root,
    canUseTool(_tool, _input, info) {
      return { behavior: "allow", updatedPermissions: info.suggestions };
    },
  }, "ask");
  const samePull = await pullUntil(same.iter, (m) => m.kind === "result");
  assert.equal(samePull.messages.some((m) => m.kind === "notice" && m.code === "updated_permissions_replaced"), false, JSON.stringify(samePull.messages));
  assert.ok(textOf(samePull.messages).includes("updatedPermissions:yes"));
});

/** plugin が作る一時 dir（試験用の bantou-claude-test- は除く） */
function pluginTemps() {
  return readdirSync(tmpdir()).filter((n) => n.startsWith("bantou-claude-") && !n.startsWith("bantou-claude-test-")).sort();
}

// before の後に増えた一時 dir だけを返す（前の試験の片付け途中の dir と混ぜない）
function newTemps(before) {
  return pluginTemps().filter((n) => !before.includes(n));
}

async function waitGone(pid, ms) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

await test("o claude not found fails before start", async (ctx) => {
  const injected = injectClaude();
  rmSync(join(injected.root, "bin", "claude"));
  const before = pluginTemps();
  let caught;
  try {
    const { iter } = openQuery(ctx, { env: injected.env, cwd: injected.root }, "x");
    await iter.next();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, "missing claude was accepted");
  assert.ok(errorText(caught).includes("claude"), errorText(caught));
  assert.equal(existsSync(injected.statePath), false, "CLI was started");
  assert.deepEqual(newTemps(before), []);
});

await test("p no canUseTool denies and announces", async (ctx) => {
  const injected = injectClaude();
  const { iter } = openQuery(ctx, { env: injected.env, cwd: injected.root }, "ask");
  const pulled = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(pulled.done, false);
  assert.ok(pulled.messages.some((m) => m.kind === "notice" && m.code === "can_use_tool_missing"), JSON.stringify(pulled.messages));
  assert.ok(textOf(pulled.messages).includes("behavior:deny"), textOf(pulled.messages));
  assert.equal(textOf(pulled.messages).includes("behavior:allow"), false);
  assertValid(pulled.messages);
});

await test("q canUseTool throw becomes deny", async (ctx) => {
  const injected = injectClaude();
  const stream = promptStream();
  const { iter } = openQuery(ctx, {
    env: injected.env,
    cwd: injected.root,
    canUseTool() {
      throw new Error("boom");
    },
  }, stream);
  stream.push({ text: "ask" });
  const pulled = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(pulled.done, false);
  assert.ok(textOf(pulled.messages).includes("behavior:deny"), textOf(pulled.messages));
  assert.equal(resultsOf(pulled.messages).length, 1);
  // throw の後も同じ query が続く
  stream.push({ text: "after" });
  const next = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(resultsOf(next.messages).at(-1).type, "success");
  assert.ok(textOf(next.messages).includes("echo:after"));
  assertValid(pulled.messages.concat(next.messages));
  stream.close();
});

await test("r image block", async (ctx) => {
  const injected = injectClaude();
  const before = pluginTemps();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const stream = promptStream();
  const { iter } = openQuery(ctx, { env: injected.env, cwd: injected.root }, stream);
  stream.push({ blocks: [{ type: "text", text: "img" }, { type: "image", mediaType: "image/png", data: png }] });
  const pulled = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(pulled.done, false);
  assert.equal(resultsOf(pulled.messages).at(-1).type, "success", JSON.stringify(pulled.messages));
  assert.equal(resultsOf(pulled.messages).length, 1);
  assertValid(pulled.messages);
  stream.close();
  const rest = await pullUntil(iter, () => false);
  assert.equal(rest.done, true);
  assert.deepEqual(newTemps(before), [], "image の一時 dir が残った");
});

await test("s closing the prompt ends the child and removes temp files", async (ctx) => {
  const injected = injectClaude();
  const before = pluginTemps();
  const stream = promptStream();
  const { iter } = openQuery(ctx, { env: injected.env, cwd: injected.root, sessionId: "sess-close" }, stream);
  stream.push({ text: "hi" });
  const first = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(resultsOf(first.messages).at(-1).type, "success");
  const pid = (await readState(injected.statePath)).pid;
  assert.equal(typeof pid, "number");
  // --session-id 用の wrapper が在る間は一時 dir が 1 つ増えている
  assert.equal(newTemps(before).length, 1);
  stream.close();
  const rest = await pullUntil(iter, () => false);
  assert.equal(rest.done, true);
  assert.equal(resultsOf(rest.messages).length, 0, "close の後に result が出た");
  assert.equal(await waitGone(pid, 5000), true, "child is still alive: " + pid);
  assert.deepEqual(newTemps(before), []);
});

await test("t canUseTool return that is neither allow nor deny is denied", async (ctx) => {
  const injected = injectClaude();
  const stream = promptStream();
  const returns = [undefined, {}, { behavior: "yes" }, { behavior: "allow", updatedInput: "x" }];
  let calls = 0;
  const { iter } = openQuery(ctx, {
    env: injected.env,
    cwd: injected.root,
    canUseTool() {
      const value = returns[calls];
      calls += 1;
      return value;
    },
  }, stream);
  const all = [];
  for (let i = 0; i < returns.length; i += 1) {
    stream.push({ text: "ask" });
    const pulled = await pullUntil(iter, (m) => m.kind === "result");
    assert.equal(pulled.done, false);
    assert.ok(textOf(pulled.messages).includes("behavior:deny"), "case " + i + ": " + textOf(pulled.messages));
    assert.equal(textOf(pulled.messages).includes("behavior:allow"), false, "case " + i);
    assert.equal(resultsOf(pulled.messages).length, 1);
    all.push(...pulled.messages);
  }
  assert.equal(calls, returns.length);
  assertValid(all);
  stream.close();
});

await test("u attachments are rejected with an error result, not dropped", async (ctx) => {
  const injected = injectClaude();
  const stream = promptStream();
  const { iter } = openQuery(ctx, { env: injected.env, cwd: injected.root }, stream);
  stream.push({ text: "with-attachment", attachments: [{ id: "att-1", mimeType: "text/plain" }] });
  const pulled = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(pulled.done, false);
  const result = resultsOf(pulled.messages).at(-1);
  assert.equal(result.type, "error", JSON.stringify(pulled.messages));
  assert.equal(result.error.code, "attachments_unsupported");
  assert.equal(textOf(pulled.messages).includes("echo:with-attachment"), false, "入力が CLI へ届いた");
  // 拒否の後も同じ query が続く
  stream.push({ text: "after" });
  const next = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(resultsOf(next.messages).at(-1).type, "success");
  assert.ok(textOf(next.messages).includes("echo:after"));
  assertValid(pulled.messages.concat(next.messages));
  stream.close();
});

await test("v abort releases a pending canUseTool", async (ctx) => {
  const injected = injectClaude();
  const stream = promptStream();
  let asked;
  const askedOnce = new Promise((r) => { asked = r; });
  let calls = 0;
  const { model, iter } = openQuery(ctx, {
    env: injected.env,
    cwd: injected.root,
    canUseTool() {
      calls += 1;
      asked();
      // 返事をしない利用側
      return new Promise(() => {});
    },
  }, stream);
  stream.push({ text: "ask" });
  const collected = [];
  const pulling = (async () => {
    while (true) {
      const next = await iter.next();
      if (next.done) return true;
      collected.push(next.value);
      if (next.value.kind === "result") return false;
    }
  })();
  await askedOnce;
  await model.abort();
  const done = await pulling;
  assert.equal(done, false);
  assert.equal(calls, 1);
  const result = resultsOf(collected).at(-1);
  // 偽 CLI は hold 中でない interrupt を ack するだけなので、deny を受けて success で閉じる場合が在る。実 CLI は aborted
  assert.ok(result.type === "success" || result.type === "aborted", JSON.stringify(result));
  assert.equal(textOf(collected).includes("behavior:allow"), false, textOf(collected));
  assert.equal(JSON.stringify(collected).includes("interrupted"), false);
  assert.equal(resultsOf(collected).length, 1);
  assertValid(collected);
  stream.close();
});

await test("w mcpServers args with a non-string value fails", async (ctx) => {
  const injected = injectClaude();
  const before = pluginTemps();
  const stream = promptStream();
  const { iter } = openQuery(ctx, {
    env: injected.env,
    cwd: injected.root,
    mcpServers: { bad: { command: "x", args: ["ok", 1] } },
  }, stream);
  stream.push({ text: "hi" });
  const got = [];
  let thrown = null;
  try {
    while (true) {
      const next = await iter.next();
      if (next.done) break;
      got.push(next.value);
    }
  } catch (e) {
    thrown = e;
  }
  stream.close();
  assert.ok(thrown, "失敗が表面化しなかった: " + JSON.stringify(got));
  assert.equal(resultsOf(got).filter((r) => r.type === "success").length, 0);
  // 前の試験の片付け途中の dir が before に入り得るので、増えた分だけを見る
  assert.deepEqual(newTemps(before), []);
});

await test("x mcpServers env or headers with a non-string value fails", async (ctx) => {
  const cases = [
    { bad: { command: "x", env: { A: "ok", B: 1 } } },
    { bad: { type: "http", url: "http://127.0.0.1:9/mcp", headers: { A: "ok", B: 1 } } },
  ];
  for (const mcpServers of cases) {
    const injected = injectClaude();
    const before = pluginTemps();
    const stream = promptStream();
    const { iter } = openQuery(ctx, { env: injected.env, cwd: injected.root, mcpServers }, stream);
    stream.push({ text: "hi" });
    const got = [];
    let thrown = null;
    try {
      while (true) {
        const next = await iter.next();
        if (next.done) break;
        got.push(next.value);
      }
    } catch (e) {
      thrown = e;
    }
    stream.close();
    assert.ok(thrown, "失敗が表面化しなかった: " + JSON.stringify(got));
    assert.equal(resultsOf(got).length, 0, JSON.stringify(got));
    assert.deepEqual(newTemps(before), []);
  }
});

await test("y resume with continued prompts publishes each turn before the prompt closes", async (ctx) => {
  const injected = injectClaude();
  const resumeId = "sess-resume-stream";
  const stream = promptStream();
  const { iter } = openQuery(ctx, { env: injected.env, cwd: injected.root, resume: resumeId }, stream);
  // 入力を閉じないまま result まで読める事（CLI が resume と同じ id を報告しても message を保留しない）
  stream.push({ text: "one" });
  const first = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(first.done, false);
  assert.equal(resultsOf(first.messages).length, 1);
  assert.equal(resultsOf(first.messages)[0].type, "success");
  assert.ok(textOf(first.messages).includes("echo:one"), textOf(first.messages));
  stream.push({ text: "two" });
  const second = await pullUntil(iter, (m) => m.kind === "result");
  assert.equal(second.done, false);
  assert.equal(resultsOf(second.messages).length, 1);
  assert.ok(textOf(second.messages).includes("echo:two"), textOf(second.messages));
  const all = first.messages.concat(second.messages);
  assertValid(all);
  for (const m of all) assert.equal(m.sessionId, resumeId, JSON.stringify(m));
  stream.close();
  // 入力を閉じた後は、余分な result を出さずに終わる事（全体で result はちょうど 2 件）
  const rest = await pullUntil(iter, () => false);
  assert.equal(rest.done, true);
  assert.equal(resultsOf(rest.messages).length, 0, JSON.stringify(rest.messages));
  for (const m of rest.messages) assert.equal(m.sessionId, resumeId, JSON.stringify(m));
  assertValid(all.concat(rest.messages));
});

console.log(passed + " passed, " + failed + " failed");
cleanup();
if (failed > 0) process.exit(1);
