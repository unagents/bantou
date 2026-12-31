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
    await v.open("a", URL_A);
    assert.deepEqual(f.log, { open: [URL_A], close: [] });
    await v.open("b", URL_B);
    assert.deepEqual(f.log, { open: [URL_A, URL_B], close: ["auth-1"] });
    assert.equal(f.listeners(), 1);
  });

  test("the end of the request closes the window, once", async () => {
    const f = fake();
    const v = createMcpAppAuthView(f.webview);
    await v.open("a", URL_A);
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
    await assert.rejects(v.open("a", URL_A));
    await v.open("b", URL_B).catch(() => {});
    assert.deepEqual(f.log, { open: [], close: [] });
    assert.equal(f.listeners(), 0);
  });

  test("the request ends while the window is being opened: the late window is closed and the open fails", async () => {
    const f = fake();
    const v = createMcpAppAuthView(f.webview);
    const release = f.hold();
    const opening = v.open("a", URL_A);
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
    await v.open("a", URL_A);
    f.userCloses("auth-9");
    assert.equal(f.listeners(), 1);
    f.userCloses("auth-1");
    assert.equal(f.listeners(), 0);
    await v.open("b", URL_B);
    assert.deepEqual(f.log, { open: [URL_A, URL_B], close: [] });
    v.end();
    await tick();
    assert.deepEqual(f.log.close, ["auth-2"]);
  });

  test("a shell without an auth view: the open fails", async () => {
    const v = createMcpAppAuthView(undefined);
    await assert.rejects(v.open("a", URL_A));
    v.end();
  });

  test("a close that fails is not passed on", async () => {
    const f = fake({ closeFails: true });
    const v = createMcpAppAuthView(f.webview);
    await v.open("a", URL_A);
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
  // What the shell was asked and when a close was over, in order.
  const events: string[] = [];
  let closeGate: Promise<void> | null = null;
  const webview: McpAppAuthWebview = {
    open: (href) => {
      log.open.push(href);
      events.push(`open ${href}`);
      return new Promise<string>((r) => pending.set(href, r));
    },
    close: async (label) => {
      log.close.push(label);
      events.push(`close ${label}`);
      if (closeGate) await closeGate;
      events.push(`closed ${label}`);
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
    events,
    /** The next closes are not over until the returned function is called. */
    holdClose: () => {
      let release!: () => void;
      closeGate = new Promise<void>((r) => {
        release = r;
      });
      return () => {
        closeGate = null;
        release();
      };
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
    const a = v.open("a", URL_A);
    await tick();
    const b = v.open("b", URL_B);
    await tick();
    // The second open waits for the answer to the first: the shell has one open of this owner under way.
    assert.deepEqual(f.log.open, [URL_A]);
    f.appear(URL_A, "auth-a");
    await assert.rejects(a);
    await tick();
    assert.deepEqual(f.log.open, [URL_A, URL_B]);
    f.appear(URL_B, "auth-b");
    await b;
    assert.deepEqual(f.log.close, ["auth-a"]);
    assert.equal(f.listeners(), 1);
    v.end();
    await tick();
    assert.deepEqual(f.log.close, ["auth-a", "auth-b"]);
    assert.equal(f.listeners(), 0);
  });

  test("the late first window cannot be closed: the second open makes no window; once it can be closed, the next open makes one", async () => {
    const f = manual();
    const v = createMcpAppAuthView(f.webview);
    const a = v.open("a", URL_A);
    await tick();
    const b = v.open("b", URL_B);
    await tick();
    f.failClose(true);
    f.appear(URL_A, "auth-a");
    await assert.rejects(a);
    await assert.rejects(b);
    assert.deepEqual(f.log, { open: [URL_A], close: ["auth-a"] });
    f.failClose(false);
    const c = v.open("c", URL_B);
    await tick();
    assert.deepEqual(f.log, { open: [URL_A, URL_B], close: ["auth-a", "auth-a"] });
    f.appear(URL_B, "auth-b");
    await c;
    assert.equal(f.listeners(), 1);
  });

  test("three opens under way: the one in the middle never reaches the shell", async () => {
    const f = manual();
    const v = createMcpAppAuthView(f.webview);
    const a = v.open("a", URL_A);
    await tick();
    const b = v.open("b", URL_B);
    await tick();
    const c = v.open("c", URL_A);
    await tick();
    assert.deepEqual(f.log.open, [URL_A]);
    f.appear(URL_A, "auth-a");
    await assert.rejects(a);
    await assert.rejects(b);
    await tick();
    assert.deepEqual(f.log, { open: [URL_A, URL_A], close: ["auth-a"] });
    f.appear(URL_A, "auth-c");
    await c;
    assert.deepEqual(f.log.close, ["auth-a"]);
    assert.equal(f.listeners(), 1);
  });

  // #183: the shell keeps one window per owner. An open sent while the one before is still under way could be refused by
  // the shell, or its window could be taken away by the late one.
  test("the second open is not sent to the shell until the first is answered and its late window is closed", async () => {
    const f = manual();
    const v = createMcpAppAuthView(f.webview);
    const a = v.open("a", URL_A);
    await tick();
    const b = v.open("b", URL_B);
    await tick();
    assert.deepEqual(f.events, [`open ${URL_A}`]);
    const release = f.holdClose();
    f.appear(URL_A, "auth-a");
    await assert.rejects(a);
    await tick();
    // The late window is still being closed: the second open waits.
    assert.deepEqual(f.events, [`open ${URL_A}`, "close auth-a"]);
    release();
    await tick();
    assert.deepEqual(f.events, [`open ${URL_A}`, "close auth-a", "closed auth-a", `open ${URL_B}`]);
    f.appear(URL_B, "auth-b");
    await b;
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
    const a = v.open("a", URL_A);
    const b = v.open("b", URL_B);
    await assert.rejects(a);
    await tick();
    assert.deepEqual(f.log.open, [URL_B]);
    f.appear(URL_B, "auth-b");
    await b;
    assert.deepEqual(f.log.close, []);
    assert.equal(f.listeners(), 1);
  });

  test("the request ends with two opens under way: the late window is closed, both opens fail, the second never reaches the shell, nothing is opened after", async () => {
    const f = manual();
    const v = createMcpAppAuthView(f.webview);
    const a = v.open("a", URL_A);
    await tick();
    const b = v.open("b", URL_B);
    await tick();
    v.end();
    f.appear(URL_A, "auth-a");
    await assert.rejects(a);
    await assert.rejects(b);
    await tick();
    assert.deepEqual(f.log, { open: [URL_A], close: ["auth-a"] });
    assert.equal(f.listeners(), 0);
    await assert.rejects(v.open("a", URL_A));
    assert.deepEqual(f.log.open, [URL_A]);
  });

  test("the request ends in the same turn as the open: no window is made", async () => {
    const f = manual();
    const v = createMcpAppAuthView(f.webview);
    const a = v.open("a", URL_A);
    v.end();
    await assert.rejects(a);
    await tick();
    assert.deepEqual(f.log, { open: [], close: [] });
  });

  test("the listener cannot be set: the window is closed, once, and the open fails", async () => {
    const f = manual({ listenFails: true });
    const v = createMcpAppAuthView(f.webview);
    const a = v.open("a", URL_A);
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
    const a = v.open("a", URL_A);
    await tick();
    f.appear(URL_A, "auth-a");
    await a;
    f.failClose(true);
    await assert.rejects(v.open("b", URL_B));
    await tick();
    assert.deepEqual(f.log, { open: [URL_A], close: ["auth-a"] });
    f.failClose(false);
    const c = v.open("b", URL_B);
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
    const a = v.open("a", URL_A);
    await tick();
    f.appear(URL_A, "auth-a");
    await a;
    f.failClose(true);
    await assert.rejects(v.open("b", URL_B));
    f.failClose(false);
    v.end();
    await tick();
    assert.deepEqual(f.log, { open: [URL_A], close: ["auth-a", "auth-a"] });
  });
});

/** A shell that records what `open` was given (href and owner); `hold` makes the next windows wait for `release`. */
function owned() {
  const log = { open: [] as unknown[][], close: [] as string[] };
  const pending: Array<() => void> = [];
  let n = 0;
  let held = false;
  const webview: McpAppAuthWebview = {
    open: (...a: unknown[]) => {
      log.open.push(a);
      const label = `auth-${++n}`;
      return held ? new Promise<string>((r) => pending.push(() => r(label))) : Promise.resolve(label);
    },
    close: async (label) => void log.close.push(label),
    onClosed: async () => () => {},
  };
  return {
    webview,
    log,
    hold: () => {
      held = true;
    },
    release: () => {
      held = false;
      for (const r of pending.splice(0)) r();
    },
  };
}

/** Runs fn with `globalThis.crypto` replaced, and puts the real one back. */
async function withCrypto(value: object, fn: () => Promise<void>): Promise<void> {
  const real = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { value, configurable: true, writable: true });
  try {
    await fn();
  } finally {
    if (real) Object.defineProperty(globalThis, "crypto", real);
    else delete (globalThis as { crypto?: unknown }).crypto;
  }
}

