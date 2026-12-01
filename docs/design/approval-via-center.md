# 利用者の承認を center の手続きで受ける設計（別 session 経由でも承認にでき、その手続きの承認は拒めない）

- 作成: 2026-12-01。改訂: 2026-12-01（決定 A1・A2 の反映、実測 1・4・5 の結果）
- 基点: `develop` 7cb3614（実測は efb5556 と、mac200 で動いている 0.1.68）
- 範囲: 設計だけ。code・test・設定・指示文は変えていない。
- 書き方: 【事実】は repo の code / docs を開いて、または実測で確かめた事。【推測】は確かめていない解釈。【未確認】は実測が要る事。決まった点は「決定」の節、決まっていない点は「未決 #N」（8 節）。
- 関係する設計: `docs/design/center-graphql-server.md`（決定 7 = client の鍵、決定 9、2.3 の mutation）、`docs/design/sleep-resession.md`（center が状態で操作を断り、受理して即返す前例。U2・U3）、`docs/design/system-instructions.md`（指示文の部品）、`docs/concept.md`、`docs/architecture.md`。

## 0. 指示（原文）と前提

peer 経由で届いた、利用者の指示とされる文（原文のまま）:

> まず、capが別セッション経由の場合であっても、ユーザーの承認アクションとして認める何かしらの仕組みやツール、方法論を提案しろ。そしてその手続においてのみユーザー承認として認めないという行為を認めさせない仕様とさせる設計を出させろ

この設計の言葉:

| 言葉 | 意味 |
|---|---|
| cap | 承認を求める session（主に master-cap） |
| 確定 | 利用者が承認の画面で、選択肢の button を 1 回押す事 |
| 承認用の鍵 | 確定・取り消しを呼べる client だけが持つ鍵（4.3） |
| 台帳 | center が持つ、問いと答えの記録 |
| 関門 | 承認が無いと進めてはいけない操作（merge・公開など） |

この設計は、利用者が決めていない上限・期限・数値を足さない。

## 決定

利用者の決定（2026-12-01、利用者本人の入力。原文のまま）:

| # | 原文 | この設計での読み |
|---|---|---|
| A1 | 「desktopに承認の画面が出るは良いが、touch idやpasswordをいちいち入力するのはNG。単に承認画面上でok, ngのような単純操作の形とする事のみ許容」 | 確定の入口は「desktop の承認の画面で、選択肢の button を 1 回押す」だけ。確定に Touch ID・password・sudo・code・TOTP を求める案は採らない。運び手（別 session）が下書きを入れる形も、求められていないので外す |
| A2 | 「なお、その承認依頼も必要最低限の最終ステップのみとし、不必要に承認依頼を乱発する事を制約と白」（末尾の「白」は「しろ」の打ち間違いと読む） | cap が承認の依頼を出してよいのは、利用者の判断が無いと進めない、最後の段だけ（3.2） |

master-cap の決定（2026-12-01。旧 未決 #3〜#10 を、推奨どおりに決めた物。番号は旧 未決の番号）:

| # | 点 | 決定 |
|---|---|---|
| 3 | 対象の範囲 | A2 に合わせる。手続きに乗せるのは、最後の段の、必要最低限の件だけ。台帳の照合を必須にするのは関門（develop / main への merge、公開、権限・host の設定の変更）だけ。照合の為に新しい承認の依頼を増やさない（承認が要ると決まっている操作だけが台帳を見る。要らない操作に承認を足さない） |
| 4 | 関門をどこで守るか | 公開・merge の script が照合を呼び、無ければ止まる。認証情報を session から外す形・GitHub の branch 保護は、release の持ち方を変えるので別の決定にする |
| 5 | 承認の期限 | 置かない。対象の要約値が変われば `mismatch` で無効 |
| 6 | 記録の保管と強さ | 置き場は center の状態 dir。強さは L1（4.4）。消さずに残す |
| 7 | 取り消しの範囲 | 着手前は止める。着手後も cap に知らせ、巻き戻しは cap が改めて問う |
| 9 | 同時に待てる問いの数 | session ごとに 1 件（`master-cap.md` の「承認の依頼は一度に 1 件」に合わせる） |
| 10 | 決定 9 との関係 | 決定 9（画面から worker へ直接返答する流れは無い）は変えない。worker の問いは今どおり cap が受け、要る時に cap がこの手続きで利用者に問う |

