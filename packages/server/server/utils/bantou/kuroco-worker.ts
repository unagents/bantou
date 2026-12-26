import type { AgentDeps, AgentHandle, AgentInstance, AgentPlugin, HandleCapabilities, ModelCatalog, RunRequest, RunResult, RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime";

/**
 * Server の Worker から Kuroco の agent を 1 回動かす時の接合口（Issue #85）。
 * Model.query/abort → AgentHandle の変換そのものは共通 adapter（agent-bridge の runtime/kuroco-agent）が持ち、ここへは注入で受ける。
 * ここが持つのは Server 固有の判断だけ:
 *  - 選択は明示入力（agent・modelKey）。暗黙の fallback・独自の loader は持たない。
 *  - sandbox: true は、同等の強制を証明できないので起動を断る。false・未指定はそのまま渡す（勝手に書き換えない）。
 *  - timeoutMs は worker.ts が timer を持たない（request に載せるだけ）ので、ここで設定時間に発火させる。共通 adapter へは渡さない。
 *    発火したら adapter の signal を abort し、adapter の終端（無ければ猶予の後）と close の完了を待ってから、timed_out の終端を出す。
 *    動いている実行を残したまま終端を先に出さない（終端が出た時点で queue の枠が返るため）。
 *  - run_end は 1 回だけ出す。
 */
export type KurocoWorkerChoice = { agent: string; modelKey?: string };

/** 共通 adapter の入口。選択と deps から AgentInstance を作る。 */
export type KurocoWorkerAdapter = (choice: KurocoWorkerChoice, deps: AgentDeps) => AgentInstance;

export interface KurocoWorkerOptions {
  /** 時間切れで abort した後、adapter の終端を待つ上限（ms）。過ぎたら close して終える。 */
  stopGraceMs?: number;
}

export interface KurocoWorkerPluginOptions extends KurocoWorkerOptions {
  /** registry に載せる plugin id（英小文字で始まる a-z0-9-）。 */
  id: string;
  label: string;
  choice: KurocoWorkerChoice;
  catalog: ModelCatalog;
  adapter: KurocoWorkerAdapter;
  /** manifest の resume（guard は false の時、resumeRef つきの起動を invalid_request で断る）。接合口は値を決めない。載せる側が adapter の実際の対応に合わせて渡す。 */
  resume: boolean;
  /** manifest の approval。接合口は値を決めない。載せる側が渡す。 */
  approval: boolean;
}

const DEFAULT_STOP_GRACE_MS = 10_000;
const NO_CAPS: HandleCapabilities = { interrupt: false, setModel: false, setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: false };
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** 起動を断る時の結果。断らない時は undefined。 */
export function kurocoWorkerRefusal(req: RunRequest): RunResult | undefined {
  if (req.mode !== "worker") return { outcome: "error", error: { code: "unsupported_platform", message: "Kuroco の Server 接合口は worker の実行だけを受ける" } };
  if (req.permissionPolicy.sandbox === true) return { outcome: "error", error: { code: "unsupported_platform", message: "sandbox を強制できないので起動しない（session.capBashSandbox が true）" } };
  return undefined;
}

/** 終端だけを 1 回出して終わる handle（起動しなかった時）。 */
function endedHandle(result: RunResult): AgentHandle {
  return {
    capabilities: NO_CAPS,
    events: (async function* (): AsyncGenerator<RuntimeEvent> { yield { kind: "run_end", result }; })(),
    send: async () => ({ accepted: false as const, code: "crashed" as const, reason: "worker は発言を受けない" }),
    interrupt: async () => {},
    setModel: async () => {},
    setPermissionMode: async () => {},
    close: async () => {},
  };
}

/** 猶予の内に終了を確かめられなかった run_end の印（RunResult.reason）。共通 adapter が付ける値と同じ文字列。 */
export const STOP_UNCONFIRMED = "stop_unconfirmed";
/** Kuroco 経路の request に載せる closeGraceMs。共通 adapter の内部の猶予（10 秒）より長くし、guard が先に cancelled を出さないようにする。agent-bridge が共通の定数を公開したらそれに替える。 */
export const KUROCO_CLOSE_GRACE_MS = 12_000;

/** 共通 adapter の instance を、Server の Worker 用の判断で包む。 */
export function kurocoWorkerInstance(base: AgentInstance, opts: KurocoWorkerOptions = {}): AgentInstance {
  const stopGraceMs = opts.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
  return {
    probe: (host) => base.probe(host),
    start(req: RunRequest, signal: AbortSignal): AgentHandle {
      const refusal = kurocoWorkerRefusal(req);
      if (refusal) return endedHandle(refusal);
      // timeoutMs はここで処理する。共通 adapter へは渡さない
      const { timeoutMs, ...rest } = req;
      const inner = new AbortController();
      const onAbort = (): void => inner.abort();
      if (signal.aborted) inner.abort();
      else signal.addEventListener("abort", onAbort, { once: true });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = (): void => { clearTimeout(timer); timer = undefined; signal.removeEventListener("abort", onAbort); };
      let handle: AgentHandle;
      try {
        handle = base.start(rest, inner.signal);
      } catch (e) {
        cleanup();
        return endedHandle({ outcome: "error", error: { code: "crashed", message: errMsg(e) } });
      }
      // close は adapter の後始末の保証をそのまま使う。1 回だけ呼ぶ
      let closed: Promise<void> | undefined;
      const closeOnce = (): Promise<void> => (closed ??= Promise.resolve().then(() => handle.close()).catch(() => {}));
      let timedOut = false;
      const timeoutEnd = (unconfirmed: boolean): RuntimeEvent => ({ kind: "run_end", result: { outcome: "error", timedOut: true, ...(unconfirmed ? { reason: STOP_UNCONFIRMED } : {}), error: { code: "timed_out", message: `時間切れ（${timeoutMs} ms）` } } });
      const fired = new Promise<"timeout">((r) => {
        if (timeoutMs === undefined) return;
        timer = setTimeout(() => { timedOut = true; inner.abort(); r("timeout"); }, timeoutMs);
      });
      const events = (async function* (): AsyncGenerator<RuntimeEvent> {
        const it = handle.events[Symbol.asyncIterator]();
        let graceTimer: ReturnType<typeof setTimeout> | undefined;
        /** 時間切れの後: adapter の終端（猶予まで）→ close の完了、の順に待つ。 */
        const settleAfterTimeout = async (pending: Promise<IteratorResult<RuntimeEvent>> | undefined): Promise<boolean> => {
          // 終了未確認: adapter の終端が印を持つ、または包みの猶予の内に adapter の終端が来なかった
          let unconfirmed = false;
          let ended = false;
          if (pending !== undefined) {
            const drained = (async (): Promise<void> => {
              try {
                let r = await pending;
                while (!r.done && r.value.kind !== "run_end") r = await it.next();
                if (!r.done && r.value.kind === "run_end" && r.value.result.reason === STOP_UNCONFIRMED) unconfirmed = true;
              } catch { /* adapter の失敗も終わりとして扱う */ }
              ended = true;
            })();
            await Promise.race([drained, new Promise<void>((r) => { graceTimer = setTimeout(r, stopGraceMs); })]);
            if (!ended) unconfirmed = true;
            clearTimeout(graceTimer);
          }
          await closeOnce();
          return unconfirmed;
        };
        try {
          while (true) {
            const p = it.next();
            const next = await Promise.race([p, fired]);
            if (next === "timeout") {
              const unconfirmed = await settleAfterTimeout(p);
              yield timeoutEnd(unconfirmed);
              return;
            }
            if (next.done || next.value.kind === "run_end") {
              cleanup();
              // timer が先に発火していたら、adapter の終端（中止の結果）ではなく時間切れとして 1 回だけ出す
              if (timedOut) { await settleAfterTimeout(undefined); yield timeoutEnd(!next.done && next.value.kind === "run_end" && next.value.result.reason === STOP_UNCONFIRMED); }
              else if (!next.done) yield next.value;
              return;
            }
            yield next.value;
          }
        } finally {
          cleanup();
          clearTimeout(graceTimer);
          // 開いたままの入力を待ち続けない（返りは待たない）
          void Promise.resolve(it.return?.()).catch(() => {});
        }
      })();
      return {
        capabilities: handle.capabilities,
        events,
        send: (i) => handle.send(i),
        interrupt: () => handle.interrupt(),
        setModel: (m) => handle.setModel(m),
        setPermissionMode: (m) => handle.setPermissionMode(m),
        close: async () => { cleanup(); await closeOnce(); },
      };
    },
  };
}

/** registry に載せる plugin。選択は opts.choice の明示入力だけで決まる。 */
export function kurocoWorkerPlugin(opts: KurocoWorkerPluginOptions): AgentPlugin {
  if (!opts.choice.agent.trim()) throw new Error("Kuroco の agent 名が空");
  return {
    manifest: {
      schemaVersion: 1, id: opts.id, label: opts.label, transport: "sdk",
      capabilities: { interactive: false, worker: true, resume: opts.resume, interrupt: true, approval: opts.approval, usage: false },
      catalog: opts.catalog,
    },
    create: (deps) => kurocoWorkerInstance(opts.adapter({ ...opts.choice }, deps), opts.stopGraceMs !== undefined ? { stopGraceMs: opts.stopGraceMs } : {}),
  };
}
