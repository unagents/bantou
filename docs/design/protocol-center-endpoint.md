# 設計: worker が状況を書く時の「center の居場所」の解き方（bantou protocol 2.1.0 案）

- 状態: 決定済み（2026-12-02。8 章）。実装は branch `feat/protocol-center-endpoint`。2〜4 章の「未決」「推奨」の語は案の時点の物で、決定は 8 章が正。
- 基準: `origin/develop` 70e14b2。行番号はこの commit の物。
- 変えない事（利用者の決定）: worker の状況の書き込みは center の `/ws/worker` へ直接。agent-messenger には流さない。

## 1. 今の形と穴

### 1.1 今の形

| 事 | 中身 | 確かめた場所 |
|---|---|---|
| 宛先の決め方 | host は `publicHost`。無ければ loopback・wildcard 以外の `--bind`。どちらも無ければ宛先無し | `packages/center/src/worker-ws.ts:103-114`、`config.ts:100-105` |
| 宛先の運び方 | launch の `ws`（必須の文字列 1 個。URL に派生 token 入り） | `daemon.ts:235`、`remotes.ts:312-316`、`messenger/protocol.json:9,17` |
| `publicHost` の出どころ | desktop の「接続設定の IP」（`bind`）をそのまま書く。center 自体は `0.0.0.0` で待つ | `packages/desktop/src-tauri/src/center.rs:31,188-190` |
| 書く側 | tracker は **server の process の中**で worker の実行ごとに 1 個。`ws` の 1 個に繋ぎ、切れたら 5 秒ごとに同じ URL へ繋ぎ直す（上限無し） | `packages/server/server/utils/bantou/tracker.ts:12,56-65,71`、`worker.ts:79` |
| 宛先の持ち越し | `ws` を worker の `state.json` と `pending-jobs.json` に生で持つ。answer / approve / reject の起こし直しは launch の時の `ws` を使う | `state.ts:17`、`worker.ts:176`、`pending.ts:24` |
| center の判定 | worker の ws がつながっている間（切れて 15 秒まで）と、最後の書き込みから 60 秒以内 = running。それ以外・1 回も無ければ stopped | `worker-ws.ts:11,57-60` |
| 受け口の認証 | 派生 token（`workerTokenOf`）。旧い形（center の token）も `/ws/worker` だけ受ける | `worker-ws.ts:97,147` |

### 1.2 穴

| # | 穴 | 起きる事 |
|---|---|---|
| H1 | 宛先が 1 個で、選ぶのは「別の PC の desktop 用」の設定 | server ごとに届く network が違うと、届かない server が出る（今回: `publicHost` が Tailscale の IP、proA1706 は Tailscale に居ない。LAN の IP なら届く） |
| H2 | 届かない事が誰にも見えない | tracker は log に書いて繋ぎ直すだけ。center は「1 回も書かれていない」と「止まった」を区別しない。`remote_wait` は 1 回も書かれない間は返らず timeout まで待つ（`remotes.ts:415-416`） |
| H3 | 宛先が launch の時に固まる | center の IP が変わる・後から network が上がる時、動いている worker と、その後の answer の起こし直し（`state.json` の `ws`）は旧い宛先のまま |
| H4 | 設定を変えると center が再起動する | 「接続設定の IP」を変えると `needs_restart` が真（`center.rs:214-221`）。session が全部止まる変更が、worker の宛先を直す唯一の手段 |
| H5 | launch の `schema` の URL も同じ host | `launchSchemaOf` は `workerHostOf` を使う（`schema-server.ts:73-76`）。同じ穴を持つ（8 章 Q7） |

### 1.3 messenger の事実（設計の前提）

| 事実 | 確かめた場所 |
|---|---|
| center は protocol を宣言しない（`setProtocol` は server だけ）。center は自分の版を `meta` に付けて送る | `server-link.ts:229`、`server/.../daemon.ts:289-292` |
| 版の違いの警告行は、**宣言している側（server）が送る返事**の先頭に付く。center は外して読む。server が受ける本文には付かない | `@unagents/messenger-client` 0.10.0 の `planOutgoing`、`server-link.ts:121-129` |
| server は受けた本文をそのまま JSON として読む（警告行を外す処理は無い）。知らない形は無視 | `packages/protocol/src/guards.ts:108-115`、`daemon.ts:97-101` |
| server は center の名前を、受けた message の送り主としてだけ知る（center の一覧を引く手段は無い） | `daemon.ts:103` |
| `server-info` を送る code は center に在るが、呼ぶ所は test だけ | `server-link.ts:311`（呼び出し元無し） |
| broker は peer の IP を持たず、引く入口も無い | 依頼元の確認済みの事実（0.12.x）。repo が使う版は 0.10.0（`packages/*/package.json`） |