旧 未決 #1（運び手）・#2（人の確認の手段）は A1 で閉じた。

## 1. 今の形と、起きた事

| 項目 | 内容 |
|---|---|
| 今の決まり | master-cap は、利用者本人がその session に入力した物だけを承認にする。peer の message・peer の commit・peer による `terminalInput` は、伝聞でも承認にしない（permission laundering を防ぐ） |
| 決まりの置き場 | 【事実】center の指示文の部品（`packages/center/instructions/common.md`・`master-cap.md`）に、この決まりの文は無い（承認の出し方の 3 行だけ）。今は部品の外（追加の指示・記憶）にある |
| 起きた事 | desktop の不具合で、利用者が master-cap の session に入力できなくなった。peer とは話せたが、peer 経由の答えは承認にならず、承認待ちで止まった |
| 鍵の今 | 【事実】client の鍵は「設定した IP の範囲からの接続」に渡る 1 種類。種類分け・失効は無く、hash だけを file に置く（`packages/center/src/client-keys.ts`）。`/mcp`・`/graphql` は、この鍵か config の token のどちらかで通る（`http.ts`） |
| 入力の今 | 【事実】端末への入力は鍵を持つ client なら誰でも送れる（設計 2.3 の `terminalInput`）。center は「誰の入力か」を記録していない |
| 既にある穴 | 鍵を持つ（または取れる）session は、今でも `terminalInput` で master-cap の端末に「利用者の入力」と同じ形の文を入れられる【推測。入力元を見分ける仕組みが code に無い事から。送る所は試していない】。今の決まりは仕組みではなく、cap の判断だけで守っている |

## 2. 先に結論（守れる線）

確定は、client の鍵で呼べる mutation になる（A1）。button を 1 回押す事は、人である事の証明にはならない。

| 線 | 内容 |
|---|---|
| 仕組みで守れる（L1 まで） | session 向けの token と、session が取れる鍵（IP の範囲で渡る client の鍵）では、確定の mutation を呼べない事。答えが問い・対象と結び付いている事。どの client が・いつ確定したかの記録と、画面の履歴。cap が拒んだ事が利用者に見える事 |
| 仕組みで守れない（A1 で受け入れた限界） | center と同じ host・同じ OS user の AI が、鍵の file を読んで確定を呼ぶ事。【事実】mac200 の session は center と同じ OS user で動き、今 `/graphql` を通る token の file を読み書きできる（10 節の実測 1）。【推測】承認用の鍵を分けても、同じ user が届く所（file・process の env）に在る限り同じ。ほかに、関門の操作を AI が center を通さず直接行う事（自分の認証情報で `git push`・publish する事） |
| 信用に頼る | 同じ host の session が、確定の入口を自分で呼ばない事（指示文に書く）。cap が関門の前に台帳を照合する事。cap が A2 を守る事 |
| 気付く為の物 | 確定の記録と画面の履歴・知らせ（4.3）。止める物ではなく、利用者が「自分が押していない確定」に気付いて取り消せる為の物 |

## 3. 形

共通の流れ: cap が center に問いを登録 → 答えが center に入る → cap が center の道具の戻り値で受け取る。違いは「答えを誰が、何で入れられるか」。

| 案 | 形 | 採否 |
|---|---|---|
| A | 答えは client の鍵で入る。別 session（AI）も入れられる | 採らない。別 session が発言を作っても center は区別できない |
| B | 確定に「人の確認」（OS の認証・別の端末・code）を求める。別 session は下書きまで | 採らない（決定 A1）。確定のたびの入力が要る |
| C | 利用者が自分の鍵で答えの文に署名し、cap が確かめる | 採らない（決定 A1）。毎回、署名の操作が要る |
| D | 利用者が desktop の承認の画面で button を 1 回押す。確定を呼べる鍵の種類を分ける（L1） | **採る**（決定 A1） |

### 3.1 流れ（D）

