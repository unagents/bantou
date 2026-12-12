import type { Seed } from "./mock/bantou";

/** Three sessions. The center is off here (the settings specs start from that). */
export const defaultSeed: Seed = {
  sessions: ["agent-messenger", "careery", "stroke-board"],
};

/**
 * The default board listed by another host's center (own center off, a remote connection saved). The folders are paths on that
 * host, so this PC's folder dialog does not apply: the folder fields are typed.
 */
export const remoteBoardSeed: Seed = { ...defaultSeed, center: { enabled: false, remote: { url: "http://mac200:7910/mcp", token: "tok-remote-0123456789" } } };

/** The default board with the center on, so the sessions are listed by it (reachable). */
export const boardSeed: Seed = { ...defaultSeed, center: { enabled: true } };
