# bantou の JAI agent: 確認中の決定事項

利用者と確認した決定事項の控え。利用者の作業開始の指示（2026-12-19）を受けて、下の修正は実施した。mac200 での確かめ方と cleanup の手順は `docs/ops/jai-agent-cleanup.md`。

最終更新: 2026-12-19。

## 決定事項 1: JAI の agent は固定（ハードコード）

- **決定**: bantou の JAI で会話する相手は、jai-tui が既定で使うエージェントだけに固定する。今はそれ以外を選べなくてよい。
- **決定（追加）**: agent の指定欄と、config 上での指定は外す。値はハードコードの既定値にする。後で拡張する可能性があるので、拡張の余地は残す。
- **対象のエージェント**: jai-tui の README では、既定は JAPAN AI CHAT（`dd9382f2-7e37-44fa-92ad-b73be6fe2e08`）。
- **今の実装との差**: 設定に自由入力の `agent` 欄が在り（`packages/center/src/agents/jai/options.ts`）、未入力だと `start: JAI の agent が未設定` で会話が始まらない（`packages/center/src/agents/jai/supervisor.ts`）。

### 対応する修正（済み。2026-12-19）

- 設定画面から `agent` の欄を外す（`options.ts`）。
- bantou 側に ID を定数 1 か所で書き、`start` の `config.agent` に必ず渡す。`jai-host` に省略して任せる案は採らない。
- 拡張の余地: 橋へ渡す `start` の型（`JaiStartParams`）の `agent` は残し、今は定数だけを入れる。後で選べるようにする時は、欄を戻して定数を既定値に回す。
- 既に設定（agentConfig）に保存されている `agent` の値は無視する。エラーにも移行の対象にもしない。
- 「agent が未設定」で止まる分岐を削る。
- 関係する test と doc を合わせる。

## 決定事項 2: project の欄も外す

- **決定**: JAI の設定の `project`（Studio の project）の欄も外してよい。
- **大きな方針（利用者）**: Studio の project との連携は、機能から除外していく予定。API のキーの関係で残す必要が出る可能性があるので、今は完全には除外しない。ただし、今後の機能は「project の機能はツールから外す」前提で検討する。
- **今の実装との差**: 設定に自由入力の `project` 欄が在り（`options.ts` の `JAI_PROJECT_KEY`）、値が在れば `start` の `config.project` に渡る（`launch.ts`・`supervisor.ts`）。

### 対応する修正（済み。2026-12-19）

- 設定画面から `project` の欄を外す（`options.ts`）。
- bantou は `start` の `config.project` を渡さない（利用者の key で話す）。
- 完全には除外しない分: 橋へ渡す `start` の型（`JaiStartParams`）の `project` は残す。API のキーの都合で要ると分かった時に戻せるようにする（この受け取り方は利用者に確認中）。
- 既に設定（agentConfig）に保存されている `project` の値は無視する。エラーにも移行の対象にもしない。
- 関係する test と doc を合わせる。
- 今後 JAI の機能を足す時は、project に依る作りにしない。

## 解消済み（決定事項 3 で「渡さない」に決定）: project を `jai` で固定するか、渡さないか

- **注記（2026-12-19）**: この節は決定の前に書いた経緯の記録。この節の案の記号は決定事項 3 と逆（この節の「案 A」= `jai` を渡す、「案 B」= 渡さない。決定事項 3 の「A」= 渡さない）。採ったのは「渡さない」。この節の「確かめていない」は、下の「確かめの結果」「確かめの結果 2」で確かめ済み。

- **利用者の認識（2026-12-19）**: project の既定は「jai」で、基本はこれしか使わず、これを常に対象の実行環境とする。
- **確かめた事実**: 「jai」は既定値ではない。bantou の `project` 欄に既定値は無い（空 = project を渡さない）。「jai」はこの Mac の `~/.config/jai-tui/config.json` の `project` の値で、jai-tui が最後に表示した project の呼び名（jai-tui の README: project の名前は API から取れず、`/project add` で付けた呼び名。個人の時は `project` を書かない）。
- **`jai-host` の動き**: project は `start` の `config.project` から受け取る（`host.rs` 249 行）。指定が在ればその呼び名の Project API key を使い、key が無ければ `projectのkeyがない: <名前>` で失敗する（269 行）。指定が無い時の分岐と、`config.json` の `project` を読むかは確かめていない。
- **決定事項 2 との衝突**: 「project を渡さない」と「jai を常に対象にする」は両立しない。
- **案 A（勧める）**: 欄は外し、`agent` と同じく定数で `config.project = "jai"` を必ず渡す。条件は、動かすマシンの `credentials.enc` に `jai` という呼び名の project の key が入っている事。
- **案 B**: 欄は外し、project は渡さない（決定事項 2 のまま）。project `jai` は使わない。
- **A で確かめていない点**: tokenbox で配った `credentials.enc` に project `jai` の key が入っているか（README は同じ file に保存すると書くが、中身は見ていない）。作業開始後に `jai-host` で確かめる。

