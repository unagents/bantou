// The remote agent / model of a session's settings (#43): one set of expectations for the desktop (mock IPC) and the web (fake center, PC and phone width).
// Each side gives `open` (the session's settings dialog on a center set up as asked), `setError`, `requests` and `changed`.
// ui has no @playwright/test dependency: the Playwright types are written by shape.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Locator = any;
type Page = { setViewportSize(s: { width: number; height: number }): Promise<void>; screenshot(o: { path: string }): Promise<unknown>; evaluate: any; [m: string]: any };

export type RemoteServer = { name: string; connected: boolean; state: string; version: string | null; agents: { pluginId: string; defaultModelId: string | null; models: { modelId: string; label: string }[] }[] | null; message?: string | null };
export type RemoteSel = { server: string; pluginId: string; modelId: string; state: string; message: string | null };

export const REMOTE_SERVERS: RemoteServer[] = [
  { name: "srv1", connected: true, state: "known", version: "2.5.0", message: null, agents: [{ pluginId: "claude", defaultModelId: "sonnet", models: [{ modelId: "sonnet", label: "Sonnet" }, { modelId: "opus", label: "Opus" }] }, { pluginId: "codex", defaultModelId: null, models: [{ modelId: "gpt-5", label: "GPT-5" }] }] },
  { name: "srv2", connected: true, state: "known", version: "2.5.0", message: null, agents: [{ pluginId: "claude", defaultModelId: "haiku", models: [{ modelId: "haiku", label: "Haiku" }] }] },
  { name: "old1", connected: true, state: "unsupported", version: "2.3.0", message: null, agents: null },
];
/** The Center's own sentences (packages/center/src/remote-agents.ts): written for the cap's model and the log, not shown for a state the screen knows. */
export const CENTER_MESSAGES = {
  unreachable: "[unreachable] server「srv1」から server-info の答えが無い（切れている・時間切れ）ので、選んだエージェントを照らせない。送らない（別の server・別のモデル・Claude には替えない）",
  "unsupported-server": "[unsupported-server] server「old1」は能力の通知（protocol 2.5.0 の workerCapabilities）が無い旧い版。選択を送ると黙って Claude が起動するので送らない。server を更新するか、選択を消す",
  "unknown-model": "[unknown-model] server「srv2」の「claude」に、モデル「opus-9」が無い。送らない（選び直すか、選択を消す）",
};

export type RemoteInit = { servers?: RemoteServer[] | null; selections?: RemoteSel[]; setError?: string | null; serversError?: string | null };
export type RemoteEnv = {
  page: Page;
  /** The settings dialog of a session (listed, with its saved selections) on a center set up as `init` says. Returns the dialog. */
  open(name: string, init?: RemoteInit): Promise<Locator>;
  /** How many `setRemoteAgent` came, and what each carried. */
  requests(): Promise<Record<string, unknown>[]>;
  /** The center's saved selections of the session changed: told to the screen without a re-read. */
  changed(name: string, selections: RemoteSel[]): Promise<void>;
  /** The Servers' list the center answers from now on (a check finished). */
  setServers(servers: RemoteServer[]): Promise<void>;
  /** How many times the Servers' list was read. */
  serverReads(): Promise<number>;
  /** The reading of the Servers' list fails with this reason from now on; null = it works. */
  failServers(reason: string | null): Promise<void>;
  /** The next saves fail: "center" = the Center refuses with "保存できない" (an error of the GraphQL answer), "network" = the connection is cut, null = they work. */
  failSave(kind: "center" | "network" | null): Promise<void>;
  /** The settings dialog is closed and opened again (what was saved is read back). */
  reopen(name: string): Promise<Locator>;
};
type Expect = ((v: any) => any) & { poll(fn: () => any): any };
type Reg = (title: string, fn: (env: RemoteEnv) => Promise<void>) => void;

/** The Center's refusal: not saved + its reason. A cut connection: nobody knows whether the Center took it, so that is what is said. */
const SAVE_FAIL = { center: "保存していません。保存できない", network: "center につながらず、保存できたか分かりません。もう一度保存してください" } as const;
/** The Center's internal words that must not reach the section. */
const INTERNAL = ["server-info", "能力", "settings.servers", "[un", "[out", "Server", "Failed"];

const TID = (s: string) => `settings-remote-agent${s ? "-" + s : ""}`;

/**
 * One round of the checks: 2 s pass, then the next read reaches the center, or the screen has given up. The last read reaches the center
 * before the screen has its answer (and gives up): waiting for one more read then would wait for one that never comes.
 */