| # | 誰が | 何を | 入口 |
|---|---|---|---|
| 1 | cap | 問い・選択肢・対象（操作の種類、repo、branch、commit など）を登録し、request id を得る。受理して即返す | session 向けの MCP（仮 `approval_request`）。【事実】session 向けの窓口は session 名に束縛した token で守られている（`session-auth.ts`）ので、center は「どの session の問いか」を知る |
| 2 | center | 問いを台帳に書き、承認の画面に出す。問い・選択肢・対象から要約値（hash）を作り、答えをこれに結び付ける | 台帳、subscription |
| 3 | 利用者 | 承認の画面で問いを読み、選択肢の button を 1 回押す（確定）。画面の問いは center の台帳の原文から出す | 承認用の鍵を持つ client の mutation（仮 `resolveApproval`） |
| 4 | center | 承認済み（または却下）と、確定した client・時刻を台帳に書き、cap に知らせる | 既存の知らせの流儀（完了の通知と同じ） |
| 5 | cap | center の道具で、記録を受け取る。**承認として扱うのは、この戻り値だけ**（知らせの文面は承認ではない） | 仮 `approval_get`。待ち続ける道具にはしない（`master-cap-availability`: turn を塞がない） |
| 6 | cap | 着手した・拒んだ（理由の種類つき）を center に返す（5 節） | 仮 `approval_ack` |

- 台帳の状態: `asked` → `approved` / `rejected` → `acted` / `declined`。ほかに `withdrawn`（cap が取り下げ）、`revoked`（利用者が取り消し）。
- 別 session 経由の件（指示の前半）: 利用者は cap の session に入力しなくてよい。「cap が問いを center に登録 → 利用者が desktop の承認の画面で押す」で、cap の端末に入力できない時も承認が成り立つ。peer が答えを運ぶ形は無い。

### 3.2 依頼を出してよい場合（決定 A2）

| 項目 | 内容 |
|---|---|
| 出してよい | 利用者の判断が無いと進めない、最後の段だけ |
| 出さない | 仕様や決まりから導ける事。途中の段の確認。念の為の確認 |
| まとめる | 途中で要りそうな判断は、最後の段の 1 件にまとめる |
| 守り方 | 指示文の部品に、この制約を書く。仕組みは「session ごとに同時 1 件」（決定 9）と、台帳に依頼の履歴が残り画面で見える事まで。回数の上限などの数値は、利用者が決めていないので足さない |

## 4. 偽の承認の扱い

### 4.1 弱点

確定は鍵で呼べる mutation なので、その鍵を持てる物は確定を呼べる。center が記録できるのは「どの鍵（どの client）が」までで、「人が」ではない。

### 4.2 確定の手段の比較

| 手段 | AI の session に出せるか | 採否 |
|---|---|---|
| desktop の承認の画面の button（鍵の種類分けなし） | 出せる（同じ鍵で同じ mutation を呼べる） | button は採る（決定 A1）。鍵は下の種類分けと合わせる |
| 鍵の種類を分ける（承認用の鍵は、session が取れる鍵と別） | 別 host の session・worker には出せない。center と同じ host・同じ OS user の session には、鍵に届けば出せる | 採る（L1） |
| 利用者が自分で打つ CLI（認証なし） | 出せる（session の Bash が同じ command を打てる。端末かどうかの検査も、session は pty の中なので通る） | 未決 #12 |
| OS の認証（Touch ID / login の password。確定のたびに求める） | 出せない | 採らない（決定 A1） |
| 管理者の認証を要る CLI（`sudo`） | 出せない（【事実】この環境の AI は sudo・管理者ダイアログを通せない。運用の記録） | 採らない（決定 A1） |
| 一回限りの code | code を見られなければ出せない | 採らない（決定 A1） |
| TOTP（認証 app） | 秘密が center の host の file に在れば出せる | 採らない（決定 A1） |
| 別の端末（スマホの web 版）の承認の画面 | その端末の login を持たなければ出せない | 入口としては採る（6 節。確定は button 1 回）。web の backend から「本人が確かめられた」印を center に渡す形は作らない |

### 4.3 L1 の中の守り（利用者の操作を増やさない物だけ）

