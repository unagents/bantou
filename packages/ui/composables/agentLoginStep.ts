// The words and the rules of an agent's login step (named-agents.md A.8・A.9): the browser login or a pasted credential. Pure, tested on its own.
import type { NamedAgent } from "../api/center";
import type { Session } from "../types";
import { sleepBlock } from "./sessionStatus";

/** What to paste, per kind. */
export const credentialHelp = (kind: string): string[] =>
  kind === "codex"
    ? ["API key（sk- で始まる）か access token を貼る", "API key は API の課金になる（ChatGPT の契約とは別）。貼った時に 1 回だけ短い問い合わせで確かめ、その分も課金になる"]
    : ["claude setup-token で作った長期の token を貼る（sk-ant-oat で始まる）"];

/** A pasted value as sent: a token has no white space (a terminal may have broken it into lines). */
export const credentialValue = (v: string): string => v.replace(/\s+/g, "");

/** Told before the login of an agent that uses the terminal's login so far (none for the others). `running`: its sessions running now. */
export function inheritedNotes(a: Pick<NamedAgent, "kind" | "loginHome">, running: string[] = []): string[] {
  if (a.loginHome !== "TERMINAL") return [];
  const own = "このエージェント専用のログインを作る。端末で使っている claude・codex のログインは変わらない";
  if (a.kind !== "codex") return [own];
  return [
    own,
    "過去の会話は写して引き継ぐ（続かない時は新しい会話から始まる）",
    `動いている codex の session を先にスリープさせる${running.length ? `（今: ${running.join("、")}）` : ""}`,
  ];
}

const isRunning = (s: Session) => !s.sleeping && (s.state === "connected" || s.state === "starting");
/** The agent's sessions that run now. */
export const runningOf = (list: Session[], agentId: string): Session[] => list.filter((s) => s.agentId === agentId && isRunning(s));

/**
 * After a login: the running sessions keep the login they were started with. `now`: nothing is going on, they may be started again at once.
 * `later`: work is going on, or they wait for the user (the same rule as the sleep button's): not started again from here.
 */
export function sessionsAfterLogin(list: Session[], agentId: string): { now: Session[]; later: Session[] } {
  const running = runningOf(list, agentId);
  const busy = (s: Session) => sleepBlock(s, true) !== null;
  return { now: running.filter((s) => !busy(s)), later: running.filter(busy) };
}

/** The note after a pasted token while a browser login is there too (claude: the token wins, and the next browser login takes it away). */
export const pastedOverBrowserNote = (a: Pick<NamedAgent, "kind" | "loginMethod">): string | null =>
  a.kind === "claude" && a.loginMethod === "BROWSER" ? "前のブラウザのログインも残っている。もう一度ブラウザでログインすると、貼った token を外して戻る" : null;
