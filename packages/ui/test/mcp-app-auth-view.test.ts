// The auth view of one opened MCP App (api/mcp-app-auth-view.ts), against a fake shell: one window at a time, closed when the
// request ends, nothing opened after the end, and a window the user closed is only forgotten. No window, no network.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createMcpAppAuthView, type McpAppAuthWebview } from "../api/mcp-app-auth-view";

const URL_A = "https://auth.example.com/authorize?state=a";
const URL_B = "https://auth.example.com/authorize?state=b";
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

function fake(opts: { closeFails?: boolean } = {}) {
  const log = { open: [] as string[], close: [] as string[] };
  const handlers = new Set<(label: string) => void>();
  let n = 0;
  let gate: Promise<void> | null = null;
  const webview: McpAppAuthWebview = {
    open: async (href) => {
      log.open.push(href);
      const label = `auth-${++n}`;
      if (gate) await gate;
      return label;
    },
    close: async (label) => {
      log.close.push(label);
      if (opts.closeFails) throw new Error("gone");
    },
    onClosed: async (h) => {
      handlers.add(h);
      return () => {
        handlers.delete(h);
      };
    },
  };
  return {
    webview,
    log,
    listeners: () => handlers.size,
    /** The user closed the window with this label. */
    userCloses: (label: string) => {
      for (const h of [...handlers]) h(label);
    },
    /** The next opens wait until the returned function is called. */
    hold: () => {
      let release!: () => void;
      gate = new Promise<void>((r) => {
        release = r;
      });
      return () => {
        gate = null;
        release();
      };
    },
  };
}

describe("MCP Apps auth view: the window of one opened App", () => {
  test("one window at a time: a second open closes the first", async () => {
    const f = fake();
    const v = createMcpAppAuthView(f.webview);
    await v.open(URL_A);
    assert.deepEqual(f.log, { open: [URL_A], close: [] });
    await v.open(URL_B);
    assert.deepEqual(f.log, { open: [URL_A, URL_B], close: ["auth-1"] });
    assert.equal(f.listeners(), 1);
  });

  test("the end of the request closes the window, once", async () => {
    const f = fake();
    const v = createMcpAppAuthView(f.webview);
    await v.open(URL_A);
    v.end();
    v.end();
    await tick();
    assert.deepEqual(f.log.close, ["auth-1"]);
    assert.equal(f.listeners(), 0);
  });

  test("after the end nothing is opened", async () => {
    const f = fake();
    const v = createMcpAppAuthView(f.webview);
    v.end();
    await assert.rejects(v.open(URL_A));
    await v.open(URL_B).catch(() => {});
    assert.deepEqual(f.log, { open: [], close: [] });
    assert.equal(f.listeners(), 0);
  });

  test("the request ends while the window is being opened: the late window is closed and the open fails", async () => {
    const f = fake();
    const v = createMcpAppAuthView(f.webview);
    const release = f.hold();
    const opening = v.open(URL_A);
    await tick();
    v.end();
    release();
    await assert.rejects(opening);
    await tick();
    assert.deepEqual(f.log, { open: [URL_A], close: ["auth-1"] });
    assert.equal(f.listeners(), 0);
  });

  test("a window the user closed is only forgotten: nothing is closed again, and a new one can be opened", async () => {
    const f = fake();
    const v = createMcpAppAuthView(f.webview);
    await v.open(URL_A);
    f.userCloses("auth-9");
    assert.equal(f.listeners(), 1);
    f.userCloses("auth-1");
    assert.equal(f.listeners(), 0);
    await v.open(URL_B);
    assert.deepEqual(f.log, { open: [URL_A, URL_B], close: [] });
    v.end();
    await tick();
    assert.deepEqual(f.log.close, ["auth-2"]);
  });

  test("a shell without an auth view: the open fails", async () => {
    const v = createMcpAppAuthView(undefined);
    await assert.rejects(v.open(URL_A));
    v.end();
  });

  test("a close that fails is not passed on", async () => {
    const f = fake({ closeFails: true });
    const v = createMcpAppAuthView(f.webview);
    await v.open(URL_A);
    v.end();
    await tick();
    assert.deepEqual(f.log.close, ["auth-1"]);
  });
});

/** A shell whose windows appear only when the test says so (`appear`), in any order. */
function manual(opts: { listenFails?: boolean } = {}) {
  const log = { open: [] as string[], close: [] as string[] };
  const pending = new Map<string, (label: string) => void>();
  let listeners = 0;
  let closeFails = false;
  const webview: McpAppAuthWebview = {
    open: (href) => {
      log.open.push(href);
      return new Promise<string>((r) => pending.set(href, r));
    },
    close: async (label) => {
      log.close.push(label);
      if (closeFails) throw new Error("still there");
    },
    onClosed: async () => {
      if (opts.listenFails) throw new Error("no listener");
      listeners++;
      return () => {
        listeners--;
      };
    },
  };
  return {
    webview,
    log,
    listeners: () => listeners,
    /** From now on a close fails (the window stays) or works again. */
    failClose: (fails: boolean) => {
      closeFails = fails;
    },
    appear: (href: string, label: string) => {
      const r = pending.get(href);
      assert.ok(r, `no open under way for ${href}`);
      pending.delete(href);
      r(label);
    },
  };
}

