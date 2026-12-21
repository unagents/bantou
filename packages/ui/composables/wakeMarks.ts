/** A wake (or the list read after it) that has not come back by then stops blocking another try. */
export const WAKE_MARK_TIMEOUT_MS = 30_000;

/**
 * The sessions being woken: a marked session is not woken again. The mark goes when the job ends (success or failure,
 * as before) or, if the job hangs, after `timeoutMs`, so the session can be woken again. A hung job ending later does
 * not clear a newer mark. `marks` may be a reactive Map (the screen then sees the marks).
 */
export function createWakeMarks(timeoutMs = WAKE_MARK_TIMEOUT_MS, marks: Map<string, symbol> = new Map()) {
  return {
    has: (name: string) => marks.has(name),
    /** Runs `job` under the mark; false (and nothing run) when `name` is already marked. */
    async run(name: string, job: () => Promise<void>): Promise<boolean> {
      if (marks.has(name)) return false;
      const token = Symbol(name);
      marks.set(name, token);
      const clear = () => {
        if (marks.get(name) === token) marks.delete(name);
      };
      const timer = setTimeout(clear, timeoutMs);
      try {
        await job();
      } finally {
        clearTimeout(timer);
        clear();
      }
      return true;
    },
  };
}
