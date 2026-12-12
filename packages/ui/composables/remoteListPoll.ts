import { ref } from "vue";
import { remoteList } from "../api";
import type { CenterRemoteRecord } from "../types";

/** How often the shared remote list is read (ms). */
export const REMOTE_LIST_POLL_MS = 3000;

// One reader of remoteList for the whole page: the session bar's count and the remote dialog's list use the same read,
// so opening the dialog does not add a second query. Reading stops while the page is hidden and runs once as soon as it is visible again.
const list = ref<CenterRemoteRecord[] | null>(null);
const error = ref<string | null>(null);
let users = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let inFlight = false;
// Bumped by a forced read: an older read that finishes later is thrown away.
let gen = 0;

const hidden = () => typeof document !== "undefined" && document.hidden;

async function read(force = false) {
  if (hidden()) return;
  if (inFlight && !force) return;
  const my = ++gen;
  inFlight = true;
  try {
    const all = await remoteList();
    if (my !== gen) return;
    list.value = all;
    error.value = null;
  } catch (e) {
    if (my === gen) error.value = String(e);
  } finally {
    if (my === gen) inFlight = false;
  }
}

function onVisible() {
  if (!hidden()) void read(true);
}

function start() {
  void read(true);
  timer = setInterval(() => void read(), REMOTE_LIST_POLL_MS);
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
}

function stop() {
  clearInterval(timer);
  timer = undefined;
  if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible);
}

/**
 * Subscribes to the shared remote list. Call `release` when the component goes away (the last one stops the reading).
 * `refresh` reads now and drops any read still under way (used when the session changes).
 */
export function useRemoteListPoll() {
  users++;
  if (users === 1) start();
  let released = false;
  return {
    list,
    error,
    refresh: () => read(true),
    release() {
      if (released) return;
      released = true;
      users--;
      if (users === 0) stop();
    },
  };
}
