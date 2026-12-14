// The colours of a request's status badge, from the cork palette (shared by the changes list's tile and the detail's lane badge).
// todo stays quiet, plan / doing / done each have their own colour; draft, archived and a word not known here look like todo.
export const STATUS_CLASS: Record<"todo" | "plan" | "doing" | "done", string> = {
  todo: "border-cork-border text-cork-muted",
  plan: "border-cork-accent text-cork-accent-hover",
  doing: "border-cork-warning-text text-cork-warning-text",
  done: "border-cork-success-text text-cork-success-text",
};

/** The classes of the badge of a lane / status word. */
export function statusClassOf(word: string | null | undefined): string {
  return word !== null && word !== undefined && Object.prototype.hasOwnProperty.call(STATUS_CLASS, word) ? STATUS_CLASS[word as keyof typeof STATUS_CLASS] : STATUS_CLASS.todo;
}
