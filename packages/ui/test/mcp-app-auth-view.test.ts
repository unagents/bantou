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