## 不明のまま残る点（決定は要らない）

- ID の範囲: jai-tui の README は、この既定の ID が他の組織でも同じかは未確認と書いている。今は tokenbox で同じ認証を配るので、同じ組織の中で使う前提。
- 固定の ID で、project を渡さずに、本物の `jai-host` と会話が始まるかは流していない。作業開始後に確かめる。
- API のキーの種類（Personal・Project）と project の指定の関係は確かめていない。project を渡さない時に今の認証（tokenbox で配る 2 件）で話せるかは、上の会話の確かめで分かる。

## 確かめの結果（2026-12-19 19:14。作業した Mac、`jai-host` は jai-tui `v0.1.11` の release build、hostVersion 0.1.0）

- 固定の agent の ID（jai-tui の `DEFAULT_AGENT_ID` = `dd9382f2-7e37-44fa-92ad-b73be6fe2e08`）で、bantou の `driver.ts` から本物の `jai-host` に 1 問を送った。`builtinTools: false`。
- project を渡さない場合（Personal API key）: `start` が通り、`run.completed`（text は「OK」）。
- project = `jai` の場合（Project API key）: `start` が通り、`run.completed`（text は「OK」）。この Mac の `credentials.enc` に project `jai` の key が在る。
- tokenbox に入れた `credentials.enc` は、登録時にこの Mac の file と sha256 が合っていた。
- `jai-host` の `start` の `config.agent` は必須（省略できない）。新しい会話の project は `start` の `config.project` だけで決まり、`config.json` の `project` は使われない。
- 確かめていない: mac200 での会話、bantou の画面からの会話。

## 確かめの結果 2（2026-12-19 19:15。同じ Mac・同じ `jai-host`。supervisor と同じ `builtinTools: true`）

- project を渡さない場合（Personal API key）: `start` が通り、`run.completed`（text は「OK」）。
- project = `jai` の場合（Project API key）: `start` が通り、`run.completed`（text は「OK」）。
- 許可の問い（host からの request）は 4 回の会話のどれでも来なかった。道具を使う会話は流していない。
- 会話の記録: 1 回の会話につき `~/.local/share/jai-tui/sessions/` に `.json` と `.handoff.md` の 2 file が残る（`keepRooms: false` でも残る）。確かめで計 8 file 増えた。
- 実装上は、project を渡さない形（A）も、`jai` を固定で渡す形（B）も動く。どちらにするかは決定事項 3 で A に決まった。

## 決定事項 3（2026-12-19。利用者の決定「Aでok」）: `start` に project を渡さない

- bantou は `jai-host` の `start` の `config.project` を送らない（案 A）。会話は Personal API key と user ID で行う。
- 案 B（`jai` を定数で渡す）は採らない。「jai」は既定値ではなく、作業した Mac の認証 file に登録されている project の呼び名。
- 後で project を定数で足せる余地は実装に残す（API の key の事情で project が要る可能性が残るため。決定事項 2 と同じ扱い）。
- この決定で、この file の上の節にある「project を渡すかどうかは未決」「どちらにするかは未決」は解消した。

## 決定事項 4（2026-12-19。利用者の決定）: 画面と center の設定から agent・project の指定欄を外す

- bantou の画面側の設定と、center が受け付ける設定の両方から、JAI の `agent` と `project` の指定欄を外す。
- JAI は他の agent と同じく、model の指定欄だけを持つ。
- agent は決定事項 1 の定数、project は決定事項 3 のとおり渡さない。

### 確かめた事実（2026-12-19。code の読み取りだけ。動かしてはいない）

- 画面の欄を描くのは `packages/ui/components/SessionAgentOptionsField.vue` だけで、使う所は `ProjectSettingsDialog.vue` の 1 か所。center の `agents { options }` を取り、model 以外を描く（`extraOptionsOf`）。画面側の src に `agent`・`project` の直書きは無い。
- center の一覧に出す値（`sessions.ts` の `optionValuesOf`）は、記述表の `options` に在る鍵だけを拾う。`setAgentOption` は `options` に無い鍵を「このエージェントに無い設定」で弾く。
- `agentConfig` は丸ごと起動へ渡る（`remote-control.ts` の 768 行目付近）。
- 作業した Mac の保存済みの設定に、`agent`・`project` の鍵は見つからなかった。mac200 の設定は確かめていない。

### 対応する修正（済み。2026-12-19）