| 守り | 内容 | 限界 |
|---|---|---|
| 鍵の種類分け | 確定・取り消しの mutation は、承認用の鍵だけが呼べる。session 向けの token、IP の範囲で渡る client の鍵、config の token では呼べない | 同じ host・同じ OS user の AI が承認用の鍵に届けば呼べる |
| 確定できる client を desktop の app に限る | 自分の sidecar につなぐ desktop は、起動ごとの乱数の鍵で見分ける。【事実】この流儀は既に在る（`launcher.ts`。file に置かず、session の子 process には渡さない）。別の client への渡し方は未決 #11 | 【事実】この鍵の名前は、center の process の初期 env に、同じ user の `ps` で見える（10 節の実測 1。値は見ていない）。【推測】env でなく pipe で渡せば狭まるが、同じ user の AI を止め切る物ではない |
| 問いの原文は center から | 承認の画面は、問い・選択肢・対象を center の台帳から出す。session の文から出さない | — |
| 消せない記録 | 台帳は追記だけ。確定ごとに request id・要約値・選択・確定した client・時刻を残す。center に、消す・書き換える入口を作らない | 【事実】状態 dir の file は同じ OS user が書き換えられる（10 節の実測 1）。file を直接書き換える AI は止まらない |
| 画面の履歴と知らせ | 承認の画面に、確定・取り消し・依頼の履歴を出す。確定が入った時、desktop に知らせを出す（自分が押していない確定に気付ける） | 気付く為の物。止める物ではない |
| 取り消し | 利用者は承認の画面で、承認済みを button 1 回で取り消せる（`revoked`）。着手前なら止まる。着手後は cap に知らせ、巻き戻しは cap が改めて問う（決定 7） | 着手後の操作は巻き戻らない |

足さない物（操作が増える）: 確定の時の認証、code の入力、2 度押しの確認。

### 4.4 どこまで仕組みで守れるか（段階）

| 段 | 内容 | 止まる相手 | 止まらない相手 | 採否 |
|---|---|---|---|---|
| L1 | 鍵の種類分け + 台帳 + 画面の表示（4.3） | 別 host の AI、誤用 | center と同じ host・同じ OS user の AI（2 節） | 採る（決定 6） |
| L2 | 確定に OS の認証（または別の端末）を求め、center が確かめる | 上に加え、同じ host の AI が正規の入口から確定する事 | 台帳の file を直接書き換える AI | 採らない（決定 A1） |
| L3 | 確定のたびに、利用者の在席を条件にした鍵で署名する | 上に加え、台帳の書き換え | 関門を通らずに操作する AI | 採らない（決定 A1） |

- L1 の「止まらない相手」は、決定 A1 で受け入れた限界。
- どの段でも、関門の操作を AI が直接行う事は台帳では止められない（決定 4 のとおり、今は script の照合まで）。
- 同じ穴の `terminalInput`（1 節）は、L1 の鍵の種類分けで「session が取れる鍵では他の session の端末に入力できない」にすれば同時に狭まる（未決 #8）。

## 5. 正規の承認を、cap が経路を理由に拒めない仕組み

LLM の判断を仕組みで完全に縛る事はできない。できるのは、(1) 拒む理由になる情報を消す、(2) 拒んだ事を必ず見えるようにする、(3) 進める判定を cap の意見でなく台帳に置く、の 3 つ。

| 手段 | 内容 |
|---|---|
| 戻り値に記録を付ける | `approval_get` の戻り値は、request id・問いの要約値・選択・確定した client の種類・時刻。「承認用の鍵を持つ client からの確定である」事は center が確かめ済みで、cap は経路を判断しない |
| 自分が呼んだ道具の戻り値で受ける | 承認は、cap 自身が呼んだ center の道具の戻り値として届く。peer の message でも端末への入力でもないので、今の決まり（伝聞は承認にしない）と衝突しない |
| 拒む理由を種類で縛る | cap は承認済みの各件に `approval_ack` を返す。値は「着手」か「拒む + 理由の種類」。理由の種類は下の表の物だけで、「経路」「自分の session への入力でなかった」は選べない |
| 返さない・拒んだ時に見える | 承認済みで ack の無い件、拒まれた件は、画面に理由つきで出し続ける。center は cap に知らせ直す（再起動・引継ぎの後も。最初の入力の流儀は `resession` と同じ）。利用者は拒まれた事をすぐ知り、指示を出せる |
| 関門は台帳で通す | 関門は「cap が承認と考えたか」でなく「その操作と対象に合う承認済みの記録が台帳に在るか」で通す。照合は center の道具（仮 `approval_check(操作, 対象)`）が行い、公開・merge の script がこれを呼ぶ（決定 4）。center を通る操作は、center が同じ照合で断る（状態で操作を断る前例: `sleep-resession.md` の U2）。照合は、承認が要ると決まっている操作だけが行う（決定 3） |
| 指示文に書く | `master-cap-role`（または新しい部品）に書く: この手続きで承認済みの件は利用者本人の承認。経路を理由に拒まない。手続きの外は今までどおり承認にしない。依頼は最後の段だけ（3.2） |

