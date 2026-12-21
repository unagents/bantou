import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";

// U2 (0.1.111, named-agents.md A.8・A.9): pasting a credential, what is told before and after a login, and starting the sessions again.
test.use({ seed: boardSeed });

type M = {
  center: { enabled: boolean };
  agentsV2: boolean;
  agentLoginSupported: boolean;
  agentLogin: Record<string, unknown> | null;
  agentCredentialResult: { ok: boolean; reason: string | null };
  agentCredentialHold: boolean;
  namedAgents: Record<string, unknown>[] | null;
  namedAgentOps: { op: string; vars: Record<string, unknown> }[];
  centerSessions: Record<string, unknown>[];
  loginCalls: { tool: string; name: string }[];
  restartFail: string[];
  centerAgentSet: (id: string, patch: Record<string, unknown>) => void;
  centerSessionsChanged: (reason: string, name: string) => void;
};
const mock = <T>(page: Page, fn: (m: M, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);
const read = <K extends keyof M>(page: Page, k: K) => page.evaluate((key) => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__[key], k) as Promise<M[K]>;

const base = { path: null, version: null, versionReason: null, warning: null, login: "NONE", isDefault: false, sessions: [], sessionCount: 0 };
const AGENTS = [
  { ...base, id: "claude", name: "claude", kind: "claude", login: "OK", loginHome: "TERMINAL" },
  { ...base, id: "codex", name: "codex", kind: "codex", login: "OK", loginHome: "TERMINAL" },
  { ...base, id: "a2", name: "work", kind: "claude" },
  { ...base, id: "a3", name: "cx", kind: "codex" },
];
// not a real token: the shape only
const FAKE = "sk-ant-oat01-" + "e2eFAKE".repeat(8);

async function openSettings(page: Page, sessions: Record<string, Record<string, unknown>> = {}) {
  await page.goto("/");
  await mock(page, (m, a) => {
    Object.assign(m, { agentsV2: true, agentLoginSupported: true, namedAgents: structuredClone(a.agents) });
    m.center.enabled = true;
    for (const e of m.centerSessions) Object.assign(e, a.sessions[String(e.name)] ?? {});
    m.centerSessionsChanged("changed", "");
  }, { agents: AGENTS, sessions });
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  return sec;
}
async function openPaste(page: Page, sec: ReturnType<Page["getByTestId"]>, name: string) {
  const row = sec.getByTestId(`named-agent-row-${name}`);
  await row.getByTestId("named-agent-row-login-button").click();
  await row.getByTestId("agent-login-method-paste").click();
  return row;
}
const submits = async (page: Page) => (await read(page, "namedAgentOps")).filter((o) => o.op === "SubmitAgentCredential");
/** Everything the page holds that can be read: the document, the fields, the storages, the mock's records. */
const holds = (page: Page, value: string) =>
  page.evaluate((v) => {
    const m = (window as unknown as { __BANTOU_MOCK__: Record<string, unknown> }).__BANTOU_MOCK__;
    const texts = [
      document.documentElement.outerHTML,
      ...[...document.querySelectorAll("input,textarea")].map((e) => (e as HTMLInputElement).value),
      JSON.stringify({ ...localStorage }),
      JSON.stringify({ ...sessionStorage }),
      JSON.stringify(m.namedAgentOps),
      JSON.stringify(m.namedAgents),
    ];
    return texts.some((t) => t.includes(v));
  }, value);

test("paste: a hidden field, checked once, the field is empty while it is checked, and the value stays nowhere", async ({ page }) => {
  const logs: string[] = [];
  page.on("console", (c) => logs.push(c.text()));
  page.on("pageerror", (e) => logs.push(String(e)));
  const sec = await openSettings(page);
  const row = await openPaste(page, sec, "work");
  await expect(row.getByTestId("agent-credential-help")).toHaveText("claude setup-token で作った長期の token を貼る（sk-ant-oat で始まる）");
  const input = row.getByTestId("agent-credential-input");
  await expect(input).toHaveAttribute("type", "password");
  await expect(input).toHaveAttribute("autocomplete", "off");
  const send = row.getByTestId("agent-credential-submit");
  await expect(send).toBeDisabled();
  await mock(page, (m) => { m.agentCredentialHold = true; });
  // a terminal breaks a long token into lines: the white space is not part of it
  await input.fill(`  ${FAKE.slice(0, 30)} ${FAKE.slice(30)} `);
  await send.dblclick();
  await expect(row.getByTestId("agent-credential-checking")).toHaveText("確かめている…（30 秒ほどかかる事がある）");
  await expect(input).toHaveValue("");
  await expect(input).toBeDisabled();
  await expect(send).toBeDisabled();
  await expect(row.getByTestId("agent-login-method-browser")).toBeDisabled();
  expect(await holds(page, FAKE)).toBe(false);
  await mock(page, (m) => { m.agentCredentialHold = false; });
  await expect(row.getByTestId("agent-credential-done")).toHaveText("ログインできた");
  await expect(row.getByTestId("named-agent-row-login")).toHaveText("ログイン済み（操作は不要）");
  expect(await submits(page)).toEqual([{ op: "SubmitAgentCredential", vars: { agentId: "a2", credentialLength: FAKE.length } }]);
  expect(await holds(page, FAKE)).toBe(false);
  expect(logs.filter((l) => l.includes("sk-ant-oat01-"))).toEqual([]);
  await row.getByTestId("agent-login-close").click();
  await expect(row.getByTestId("agent-login-step")).toHaveCount(0);
});

test("paste refused: the reason is shown, the field is empty, the agent stays as it was, and it can be pasted again", async ({ page }) => {
  const sec = await openSettings(page);
  await mock(page, (m) => { m.agentCredentialResult = { ok: false, reason: "token が無効" }; });
  const row = await openPaste(page, sec, "claude");
  await row.getByTestId("agent-credential-input").fill(FAKE);
  await page.keyboard.press("Enter");
  await expect(row.getByTestId("agent-credential-error")).toHaveText("ログインできなかった: token が無効");
  await expect(row.getByTestId("agent-credential-input")).toHaveValue("");
  await expect(row.getByTestId("named-agent-row-login")).toHaveText("ログイン済み（操作は不要）");
  expect(await holds(page, FAKE)).toBe(false);
  await mock(page, (m) => { m.agentCredentialResult = { ok: true, reason: "使用量の上限に当たっているが、token は有効" }; });
  await row.getByTestId("agent-credential-input").fill(FAKE);
  await row.getByTestId("agent-credential-submit").click();
  await expect(row.getByTestId("agent-credential-error")).toHaveCount(0);
  await expect(row.getByTestId("agent-credential-done")).toBeVisible();
  await expect(row.getByTestId("agent-credential-note")).toHaveText("使用量の上限に当たっているが、token は有効");
});

test("what is told before: codex's key is billed; an agent on the terminal's login gets its own (codex: the conversations, and its running sessions first)", async ({ page }) => {
  const sec = await openSettings(page, { careery: { agent: "codex", agentId: "codex", agentName: "codex" } });
  const own = "このエージェント専用のログインを作る。端末で使っている claude・codex のログインは変わらない";
  let row = await openPaste(page, sec, "codex");
  await expect(row.getByTestId("agent-credential-help").locator("p")).toHaveText(["API key（sk- で始まる）か access token を貼る", "API key は API の課金になる（ChatGPT の契約とは別）。貼った時に 1 回だけ短い問い合わせで確かめ、その分も課金になる"]);
  await expect(row.getByTestId("agent-login-inherited").locator("p")).toHaveText([
    own,
    "過去の会話は写して引き継ぐ（続かない時は新しい会話から始まる）",
    "動いている codex の session を先にスリープさせる（今: careery）",
  ]);
  row = await openPaste(page, sec, "claude");
  await expect(sec.getByTestId("agent-login-step")).toHaveCount(1); // the other one closed
  await expect(row.getByTestId("agent-login-inherited").locator("p")).toHaveText([own]);
  row = await openPaste(page, sec, "cx");
  await expect(row.getByTestId("agent-login-inherited")).toHaveCount(0);
});

test("after a login: the running sessions keep the old one; 「今すぐ起こし直す」 starts again only those with nothing going on", async ({ page }) => {
  const as = { agent: "claude", agentId: "a2", agentName: "work" };
  const sec = await openSettings(page, { "agent-messenger": { ...as, activity: "idle" }, careery: { ...as, activity: "working" }, "stroke-board": { ...as, sleeping: true } });
  const row = await openPaste(page, sec, "work");
  await row.getByTestId("agent-credential-input").fill(FAKE);
  await row.getByTestId("agent-credential-submit").click();
  const after = row.getByTestId("agent-login-after");
  await expect(after.locator("p").first()).toHaveText("動いている session（agent-messenger、careery）は、起こし直すまで今のログインのまま");
  await expect(row.getByTestId("agent-login-after-later")).toHaveText("作業中・返答待ちの session は、終わってから起こし直す: careery");
  expect((await read(page, "loginCalls")).length).toBe(0); // nothing by itself
  await row.getByTestId("agent-login-restart").click();
  await expect(row.getByTestId("agent-login-restarted")).toHaveText("起こし直した: agent-messenger");
  await expect(row.getByTestId("agent-login-restart")).toHaveCount(0);
  expect((await read(page, "loginCalls")).map((c) => [c.tool, c.name])).toEqual([["rc_stop", "agent-messenger"], ["rc_start", "agent-messenger"]]);
});

test("a session that got work after the note was shown is not started again", async ({ page }) => {
  const as = { agent: "claude", agentId: "a2", agentName: "work", activity: "idle" };
  const sec = await openSettings(page, { "agent-messenger": as });
  const row = await openPaste(page, sec, "work");
  await row.getByTestId("agent-credential-input").fill(FAKE);
  await row.getByTestId("agent-credential-submit").click();
  await expect(row.getByTestId("agent-login-restart")).toBeVisible();
  await mock(page, (m) => { m.centerSessions.find((e) => e.name === "agent-messenger")!.activity = "working"; });
  await row.getByTestId("agent-login-restart").click();
  await expect(row.getByTestId("agent-login-after-later")).toContainText("agent-messenger");
  expect((await read(page, "loginCalls")).length).toBe(0);
});

test("the browser login stays while the paste is looked at; a paste that is sent cancels it once (codex too)", async ({ page }) => {
  const cancels = async () => (await read(page, "namedAgentOps")).filter((o) => o.op === "CancelAgentLogin").length;
  const sec = await openSettings(page);
  const row = sec.getByTestId("named-agent-row-cx");
  await row.getByTestId("named-agent-row-login-button").click();
  await row.getByTestId("agent-login-method-browser").click();
  await expect(row.getByTestId("agent-login-device-code")).toHaveText("ABCD-1234");
  await row.getByTestId("agent-login-method-paste").click();
  await expect(row.getByTestId("agent-login-device-code")).toBeHidden();
  await row.getByTestId("agent-login-method-browser").click();
  await expect(row.getByTestId("agent-login-device-code")).toBeVisible();
  expect(await cancels()).toBe(0);
  expect((await read(page, "namedAgentOps")).filter((o) => o.op === "StartAgentLogin").length).toBe(1);
  await row.getByTestId("agent-login-method-paste").click();
  await row.getByTestId("agent-credential-input").fill("sk-" + "e2eFAKE".repeat(5));
  await row.getByTestId("agent-credential-submit").click();
  await expect(row.getByTestId("agent-credential-done")).toBeVisible();
  expect(await cancels()).toBe(1);
  await expect(row.getByTestId("named-agent-row-login")).toHaveText("ログイン済み（操作は不要）");
});

test("a token pasted over a browser login says the browser's one is still there", async ({ page }) => {
  const sec = await openSettings(page);
  await mock(page, (m) => m.centerAgentSet("a2", { login: "OK", loginStatus: "SIGNED_IN", loginReason: null, loginMethod: "BROWSER" }));
  const row = await openPaste(page, sec, "work");
  await row.getByTestId("agent-credential-input").fill(FAKE);
  await row.getByTestId("agent-credential-submit").click();
  await expect(row.getByTestId("agent-credential-over-browser")).toHaveText("前のブラウザのログインも残っている。もう一度ブラウザでログインすると、貼った token を外して戻る");
});

test("the list follows the center without being read again, and the open step stays", async ({ page }) => {
  const sec = await openSettings(page);
  const row = await openPaste(page, sec, "work");
  await row.getByTestId("agent-credential-input").fill("typing");
  await mock(page, (m) => m.centerAgentSet("a3", { loginStatus: "CHECKING", loginReason: null }));
  await expect(sec.getByTestId("named-agent-row-cx").getByTestId("named-agent-row-login")).toHaveText("確認中");
  await mock(page, (m) => m.centerAgentSet("a3", { loginStatus: "SIGNED_IN" }));
  await expect(sec.getByTestId("named-agent-row-cx").getByTestId("named-agent-row-login")).toHaveText("ログイン済み（操作は不要）");
  await mock(page, (m) => m.centerAgentSet("a2", { loginStatus: "NEEDS_LOGIN", loginReason: "会話で認証に失敗した" }));
  await expect(row.getByTestId("named-agent-row-login")).toHaveText("ログインが必要: 会話で認証に失敗した");
  await expect(row.getByTestId("agent-credential-input")).toHaveValue("typing");
});
