import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isCenterEndpoint, isSchemaDiscovery, isWorkerArgs, parseAgentSelection, type AgentSelection, type CenterEndpoint, type SchemaDiscovery } from "@agent-hand/bantou-protocol";
const isAgentSelection = (v: unknown): v is AgentSelection => parseAgentSelection(v).ok;
import { capDir, capPluginStateFile, capStateFile, isValidCapName, isValidWorkerId, workerDir } from "./paths";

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
  /** launch の requestId（version 2 の launch）。同じ cap の同じ requestId の launch を 2 回起こさない為の鍵。無ければ照合しない。旧い記録には無い。 */
  request_id?: string;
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

const isString = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isNullableString = (v: unknown): v is string | null => v === null || typeof v === "string";

const isPluginRecord = (st: WorkerState): boolean => st.agent_selection !== undefined && st.agent_selection.pluginId !== "claude";

/** 記録 1 つの形を確かめる。合わなければ undefined。 */
export function parseWorkerState(d: unknown): WorkerState | undefined {
  const o = d as Record<string, unknown> | null;
  if (
    typeof o !== "object" || o === null || Array.isArray(o) ||
    !isString(o.worker_id) || !isValidWorkerId(o.worker_id) ||
    !isString(o.session_id) ||
    !isString(o.parent_id) ||
    !isString(o.ws) ||
    (o.center_name !== undefined && !isString(o.center_name)) ||
    (o.center !== undefined && !isCenterEndpoint(o.center)) ||
    (o.model !== undefined && !isString(o.model)) ||
    (o.worker_args !== undefined && !isWorkerArgs(o.worker_args)) ||
    (o.schema !== undefined && !isSchemaDiscovery(o.schema)) ||
    (o.agent_selection !== undefined && !isAgentSelection(o.agent_selection)) ||
    (o.request_id !== undefined && !isString(o.request_id)) ||
    (o.provider_session_id !== undefined && !isString(o.provider_session_id)) ||
    !isNullableString(o.last_started_at) ||
    !isNullableString(o.last_finished_at)
  ) {
    return undefined;
  }
  return {
    worker_id: o.worker_id,
    session_id: o.session_id,
    parent_id: o.parent_id,
    ws: o.ws,
    ...(o.center_name !== undefined ? { center_name: o.center_name } : {}),
    ...(o.center !== undefined ? { center: o.center } : {}),
    ...(o.schema !== undefined ? { schema: o.schema } : {}),
    ...(o.model !== undefined ? { model: o.model } : {}),
    ...(o.worker_args !== undefined ? { worker_args: o.worker_args } : {}),
    ...(o.agent_selection !== undefined ? { agent_selection: o.agent_selection } : {}),
    ...(o.request_id !== undefined ? { request_id: o.request_id } : {}),
    ...(o.provider_session_id !== undefined ? { provider_session_id: o.provider_session_id } : {}),
    last_started_at: o.last_started_at,
    last_finished_at: o.last_finished_at,
  };
}

/** 1 cap 分の記録（メモリ）と、書き込みの順番（前の書き込みが終わってから次を書く）。 */
interface CapBook {
  records: Map<string, WorkerState>;
  chain: Promise<void>;
}

/**
 * workspace 1 つ分の記録。cap ごとに、初めて使う時に file から読み、以後はメモリを正とする（書くのは server の 1 process だけ）。
 * worker ごとの処理は並行に走るので、書く時は cap ごとに順に書く（centers.json と同じ「メモリに持ち、順に書く」形。file の lock は使わない）。
 */
export interface StateStore {
  /** worker の記録を置き換えて、その cap の file を書く。返り値はこの書き込みが file に届いた時に解ける（書けなければ reject）。 */
  put(state: WorkerState): Promise<void>;
  /** その cap の記録（読めた分だけ）。 */
  list(capName: string): Promise<WorkerState[]>;
  /** session-id の worker を、全部の cap の file から探す。 */
  findBySession(sessionId: string): Promise<WorkerHit | undefined>;
  /** worker の id の worker を、全部の cap の file から探す。 */
  findByWorkerId(workerId: string): Promise<WorkerHit | undefined>;
  /** 書き込みが終わるのを待つ（停止時・テスト用）。 */
  flush(): Promise<void>;
}

