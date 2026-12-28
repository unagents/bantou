/** server → cap（ふつうの agent-messenger の message。meta.protocol は付けない）。返事が要る。 */
export interface CapMessage {
  "session-id": string;
  status: "ask" | "request_approve";
  content: string;
}

/** server → cap（ふつうの agent-messenger の message）。返事は要らない。 */
export interface CapReport {
  status: "success" | "failed";
  content: string;
}
