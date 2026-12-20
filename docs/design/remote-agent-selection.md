# リモートの Server で動かすエージェントとモデル（Center の側。#43、契約 #42 = protocol 2.5.0）

## 保存の形

session の記録（sessions.json / agent-sessions.json の 1 件）に、ローカルのエージェントの設定（`agent` / `agentId` / `agentConfig`）とは**別の任意の項目**を持つ。

```json
"remoteAgents": [{ "server": "<settings.servers と同じ識別子>", "pluginId": "claude", "modelId": "sonnet" }]
```

- 1 つの server に 1 つまで（同じ server への保存は置き換え）。項目が無ければ今までの動き。前の版は未知の項目として保持するだけで壊れない。
- ローカルのモデル・エージェントの変更・エージェントの削除の引き継ぎでは変わらない。逆も同じ（`test/remote-agents.test.ts`）。
- 動いている worker には効かない。次の `remote_send` から効く。変更は session の `updated` event（`sessionsChanged`）で知らせる。
- 保存の時に、対象の Server の**今の**能力（server-info を新しく聞く）で `checkAgentSelection` に通し、使えなければ保存せず理由を返す。自由な文字は入れさせない（pluginId・modelId は protocol の形のみ）。

## 起動の直前（remote_send）

その session × その server に選択が在る時だけ、server-info を新しく聞いて（控えで済ませない）照らす。

| 今の状態 | 送る？ | 返す理由（`[kind]` で始まる文） |
| --- | --- | --- |
| 使える | 送る。`agentSelection` を付け、center 共通の `workerArgs` と `model` は付けない | — |
| 不達（答えが無い・時間切れ・broker に居ない） | 送らない（0 通） | `[unreachable]` |
| 非対応（能力の通知が無い = 2.5.0 より前の Server、能力の形が不正） | 送らない | `[unsupported-server]`（送ると黙って Claude が起動するため） |
| plugin が今の能力に無い | 送らない | `[unknown-plugin]` |
| model がその plugin に無い | 送らない | `[unknown-model]` |
| 選択が在るのに `model` の引数が付いた | 送らない（どちらも無視しない） | `[model-conflict]` |
| 選択が無い | 今までと同じ依頼を送る（`agentSelection` の項目なし。能力も聞かない） | — |

止めた時も、旧い形（`model`）に書き換えて送らない。別の server・別のモデル・Claude に替えない。保存の時の断りは上の 4 種に、session の `servers` の範囲外 `[out-of-scope]` が加わる。
エラーは今の道（MCP の道具の error・GraphQL の `OPERATION_FAILED`）で返す。

## 表示の状態

`ServerLink.listCapabilities()`（server-info の取得に能力を足した物）が、つながっている server には毎回聞く。切れた・答えが無い server は能力を捨てて `unknown` にする（古い値を使わせない）。版が変わった・入れ替わった時は、新しい答えで全部置き換わる。保存した選択ごとの状態は `usable` / `unreachable` / `unsupported-server` / `unknown-plugin` / `unknown-model`。

## GraphQL

`packages/center/src/graphql/schema-*.ts` の `remoteAgentServers`（query）・`Session.remoteAgents`・`setRemoteAgent` / `removeRemoteAgent`（mutation）。型と document は `packages/center-client/src/remote-agents.ts`。