## 2. 形の案

共通: 細かい書き込みは今のまま `/ws/worker` へ直接。変えるのは「center の居場所の知らせ方と解き方」だけ。

### 2.1 共通の部品: `center`（居場所の申告）

center が自分の居場所を申告する object。どの案でも同じ形を使う。

| 項目 | 中身 |
|---|---|
| `hosts` | center に届く address の候補の列（IP の文字列）。center が自分の interface から集める。loopback・link-local を除く。待ち受けの family に合わせる（`0.0.0.0` なら IPv4 だけ）。`--bind` が特定の address ならその 1 個 |
| `port` | center の http の port |
| `token` | `/ws/worker` 用の派生 token（今の `ws` の URL に入っている物と同じ値） |

- ws の path（`/ws/worker`）は protocol の仕様に固定で書く（項目にしない）。
- 並び順は center の申告順（LAN の private address を先、その他を後。desktop の既定の IP の選び方 `center_snippet.rs:66-78` と同じ考え）。

### 2.2 届く address の選び方（どの案でも同じ）

| 方式 | 中身 | timeout の値 |
|---|---|---|
| A. 同時に試す（推奨） | 候補の全部へ同時に ws を開き、最初に開いた 1 本を使い、残りを閉じる。全部失敗したら、今の繋ぎ直しの間隔（5 秒。既存の値）で同じ事を繰り返す | 要らない |
| B. 順に試す | 申告順に 1 個ずつ。届かない address は OS の TCP の待ちが長く、60 秒の判定を超えうるので、1 個あたりの待ちの上限が要る | **要る（利用者が決めていない値）** |

- 「開いた」= ws の upgrade が通った（token が合った）事。別の機械が同じ IP で居ても、token が合わなければ開かない。
- 限界: 候補の IP・port で、token を見ずに何でも受ける ws server が居ると、tracker はそこへ繋がり、書き続ける（center には届かない）。敵意の無い機械では起きない。無くすには Q6 の形（center が先に自分を証明する）が要る。

### 2.3 案の比較

| | 案 1: launch に候補を全部入れる | 案 2: server ごとに覚える（推奨） | 案 3: server が center に聞く |
|---|---|---|---|
| message の形 | launch に `center`（任意）を足す | launch に `center`（任意）を足す。新しい 1 種 `center-info`（center → server、`callType: status`、`center` 入り） | 新しい往復 `center-info`（server → center は項目無し、center → server は `center` 入り）。launch は今のまま |
| 誰がいつ解くか | tracker が、繋ぐたびに launch の候補で | server が center の名前（送り主）ごとに最新の `center` を 1 個覚える。tracker は繋ぐたびに、覚えた最新の候補で | server が launch を受けた後に center へ聞き、答えを覚える |
| center の IP が変わった時 | 次の launch から。動いている worker と answer の起こし直しは旧い候補のまま | center が変化を見つけて `center-info` を送り直す。動いている worker は次の繋ぎ直しで新しい候補を使う | server は全部に届かなくなってから聞き直す |
| center の再起動 | 候補が同じなら tracker の繋ぎ直しで戻る | 同左。加えて起動時に `center-info` を 1 回送る（止まっている間に変わった分） | 同左（聞き直しは server の起点） |
| server の再起動 | `state.json` の候補（launch の時の物）で起こし直す | `state.json` に center の名前と候補を持つ。覚えた物は消えるが、次の launch・`center-info` で戻る | 起こし直すたびに聞く |
| 後から network が上がる（server 側） | 繋ぎ直しのたびに全候補を試すので拾う | 同左 | 同左（候補を覚えていれば） |
| 後から network が上がる（center 側。候補が増える） | 動いている worker には効かない | `center-info` で効く | 全部に届かない時だけ聞くので、届いていない worker には効く |
| 動いている worker への効き方 | 無し（launch の時の候補だけ） | 在り | 在り（遅れる） |
| 利点 | 変更が最小。message が増えない | H1・H3 を両方直す。launch 1 通で完結する（順番に頼らない）。居場所の知らせ直しが messenger の message | launch が今のまま |
| 欠点 | H3 が残る | message が 1 種増える。center が自分の address の変化を見る仕組みが要る | launch の後に 1 往復が挟まり、最初の書き込みが遅れる。旧い center は答えないので旧い形の併用が必須。server は送り主としてしか center を知らないので、結局 launch が起点 |