describe("MCP Apps auth view: opens that overlap", () => {
  test("two opens under way, the first window appears first: it is closed, only the second is kept", async () => {
    const f = manual();
    const v = createMcpAppAuthView(f.webview);
    const a = v.open(URL_A);
    await tick();
    const b = v.open(URL_B);
    await tick();
    assert.deepEqual(f.log.open, [URL_A, URL_B]);
    f.appear(URL_A, "auth-a");
    await assert.rejects(a);
    f.appear(URL_B, "auth-b");
    await b;
    assert.deepEqual(f.log.close, ["auth-a"]);
    assert.equal(f.listeners(), 1);
    v.end();
    await tick();
    assert.deepEqual(f.log.close, ["auth-a", "auth-b"]);
    assert.equal(f.listeners(), 0);
  });

  test("two opens under way, the second window appears first: the late first one is closed, the second stays", async () => {
    const f = manual();
    const v = createMcpAppAuthView(f.webview);
    const a = v.open(URL_A);
    await tick();
    const b = v.open(URL_B);
    await tick();
    f.appear(URL_B, "auth-b");
    await b;
    assert.deepEqual(f.log.close, []);
    f.appear(URL_A, "auth-a");
    await assert.rejects(a);
    assert.deepEqual(f.log.close, ["auth-a"]);
    assert.equal(f.listeners(), 1);
    v.end();
    await tick();
    assert.deepEqual(f.log.close, ["auth-a", "auth-b"]);
    assert.equal(f.listeners(), 0);
  });

  test("two opens in the same turn: only the later one makes a window", async () => {
    const f = manual();
    const v = createMcpAppAuthView(f.webview);
    const a = v.open(URL_A);
    const b = v.open(URL_B);
    await assert.rejects(a);
    await tick();
    assert.deepEqual(f.log.open, [URL_B]);
    f.appear(URL_B, "auth-b");
    await b;
    assert.deepEqual(f.log.close, []);
    assert.equal(f.listeners(), 1);
  });

  test("the request ends with two opens under way: both windows are closed, both opens fail, nothing is opened after", async () => {
    const f = manual();
    const v = createMcpAppAuthView(f.webview);
    const a = v.open(URL_A);
    await tick();
    const b = v.open(URL_B);
    await tick();
    v.end();
    f.appear(URL_B, "auth-b");
    f.appear(URL_A, "auth-a");
    await assert.rejects(a);
    await assert.rejects(b);
    await tick();
    assert.deepEqual([...f.log.close].sort(), ["auth-a", "auth-b"]);
    assert.equal(f.listeners(), 0);
    await assert.rejects(v.open(URL_A));
    assert.deepEqual(f.log.open, [URL_A, URL_B]);
  });

  test("the request ends in the same turn as the open: no window is made", async () => {
    const f = manual();
    const v = createMcpAppAuthView(f.webview);
    const a = v.open(URL_A);
    v.end();
    await assert.rejects(a);
    await tick();
    assert.deepEqual(f.log, { open: [], close: [] });
  });

  test("the listener cannot be set: the window is closed, once, and the open fails", async () => {
    const f = manual({ listenFails: true });
    const v = createMcpAppAuthView(f.webview);
    const a = v.open(URL_A);
    await tick();
    f.appear(URL_A, "auth-a");
    await assert.rejects(a);
    await tick();
    assert.deepEqual(f.log.close, ["auth-a"]);
    v.end();
    await tick();
    assert.deepEqual(f.log.close, ["auth-a"]);
    assert.equal(f.listeners(), 0);
  });

  test("the window before cannot be closed: no second window is made; once it can be closed, the next open makes one", async () => {
    const f = manual();
    const v = createMcpAppAuthView(f.webview);
    const a = v.open(URL_A);
    await tick();
    f.appear(URL_A, "auth-a");
    await a;
    f.failClose(true);
    await assert.rejects(v.open(URL_B));
    await tick();
    assert.deepEqual(f.log, { open: [URL_A], close: ["auth-a"] });
    f.failClose(false);
    const c = v.open(URL_B);
    await tick();
    assert.deepEqual(f.log, { open: [URL_A, URL_B], close: ["auth-a", "auth-a"] });
    f.appear(URL_B, "auth-b");
    await c;
    v.end();
    await tick();
    assert.deepEqual(f.log.close, ["auth-a", "auth-a", "auth-b"]);
    assert.equal(f.listeners(), 0);
  });

  test("the end tries once more a window that could not be closed", async () => {
    const f = manual();
    const v = createMcpAppAuthView(f.webview);
    const a = v.open(URL_A);
    await tick();
    f.appear(URL_A, "auth-a");
    await a;
    f.failClose(true);
    await assert.rejects(v.open(URL_B));
    f.failClose(false);
    v.end();
    await tick();
    assert.deepEqual(f.log, { open: [URL_A], close: ["auth-a", "auth-a"] });
  });
});
