export type DesktopUpdatedDeps = {
  /** This app's version now. */
  current: string;
  /** The version saved at the last run (null: none, the first run). */
  previous: string | null;
  /** Tell the center (`reportDesktopUpdated`). */
  report: (appVersion: string, previousVersion: string) => Promise<unknown>;
  /** Save a version for the next run. */
  save: (version: string) => void;
};

/**
 * After the app was updated (a saved previous version that differs), tell the center once, then save the current version.
 * The first run (nothing saved) only saves. Never throws: a failure must not stop the screen or the connection.
 * A failed report keeps the previous version, so the next connection tries again.
 */
export async function reportDesktopUpdatedOnce(d: DesktopUpdatedDeps): Promise<boolean> {
  try {
    return await reportDesktopUpdatedOrThrow(d);
  } catch {
    return false;
  }
}

/** Same as reportDesktopUpdatedOnce, but a failure (report or save) is thrown, so a caller can retry on the next connection. */
export async function reportDesktopUpdatedOrThrow(d: DesktopUpdatedDeps): Promise<boolean> {
  if (!d.current) return false;
  if (d.previous === null || d.previous === "") {
    d.save(d.current);
    return false;
  }
  if (d.previous === d.current) return false;
  await d.report(d.current, d.previous);
  d.save(d.current);
  return true;
}

/**
 * A trigger that runs `run` until it succeeds (it resolved, or had nothing to do); after that it never runs again in this app run.
 * While a run is going, other calls are dropped (two at once run once). A run that throws is forgotten, so the next call
 * (the next CENTER_RUNNING_EVENT) tries again. Never throws.
 */
export function createOncePerRun(run: () => Promise<unknown>): () => Promise<void> {
  let done = false;
  let running = false;
  return async () => {
    if (done || running) return;
    running = true;
    try {
      await run();
      done = true;
    } catch {
      // never stops the screen or the connection; the next call retries
    } finally {
      running = false;
    }
  };
}