### 2.4 推奨: 案 2（launch にも `center` を載せる）

| 事 | 決め方 |
|---|---|
| 居場所の元 | center が interface から集めた候補。設定画面の IP 1 個には依らない |
| 知らせ方 | launch に `center` を入れる（その launch だけで繋げる）。変化の時と center の起動時に `center-info` を、控え（`remotes.json`）に在る server へ送る |
| server の覚え方 | center の名前（message の送り主）ごとに最新の `center` を 1 個。launch・`center-info` のどちらで来ても置き換える。worker の `state.json` には center の名前と、その時の `center` を持つ |
| tracker | 繋ぐたびに「覚えている最新の候補」を 2.2 の A で試す。覚えが無ければ `state.json` の物、それも無ければ旧い `ws` 1 個 |
| 理由 | 今回の事故（H1）は候補の全部を試せば直る。H3 は「server ごとに覚えて知らせ直す」でしか直らない。tracker が server の process の中に居るので、server ごとに覚える形が実装の形と合う |

案 3 の要素（server からの聞き直し）を足すかは未決（Q3）。

## 3. 互換

### 3.1 版

| 事 | 中身 |
|---|---|
| 新しい版 | `2.1.0`（足すだけ: launch の任意項目 `center`、新しい message `center-info`） |
| 上げる理由 | `protocol.json`・`PROTOCOL.md` を変えると hash が変わり、同じ版のままだと `PROTOCOL_CONFLICT`（`docs/protocol.md:108`）。版を上げ、`MESSENGER_PROTOCOL.version` と `versions.json` に足す |
| `set_protocol` | server だけが宣言する。2.0.0 と 2.1.0 の server は別の版として同じ broker に並べる。center の一覧（`listPeers` の protocol 絞り）は版を見ないので両方出る |
| `meta` の警告 | 版が違う組では、server の返事（今は `server-info` の答えだけ）の先頭に警告行が付く。center は今も外して読む。server が受ける本文には付かないので launch は壊れない（1.3）。**0.10.0 の code で確かめた。messenger を上げる時は、警告が受ける側の本文に付かない事を確かめ直す** |
| launch の `ws` | 2.1.0 でも必須のまま残す（旧い server は `ws` が無い launch を launch と見なさない: `guards.ts:50`）。必須を外すのは次の major |

### 3.2 組み合わせ

| center | server | 動き | 今との比較 |
|---|---|---|---|
| 新（2.1.0） | 旧（2.0.0） | 旧い server は `center` を読まず `ws` 1 個に書く。`center-info` は知らない形として無視（log 1 行） | 同じ。`ws` の host は 4 章の決め方（Q5） |
| 旧（2.0.0） | 新（2.1.0） | launch に `center` が無い。新しい server は `ws` 1 個を唯一の候補として使う | 同じ |
| 新 | 新 | 2.4 の通り | 直る |

- server は npm の package `bantou`（`packages/server`、今 0.7.0）で別に版が進み、自己更新で入れ替わる。center（desktop と一緒に出る）と揃う保証は無いので、上の 3 組は全部当面続く前提にする。
- 旧い形の token（center の token そのまま）を `/ws/worker` が受ける今の扱いは、この設計では変えない。

## 4. `publicHost` と「接続設定の IP」

