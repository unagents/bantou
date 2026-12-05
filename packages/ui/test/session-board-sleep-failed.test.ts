import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mock } from "bun:test";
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
mock.module("#bantou-ui/api", () => ({
  centerGetSettings: async () => ({ enabled: true, remote: null }),
  sleepSession: async () => ({}),
  wakeSession: async () => ({}),
  onSessionsChanged: (h: (ev: unknown) => void) => {
    handler = h;
    return () => void (unsubscribed = true);
  },
}));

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
