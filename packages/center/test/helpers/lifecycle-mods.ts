// 台本（lifecycle-scenarios.ts）へ渡す modules を、src の root から読む。root は今の src か、v0.1.81 を展開した src。
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import type { Mods } from "./lifecycle-scenarios.js";

export async function loadMods(srcRoot: string, kind: "old" | "new"): Promise<Mods> {
  const imp = (f: string): Promise<any> => import(pathToFileURL(join(srcRoot, f)).href);
  const [config, core, tokens, rc, sessions, store, events, lock, startup, resession] = await Promise.all(
    ["config.ts", "core.ts", "session-auth.ts", "remote-control.ts", "sessions.ts", "store.ts", "events.ts", "input-lock.ts", "startup-input.ts", "resession.ts"].map(imp),
  );
  const tr = await (kind === "old" ? imp("startup-prompt.ts") : imp("agents/claude/transcript.ts"));
  return {
    parseConfig: config.parseConfig,
    createCore: core.createCore,
    createSessionTokens: tokens.createSessionTokens,
    createRemoteControlSupervisor: rc.createRemoteControlSupervisor,
    createSessionManager: sessions.createSessionManager,
    createJsonListStore: store.createJsonListStore,
    createEventHub: events.createEventHub,
    createInputLock: lock.createInputLock,
    createStartupInput: startup.createStartupInput,
    createResessioner: resession.createResessioner,
    stopTurn: (r, n) => (kind === "old" ? r.onHook(n, { hook_event_name: "Stop" }) : r.onEvents(n, [{ type: "turn-ended", at: 0, outcome: "complete", lastMessage: null }])),
    promptTurn: (r, n) => (kind === "old" ? r.onHook(n, { hook_event_name: "UserPromptSubmit" }) : r.onEvents(n, [{ type: "turn-started", at: 0, user: {} }])),
    transcriptDir: tr.transcriptDir,
  };
}
