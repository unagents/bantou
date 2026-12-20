# リモートの Server で動かすエージェントとモデル（Center の側。#43、契約 #42 = protocol 2.5.0）

## 保存の形

session の記録（sessions.json / agent-sessions.json の 1 件）に、ローカルのエージェントの設定（`agent` / `agentId` / `agentConfig`）とは**別の任意の項目**を持つ。

```json
"remoteAgents": [{ "server": "<settings.servers と同じ識別子>", "pluginId": "claude", "modelId": "sonnet" }]
```

- 1 つの server に 1 つまで（同じ server への保存は置き換え）。項目が無ければ今までの動き。前の版は未知の項目として保持するだけで壊れない。
- ローカルのモデル・エージェントの変更・エージェントの削除の引き継ぎでは変わらない。逆も同じ（`test/remote-agents.test.ts`）。
- 動いている worker には効かない。次の `remote_send` から効く。変更は session の `updated` event（`sessionsChanged`）で知らせる。
- 保存の時に、対象の Server の**今の**能力（server-info を新しく聞く）で `checkAgentSelection` に通し、使えなければ保存せず理由を返す。答えを待った後、session の `servers` の範囲をもう一度見る。自由な文字は入れさせない（pluginId・modelId は protocol の形のみ）。
- 記録の `remoteAgents` が配列でない時・server を読めない項目は、無しと見て log に 1 回出す（投げない。記録は書き換えない）。pluginId・modelId の形だけが違う項目は残し、照らした時に `unknown-plugin` などで断る（黙って選択なしの起動にしない）。

## 起動の直前（remote_send）

その session × その server に選択が在る時だけ、次の順で送る。

1. 名前が今指す相手（broker の登録の id）を決め、その相手に server-info を**必ずその時に**聞く（控え・表示の為の答えで済ませない）。答えは、聞いた相手の id からの物だけを受ける（同じ名前の古い登録の答えで照らさない）。
2. 答えで照らす（下の表）。
3. 送る直前に、名前が同じ相手を指したままか、待つ間に選択と `settings.servers` の範囲が変わっていないかを見る。
4. 起動を、**答えた相手の id だけ**に送る（名前から引き直さない）。

| 今の状態 | 送る？ | 返す理由（`[kind]` で始まる文） |
| --- | --- | --- |
| 使える | 送る。`agentSelection` を付け、center 共通の `workerArgs` と `model` は付けない | — |
| 不達（答えが 5 秒の内に無い・broker に居ない・broker に聞けない・server-info を送れない） | 送らない（0 通） | `[unreachable]` と、その訳 |
| 別の host に同じ名前が 2 つ在る | 送らない（server-info も送らない） | `[unreachable]` 「別の host に複数在る（送り先を選べない）: host=…」 |
| 照らした後に相手が居なくなった・同じ名前の別の登録に替わった（前の登録が表に残っていても） | 送らない | `[unreachable]` 「照らした後に相手が居なくなった…もう一度送ってほしい」 |
| 待つ間に、選択を消した・替えた、範囲から外した、session を消した | 送らない | `[settings-changed]` 「設定…が変わったので止めた。もう一度送ってほしい」 |
| 能力の通知が無い（版の番号では判断しない。2.5.0 を名乗って通知の無い Server も在る） | 送らない | `[unsupported-server]` 「エージェントの選択に対応していない」（送ると黙って Claude が起動し得るため） |
| 通知は在るが、この Center では読めない（知らない `launchSchemaVersion`・既知の key の形が違う） | 送らない | `[unsupported-server]` 「この Center では読めない（Center の更新が要る事が在る）」 |
| plugin が今の能力に無い | 送らない | `[unknown-plugin]` |
| model がその plugin に無い | 送らない | `[unknown-model]` |
| 選択が在るのに `model` の引数が付いた | 送らない（どちらも無視しない） | `[model-conflict]` |
| server が session の `servers` の範囲の外 | 送らない（今までと同じ。選択の有無に依らない） | 「この session の servers に無い」 |
| 選択が無い | 今までと同じ依頼を送る（`agentSelection` の項目なし。能力も聞かない） | — |

server-info には要求の id が無いので、前の問い（時間切れの後に届いた物・同時の表示の問い）の答えを、次の答えと見得る。受け入れる: 同じ id の相手の答えに限り、Server が起動を受けた時にもう一度照らす。

止めた時も、旧い形（`model`）に書き換えて送らない。別の server・別のモデル・Claude に替えない。保存の時の断りは `[unreachable]`・`[unsupported-server]`・`[unknown-plugin]`・`[unknown-model]` に、session の `servers` の範囲外 `[out-of-scope]` が加わる。
使ったエージェントとモデルの id は、起動の log（`agent=<pluginId>/<modelId>`）と `remote_list`（`pluginId`・`modelId`。選択を付けない起動では無い）に出す。
エラーは今の道（MCP の道具の error・GraphQL の `OPERATION_FAILED`）で返す。

## 表示の状態

`ServerLink.listCapabilities()` が聞く。表示の為だけの読みで、起動・保存の照合には使わない。

- session の状態は、**選択の在る、範囲の中の server だけ**に聞く。server の一覧（`remoteAgentServers`）は全部に聞く。
- 同じ相手（登録の id）への同時の問いは 1 つにまとめ、済んだ答えは 5 秒だけ使い回す（起動・保存が聞いた新しい答えもここに出る）。相手が入れ替われば id が違うので聞き直し、居なくなった相手の答えは捨てる。
- 約 2 秒の内に答えない server は待たず、その server だけ `checking` で先に返す。問いは裏で 5 秒まで続き、済めば session の状態は `sessionsChanged`（reason `changed`）で知らせる。server の一覧には知らせが無いので、`checking` が在る間は読み直す。前の問いにも答えなかった相手は、`checking` に戻さず不達のまま出す。
- 控えるのは `readWorkerCapabilities` が返す既知の key の写しだけで、知らない key（将来の版が足す項目）は画面へ渡さない。

| 保存した選択の `state` | 意味 |
| --- | --- |
| `usable` | 使える（`message` は null。ほかは分かる文） |
| `unreachable` / `unsupported-server` / `unknown-plugin` / `unknown-model` | 起動の表と同じ |
| `out-of-scope` | server が session の `servers` の範囲の外（聞かない。送れない） |
| `checking` | 聞いている途中 |

server の一覧の `state` は `known` / `unsupported` / `checking` / `unknown`。`message` は `known` の時だけ null で、`unsupported` の中の「選択に対応していない」と「この Center では読めない」は文で分かれる。

## GraphQL

`packages/center/src/graphql/schema-*.ts` の `remoteAgentServers`（query）・`Session.remoteAgents`・`setRemoteAgent` / `removeRemoteAgent`（mutation）。型と document は `packages/center-client/src/remote-agents.ts`。