| 事 | 今 | 後 |
|---|---|---|
| 「接続設定の IP」（desktop の `bind`） | snippet の host と、center の `publicHost` | snippet の host だけ（別の PC の desktop・MCP client に貼る接続設定） |
| desktop が center の設定に書く物 | `publicHost` = 選んだ IP | 書かない |
| 設定を変えた時 | center を再起動する | 再起動しない（`needs_restart` から `bind` を外す）。snippet の表示が変わるだけ |
| center の設定の `publicHost` | worker の宛先の唯一の元 | 任意の「手で足す候補」として残すかは未決（Q4）。残す時は候補の先頭に足すだけで、他の候補は消さない |
| 旧い server 向けの `ws` 1 個の host | `publicHost` | 未決（Q5）。推奨: `publicHost` が在ればそれ、無ければ候補の先頭 |
| 宛先が決まらない時 | `remote_send` が error（`remotes.ts:313`） | 候補が 0 個（loopback で待ち受けていて手で足した物も無い）の時だけ error。文言から「publicHost に書く」を外す |

## 5. 安全

| 点 | 扱い |
|---|---|
| 候補を別 host に渡す事 | 渡すのは center の IP の列と port。今も `ws` の URL で 1 個渡している。増えるのは「center が持つ他の network の IP が server に見える」事。messenger の同じ broker に居る server に限る |
| token | 候補と一緒に渡すのは派生 token だけ（今と同じ値・同じ経路）。通るのは `/ws/worker` だけで、出来る事は「誰が・いつ」の 1 行を書く事だけ |
| 誤った相手へ token を送らないか | 候補は center が自分の interface から申告した IP だけ。DNS 名は自動では入れない（名前の解決を他者に握られない）。ただし private な IP は、server が別の LAN に居ると別の機械を指しうる。その機械へ ws の要求（token 入り）が飛ぶ。今の形でも `publicHost` 1 個で同じ事が起き、候補の数だけ機会が増える。漏れた時に出来る事は上の 1 行の書き込みだけ |
| 上を無くす手段 | token を URL に載せず、繋いだ後に center が先に自分を証明する形にする（ws の受け口の変更。messenger の protocol の外）。入れるかは未決（Q6） |
| `center-info` の送り主 | server は「message の送り主の名前」で center を見分ける。同じ broker に入れる者は今でも launch を送れる（worker を起こせる）ので、信頼の境界は変わらない。broker の token が守る |
| 保存 | `state.json`・`pending-jobs.json` に `center`（token 入り）を持つ。今も `ws`（token 入り）を生で持っている。mode は今と同じ扱い |
| log | 候補の host と port は出す。token は出さない（今の `redactUrl` と同じ扱い） |
| 旧い server の log | 旧い server（2.0.0）は、知らない形の message の本文の先頭 120 文字を「無視」の log に出す。`center-info` は `center` の中身が本文の後ろに在るので、候補が 1 個で短い時、派生 token の先頭の数文字が旧い server の `server.log` に入りうる（全部は入らない。出来る事は 1 行の書き込みだけ） |

## 6. agent-messenger の基盤の生かし方

| 事 | 通る所 |
|---|---|
| 指示と結果（launch・stop・answer / approve / reject・server-info） | messenger（今のまま） |
| center の居場所の申告と知らせ直し（`center`・`center-info`） | messenger の message。protocol `bantou` の仕様として定める |
| 細かい状況の書き込み（5 秒間隔の 1 行） | 直接 `/ws/worker`（今のまま。利用者の決定） |

- 宛先は今と同じ center と server だけ。worker・session は宛先にならない。
- agent-messenger の側の変更: **要らない**。使うのは今ある物だけ（名前宛ての送信、`meta`、`set_protocol`、protocol で絞る `list_peers`）。broker に peer の IP を持たせる必要は無い（center が自分で申告する）。
- 件数: `center-info` は center の address が変わった時と起動時だけ。messenger の想定の頻度に収まる。

## 7. 影響（項目だけ）

