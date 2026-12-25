// Kuroco（独立フレームワーク）の利用側 SDK の再 export だけ（#82）。
// Bantou は取得・展開・manifest の解析・import をしない（すべて @kuroco/runtime）。ここに Bantou 固有の API は足さない。
export { kuroco } from "@kuroco/runtime";
export type { AgentExports, AgentInfo, KurocoSDK, LoadAgentOptions, ModelInfo, ModelKey, PlacementOptions } from "@kuroco/runtime";
export { KurocoError } from "@kuroco/contract";
export type { Failure, FailureCategory, Message, Model, Options } from "@kuroco/contract";
