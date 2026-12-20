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
- server の名前は 1〜253 文字で制御文字なし（保存・消すの時に検査する。断りの文と log に、渡された文字は載せない）。消す物が無い時は、保存も `updated` も無い。

### 読めない記録

読めない記録を「選択が無い」と見ない（見ると、黙って Claude が起動する）。読みと書き換えは `src/remote-agent-record.ts` の 1 か所で、読めない物は log に session ごとに 1 回出す（中身は載せない）。

| 記録 | 止める範囲 | 画面の行（`Session.remoteAgents`） | 直し方 |
| --- | --- | --- | --- |
| key が無い・空の配列 | 止めない（今までの起動） | 無し | — |
| 配列でない（object・文字・null など）、または server の名前を読めない項目が在る（項目が object でない・server が無い・文字でない・空・長すぎる・制御文字） | その session の全部の server | 先頭に server が空文字の行。ほかの行も全部 `unreadable` | 空文字の行を消す（`removeRemoteAgent` の server に空文字） |
| server は読めて、pluginId・modelId を読めない | その server だけ | その server の行が `unreadable`（pluginId・modelId は空文字） | その server を保存し直すか、消す |
| 同じ server の項目が 2 つ以上在る（中身が同じでも） | その server だけ | その server の行が 1 つ、`unreadable` | 同上（保存し直すと 1 つになる） |

- 1 つの server の保存・消すは、その server の項目だけを替える。ほかの項目は、読めない物も知らない key もそのまま残す（配列でない記録は、読めない 1 項目として残す）。
- test（`packages/center/test/remote-agents.test.ts`）: 「記録 × server の指し方: …」（表の全部の行 × 指し方）、「どの server の物か読めない記録（…）」、「server の名前は読める記録（…）」、「読めない記録は log に…」、「保存・消すの server の検査…」。

## 起動の直前（remote_send）

### server を登録の名前に直す

選択は登録の名前で持つが、broker は登録の id でも宛先を受ける。渡された文字のまま選択を引くと、id で指された時に見落とし、選択なしの起動 = 黙って Claude が動く。launch を作る道（`remote_send`・`remote_create`）は、どちらも `remotes.ts` の `send` の 1 か所で選択を引く。

- 選択（読めない記録も）を 1 つも持たない session: 直さない。宛先・本文・meta・順・返り値・error は今までと同じ。
- 1 つでも持つ session: 選択の在る名前で指された時の他は、broker の表で登録の名前に直し（同じ名前の登録が先、無ければ id）、その名前の選択を使う。その名前に選択が無ければ、選択なしの起動を、直した時に決まった相手の id だけに送る。控え・返り値の server は登録の名前になる。
- 直せない時（表に居ない・broker に聞けない・別の host に同じ名前が在る）は、`[unreachable]` と理由で断る（0 通）。直した名前が `settings.servers` の範囲の外でも断る。
- broker が切れて launch を送れない時は、生の文（`fetch failed` など）でなく分かる文で断り、元の理由は log に出す（選択を持つ session だけ。持たない session の error は今までのまま）。

test（`packages/center/test/remote-agents.test.ts`）: 「記録 × server の指し方: …」、「remote_send と remote_create: …」、「登録の id で指した時も、…」、「登録の id で指し、…」、「名前に直す間の変更: …」、「選択の無い session: …」、「選択を持つ session の起動の時に broker が切れた: …」。

### 控えを引く道具（remote_stop・worker_reply・remote_wait）

server を登録の id で指されても、起動の時に作った控えを引く（`remotes.ts` の `serverOfRecord`。選択の有無に依らない）。順は次のとおり。

1. 渡された文字のままの控えが在れば、それ。名前で指した時の宛先・返り値・控え・server が表に居ない時の `sent: false` は、今までと同じ。
2. その id で指して起動した控え（控えの `launchedAs`。一覧には出さない）。server が起動し直して id が替わっていても引ける。
3. broker の表で登録の名前に直す（起動と同じ `ServerLink.targetOf`）。直せなければ、渡された文字のまま今までの道へ。

- 直した時は、送る先・返り値の server も登録の名前になる。owner の無い口（画面からの `replyWorker`）は控えを引かないので、直さない。
- 選択を持つ前に id のまま作った控えは、選択を持った後の id での起動で、名前の控え 1 つにまとめる。
- 選択の無い session が id で起動した控えは id のままなので（今までと同じ）、名前で指した `remote_stop` では消えない。id で指して消す。

test: 「remote_stop: …」（選択の有無 × 起動の指し方 × 止める指し方 × server の状態）、「控えを引く道具: …」。

### 選択が在る時

その session × その server に選択が在る時だけ、次の順で送る。

1. 名前が今指す相手（broker の登録の id）を決め、その相手に server-info を**必ずその時に**聞く（控え・表示の為の答えで済ませない）。答えは、聞いた相手の id からの物だけを受ける（同じ名前の古い登録の答えで照らさない）。
2. 答えで照らす（下の表）。
3. 送る直前に、名前が同じ相手を指したままか、待つ間に選択と `settings.servers` の範囲が変わっていないかを見る。
4. 起動を、**答えた相手の id だけ**に送る（名前から引き直さない。test「照らした相手の id だけに送る: …」）。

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
| 記録を読めない・同じ server の項目が 2 つ以上在る（上の「読めない記録」） | 送らない（server-info も送らない） | `[unreadable]` と、直し方 |
| 選択を持つ session で、server を登録の名前に直せない | 送らない | `[unreachable]` と、その訳 |
| 送る時に broker が切れた | 届いたか分からない | `[unreachable]` 「送れたか確かめられない…」 |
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
| `unreadable` | 記録を読めないので起動を止めている（上の「読めない記録」。聞かない） |

server の一覧の `state` は `known` / `unsupported` / `checking` / `unknown`。`message` は `known` の時だけ null で、`unsupported` の中の「選択に対応していない」と「この Center では読めない」は文で分かれる。

## GraphQL

`packages/center/src/graphql/schema-*.ts` の `remoteAgentServers`（query）・`Session.remoteAgents`・`setRemoteAgent` / `removeRemoteAgent`（mutation）。型と document は `packages/center-client/src/remote-agents.ts`。