export function createStateStore(workspace: string, log: (msg: string) => void = () => {}): StateStore {
  const books = new Map<string, Promise<CapBook>>();

  const loadBook = async (capName: string): Promise<CapBook> => {
    const records = new Map<string, WorkerState>();
    for (const path of [capStateFile(capDir(workspace, capName)), capPluginStateFile(capDir(workspace, capName))]) {
      let raw: string | undefined;
      try {
        raw = await readFile(path, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`state を読めない: ${path} (${(e as Error).message})`);
      }
      if (raw === undefined) continue;
      let list: unknown[] = [];
      try {
        const d = JSON.parse(raw) as { workers?: unknown } | null;
        if (d !== null && typeof d === "object" && Array.isArray(d.workers)) list = d.workers;
        else log(`state の形が不正（記録無しとして扱う）: ${path}`);
      } catch (e) {
        log(`state が JSON として不正（記録無しとして扱う）: ${path} ${(e as Error).message}`);
      }
      let skipped = 0;
      for (const x of list) {
        const st = parseWorkerState(x);
        // 他の cap の記録は持たない（この file の cap の worker だけ）
        if (st === undefined || st.parent_id !== capName) {
          skipped++;
          continue;
        }
        records.set(st.worker_id, st);
      }
      if (skipped > 0) log(`state の壊れた項目を読み飛ばした: ${path} ${skipped} 件`);
    }
    return { records, chain: Promise.resolve() };
  };

  /** cap の記録を引く。同じ cap の読み込みは 1 回だけ（並行に呼ばれても同じ promise を返す）。読めなければ覚えずに投げる（次に読み直す）。 */
  const book = (capName: string): Promise<CapBook> => {
    let p = books.get(capName);
    if (p === undefined) {
      p = loadBook(capName);
      books.set(capName, p);
      p.catch(() => books.delete(capName));
    }
    return p;
  };

  const write = async (capName: string, plugin: boolean, text: string): Promise<void> => {
    const dir = capDir(workspace, capName);
    const path = plugin ? capPluginStateFile(dir) : capStateFile(dir);
    const tmp = join(dir, `.state.json.tmp-${process.pid}-${randomBytes(4).toString("hex")}`);
    try {
      await mkdir(dir, { recursive: true });
      // ws の token（2.1.0 の center から来た launch では schema の Authorization の値も）が生で入るので本人だけが読める mode（rename しても mode は残る）
      await writeFile(tmp, text, { mode: 0o600 });
      await rename(tmp, path);
    } catch (e) {
      await unlink(tmp).catch(() => {});
      throw e;
    }
  };

  /** workspace 直下の、cap の名前の形の dir。 */
  const capNames = async (): Promise<string[]> => {
    try {
      const ents = await readdir(workspace, { withFileTypes: true });
      return ents.filter((e) => e.isDirectory() && isValidCapName(e.name)).map((e) => e.name);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  };

  const find = async (pred: (st: WorkerState) => boolean): Promise<WorkerHit | undefined> => {
    const names = new Set([...(await capNames()), ...books.keys()]);
    for (const capName of names) {
      // 読めない cap の file は読み飛ばす（他の cap の記録は使える）
      const b = await book(capName).catch((e: unknown) => {
        log(e instanceof Error ? e.message : String(e));
        return undefined;
      });
      if (b === undefined) continue;
      for (const st of b.records.values()) {
        if (pred(st)) return { capName, dir: workerDir(workspace, capName, st.worker_id), state: st };
      }
    }
    return undefined;
  };

  return {
    async put(state) {
      if (!isValidCapName(state.parent_id)) throw new Error(`cap の名前が不正: ${state.parent_id}`);
      if (!isValidWorkerId(state.worker_id)) throw new Error(`worker_id が不正: ${state.worker_id}`);
      const capName = state.parent_id;
      const b = await book(capName);
      b.records.set(state.worker_id, { ...state });
      // 書く中身は、置き換えた時点のメモリの写し（後の put の写しが後に書かれる）
      // Claude の記録は今までの state.json、Claude 以外は別の plugin-state.json（前の版は後者を読まず・書き直さない）。書くのは変えた側の file だけ
      const plugin = isPluginRecord(state);
      const text = JSON.stringify({ workers: [...b.records.values()].filter((r) => isPluginRecord(r) === plugin) }, null, 2) + "\n";
      const p = b.chain.then(() => write(capName, plugin, text));
      b.chain = p.catch(() => {});
      return p;
    },
    async list(capName) {
      return [...(await book(capName)).records.values()];
    },
    findBySession: (sessionId) => find((st) => st.session_id === sessionId),
    findByWorkerId: (workerId) => (isValidWorkerId(workerId) ? find((st) => st.worker_id === workerId) : Promise.resolve(undefined)),
    async flush() {
      await Promise.all([...books.values()].map((p) => p.then((b) => b.chain, () => {})));
    },
  };
}

/** workspace ごとの記録（1 process に 1 つ。daemon・worker・bash の道具が同じ物を使う）。 */
const stores = new Map<string, StateStore>();

export function stateStore(workspace: string, log?: (msg: string) => void): StateStore {
  let s = stores.get(workspace);
  if (s === undefined) {
    s = createStateStore(workspace, log);
    stores.set(workspace, s);
  }
  return s;
}

/** workspace の記録をメモリから外す（テストで server の再起動を真似る時）。 */
export function dropStateStore(workspace: string): void {
  stores.delete(workspace);
}