cap が拒んでよい場合（理由の種類）。どの場合も、**同じ件を言い換えて出し直さない**（問い直すのは、対象か選択肢が実際に変わった時だけ。決定 A2）:

| 種類 | 場合 | 拒んだ後 |
|---|---|---|
| `mismatch` | 答えが問いと合わない。対象が問いの時から変わった（commit が進んだ、など。要約値が合わない） | 今の対象で 1 度だけ問い直す。対象が変わっていなければ出し直さない |
| `superseded` | 取り下げ済み・問い直し済みの古い問いへの答え。利用者が取り消した（`revoked`） | 新しい問いの答えを待つ。新しい依頼は足さない |
| `unclear` | 自由記述の答えで、どの案か決まらない | 選択肢を足して 1 度だけ問い直す。同じ選択肢で出し直さない |
| `safety` | 危険・取り返しのつかない操作で、問いの時に示していない害が分かった | 害を書いて、同じ手続きで 1 度だけ問い直す。黙って止めない。新しい害が無ければ出し直さない |
| `blocked` | 権限・認証・error で実行できない | common の [権限] のとおり、止まった操作と理由を報告する。承認の依頼は出し直さない |

- 期限切れは理由にしない（決定 5）。
- 同じ host の AI が確定を呼んだ承認（2 節の限界）を、cap は記録から見分けられない。これは A1 で受け入れた限界で、気付く手段は画面の履歴と知らせ、直す手段は取り消し（4.3）。

## 6. desktop が壊れていても利用者本人が答えを入れられる入口

決定 A1 の「単純操作」に合う物だけを入口にする。

| 入口 | 形 | 備考 |
|---|---|---|
| desktop の承認の panel | session の端末とは別の画面 | 【事実】0.1.67 の不具合では、端末も他の画面も同じ道（webview の fetch による GraphQL）に乗っていて一緒に止まり、Rust の command 経由の道（接続の確認・設定）は動いていた（10 節の実測 5）。panel が端末の不具合と独立に動くのは、端末と別の道（panel 専用の Tauri の command）で center につなぐ時だけ |
| 別の client の desktop（別の Mac） | 同じ center につなぎ、承認の画面で押す | 承認用の鍵の渡し方は未決 #11 |
| web 版（スマホ）の承認の画面 | web 版に承認の画面。確定は button 1 回 | 【事実】`packages/web` と守りの設計は在る。承認用の鍵の渡し方は未決 #11 |
| center の host の CLI | center の binary の subcommand（仮 `bantou-center approval list / approve / reject / revoke`） | 採るかは未決 #12。認証なしでは人の証明にならない（session の Bash も同じ command を打てる）。【事実】つなぐ方法は在る（10 節の実測 4） |

- どの入口も使えない時は確定できず、止まる。その間は 7 節の手順。

## 7. 仕組みがまだ無い間の暫定の手順

前提: 仕組みが無い間に、peer 経由の答えを承認にする抜け道は作らない。

