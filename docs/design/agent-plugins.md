# エージェントプラグインの契約（V1）

Issue: unagents/bantou #3（親 #2）。Center（対話）と Server（worker）が同じ組み込みプラグインを読む為の契約。今回は契約だけで、Center・Server の動きは変えない。

## package

- `packages/agent-runtime`（`@agent-hand/bantou-agent-runtime`、private、ESM）= 契約・registry・包み・契約 test。
- `packages/agent-plugins`（`@agent-hand/bantou-agent-plugins`、private、ESM）= `src/{claude,codex,jai}` の場所と、固定の `builtinPlugins`。実装は #5〜#7。
- 入口: `.`（全部）、`./manifest`（manifest・catalog の型と検証。node の module を使わず browser から読める）、`./events`、`./testing`（契約 test。test 専用）。
- 形: 生の ts を export する（`packages/center-client` と同じ）。`bun build --compile` も Nitro の bundle も ts をそのまま取り込めるので、build 工程を足さない（protocol の tsc build 方式だと両方の前に build が要る）。
- center・server・ui・desktop を import しない（型だけも不可）。`test/boundary.test.ts` が守る。event の語彙は center の写しで、`test/events-sync.test.ts` が kind の一覧の食い違いを見る。

## manifest V1

```ts
{ schemaVersion: 1; id; label; transport: "cli" | "sdk" | "native-sdk";
  capabilities: { interactive, worker, resume, interrupt, approval, usage: boolean };
  catalog: { models: { value; label }[]; defaultModel: string } }
```

## 実行の入口

`plugin.create(deps)` → `{ probe(host), start(request, signal) }`。`start` は `{ events, send, interrupt, close }` を返す。
request = `{ mode: "interactive"|"worker", cwd, profileRef, modelValue, instructions?, permissionPolicy, resumeRef?, input }`。
worker は同じ `start` の `mode: "worker"`。input は start で渡し、1 run で閉じる（worker の `send` は `unsupported_mode`）。

## event

`events` は center の `ConversationEventBody` と同じ名前・同じ形（新しい語彙は作らない）に、run の終端 `{ kind: "run_end", outcome: "ok"|"error"|"cancelled", reason? }` を足した物。
`seq` / `at` / `sessionId` は host が付ける。

## 守る事（runtime の包み `guardHandle` が守る。plugin に任せない）

- 終端は 1 run に必ず 1 回。終端の後の event と 2 回目の終端は捨てる。終端無しで終わったら `error` を作る。signal の abort・`close` は `cancelled`。
- 順序は plugin が出した順のまま。`events` は 1 回だけ回せる。
- `close` は何度でも・並行して呼んでよい（plugin の close は 1 回）。
- start の前に manifest の capabilities と catalog で検める（`unsupported_mode` / `invalid_request`）。

## deps（host が注入。plugin は fs・child_process・console を直に使わない）

`{ fs, cli（CLI の起動）, logger, credentials, approval }`。型は `contract.ts`。

## registry と error

`createRegistry(plugins)` は固定の一覧だけ。外部の code の動的 load は無い。`AgentRuntimeError.code`:
`unknown_agent` / `duplicate_agent` / `schema_version_mismatch` / `invalid_manifest` / `invalid_request` / `unsupported_mode` / `run_closed`。

## 後の Issue が守る事

- plugin は `AgentPlugin`（manifest + create）を export し、`agent-plugins/src/index.ts` の `builtinPlugins` に足す。
- test は `runContractSuite(name, () => plugin)`（`@agent-hand/bantou-agent-runtime/testing`）をそのまま通す。
- 新しい event の語彙を足す時は、先に center の types.ts と合わせる。host 依存は deps 経由だけ。
