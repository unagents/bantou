import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as vue from "vue";

// useSessionBoard uses Nuxt's auto-imports: give it the Vue ones and a recording toast.
const toasts: Record<string, unknown>[] = [];
const calls: string[] = [];
let stopImpl: (n: string) => Promise<void> = async () => {};
let handler: ((ev: unknown) => void) | undefined;
let unsubscribed = false;
Object.assign(globalThis, {
  ref: vue.ref,
  computed: vue.computed,
  watch: vue.watch,
  onMounted: () => {},
  onScopeDispose: (fn: () => void) => void ((globalThis as Record<string, unknown>).__dispose = fn),
  useToast: () => ({ add: (t: Record<string, unknown>) => void toasts.push(t) }),
  useSessionRefresh: () => ({ refreshNow: async () => {} }),
});
// node:test's mock.module() is not implemented in Bun (the runner for `bun test`), so the
// "#bantou-ui/api" alias is registered as a virtual module through Bun's plugin API
// (reached via globalThis so that no bun-types are needed). The functions are plain ones: Bun 1.3.13's node:test has no mock.fn.
const api = {
  centerGetSettings: async () => ({ enabled: true, remote: null }),
  sleepSession: async () => ({}),
  wakeSession: async (n: string) => void calls.push(`wake:${n}`),
  stopSession: (n: string) => (calls.push(`stop:${n}`), stopImpl(n)),
  sessionRestart: async (n: string) => void calls.push(`restart:${n}`),
  onSessionsChanged: (h: (ev: unknown) => void) => {
    handler = h;
    return () => void (unsubscribed = true);
  },
};
(globalThis as unknown as { Bun: { plugin(p: { name: string; setup(b: { module(id: string, f: () => unknown): void }): void }): void } }).Bun.plugin({
  name: "bantou-ui-api-stub",
  setup(build) {
    build.module("#bantou-ui/api", () => ({ exports: api, loader: "object" }));
  },
});

describe("useSessionBoard sleepFailed wiring", () => {
  test("a sleepFailed event from the subscription shows an error toast; other events do not; scope end unsubscribes", async () => {
    const { useSessionBoard } = await import("../composables/useSessionBoard");
    useSessionBoard({ sessions: vue.ref([]), centerList: vue.ref({ sessions: [] }), activityCounts: vue.ref({}) } as never);
    assert.ok(handler);
    handler!({ reason: "sleepFailed", name: "pm1", detail: "依頼が流れた" });
    handler!({ reason: "sleepFailed", name: "pm2" });
    handler!({ reason: "sleep", name: "pm1" });
    handler!({ reason: "changed", name: "" });
    assert.deepEqual(toasts, [
      { title: "pm1 はスリープに至らなかった", description: "依頼が流れた", color: "error" },
      { title: "pm2 はスリープに至らなかった", description: "スリープに至らなかった", color: "error" },
    ]);
    ((globalThis as Record<string, unknown>).__dispose as () => void)();
    assert.equal(unsubscribed, true);
  });
});

import { STOP_NEEDS_UPDATE } from "../api/stop-session";

describe("useSessionBoard stop / wakeStopped", () => {
  const mk = async () => {
    const { useSessionBoard } = await import("../composables/useSessionBoard");
    return useSessionBoard({ sessions: vue.ref([]), centerList: vue.ref({ sessions: [] }), activityCounts: vue.ref({}) } as never, { pick: () => "none" });
  };
  test("stop は stopSession を呼び、旧い Center の文を toast に出す", async () => {
    const b = await mk();
    toasts.length = 0;
    calls.length = 0;
    await b.stop("pm1");
    assert.deepEqual(calls.splice(0), ["stop:pm1"]);
    assert.equal(toasts[0]!.color, "success");
    stopImpl = async () => { throw new Error(STOP_NEEDS_UPDATE); };
    await b.stop("pm1");
    assert.equal(toasts[1]!.description, "center を更新すると使えます");
    stopImpl = async () => {};
  });
  test("stopSession を送っている間は押せない（stopping）。2 回目の stop は送らず、終われば戻る", async () => {
    const b = await mk();
    calls.length = 0;
    let release!: () => void;
    stopImpl = () => new Promise<void>((r) => (release = r));
    const seen = vue.computed(() => b.stopping("pm1"));
    assert.equal(seen.value, false);
    const first = b.stop("pm1");
    assert.equal(b.stopping("pm1"), true);
    assert.equal(seen.value, true, "画面（computed）にも見える");
    await b.stop("pm1");
    assert.deepEqual(calls, ["stop:pm1"], "2 回目は送らない");
    assert.equal(b.stopping("pm2"), false, "ほかの session は押せる");
    release();
    await first;
    assert.equal(b.stopping("pm1"), false);
    assert.equal(seen.value, false);
    stopImpl = async () => {};
    await b.stop("pm1");
    assert.deepEqual(calls, ["stop:pm1", "stop:pm1"], "終わればまた送れる");
  });
  test("止めた後の起こすは wakeSession でなく restartSession", async () => {
    const b = await mk();
    calls.length = 0;
    await b.wakeStopped("pm1");
    assert.deepEqual(calls, ["restart:pm1"]);
  });
});

describe("useSessionBoard selection while the list is not whole", () => {
  test("an open session missing from a list with a reason stays open; from a whole list the first one is opened", async () => {
    const { useSessionBoard } = await import("../composables/useSessionBoard");
    const row = (name: string) => ({ name, sleeping: false, activity: null, progress: null });
    const sessions = vue.ref([row("cl"), row("co")]);
    const centerList = vue.ref<{ sessions: unknown[]; reachable: boolean; reason: string | null }>({ sessions: [], reachable: true, reason: null });
    const b = useSessionBoard({ sessions, centerList, activityCounts: vue.ref({}) } as never);
    const open = (): string | undefined => b.selectedGroup.value?.name;
    b.openSession("co");
    centerList.value = { sessions: [], reachable: true, reason: "session の記録を読めていない（…）: agent-sessions.json" };
    sessions.value = [row("cl")];
    await vue.nextTick();
    assert.equal(b.selectedName.value, "co");
    assert.equal(open(), undefined);
    // back on the list: the same session goes on
    centerList.value = { sessions: [], reachable: true, reason: null };
    sessions.value = [row("cl"), row("co")];
    await vue.nextTick();
    assert.equal(open(), "co");
    // really gone
    sessions.value = [row("cl")];
    await vue.nextTick();
    assert.equal(b.selectedName.value, "cl");
  });
});