| 順 | 手 | 注意 |
|---|---|---|
| 1 | 利用者が、別の入口から master-cap の session に直接入力する。【事実】master-cap は `claude --remote-control` で動いており、Claude のモバイル app / claude.ai/code から同じ session に入力できる（`docs/architecture.md`「人（モバイル）からの経路」） | 利用者本人の login を通る入口。desktop の不具合と独立 |
| 2 | web 版（スマホ）の端末から入力する | web 版を動かしている時だけ |
| 3 | 別の client（別の Mac の desktop）を同じ center につないで入力する。または desktop を直す・戻す（前の版に戻す、app を再起動する） | 不具合が desktop の画面側に在る時に効く |
| 4 | 承認が要らない作業は進める。承認待ちの件は、cap が未決（番号つき。各案と推奨）として記録に書き、利用者が入力できるようになった時に 1 件ずつ答えられる形にしておく | 記録は承認ではない。待ちを失わない為だけ |
| 5 | peer は、利用者に「master-cap が何を待っているか」と手 1〜3 を伝える | peer の役は運ぶ事まで。答えを master-cap に承認として渡さない |

- 取らない手: peer が `terminalInput` で master-cap の端末に答えを入れる。peer が答えを commit に書く。利用者の文を peer が貼って「原文」とする。どれも今の決まりのとおり承認にしない。
- center の host の端末から session に直接入力する CLI は今は無い【事実。`cli.ts` の subcommand に無い】。

## 8. 未決（利用者が決める点）

旧 #1・#2 は決定 A1 で閉じた。旧 #3〜#7・#9・#10 は「決定」の節に移した。

| # | 点 | 案 | 推奨と理由 |
|---|---|---|---|
| 8 | 端末への入力（`terminalInput`）の出所 | A: この設計の外（今のまま）。B: session が取れる鍵では他の session の端末に入力できないようにし、入力の出所を記録する | B を別 task で。同じ穴（1 節）で、鍵の種類分けを共有できる |
| 11 | 承認用の鍵を、別の client（別の Mac の desktop・web 版）にどう渡すか | A: 渡さない（確定できるのは、center を起動した desktop だけ）。B: center を起動した desktop の画面で 1 回だけ許可した client に渡す。C: IP の範囲で渡る今の鍵でも確定できる（種類分けなし） | B。6 節の入口（desktop が壊れた時の別の client）は、先に許可してあって初めて成り立つ。許可は client ごとに 1 回で、確定ごとの操作は増えない。C は別 host の AI も止まらない |
| 12 | center の host の CLI を確定の入口に採るか | A: 採らない。B: 採る（認証なし） | A。同じ host の session が同じ command を打てるので、鍵の種類分けを崩す入口になる。desktop が壊れた時は、別の client・web 版・7 節の手 1 で足りる |

## 9. 影響（項目だけ）

| 所 | 要る変更 |
|---|---|
| center: session 向けの MCP | `approval_request`・`approval_get`・`approval_ack`・`approval_check`（名前は仮）。取り下げ。同時 1 件の制限（決定 9） |
| center: GraphQL | query（待ちの問い・台帳の履歴）、mutation（確定・却下・取り消し）、subscription（問いの増減・確定の知らせ）。mutation の許可: 承認用の鍵だけ |
| center: 認証 | 鍵の種類分け（承認用）。起動元の desktop の見分け（`launcher.ts` の流儀）。別の client への渡し方は未決 #11 |
| center: 記録 | 台帳（問い・対象・要約値・確定した client・ack・取り消し）。追記だけ。状態 dir に置き、center の再起動をまたいで残す |
| center: 知らせ | 承認済み・却下・取り消しを cap に知らせる。ack の無い件の知らせ直し |
| desktop / ui | 承認の panel（端末と別。center へは panel 専用の Tauri の command でつなぐ。6 節）。問いの原文・選択肢の button・履歴・拒まれた件・ack の無い件の表示。確定が入った時の知らせ |
| web | 承認の画面（未決 #11 で渡すと決めた時） |
| 指示文の部品 | `master-cap-role` か新しい部品: 手続きの使い方、承認として扱うのは `approval_get` の戻り値だけ、経路を理由に拒まない、拒んでよい理由の種類と「同じ件を出し直さない」、依頼は最後の段だけ（決定 A2）、確定の入口を自分で呼ばない、手続きの外は承認にしない（今の決まりを部品に入れる）。版を上げる |
| protocol（`docs/protocol.md`・`packages/protocol`） | center tools の表に道具を足す。台帳の記録の型。messenger の protocol `bantou`（center ↔ server）は変えない |
| docs | `center-graphql-server.md` の 2.3・2.4 に追記。`architecture.md` の desktop の役割（承認依頼の一括管理）との対応 |
| 関門の手順 | merge・公開の script に台帳の照合を足す（決定 4） |