- center の JAI の `options`（`packages/center/src/agents/jai/options.ts`）から `agent`・`project` を外す。画面側の部品は変えない。
- `packages/center/src/agents/jai/launch.ts`・`supervisor.ts` は、`agentConfig` の `agent`・`project` を読まない。agent は定数、project は送らない。
- 保存 file の `agentConfig` に残る古い `agent`・`project` は消さず、無視する（決定事項 1・2 と同じ）。
- `SessionAgentOptionsField.vue` の先頭の comment の例（JAI の `project`）を直す。
- 関係する test（center の jai の test、ui の `agent-options.test.ts`）と doc（`docs/ops/jai-setup.md` など）を合わせる。

## 決定事項 5（2026-12-19。利用者の決定）: mac200 に古い設定が残っている場合の引き継ぎと cleanup

- mac200（稼働環境）に、外す項目（`agent`・`project`）などの保存済みの設定が残っている状態だった場合は、本作業の完了後に push する中身へ次の 2 つを含める。
  - release 作業の引き継ぎ文。
  - 不要になった保存済みの項目を、混乱が出ないように cleanup する手順の案内。
- 利用者への作業依頼はしない。cleanup は release をする session が手順どおりに行える形で書く。

### 確かめの結果（2026-12-19。mac200 を読み取りだけで見た。値は出していない）

- mac200 の center は利用者 `koube` で動き、引数は `--config /Users/koube/.local/share/bantou/center-server.json`。保存先（`stateDir`）は `/Users/koube/.local/share/bantou`（`daemon.ts` の `stateDir = dirname(resolve(configPath))`）。
- この dir は ssh の利用者 `claude-cli` では読めない。`sudo -n -u koube` で読んだ（書き込みと center の停止はしていない）。
- `sessions.json`: 記録 12 件、全部 claude。JAI の記録は 0 件。
- `agent-sessions.json`: 記録 1 件（JAI）。`agentConfig` 自体が無い。
- `agents.json`: 記録 4 件（claude 2・codex 1・jai 1）。JAI の記録の鍵は `color`・`createdAt`・`home`・`id`・`kind`・`method`・`name`。
- この 3 file に、JAI の `agent`・`project` の指定は 0 件。この 3 file については、今の時点で消す項目は無い。
- 見ていない物: 同じ dir のほかの json（`center-settings.json`・`center.json`・`center-server.json` など）、desktop 側（画面）の保存。
- 作業した Mac の `~/.local/share/bantou` に sessions の file は見当たらなかった。
- 確かめた時点より後に画面から `agent`・`project` を保存すると残り得る。release をする session が release の前に見直せるよう、確かめ方と cleanup の手順は書く。

### 対応する作業（済み。2026-12-19）

- mac200 の保存済みの設定に `agent`・`project` が在るかを確かめる（済み。上の「確かめの結果」）。
- この Mac から確かめられない時は、「残っているかの確かめ方」と「残っていた時の cleanup」の両方を手順に書き、release をする session が mac200 で行う形にする。
- cleanup の手順には、対象の file の場所、消す鍵、消す前の控えの取り方、center を止めてから行うかどうか、消した後の確かめ方を書く。
- 引き継ぎ文は `docs/jai-integration-handoff.md` の先頭の節と `docs/ops/release.md` から辿れるようにする。

## 実施の結果（2026-12-19）

- `packages/center/src/agents/jai/options.ts`: `options` は model だけ。`JAI_DEFAULT_AGENT_ID`（jai-tui の既定の agent の id）を定数で持つ。
- `packages/center/src/agents/jai/launch.ts`: 起動の組み立て（`jaiStartOf`）は `agentConfig` の `agent`・`project` を読まない。
- `packages/center/src/agents/jai/supervisor.ts`: `start` に agent が無ければ定数を使う。「agent が未設定」で止まる分岐は削った。型（`JaiStartParams`）の `agent`・`project` は残した。
- 画面側の部品（`SessionAgentOptionsField.vue`）は comment だけ直した。center の `options` に model しか無いので、JAI の欄は model だけになる。
- test: center の JAI まわり 68 件、ui 551 件、center・web・desktop の typecheck、e2e の `named-agents.spec.ts`・`session-agent.spec.ts` 16 件が通った（develop `5e3a9180` に修正を載せた tree）。
- mac200 での見直しと cleanup の手順: `docs/ops/jai-agent-cleanup.md`。release をする session への引継ぎ: `docs/jai-integration-handoff.md` の冒頭、`docs/ops/release.md` の 0 節。
- していない事: 本物の `jai-host` で bantou の画面から話す確かめ、e2e の全件、mac200 での cleanup（0 件だったので流していない）。
