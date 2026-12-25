export declare const RUN_STATES: readonly ["starting", "running", "terminal", "closed"];
export type RunState = (typeof RUN_STATES)[number];
export declare function canTransition(from: RunState, to: RunState): boolean;