| 場所 | 項目 |
|---|---|
| `packages/protocol` | `messenger/PROTOCOL.md`（`center`、`center-info`、`ws` の位置づけ、ws の path、形の数）・`protocol.json`・`versions.json`、`src/envelope.ts`（型）・`guards.ts`・`server.ts`（版）、test |
| `packages/center` | 候補を集める所（新規）、`worker-ws.ts`（`workerWsUrl`・`workerHostOf`）、`daemon.ts`、`remotes.ts`（launch の組み立て・error の文言）、`server-link.ts`（`center-info` の送信）、address の変化の見張り、`schema-server.ts`（Q7 次第）、`config.ts`（`publicHost` の説明）、`tools.ts:381`（道具の説明文）、test |
| `packages/server` | `daemon.ts`（launch の `center`・`center-info` の受け取り、center ごとの覚え）、`tracker.ts`（候補の全部を試す）、`worker.ts`・`state.ts`・`pending.ts`（center の名前と `center` の持ち越し。旧い file の読み込み）、test。npm `bantou` の版 |
| `packages/desktop` | `center.rs`（`build_config` から `publicHost` を外す、`needs_restart` から `bind` を外す）、test |
| `packages/ui` | 画面の部品の追加は要らない。`SettingsDialog.vue` の説明文だけ（「接続設定の IP」は接続設定の host にだけ効く、と書く） |
| docs | `docs/protocol.md`（版・`ws` の段）、`packages/center/README.md`、`packages/protocol/README.md`、`packages/server` の README |

## 8. 決定（2026-12-02）

利用者は「推奨の形で実装に進める」と承諾した。Q1〜Q10 は下の通りに決まった（master-cap が推奨どおりに決定）。

| # | 点 | 決定 | 実装での形 |
|---|---|---|---|
| Q1 | どの案にするか | 案 2。launch にも `center` を載せる | launch の任意項目 `center`（`hosts`・`port`・`token`）と、message `center-info`（center → server）。server は center の名前（送り主）ごとに最新の `center` を 1 個覚える |
| Q2 | 候補の試し方 | A。候補の全部へ同時に繋ぎ、最初に開いた 1 本を使う。1 個あたりの待ちの値は足さない | tracker は開いた 1 本以外を閉じる。開けなかった候補は、既存の繋ぎ直しの間隔（5 秒）で試し直す。OS の待ちで返らない候補は、その試行が終わるまで重ねて開かない |
| Q3 | server からの聞き直し | 足す。頻度を絞る値は足さない。契機は値の要らない 2 つだけ | server が `center-info`（`center` 無し）を center へ送る。契機は (1) server の起動時（覚えている center の全部へ 1 回ずつ）、(2) 覚えている候補の全部に繋げなかった時に 1 回（その center に 1 回繋がるか、覚えている候補が変わるまで、聞き直さない）。center は、控え（`remotes.json`）に在る server にだけ `center` 入りで答える |
| Q4 | center の設定の `publicHost` | 残す（手で足す候補） | 在れば候補の先頭に足す。無くても動く。DNS 名は利用者が自分で書いた時だけ入る。desktop が `publicHost` を書かなくする変更は別のまとまり（desktop / ui） |
| Q5 | 旧い server 向けの `ws` 1 個の host | `publicHost` が在ればそれ、無ければ候補の先頭 | `workerHostOf`（`ws` と launch の `schema` の URL の host） |
| Q6 | token を URL に載せない形 | 今回は入れない | 変更なし。別の件 |
| Q7 | launch の `schema` の URL（H5） | 今回は直さない | host は Q5 と同じ決め方（1 個）。**限界として残る**: `schema` の URL は候補を試さないので、その 1 個に届かない所からは schema server に届かない。`publicHost` を書けば、その host に固定できる |
| Q8 | address の変化の見つけ方 | 既存の 5 秒の見直し（`remotes.ts` の `SUMMARY_CHECK_MS`）に相乗り | 見直しのたびに候補を集め直し、前に知らせた物と違えば `center-info` を送る |
| Q9 | `center-info` を送る相手 | 控え（`remotes.json`）に在る server | center の起動時（控えを読んだ後）と、address の変化の時 |
| Q10 | 届かない事の見せ方（H2） | log だけ | server: 「候補の全部に繋げない」と候補の host・port。center: 繋がれた時に、受けた側の address。画面は別の件 |

### 8.1 実装で決めた細部（設計の範囲の中）

