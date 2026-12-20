import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as vue from "vue";

// useSessionBoard uses Nuxt's auto-imports: give it the Vue ones and a recording toast.
const toasts: Record<string, unknown>[] = [];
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
  wakeSession: async () => ({}),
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