async function nextRound(env: RemoteEnv, sec: Locator, expect: Expect): Promise<void> {
  const before = await env.serverReads();
  await env.page.clock.runFor(2000);
  await expect.poll(async () => (await env.serverReads()) > before || (await sec.getByTestId(TID("stalled")).count()) > 0).toBe(true);
}
export function remoteAgentTests(reg: Reg, expect: Expect, shot: (name: string) => string) {
  reg("pick server -> agent -> model, save, read back after reopening, another server keeps the first, remove", async (env) => {
    const dlg = await env.open("ra1");
    const sec = dlg.getByTestId(TID(""));
    await expect(sec).toContainText("今までどおり（Claude）");
    await expect(sec.getByTestId(TID("pick-first"))).toBeVisible();
    await expect(sec.getByTestId(TID("save"))).toBeDisabled();
    await sec.getByTestId(TID("server")).selectOption("srv1");
    await sec.getByTestId(TID("picker-agent")).selectOption("claude");
    await expect(sec.getByTestId(TID("picker-model-select"))).toHaveValue("sonnet");
    await sec.getByTestId(TID("save")).click();
    await expect(sec.getByTestId(TID("state-srv1"))).toContainText("使える");
    // another Server: pick again; the first one's choice stays
    await sec.getByTestId(TID("server")).selectOption("srv2");
    await expect(sec.getByTestId(TID("picker-agent"))).toHaveValue("");
    await sec.getByTestId(TID("picker-agent")).selectOption("claude");
    await sec.getByTestId(TID("save")).click();
    await expect(sec.getByTestId(TID("row-srv1"))).toBeVisible();
    await expect(sec.getByTestId(TID("row-srv2"))).toBeVisible();
    // read back
    const again = (await env.reopen("ra1")).getByTestId(TID(""));
    await expect(again.getByTestId(TID("row-srv1"))).toContainText("Claude / Sonnet");
    await expect(again.getByTestId(TID("row-srv2"))).toContainText("Claude / Haiku");
    await again.getByTestId(TID("remove-srv1")).click();
    await expect(again.getByTestId(TID("row-srv1"))).toHaveCount(0);
    await expect(again.getByTestId(TID("row-srv2"))).toBeVisible();
    expect((await env.requests()).length).toBe(2);
  });

  reg("a session without a saved choice shows unset; an agent without a default model needs one; an old Server has no list", async (env) => {
    const dlg = await env.open("ra2");
    const sec = dlg.getByTestId(TID(""));
    await expect(sec.getByTestId(TID("none"))).toBeVisible();
    await sec.getByTestId(TID("server")).selectOption("srv1");
    await sec.getByTestId(TID("picker-agent")).selectOption("codex");
    await expect(sec.getByTestId(TID("save"))).toBeDisabled();
    await sec.getByTestId(TID("picker-model-select")).selectOption("gpt-5");
    await expect(sec.getByTestId(TID("save"))).toBeEnabled();
    await sec.getByTestId(TID("server")).selectOption("old1");
    await expect(sec.getByTestId(TID("server-note"))).toHaveText("server か center が古いので、エージェントを選べません。更新すると選べます");
    await expect(sec.getByTestId(TID("picker-agent"))).toHaveCount(0);
    // a server is picked: not asked for again
    await expect(sec.getByTestId(TID("pick-first"))).toHaveCount(0);
  });

  reg("saved choices say what is wrong and what to do, the launch stops (said once); a failed save shows the reason", async (env) => {
    const dlg = await env.open("ra3", {
      selections: [
        { server: "srv1", pluginId: "claude", modelId: "sonnet", state: "usable", message: null },
        { server: "srv2", pluginId: "claude", modelId: "opus-9", state: "unknown-model", message: CENTER_MESSAGES["unknown-model"] },
        { server: "old1", pluginId: "claude", modelId: "x", state: "unsupported-server", message: CENTER_MESSAGES["unsupported-server"] },
      ],
      setError: "保存できない",
    });
    const sec = dlg.getByTestId(TID(""));
    await expect(sec.getByTestId(TID("state-srv2"))).toHaveText("このモデルは、今この server にありません。選び直すか、消してください");
    await expect(sec.getByTestId(TID("state-old1"))).toHaveText("server か center が古いので、この選択を使えません。更新するか、消してください");
    await expect(sec.getByTestId(TID("blocked"))).toHaveCount(1);
    await expect(sec.getByTestId(TID("blocked"))).toContainText("直すまで仕事を渡しません");
    for (const w of INTERNAL) await expect(sec).not.toContainText(w);
    await sec.getByTestId(TID("server")).selectOption("srv1");
    await sec.getByTestId(TID("picker-agent")).selectOption("codex");
    await sec.getByTestId(TID("picker-model-select")).selectOption("gpt-5");
    await sec.getByTestId(TID("save")).click();
    await expect(sec.getByTestId(TID("error"))).toContainText("保存できない");
  });

  reg("a state this screen does not know (a newer Center) does not break it: the Center's message is shown", async (env) => {
    const dlg = await env.open("ra5", {
      selections: [
        { server: "srv1", pluginId: "claude", modelId: "sonnet", state: "future-state", message: "server「srv1」は新しい状態になった" },
        { server: "srv2", pluginId: "claude", modelId: "haiku", state: "usable", message: null },
      ],
    });
    const sec = dlg.getByTestId(TID(""));
    await expect(sec.getByTestId(TID("state-srv1"))).toHaveText("server「srv1」は新しい状態になった");
    await expect(sec).not.toContainText("future-state");
    await expect(sec.getByTestId(TID("blocked"))).toBeVisible();
    await expect(sec.getByTestId(TID("row-srv2"))).toBeVisible();
    await expect(sec.getByTestId(TID("state-srv1"))).not.toContainText("undefined");
  });

  reg("out-of-scope shows its own sentence; unreadable shows the short sentence, a nameless row only has remove", async (env) => {
    const dlg = await env.open("ra8", {
      selections: [
        { server: "", pluginId: "", modelId: "", state: "unreadable", message: "[unreadable] 名前を読めない記録が在る" },
        { server: "srv1", pluginId: "claude", modelId: "sonnet", state: "unreadable", message: null },
        { server: "srv2", pluginId: "claude", modelId: "haiku", state: "out-of-scope", message: "[out-of-scope] server「srv2」は範囲の外" },
      ],
    });
    const sec = dlg.getByTestId(TID(""));
    await expect(sec.getByTestId(TID("nameless"))).toContainText("server の名前が読めない設定");
    // it can only be removed (no server to pick again for); the others wait for that
    await expect(sec.getByTestId(TID("state-"))).toHaveText("これを消すまで、どの server にも仕事を渡せません");
    await expect(sec.getByTestId(TID("state-srv1"))).toHaveText("上の読めない設定を消すまで、使えません");
    await expect(sec.getByTestId(TID("state-srv2"))).toHaveText("下の「使う server」に入っていません。入れるか、この選択を消してください");
    for (const w of INTERNAL) await expect(sec).not.toContainText(w);
    await sec.getByTestId(TID("remove-")).click();
    await expect(sec.getByTestId(TID("nameless"))).toHaveCount(0);
    await expect(sec.getByTestId(TID("state-srv1"))).toHaveText("保存した設定を読めません。選び直すか、消してください");
    await expect(sec.getByTestId(TID("row-srv1"))).toBeVisible();
    await expect(sec.getByTestId(TID("row-srv2"))).toBeVisible();
  });

  reg("the Servers cannot be read: the reason is shown, nothing is guessed about the choices, reading again works", async (env) => {
    const dlg = await env.open("ra6", { serversError: "center に届かない" });
    const sec = dlg.getByTestId(TID(""));
    await expect(sec.getByTestId(TID("load-error"))).toContainText("読めませんでした。center に届かない");
    // what was not read is not said ("unset", "no server"), and there is nothing to save
    for (const id of ["none", "no-servers", "pick-first", "server", "save"]) await expect(sec.getByTestId(TID(id))).toHaveCount(0);
    expect(await env.requests()).toEqual([]);
    await env.failServers(null);
    await sec.getByTestId(TID("reload")).click();
    await expect(sec.getByTestId(TID("load-error"))).toHaveCount(0);
    await expect(sec.getByTestId(TID("none"))).toBeVisible();
    await expect(sec.getByTestId(TID("server"))).toBeVisible();
  });

  reg("an older center without the remote agents: no section, no error", async (env) => {
    const dlg = await env.open("ra4", { servers: null });
    await expect(dlg.getByTestId(TID(""))).toHaveCount(0);
    await expect(dlg.getByTestId("settings-error")).toHaveCount(0);
  });

  reg("a change told by the center replaces the saved choice and its state", async (env) => {
    const dlg = await env.open("ra7");
    const sec = dlg.getByTestId(TID(""));
    await expect(sec.getByTestId(TID("none"))).toBeVisible();
    await env.changed("ra7", [{ server: "srv1", pluginId: "claude", modelId: "sonnet", state: "unreachable", message: CENTER_MESSAGES.unreachable }]);
    await expect(sec.getByTestId(TID("state-srv1"))).toHaveText("server の応答を確かめられません。動いているか確かめてください");
    for (const w of INTERNAL) await expect(sec).not.toContainText(w);
  });

  const checkingServers = (): RemoteServer[] => [{ ...REMOTE_SERVERS[0]!, state: "checking", agents: null }, REMOTE_SERVERS[1]!];

  reg("checking: shown while the answer is awaited, then usable without a re-read", async (env) => {
    const dlg = await env.open("rc1", { servers: checkingServers(), selections: [{ server: "srv1", pluginId: "claude", modelId: "sonnet", state: "checking", message: null }] });
    const sec = dlg.getByTestId(TID(""));
    await expect(sec.getByTestId(TID("state-srv1"))).toHaveText("確かめています");
    await expect(sec.getByTestId(TID("blocked"))).toHaveCount(0);
    await sec.getByTestId(TID("server")).selectOption("srv1");
    // the row above says it is being checked: here only what it means for the choice
    await expect(sec.getByTestId(TID("server-note"))).toHaveText("答えが来ると、エージェントとモデルを選べます");
    await expect(sec.getByTestId(TID("pick-first"))).toHaveCount(0);
    await expect(sec.getByTestId(TID("picker-agent"))).toHaveCount(0);
    await env.setServers(structuredClone(REMOTE_SERVERS));
    await env.changed("rc1", [{ server: "srv1", pluginId: "claude", modelId: "sonnet", state: "usable", message: null }]);
    await expect(sec.getByTestId(TID("state-srv1"))).toContainText("使える");
    await expect(sec.getByTestId(TID("picker-agent"))).toBeVisible();
    await expect(sec.getByTestId(TID("server-note"))).toHaveCount(0);
  });

  reg("checking that never answers does not freeze: it says so and can be asked again", async (env) => {
    await env.page.clock.install();
    const dlg = await env.open("rc2", { servers: checkingServers() });
    const sec = dlg.getByTestId(TID(""));
    await sec.getByTestId(TID("server")).selectOption("srv1");
    await expect(sec.getByTestId(TID("server-note"))).toContainText("確かめています");
    for (let i = 0; i < 20 && (await sec.getByTestId(TID("stalled")).count()) === 0; i++) {
      await nextRound(env, sec, expect);
    }
    await expect(sec.getByTestId(TID("stalled"))).toContainText("srv1 から答えが来ません");
    // given up: nothing says it is still being checked
    await expect(sec).not.toContainText("確かめています");
    await env.setServers(structuredClone(REMOTE_SERVERS));
    await sec.getByTestId(TID("recheck")).click();
    await expect(sec.getByTestId(TID("stalled"))).toHaveCount(0);
    await expect(sec.getByTestId(TID("picker-agent"))).toBeVisible();
  });

  for (const kind of ["center", "network"] as const) {
    reg(`a failed save (${kind}): the reason is shown, nothing is saved, saving again works`, async (env) => {
      const dlg = await env.open("rf1");
      const sec = dlg.getByTestId(TID(""));
      await env.failSave(kind);
      await sec.getByTestId(TID("server")).selectOption("srv1");
      await sec.getByTestId(TID("picker-agent")).selectOption("claude");
      await sec.getByTestId(TID("save")).click();
      await expect(sec.getByTestId(TID("error"))).toHaveText(SAVE_FAIL[kind]);
      await expect(sec.getByTestId(TID("done"))).toHaveCount(0);
      await expect(sec.getByTestId(TID("row-srv1"))).toHaveCount(0);
      await expect(sec.getByTestId(TID("none"))).toBeVisible();
      await expect(sec.getByTestId(TID("save"))).toBeEnabled();
      await env.failSave(null);
      await sec.getByTestId(TID("save")).click();
      await expect(sec.getByTestId(TID("state-srv1"))).toContainText("使える");
      await expect(sec.getByTestId(TID("error"))).toHaveCount(0);
    });
  }

  reg("unreadable records (the same Server twice, an agent not readable): picking again and saving makes it usable, other Servers stay", async (env) => {
    const dlg = await env.open("ru1", {
      selections: [
        { server: "srv1", pluginId: "claude", modelId: "sonnet", state: "unreadable", message: null },
        { server: "srv1", pluginId: "", modelId: "", state: "unreadable", message: null },
        { server: "srv2", pluginId: "claude", modelId: "haiku", state: "usable", message: null },
      ],
    });
    const sec = dlg.getByTestId(TID(""));
    await expect(sec.getByTestId(TID("row-srv1"))).toHaveCount(2);
    // a record without an agent has none to show (no "srv1: / ")
    await expect(sec.getByTestId(TID("row-srv1")).nth(1)).not.toContainText("/");
    await sec.getByTestId(TID("server")).selectOption("srv1");
    await sec.getByTestId(TID("picker-agent")).selectOption("claude");
    await expect(sec.getByTestId(TID("picker-model-select"))).toHaveValue("sonnet");
    await expect(sec.getByTestId(TID("save"))).toBeEnabled();
    await sec.getByTestId(TID("save")).click();
    await expect(sec.getByTestId(TID("row-srv1"))).toHaveCount(1);
    await expect(sec.getByTestId(TID("state-srv1"))).toContainText("使える");
    await expect(sec.getByTestId(TID("row-srv1"))).not.toContainText("読めません");
    await expect(sec.getByTestId(TID("row-srv2"))).toBeVisible();
  });

  for (const width of [390, 320]) {
    reg(`${width}px: pick, save and remove work with the Center's real sentences, nothing overflows or is cut`, async (env) => {
      await env.page.setViewportSize({ width, height: 900 });
      const dlg = await env.open("rw1", {
        selections: [
          { server: "srv2", pluginId: "claude", modelId: "opus-9", state: "unknown-model", message: CENTER_MESSAGES["unknown-model"] },
          { server: "old1", pluginId: "claude", modelId: "x", state: "unsupported-server", message: CENTER_MESSAGES["unsupported-server"] },
        ],
      });
      const sec = dlg.getByTestId(TID(""));
      await sec.scrollIntoViewIfNeeded();
      await sec.getByTestId(TID("server")).selectOption("srv1");
      await sec.getByTestId(TID("picker-agent")).selectOption("claude");
      await sec.getByTestId(TID("save")).scrollIntoViewIfNeeded();
      await sec.getByTestId(TID("save")).click();
      await expect(sec.getByTestId(TID("state-srv1"))).toContainText("使える");
      const over = await sec.evaluate((el: Element) => {
        const box = el.getBoundingClientRect();
        const bad = [...el.querySelectorAll("*")].filter((c) => {
          const r = c.getBoundingClientRect();
          return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1);
        });
        const cut = [...el.querySelectorAll("[data-testid^='settings-remote-agent-state-']")].filter((c) => c.scrollWidth > c.clientWidth + 1);
        return { scroll: el.scrollWidth - el.clientWidth, bad: bad.map((c) => c.tagName + "." + c.className.toString().slice(0, 40)), cut: cut.length };
      });
      expect(over.scroll).toBeLessThanOrEqual(1);
      expect(over.bad).toEqual([]);
      expect(over.cut).toBe(0);
      expect(await env.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      await sec.getByTestId(TID("remove-srv1")).scrollIntoViewIfNeeded();
      await sec.getByTestId(TID("remove-srv1")).click();
      await expect(sec.getByTestId(TID("row-srv1"))).toHaveCount(0);
      await sec.screenshot({ path: shot(`remote-agent-${width}`) });
    });
  }

  // The 4 scenes of "リモート実行" at the 2 narrow widths, each named by its width: the sentences and buttons do not run out of the
  // section / the screen, the sentences are not cut, and the buttons can be pressed (a trial click: it is reached and not covered).
  const fits = async (env: RemoteEnv, sec: Locator, buttons: string[]) => {
    const over = await sec.evaluate((el: Element) => {
      const box = el.getBoundingClientRect();
      const bad = [...el.querySelectorAll("*")].filter((c) => {
        const r = c.getBoundingClientRect();
        return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1);
      });
      const cut = [...el.querySelectorAll("[data-testid^='settings-remote-agent-state-'], [data-testid='settings-remote-agent-server-note'], [data-testid='settings-remote-agent-stalled'], [data-testid='settings-remote-agent-error']")].filter((c) => c.scrollWidth > c.clientWidth + 1);
      return { scroll: el.scrollWidth - el.clientWidth, bad: bad.map((c) => c.tagName + "." + c.className.toString().slice(0, 40)), cut: cut.length };
    });
    expect(over.scroll).toBeLessThanOrEqual(1);
    expect(over.bad).toEqual([]);
    expect(over.cut).toBe(0);
    expect(await env.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    for (const b of buttons) {
      const btn = sec.getByTestId(TID(b));
      await btn.scrollIntoViewIfNeeded();
      await btn.click({ trial: true });
    }
  };
  for (const width of [390, 320]) {
    reg(`${width}px, checking -> usable: the sentences and buttons fit and can be pressed`, async (env) => {
      await env.page.setViewportSize({ width, height: 900 });
      const dlg = await env.open("rn1", { servers: checkingServers(), selections: [{ server: "srv1", pluginId: "claude", modelId: "sonnet", state: "checking", message: null }] });
      const sec = dlg.getByTestId(TID(""));
      await sec.getByTestId(TID("server")).selectOption("srv1");
      await expect(sec.getByTestId(TID("server-note"))).toContainText("答えが来ると");
      await fits(env, sec, []);
      await env.setServers(structuredClone(REMOTE_SERVERS));
      await env.changed("rn1", [{ server: "srv1", pluginId: "claude", modelId: "sonnet", state: "usable", message: null }]);
      await expect(sec.getByTestId(TID("state-srv1"))).toContainText("使える");
      await sec.getByTestId(TID("picker-agent")).selectOption("claude");
      await fits(env, sec, ["remove-srv1"]);
    });

    reg(`${width}px, checking never answers -> check again: the sentence and the button fit and can be pressed`, async (env) => {
      await env.page.setViewportSize({ width, height: 900 });
      await env.page.clock.install();
      const dlg = await env.open("rn2", { servers: checkingServers() });
      const sec = dlg.getByTestId(TID(""));
      await sec.getByTestId(TID("server")).selectOption("srv1");
      for (let i = 0; i < 20 && (await sec.getByTestId(TID("stalled")).count()) === 0; i++) {
        await nextRound(env, sec, expect);
      }
      await expect(sec.getByTestId(TID("stalled"))).toContainText("srv1 から答えが来ません");
      await fits(env, sec, ["recheck"]);
      await env.setServers(structuredClone(REMOTE_SERVERS));
      await sec.getByTestId(TID("recheck")).click();
      await expect(sec.getByTestId(TID("stalled"))).toHaveCount(0);
      await expect(sec.getByTestId(TID("picker-agent"))).toBeVisible();
    });

    for (const kind of ["center", "network"] as const) {
      reg(`${width}px, a failed save (${kind}): the reason fits, the save button can be pressed again and works`, async (env) => {
        await env.page.setViewportSize({ width, height: 900 });
        const dlg = await env.open("rn3");
        const sec = dlg.getByTestId(TID(""));
        await env.failSave(kind);
        await sec.getByTestId(TID("server")).selectOption("srv1");
        await sec.getByTestId(TID("picker-agent")).selectOption("claude");
        await sec.getByTestId(TID("save")).scrollIntoViewIfNeeded();
        await sec.getByTestId(TID("save")).click();
        await expect(sec.getByTestId(TID("error"))).toHaveText(SAVE_FAIL[kind]);
        await fits(env, sec, ["save"]);
        await env.failSave(null);
        await sec.getByTestId(TID("save")).click();
        await expect(sec.getByTestId(TID("state-srv1"))).toContainText("使える");
        await expect(sec.getByTestId(TID("error"))).toHaveCount(0);
      });
    }

    reg(`${width}px, unreadable records: the sentences fit, saving again makes it usable`, async (env) => {
      await env.page.setViewportSize({ width, height: 900 });
      const dlg = await env.open("rn4", {
        selections: [
          { server: "srv1", pluginId: "claude", modelId: "sonnet", state: "unreadable", message: null },
          { server: "srv1", pluginId: "", modelId: "", state: "unreadable", message: null },
          { server: "srv2", pluginId: "claude", modelId: "haiku", state: "usable", message: null },
        ],
      });
      const sec = dlg.getByTestId(TID(""));
      await expect(sec.getByTestId(TID("row-srv1"))).toHaveCount(2);
      await fits(env, sec, ["remove-srv2"]);
      await sec.getByTestId(TID("server")).selectOption("srv1");
      await sec.getByTestId(TID("picker-agent")).selectOption("claude");
      await fits(env, sec, ["save"]);
      await sec.getByTestId(TID("save")).click();
      await expect(sec.getByTestId(TID("row-srv1"))).toHaveCount(1);
      await expect(sec.getByTestId(TID("state-srv1"))).toContainText("使える");
      await fits(env, sec, ["remove-srv1"]);
    });
  }
}