| 事 | 形 |
|---|---|
| 形の数 | 7 → 9（`center-info` の知らせ、`center-info` の聞き直し） |
| `center` の形が崩れた launch | launch は捨てない。server は log を 1 行出し、`center` 無しの launch として扱う（必須の `ws` で動かす。その center の覚えも、`center` の無い launch と同じく消す）。guard（`isLaunchMessage`）は `center` の形を見ず、受ける側が `isCenterEndpoint` で見る。理由: 捨てると center には送れた事だけが返り、worker が起きない理由が見えない。将来 `center` に項目を足した時に 2.1.0 の server が launch を全部捨てる事も避ける（知らない key は通す） |
| 名前が空の送り主 | その `center`・`center-info` は覚えない（peer の id は登録し直しで変わるので、`centers.json` に消えない項目が溜まる）。launch 自体は、その launch の `center`・`ws` で動かす |
| 覚えが置き換わった時の、動いている worker | tracker に知らせる。使っている 1 本の URL が新しい候補に無ければ、その接続を閉じて、間隔を待たずに新しい候補で繋ぎ直す（旧い TCP が黙って死ぬのを待たない）。新しい候補に在れば何もしない |
| 「全部に繋げない」の判定 | 1 巡（1 回の繋ぎ直し）で開いた試行が全部終わった時点。前の巡から返っていない試行（OS の待ち）は待たない。返らない候補しか無い時は、その試行が終わった時点 |
| center が messenger に繋がっていない時の起動時の知らせ | 送らず、知らせた事にもしない。繋がった後の見直し（5 秒）で 1 回送る |
| launch に使った host の log | 候補が 2 個以上の時、`ws`・`schema` が使う host（`publicHost`、無ければ候補の先頭）を center の log に 1 行出す |
| `center` の無い launch を、`center` を覚えている center から受けた時 | その center の覚えを消す（旧い center に戻った。`ws` 1 個で動く） |
| 旧い `state.json`（center の名前が無い）の起こし直し | answer / approve / reject の送り主の名前を center の名前として使う（覚えが在れば新しい候補で繋ぐ。無ければ `ws` 1 個） |
| server の覚えの保存 | `<workspace>/centers.json`（0600。`state.json`・`pending-jobs.json` と同じ流儀で、派生 token が生で入る） |
| `hosts` の IPv6 | `[]` を付けない IP の文字列で運ぶ。URL を組む側（server）が `[]` を付ける |
| 版の違いの警告行 | 版が違う組（2.0.0 と 2.1.0）で、server が受ける本文に警告行が付かない事を、実 broker の test で固定した（`packages/server/test/server/utils/bantou/protocol-compat.test.ts`） |

### 8.2 残した事（今回入れていない）

| 事 | 理由 |
|---|---|
| desktop が `publicHost` を書かなくする・「接続設定の IP」を変えても center を再起動しない・設定画面の説明文 | desktop / ui のまとまり（別の branch）。それまでは、desktop の center は「接続設定の IP」が `publicHost` として候補の先頭に入る（他の候補も一緒に渡るので、H1 は直る） |
| center が知らせ直せなかった `center-info` の送り直し | 間隔・回数の値が要る。launch に `center` が載る事と、server からの聞き直し（Q3）で補う |
| 届かない事の画面への表示（H2） | Q10 |
| token を URL に載せない形 | Q6 |
| `schema` の URL の解き直し | Q7 |
| 旧い server（2.0.0）へ `center-info` を送らない最適化 | 入れていない。旧い server は log 1 行で無視するだけで、宛先の版を見る仕組みを足すほどの害が無い |
| address の揺れ（interface が短い間に出たり消えたりする）を均す仕組み | 入れていない。均すには待ちの値が要る。今は、変わるたびに `center-info` が 1 通ずつ出る事を許容する |

### 8.3 messenger の版を上げる時

- 「版の違う組で、server が受ける本文に警告行が付かない」事は、repo の test（`packages/server/test/server/utils/bantou/protocol-compat.test.ts`）が、repo の依存の版（今は client・broker とも 0.10.0）で確かめる。
- 0.12.3 の client・broker で同じ結果だった事（`docs/protocol.md`）は、2026-12-02 に手で 1 回流した記録で、test としては残っていない。
- center・server が使う library（`@unagents/messenger-client`・`@unagents/messenger-broker`）の版を上げる時は、この test を流し直す。落ちたら、警告行の付き方が変わっている。
