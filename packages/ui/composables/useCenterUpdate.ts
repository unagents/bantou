import { centerUpdateCheck, centerUpdateGet, centerUpdateStart } from "../api";
import { isCenterUpdateUnsupported, RESTART_GIVE_UP_MS } from "../api/center-update-util";
import type { CenterUpdate } from "../types";

const POLL_MS = 2000;

/**
 * The center-update section's state. Nothing is asked until `load()`, and the center is told to look for a newer
 * version only by `check()` (a button). While the center is replacing itself the connection drops: that is not an
 * error, it is `waiting` until `centerUpdate` answers again.
 */
export function useCenterUpdate(opts: { pollMs?: number; giveUpMs?: number } = {}) {
  const pollMs = opts.pollMs ?? POLL_MS;
  const giveUpMs = opts.giveUpMs ?? RESTART_GIVE_UP_MS;
  const info = ref<CenterUpdate | null>(null);
  /** An older center: it cannot be updated from here. */
  const unsupported = ref(false);
  const error = ref<string | null>(null);
  const busy = ref(false);
  /** The connection dropped while the center was updating. */
  const waiting = ref(false);
  const waitedTooLong = ref(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let giveUpTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const stopGiveUp = () => {
    clearTimeout(giveUpTimer);
    giveUpTimer = undefined;
    waitedTooLong.value = false;
  };

  function apply(u: CenterUpdate) {
    info.value = u;
    error.value = null;
    unsupported.value = false;
    if (u.state === "updating") schedule();
    if (waiting.value) {
      waiting.value = false;
      stopGiveUp();
    }
  }

  function schedule() {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(() => void poll(), pollMs);
  }

  async function poll() {
    try {
      apply(await centerUpdateGet());
    } catch (e) {
      if (stopped) return;
      if (isCenterUpdateUnsupported(e)) return void (unsupported.value = true);
      if (!waiting.value) {
        waiting.value = true;
        giveUpTimer = setTimeout(() => (waitedTooLong.value = true), giveUpMs);
      }
      schedule();
    }
  }

  /** Read the state (no check). Also used to refresh the list of working sessions when the confirm opens. */
  async function load(): Promise<boolean> {
    try {
      apply(await centerUpdateGet());
      return true;
    } catch (e) {
      if (isCenterUpdateUnsupported(e)) unsupported.value = true;
      else error.value = String(e);
      return false;
    }
  }

  async function check() {
    busy.value = true;
    error.value = null;
    try {
      apply(await centerUpdateCheck());
    } catch (e) {
      if (isCenterUpdateUnsupported(e)) unsupported.value = true;
      else error.value = String(e);
    } finally {
      busy.value = false;
    }
  }

  /** Returns the refusal's reason (or null when accepted). */
  async function start(version: string, host: string, acknowledgedSessions: string[]): Promise<string | null> {
    busy.value = true;
    try {
      const ok = await centerUpdateStart(version, host, acknowledgedSessions);
      if (!ok) return "更新を始められなかった";
      if (info.value) info.value = { ...info.value, state: "updating", step: null, message: null };
      schedule();
      return null;
    } catch (e) {
      return String(e);
    } finally {
      busy.value = false;
    }
  }

  onBeforeUnmount(() => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(giveUpTimer);
  });

  /** The center is replacing itself, or its connection dropped during that. */
  const active = computed(() => info.value?.state === "updating" || waiting.value);

  return { info, unsupported, error, busy, waiting, waitedTooLong, active, load, check, start };
}