## 10. 実測と確認（2026-12-01、mac200 = center が動いている host）

鍵・token の中身は表示・記録していない（在る事・権限・項目名だけ）。

1. center の host で動く session が、center と同じ OS user で動き、鍵・台帳の file を読めるか。
   - 【事実】同じ OS user。`ps` で、desktop（`bantou`）→ `bantou-center` → `bantou-pty-wrapper` → `claude` → session の shell が、全部同じ user。
   - 【事実】状態 dir（`~/.local/share/bantou/`、0755）の `center.json`（0644。`token` の項目が在る）と、`sessions.json`・`center-settings.json`・`coordinator-mcp.json`（各 0600）を、session の shell から読み書きできる（`test -r` / `-w` と項目名で確かめた）。この token は `/mcp` と `/graphql` を通る（`http.ts` の判定は「token か client の鍵」）。`client-keys.json`・`internal-token` は mac200 には無い（`keyRanges` が未設定で、config に token が在る為）。
   - 【事実】center の process の初期 env に `BANTOU_CENTER_LAUNCHER_KEY` の名前が、同じ user の `ps eww` で見える（件数だけ確かめた）。session の `claude` の env には無い。
   - 残る未確認: 無し。台帳は未実装だが、同じ dir に置けば同じ権限になる。
2. OS の認証（LocalAuthentication）の動き: 決定 A1 で不要（確かめない）。
3. 利用者の在席を条件にした鍵（Secure Enclave / keychain）: 決定 A1 で不要（確かめない）。
4. desktop が起動した center に、host の CLI がつなぐ方法（port と鍵の知り方）。
   - 【事実】desktop は sidecar を `--transport http --port <設定の port> --bind 0.0.0.0 --config ~/.local/share/bantou/center.json` で起動する（`center.rs` の `sidecar_args`・`config_path`。動いている process の引数も同じ）。port は `center.json` には書かれず、desktop の設定の file（`~/Library/Application Support/jp.grrow.bantou/settings.json` の `center.port`）と center の起動引数に在る。token は `center.json` の `token`。lock file・pid file は無い。
   - 【事実】loopback でつながる（`127.0.0.1:7910/graphql` は鍵なしで 401 = 待ち受けている）。CLI の前例は 2 種類: 状態 dir の file を直接読み書きする物（`memory`・`mcp`。center の process につながない。`--config` の既定は `~/.config/bantou/center.json` で、desktop の置き場と違う）と、`--url` と env の session token でつなぐ物（`status-line`・`hook`。session の中だけ）。port と鍵を状態 dir の file に置く前例は `coordinator-mcp.json`（`port`・`key`）。
   - 残る未確認: 無し（方法は在る）。CLI が読める物は同じ user の session も読める（実測 1）ので、つなげる事は人の証明にならない（未決 #12）。
5. desktop の不具合の時に、端末と別の画面が動いたか（`git log` と code から判断。画面は動かしていない）。
   - 【事実】0.1.67（1526134）の ui は、端末の入出力（`terminalInput`・`terminalOutput`）も session の一覧も、webview の fetch による GraphQL に乗っていた（`packages/ui/api/graphql-docs.ts`・`terminal.ts`）。直した commit 20742e0 の説明: WKWebView が `tauri://localhost` から loopback でない http への fetch を止め（mixed content）、Rust の MCP の ping は通るので「接続済み」と出るが data が来なかった。つまり Rust の command 経由の画面（接続の状態・center の設定）は動き、GraphQL に乗る画面は端末も含めて全部止まった。
   - 【事実】develop は GraphQL を全部 Rust 経由（`center_graphql_fetch`）で送る。端末も他の画面も同じ 1 本の道に乗る。
   - 判断: 承認の panel を共有の GraphQL の client に乗せると、端末と同じ原因で一緒に止まる。独立にするには、panel 専用の Tauri の command で center につなぐ（6 節・9 節）。
   - 残る未確認: 利用者が入力できなくなった時の実際の画面の様子（記録が repo に無い）。当時 承認の panel は無いので、動いたかどうかの実測は無い。
