import type { AgentSelection, CenterEndpoint, SchemaDiscovery } from "@agent-hand/bantou-protocol";

/**
 * worker の記録。cap ごとに 1 file（<workspace>/<cap の名前>/state.json）に並べる。書くのも読むのも server。
 * reply（session-id で起こし直す）が、その worker の dir・cap の名前・ws・model を引くための記録。
 * cap へ返す message の session-id はここからは取らない（最後の result から取る）。
 */
export interface WorkerState {
  worker_id: string;
  session_id: string;
  /** 起こした cap の名前（launch の parent-id）。記録を持つ file の cap と同じ。 */
  parent_id: string;
  /** launch の ws（宛先 1 個。center の候補が無い時の唯一の候補）。 */
  ws: string;
  /** 起こした center の名前（launch の送り主）。center の居場所の覚え（centers.ts）を引く鍵。旧い版が書いた記録には無い。 */
  center_name?: string;
  /** 起こした時点の center の居場所（覚えが無い時の候補。ws と同じく派生 token が生で入る。log には出さない）。center が `center` を載せなかった launch には無い。 */
  center?: CenterEndpoint;
  /** launch の schema（reply の起こし直しで openspec に渡す。ws と同じく生のまま持つ。log には出さない）。 */
  schema?: SchemaDiscovery;
  /** launch の model。省略されたら無し（--model を付けない）。 */
  model?: string;
  /** launch の workerArgs（reply の起こし直しで同じ引数を付ける）。launch に無ければ無し。 */
  worker_args?: string[];
  /** launch の agentSelection（2.5.0。版・pluginId・modelId・空の option）。無ければ旧い形（Claude の model / worker_args）。旧い記録は読み替えない。旧い版の server は無視して読める。 */
  agent_selection?: AgentSelection;
  /** provider 側の会話の id（再開に使う。無ければ session_id）。 */
  provider_session_id?: string;
  last_started_at: string | null;
  last_finished_at: string | null;
}

/** 引いた worker（記録・cap の名前・worker の dir）。dir は file の cap と記録の worker_id から作る（記録の中の文字列を path にしない）。 */
export interface WorkerHit {
  capName: string;
  dir: string;
  state: WorkerState;
}
