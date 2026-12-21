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
    if (!d.current) return false;
    if (d.previous === null || d.previous === "") {
      d.save(d.current);
      return false;
    }
    if (d.previous === d.current) return false;
    await d.report(d.current, d.previous);
    d.save(d.current);
    return true;
  } catch {
    return false;
  }
}

/**
 * A trigger that runs `run` at most once per app run, however many times it is called (the CENTER_RUNNING_EVENT and the
 * check at mount can both come). Never throws.
 */
export function createOncePerRun(run: () => Promise<unknown>): () => Promise<void> {
  let started = false;
  return async () => {
    if (started) return;
    started = true;
    try {
      await run();
    } catch {
      // never stops the screen or the connection
    }
  };
}