// #183: the View names each open with an id; a close is honoured only for the id of the latest open.
describe("MCP Apps auth view: the id of an open", () => {
  test("a close with the id of the latest open closes the window", async () => {
    const f = owned();
    const v = createMcpAppAuthView(f.webview);
    await v.open("a", URL_A);
    v.close("a");
    await tick();
    assert.deepEqual(f.log.close, ["auth-1"]);
  });

  test("a close with an old or unknown id does nothing", async () => {
    const f = owned();
    const v = createMcpAppAuthView(f.webview);
    v.close("a");
    await v.open("a", URL_A);
    await v.open("b", URL_B);
    assert.deepEqual(f.log.close, ["auth-1"]);
    v.close("a");
    v.close("never-opened");
    await tick();
    assert.deepEqual(f.log.close, ["auth-1"]);
    v.close("b");
    await tick();
    assert.deepEqual(f.log.close, ["auth-1", "auth-2"]);
  });

  test("a second close with the same id does nothing", async () => {
    const f = owned();
    const v = createMcpAppAuthView(f.webview);
    await v.open("a", URL_A);
    v.close("a");
    v.close("a");
    await tick();
    assert.deepEqual(f.log.close, ["auth-1"]);
  });

  test("a close while the window is being opened: the open fails and the late window is closed", async () => {
    const f = owned();
    const v = createMcpAppAuthView(f.webview);
    f.hold();
    const opening = v.open("a", URL_A);
    await tick();
    assert.equal(f.log.open.length, 1);
    v.close("a");
    f.release();
    await assert.rejects(opening);
    await tick();
    assert.equal(f.log.open.length, 1);
    assert.deepEqual(f.log.close, ["auth-1"]);
  });

  test("after a close a new open makes a new window, and the end closes it", async () => {
    const f = owned();
    const v = createMcpAppAuthView(f.webview);
    await v.open("a", URL_A);
    v.close("a");
    await v.open("b", URL_B);
    assert.equal(f.log.open.length, 2);
    assert.deepEqual(f.log.close, ["auth-1"]);
    v.end();
    await tick();
    assert.deepEqual(f.log.close, ["auth-1", "auth-2"]);
    v.close("b");
    await tick();
    assert.deepEqual(f.log.close, ["auth-1", "auth-2"]);
  });

  test("the owner goes to every open and stays the same within one auth view", async () => {
    const f = owned();
    const v = createMcpAppAuthView(f.webview, "owner-1");
    await v.open("a", URL_A);
    await v.open("b", URL_B);
    assert.deepEqual(f.log.open, [[URL_A, "owner-1"], [URL_B, "owner-1"]]);
  });

  test("the owner made by default: letters, digits and '-', at most 64, one per auth view", async () => {
    const f = owned();
    const v = createMcpAppAuthView(f.webview);
    const w = createMcpAppAuthView(f.webview);
    await v.open("a", URL_A);
    await v.open("b", URL_B);
    await w.open("a", URL_A);
    const owners = f.log.open.map((a) => a[1]);
    for (const o of owners) assert.match(String(o), /^[A-Za-z0-9-]{1,64}$/);
    assert.equal(owners[0], owners[1]);
    assert.notEqual(owners[0], owners[2]);
    // The id of the View never reaches the shell.
    assert.deepEqual(f.log.open.map((a) => a.length), [2, 2, 2]);
  });

  // #183: a Web shell over plain HTTP is not a secure context, and crypto.randomUUID is missing there.
  test("without an auth view no owner is made: a shell without crypto.randomUUID still gets its auth view", async () => {
    await withCrypto({}, async () => {
      const v = createMcpAppAuthView(undefined);
      assert.equal(v.available, false);
      await assert.rejects(v.open("a", URL_A));
      v.close("a");
      v.end();
    });
  });

  test("with an auth view and no crypto.randomUUID the owner is made from getRandomValues", async () => {
    const real = globalThis.crypto;
    const f = owned();
    await withCrypto({ getRandomValues: (a: Uint8Array) => real.getRandomValues(a) }, async () => {
      const v = createMcpAppAuthView(f.webview);
      const w = createMcpAppAuthView(f.webview);
      await v.open("a", URL_A);
      await w.open("a", URL_A);
    });
    const owners = f.log.open.map((a) => String(a[1]));
    for (const o of owners) assert.match(o, /^[0-9a-f]{32}$/);
    assert.notEqual(owners[0], owners[1]);
  });

  test("available tells whether the shell has an auth view", () => {
    assert.equal(createMcpAppAuthView(owned().webview).available, true);
    assert.equal(createMcpAppAuthView(undefined).available, false);
  });
});
