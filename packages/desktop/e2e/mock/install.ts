/**
 * Browser-side entry of the E2E mock (careery e2e/mock/install.ts pattern):
 * bundled to an IIFE and injected with `addInitScript`, so
 * `@tauri-apps/api`'s `invoke` hits the mock via `window.__TAURI_INTERNALS__`.
 */
import { MockBantou, type Seed } from "./bantou";

declare global {
  interface Window {
    __BANTOU_E2E_SEED__?: Seed;
    __BANTOU_MOCK__?: MockBantou;
    __TAURI_INTERNALS__?: Record<string, unknown>;
  }
}

const mock = new MockBantou(window.__BANTOU_E2E_SEED__ ?? {});
window.__BANTOU_MOCK__ = mock;

const callbacks = new Map<number, (payload: unknown) => void>();
let nextCallbackId = 1;

mock.emitter = (event, payload) => {
  for (const id of mock.listenerIds(event)) {
    callbacks.get(id)?.({ event, id, payload });
  }
};

window.__TAURI_INTERNALS__ = {
  metadata: {
    currentWindow: { label: mock.windowLabel },
    currentWebview: { windowLabel: mock.windowLabel, label: mock.windowLabel },
  },
  invoke(cmd: string, args: unknown, options?: { headers?: Record<string, string> }) {
    try {
      return Promise.resolve(mock.invoke(cmd, args, options));
    } catch (e) {
      return Promise.reject(e instanceof Error ? e.message : String(e));
    }
  },
  transformCallback(callback: (payload: unknown) => void, once = false) {
    const id = nextCallbackId++;
    callbacks.set(id, (payload) => {
      if (once) callbacks.delete(id);
      callback(payload);
    });
    return id;
  },
  unregisterCallback(id: number) {
    callbacks.delete(id);
  },
  runCallback(id: number, payload: unknown) {
    callbacks.get(id)?.(payload);
  },
  convertFileSrc(p: string, protocol = "asset") {
    // The MCP Apps sandbox proxy (src/tauri/platform.ts): the seed's URL of another origin, "" = no sandbox here.
    if (protocol === "mcpappsandbox") return (window as unknown as { __BANTOU_E2E_SEED__?: { mcpApps?: { sandboxUrl?: string } } }).__BANTOU_E2E_SEED__?.mcpApps?.sandboxUrl ?? "";
    return p;
  },
};
