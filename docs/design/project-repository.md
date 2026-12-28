# プロジェクトとリポジトリ（project-repository）

- 作成: 2026-12-28
- 範囲: 利用者への聞き取りで決まった事の記録。code・設定は変えていない。既存の文書は `docs/concept.md` に「プロジェクト」節を足しただけ。
- 書き方: 【確定】は利用者が答えた事（原文つき）。【仮置き】は書き手が置いた前提で、利用者は確認していない。【未決】は決まっていない事。【未検証】は実測していない事。【事実】は repo の文書・code、公式 docs、実機を開いて確かめた事。
- 実装の issue: 13 節。
- 改訂（2026-12-28、#223 の実装の後）: 上の「code・設定は変えていない」は聞き取りの時点の記述。その後 #224〜#229 で実装した（統合 branch `feat/project-repository-223`）。実装で決まった事・変わった事は、5.1・10・12・13・14.5・15.3・17 節に足した。聞き取りの記録（0〜9 節）は書き換えず、変わった所に注を付けた。実物の GitHub・Gitea に対する確かめは 1 度も行っていない（15.3）。

## 0. 利用者の指示（原文）

> bantouにプロジェクト管理機能を実装したい

> もう少し単純化すると、repoの情報の置き所を定義する場所がないからそれを用意する

困り事は 2 つ（利用者が選んだ物）。

- プロジェクトが session の記録に埋まっており、session を作り直すと目的・経緯・リポジトリの対応が残らない。
- 番頭が PM に渡す「プロジェクトの中身」が定義されておらず、PM の用意が毎回手作業になる。

## 1. 要点

- プロジェクトは番頭が持つ。正体は目的で、今持つ物は「目的」と「リポジトリの定義」の 2 つ。今回形を作るのはリポジトリの定義だけ。
- リポジトリは 1 プロジェクトに 1 つ。ローカル git・Gitea・GitHub に対応する。指定が無ければローカル git を自動で作る。
- center がプロジェクトのパスを作り、その下の `repo/` を cap の起点にする。worktree はプロジェクト直下に散らさない。
- GitHub・Gitea の権限は center に付く。bantou が持つ権限と、cap・サブエージェントに公開する権限は別の物として bantou が制御する。
- 既存の session は、リセッションの仕組みで新しい起点へ移す。
- 今の「1 session = 1 プロジェクト」の構造は大きく崩さない。

## 2. 概念（【確定】）

この 7 点は、利用者の指示で `docs/concept.md` の「プロジェクト」節に足した（2026-12-28）。

1. プロジェクトは番頭が持つ。master-cap はプロジェクトに付けられる PM で、PM が替わってもプロジェクトは残る。
   > 束ねるという表現ではなく、プロジェクとの機関をそこにおいて、セッションをどうぶら下げるかとかは今は一旦置いておく。コンセプトレイヤーの决めが先。
2. プロジェクトの正体は目的（達成したいゴール）。ただしリポジトリを軸に動かす構造にする。
   > Aかな。ただレポジトリドリブンで動かす構造にはするつもり。github指定、ローカルgit、gitea等。指定がない場合に自動でローカルgitでレポ作る
3. プロジェクトは基本は続く物。終わりは在り得るが基本ではない。
   > あるといえるけど基本はない
4. プロジェクトが持つ物は「目的」と「リポジトリの定義」。今の範囲としての決めで、後で足せる。
   > 今はAで良いだけ。
5. リポジトリは 1 プロジェクトに 1 つ。対応先はローカル git・Gitea・GitHub が必須。
   > 1つ。さっき言った、ローカルgit、gitea、githubへ対応は必須。
6. 指定が無ければローカル git を自動で作る。プロジェクトは常にリポジトリを 1 つ持つ（「まだ用意しない」を選んだ時もローカル git を作る）。
7. リポジトリは後から替えられる。ローカル git で始めて後で GitHub・Gitea へ移しても、同じプロジェクトのまま。

目的を入れる欄は今回作らない（概念として定めるだけ。入れる場所は後で足す）。

## 3. 構造（【確定】と【未決】）

### 3.1 session との関係

> 一旦今の構造を大きく崩すことはまだしない

- 【確定】今の構造を大きく崩さない。
- 【仮置き】これを「1 session = 1 プロジェクトのまま。プロジェクトを別の物として一覧に出さず、同時に付く PM は 1 本」と読んだ。利用者はこの読みに異を唱えていないが、明示の承認ではない。

### 3.2 配置

> まず正しくはcenterがプロジェクトとしてパスを作る。まだ確定ではないがその下に例えば、repoを用意し、repoの下にmainブランチを配置する。capはrepoを起点に起動し、サブエージェントに作業させる時は、repoからworktreeを切って作業させる。みたいなのを想定してる

> repoっていうパスを作ってさらにその下に配置ね？プロジェクト直下にworktreeを散らばらせない

```
<プロジェクトのパス>/
  repo/            ← cap の起点
    main/          ← main ブランチ
    <worktree 名>/  ← サブエージェントの作業用
```

- 【確定】center がプロジェクトのパスを作る。
- 【確定】cap の起点は `repo/`。
- 【確定】worktree はプロジェクト直下に散らさず、`repo/` の下に置く。
- 【未決】`repo/` の下の細部（`main/` の置き方、worktree を切る git の構成）。利用者は「まだ確定ではない」と言っている。実装の前に決める。
  - 注（2026-12-28）: 書き手が決めて実装した（14.1。P2）。利用者は確認していない。
- 【確定】新しく作るプロジェクトの置き場所はユーザーが指定しない。center が自分の管理下に名前で作り、作成画面のフォルダ欄は無くす。
  - 注（2026-12-28、#229）: 作成画面は、リポジトリの接続を持つ center に対してはフォルダ欄を出さず、`path` を送らない（`packages/ui/components/AddSessionDialog.vue`）。接続の口を持たない古い center に対してだけ、フォルダ欄が残る。center の口の `path` は残した（14.3・D10）。
- 【確定】既存の session は、今の session のフォルダをそのままプロジェクトのパスとし、その下に `repo/` を作る。

### 3.3 作成時の選択

> repoから選ぶか新規に作るか、repoはまだ用意しないかを選ぶような形で。

- 【確定】プロジェクトを作る時、次の 3 つから選ぶ: 既存のリポジトリから選ぶ／新規に作る／まだ用意しない。
- 【確定】「まだ用意しない」はローカル git を自動で作る。

## 4. 権限と接続（【確定】）

> まず、bantouの初期化時のフローと、設定から辿れる仕様として、githubの権限を追加出来るフローを追加。

> まず、bantouが保有する権限と、capやサブエージェントに公開する権限はbantouが制御して分けるべきなので、そこは同一視しない。その前提で、出来る事としてローカルgitからgithubやGIteaに新規でrepo作成は仕組みとして必要と説明したとおりなので、それを基盤で決める。例えばだが、githubを基準にすると、orgの指定ができたと思うが、少なくともorgにrepoを新規作成は居る。新しく操作するorgを増やす場合はbantouの全体設定でgithubの設定から追加対応して実現

- 権限の追加は、bantou の初期化時のフローと、設定の画面の両方から行える。
- 権限は center に付く。1 回付ければ、別の PC の desktop や web から同じ center に繋いでも付け直しは要らない。
- 接続は幾つでも持てる（GitHub の複数の接続、複数の Gitea）。選ぶ時は全部の一覧から選ぶ。
- bantou が持つ権限と、cap・サブエージェントに公開する権限は同じ物として扱わない。bantou が制御して分ける。
- ローカル git から GitHub・Gitea へのリポジトリの新規作成は必須。権限の形はこれを基準に決める。
- GitHub は、少なくとも org へのリポジトリの新規作成ができる事。操作する org を増やす時は、bantou の全体設定の GitHub の設定から追加する。
- org を追加した時、bantou はその org の全リポジトリの操作と新規作成ができる。追加時に範囲を絞る選択はさせない。

### 4.1 Gitea

> bantouの処理フローの中に閉じた中でのユーザー操作要求は許容。url入れた後に、ユーザー操作必要なのは理解。ブラウザでGItea側で色々準備してtoken貼り付けてみたいにならなければおｋ

- 【確定】Gitea の側での事前の準備と、token の貼り付けはさせない。bantou の流れの中でのユーザーの操作は許す。
- 【確定】URL の後に、bantou の画面で Gitea の ID・パスワードを入れる。
- 【確定・改訂 2026-12-28】その ID・パスワードで、bantou 用の access token を bantou が API で直接作る。Gitea の画面の操作は 0 で、承認の画面は出ない。password は保存しない。当初の決め（アプリの登録と承認を bantou が続けて行う）は、承認に Gitea の画面でのログインが要ると判って（15.2）、利用者がこの形に決め直した。
- 11 節の懸念（別ホストの center での承認）は、承認の画面を使わないこの形では当たらない。

## 5. 既存 session の移行（【確定】と【未決】）

> 注（2026-12-28、#228）: この節の【事実】は実装の前の物。【未決】は書き手が決めて（D11）実装した。実装した形は 5.1。

> この実装を加えるとcenterを再起動することになるはず。で、center再起動時に構造を新規の構成に合わせる必要があるはず。その流れで移行すべきでは？具体的には、center再起動前に、既存の環境には、新環境向けの構造を先に掘っておいて、center再起動後に担当capに旧環境の後始末を指示として対応させるとか？

> セッションにリセッション指示出して、復旧後をリセッションからの復旧扱いにすれば対応できるのでは？

- 【確定】既存の session は新しい配置へ移す。移行は center の更新（再起動）の流れの中で行う。
- 【確定】新しい構造を既存の環境に先に作り、移った後に、担当の cap が指示を受けて旧環境の後始末をする。
- 【確定】会話の引き継ぎはリセッションの仕組みを使う（引継ぎを保存 → 新しい起点で新しい会話として起動 → center が引継ぎを最初の指示として渡す）。
- 【確定】既存の session の新しい `repo/` には空のローカル git を置く。中身は cap が後始末の中で旧環境を見て移す。
- 【事実】今のリセッションは同じフォルダで起動し直す（`docs/design/resession.md` 10.1 の `restartFresh`）。起動先を新しい起点へ切り替える処理が要る。
- 【事実】リセッションの予約（印）は center の process 内だけに在り、center の再起動で消える（同 3.3 の U8）。リセッションの指示は新しい center が起動した後に出す事になる。
- 【事実】center は、動いている worker・worker の返答待ち・利用者の入力待ちが在る session のリセッションを断る（同 11 節）。その session は手が空くまで旧配置のまま動く。新旧の配置が並ぶ期間が在る。
- 【未決】新しい構造を「center の再起動の前」に作るのは誰か。利用者の原文は再起動の前だが、古い center はその code を持たない。新しい center が起動直後に作る形か、更新の手順の中で作る形かは決めていない。
- 【未検証】リセッションが claude 以外の session（JAI・codex）で同じに動くか。

### 5.1 実装した形（2026-12-28、#228。`packages/center/src/project-repo/migrate.ts`・`sessions.ts`・`resession.ts` を読んで書いた）

対象は、記録に `repository` の無い session（この仕組みの前の session）。状態は記録の `repositoryMigration`（`prepared` / `blocked` と `reason`）に持ち、`session_list` と GraphQL の `Session.repositoryMigration` に出る。移り終えた記録には `repository`（ローカル git）が入り、`repositoryMigration` は無くなる。

1. 用意（D11）: center の起動の直後、session を起こす前に、対象の記録ごとに `<path>/repo` へ空のローカル git を置く。
   - 置けた・版 1 の形で既に在る → `prepared`。
   - `repo` という名前が在って版 1 の形でない → 触らずに `blocked`（D1）。git が無い・書けない・1 件 30 秒で終わらない時も `blocked`。
   - `blocked` でも center の起動は止めない。状態は起動のたびに置き場から確かめ直す。
   - この時点では起点を替えない。session は旧い配置（起点 = `path`）のまま起きる。
2. 依頼: `prepared` の session が turn を終えた時・待機中になった時に、center が入力へ 1 行の「移行の依頼」を入れる（`createMigrationTrigger` → `resession.requestMigration`）。
   - 入れない時: リセッション・スリープの途中、今のリセッションの安全確認に通らない、起動の指示が渡る前、待機中でない、サブエージェント・裏の処理が動いている。次の event でもう一度試す。
   - 入れた後、移っていなければ 30 分後から入れ直す。
   - session は引継ぎを書いて `session_resession` で渡す（今のリセッションの流れのまま）。
   - `session_resession` が付かない種類（今は JAI）は依頼せず、center が履歴から作った代替の引継ぎで起動し直す。裏の作業の有無が分からない時は行わない。
3. 切り替え: 次の 2 つの起動が、`prepared` の session の起点を `<path>/repo` に替える。
   - リセッションの再起動（`sessions.restartFresh`）。center の依頼による物に限らない。`prepared` の session のリセッションは、利用者・session が始めた物も起点を替える。
   - 引継ぎつきの眠りからの起床（`sessions.wake`）。引継ぎも続きの会話の id も無い眠りは、center が代替の引継ぎを作るので、これに当たる。
   - 替える直前に置き場を確かめ直す。用意できなければ `blocked` にする。リセッションは session を止めずに断り（元の会話は動いたまま）、起床は旧い配置のまま起こす。
   - 記録の `repository`・引継ぎの参照・`waking` を 1 回の保存に載せてから起動する（渡る前に center が終わっても、次の center が同じ引継ぎで新しい起点に起こし直す）。
   - 最初の入力は、引継ぎと、その後ろの「移行の指示」（旧環境の後始末。`migrationNoteText`）。指示は、`path` の直下の作業 file を `repo/main` へ移して commit する事、center の持ち物（`conversation.lock` など）と `<path>/.git` を移さない事、移さなかった物を消さずに利用者へ報告する事。
4. 戻し: 新しい起点で起動できなかった時は、記録と起点を旧い配置（`prepared`）に戻し、元の会話で起こし直す。引継ぎは置き場に残る。移行は次のリセッションでもう一度試す。指示が渡らないまま動かなくなった時は、引継ぎを残して眠りに戻す（起床と同じ扱い）。
5. 移らない session:
   - 引継ぎの無い眠り（続きの会話の id は在る）は、旧い配置のまま元の会話で起きる。起きた後に 2 の依頼で移る。
   - 止まっている session: 依頼は session の event（turn の終わり・待機中）でだけ試すので、止まっている間は入らない。起動して待機中になった後に、2 の依頼で移る。止まったままの session を center が自分から移す処理は無い。
   - D12 との違い: D12 は「眠っている・止まっている session は既存の引継ぎの仕組み（眠りの引継ぎ・center が履歴から作る代替）で新しい起点へ移す」と書く。実装は、上の 2 つ（続きの会話の id が在る引継ぎ無しの眠り・止まっている session）を、その場では移さず、動き出した後のリセッションで移す。会話を黙って失わない点は同じ。
   - `blocked` の session は旧い配置のまま動く。
6. center は `path` の中身を動かさず、消さない。file を移すのは cap（3 の指示）。
7. `prepared` の session の `path` を移動（`session_update` の `move`）すると、用意済みの置き場も一緒に移り、作業ツリーの繋ぎを直す（直せなくても移動は止めない。切り替えの時に確かめ直す）。
8. 画面: 歯車のダイアログが `repositoryMigration` を出す（`prepared` は「次のリセッションで新しい配置へ移る」の注、`blocked` は理由つきの警告）。`blocked` の session は一覧にも印が出る（PR #246）。

## 6. 今回作らない物（【確定】）

> 厳密に言えば使う想定で、レポジトリ操作系のツールをcenterが公開する方式を想定してる。ただ、このタイミングでの実装は考えてないので、配慮として見えてればok

- 別 server での作業にリポジトリの定義を使う事。将来は center がリポジトリを操作する道具を公開する形を想定する。今回は実装せず、その形を妨げない作りにする。
- cap・サブエージェントがリモート（GitHub・Gitea）へ送る道。上の道具の公開と一緒に扱う。
- 目的を入れる欄。

作りの制約: `repo/` の中に bantou の認証情報を残さない（残すと、cap がそのままリモートへ送れる形になり、権限を分ける前提が崩れる）。これは 4 節の決定から書き手が引いた制約で、利用者の原文ではない。

## 7. 仮置き（利用者は確認していない）

聞き取りの最後に書き手が示した前提。利用者はこれに答えずに次の指示へ進んだ。実装の前に確かめる。

1. 付け替えは、明言された向き（ローカル git から、新規作成したリモートへ）だけを対象とする。
2. 既存 session のフォルダに `repo` という名前が既に在る時は、その session を移さず報告する。
3. （確定に変わった。2026-12-28、4.1）Gitea の password は token を作るのに使うだけで、保存しない。
4. 初回フローでの権限の追加は飛ばせる（飛ばしても「まだ用意しない」で作れる）。
5. 3.1 の読み（1 session = 1 プロジェクト、PM は 1 本）。

## 8. 取り下げた問い（決定ではない）

聞き取りの途中で、今決める必要が無いとして取り下げた。決定として扱わない。

- プロジェクトの記録（ゴール・依頼・進捗・決定）の正本をどこに置くか。
- 続くプロジェクトの中で「終わる」単位（依頼・節目）を何にするか。
- 今回の実装で cap・サブエージェントがリモートへ送れるか。
- 付け替えをどの向きまで作るか（7 節の 1 は仮置き）。

## 9. 調べた事実（出典）

> 注（2026-12-28）: 聞き取りの時点（実装の前）の事実。#223 の実装で次が変わった: `path` は作成の後も移動（move）で変えられ、リポジトリを持つ session の cwd は `<path>/repo`（14.2・14.5）。center は git を呼ぶ（`packages/center/src/project-repo/layout.ts` が `git init`・`git clone` ほかを走らせる）。作成画面のフォルダ欄は 3.2 の注のとおり。

- 【事実】今は session の記録が `path`（cap の cwd）と設定を 1 対 1 で持つ。`path` は作成時にだけ決まり変更しない。作成画面に「フォルダ」欄が在る（`docs/design/project-settings.md`「session のフォルダ（path）」）。
- 【事実】center の code に `git init`・`git clone` の呼び出しは無い（`packages/center/src` を検索）。
- 【事実】初回の流れは在る。エージェントが 0 件の時に追加の wizard が開く（`packages/ui/components/AgentsFirstRun.vue`）。
- 【事実】別ホストに常駐する center が在る（専用のユーザーと HOME で動く）。この形ではブラウザは center のホストに無い。
- 【事実】Gitea は OAuth2 の提供側で、authorization code + PKCE、secret 無しの public client、`http://127.0.0.1` への戻り先を公式 docs が書いている（`docs.gitea.com/development/oauth2-provider`、2026-12-28 取得）。device flow はこの頁に記載が無い。
- 【事実】Gitea の issue `go-gitea/gitea#27309`（device flow の要望）は 2026-12-05 に完了扱いで閉じ、milestone は 29.0.0。リリース済みかは頁から確かめられていない。
- 【事実】Gitea の API に OAuth2 のアプリを作る口が在る（`POST /user/applications/oauth2`。応答に `client_id`。`gitea.com/swagger.v1.json`、2026-12-28 取得）。呼ぶには先に認証が要る。認証方式の欄は要約経由の読みで、逐語では確かめていない。
- 【事実】GitHub App は「chosen repositories」へ、OAuth app は「all of the user's ... accessible resources」へ届く（GitHub 公式 docs の比較の頁）。
- 【事実】GitHub App は device flow で user access token を作れる。app の設定で有効にする必要が在る（同 docs）。
- 【事実】GitHub App の token で使える口の一覧に `POST /orgs/{org}/repos` が載っている（同 docs。一部は要約経由の読み）。
- 【事実】2027-01-05 以降に登録した GitHub App・OAuth app は、期限つきの user access token だけになる（同 docs）。

## 10. 未決・未検証

| # | 種別 | 内容 |
|---|---|---|
| P1 | 済 | 2 節の概念 7 点を `docs/concept.md` に足すか → 足した（利用者の指示、2026-12-28） |
| P2 | 書き手が決めて実装した（利用者は未確認） | `repo/` の下の git の構成（3.2）→ 14.1 の形。利用者に見える配置（`repo/main/` と `repo/<名前>/`）は聞き取りの通り。実装は #224（`layout.ts`）。git 2.36.1 で実測 |
| P3 | 書き手が決めて実装した（D11。利用者は未確認） | 既存 session の新しい構造を作る時機と主体（5 節）→ 新しい center が起動の直後、session を起こす前に作る。実装は #228（5.1） |
| P4 | 書き手が決めて実装した（D2。利用者は未確認）。実物では未検証 | GitHub の接続の形 → GitHub App + device flow + user access token。実装は #225。実物の GitHub への呼び出しは 1 度も行っていない（15.3） |
| P5 | 権限の名前は公式 docs で確認（15.1）。範囲の指定は書き手が決めて実装した（D3）。実物では未検証 | 要る権限は「Repository creation」(write) か「Administration」(write)。`selected` の installation・個人の account・止められた installation は接続として受けずに断る（`github/installations.ts`）。GitHub App の登録は利用者の作業（D5）で、済むまで実物の試験はできない |
| P6 | 当たらなくなった | 別ホストの center での Gitea の承認（11 節）。承認の画面を使わない形（4.1）に決まったため |
| P7 | 書き手が決めて実装した（D6・D7。利用者は未確認）。実物では未検証 | Gitea の認証の失敗の扱い → TOTP は 6 桁のコードの欄、他（password の認証を止めた設置・security key・SSO だけ）は理由を出して断る。応答の読みは Gitea の source の逐語から（`gitea.ts` の冒頭）。試験は偽の Gitea に対してだけ |
| P8 | 実装した。実機では未検証 | 起点の切り替えは種類を問わない作り。`session_resession` が付かない種類（JAI）は center が作る代替の引継ぎで起動し直す（5.1）。codex・JAI の実機での確かめは行っていない（15.3） |
| P9 | 一部は書き手が前提にした（D1） | 7 節の仮置き 5 点。3 は確定（4.1）。1・2・4・5 は D1 で実装の前提にした。利用者は確認していない |

## 11. Gitea の承認が成り立つかの懸念（【未検証】）

> 注（2026-12-28）: この節は置き換えられた。利用者が 15.2 の (i)（承認の画面を使わず、ID・パスワードから token を API で直接作る）に決めた（4.1）ので、下の懸念は当たらない。下の文は経緯として残す。

- 権限は center に付く（4 節）。center が別ホストに在る時、ユーザーのブラウザは center のホストに無い。
- 確かめられた戻り先は `http://127.0.0.1` だけ。ブラウザが center と別の機械に在ると、この戻り先は center に届かない。
- 取り得る形は 3 つで、どれも実測していない。
  - bantou がアプリを登録する時に、center の URL を戻り先として登録する（center がブラウザから届く事が条件）。
  - device flow を使う（Gitea 29.0.0 向け。リリースと、対象の Gitea の版が条件）。
  - 承認の画面を挟まず、ID・パスワードで得た認証から bantou 用の token を作る（「token を貼らせない」は満たすが、「承認」の形は変わる）。
- どれを採るかは実測の後に利用者が決める。

## 12. 既存文書との不整合（2026-12-28 に調整した）

> 注（2026-12-28、#223）: 下の一覧は実装の前に書いた物（「どれも編集していない」は当時の状態）。実装の後、code に合わせて次を直した。古い記述は消さず、日付つきの注・節を足す形にした。
>
> - `docs/design/project-settings.md`: 「session のフォルダ（path）」に改訂の注（作成画面の 3 択・起点は `<path>/repo`・`path` の変更の決まり・歯車の表示・断りの code）。`outputStyle` の行に書く先の注。
> - `packages/center/README.md`: `session_create` の `repository`、`SessionInfo` の `repository`・`repositoryMigration`、起点、`session_update` の path の決まり、削除の後の作り直し、接続の道具、付け替えの道具、状態 dir の `repo-connections.json`、config の `github`。
> - `docs/design/center-graphql-server.md`: 2.3 に、リポジトリの query・mutation・field の表。
> - `docs/design/resession.md`・`docs/design/sleep-resession.md`: 移行での使い方の節（起点を替える再起動・起床、移行の指示、戻し）と、部品 `resession` の版。
> - `docs/design/system-instructions.md`: 部品 `resession` の版（v5）。
> - `packages/desktop/CLAUDE.md`: 設定の「リポジトリ」のタブ。
> - `packages/desktop/README.md`: 「セッション一覧と追加」に、追加ダイアログと歯車の変更の注。
> - `docs/design/master-cap-session.md`・`docs/architecture.md`・`docs/protocol.md`: 変えていない。`path`・フォルダ・cwd・起動・`session_create` の語で引いた行を読んだ範囲では、今の code と食い違う文は無かった（全文は読み直していない。`protocol.md` の `path` = project directory は、プロジェクトのパスの意味のまま正しい）。

実装の前に書いた一覧:

- `docs/design/project-settings.md`「session のフォルダ（path）」: 作成画面のフォルダ欄・絶対パスの入力・`path` は cap の cwd で変更しない、と書いている。フォルダ欄は無くなり、cap の cwd は `path` の下の `repo/` になる。
- `docs/design/master-cap-session.md`: session のフォルダと起動の記述。
- `docs/design/resession.md`: `restartFresh` は同じフォルダで起動する前提。移行では起点が変わる。
- `docs/concept.md`: 「プロジェクト」節を足して解消した（P1）。登場者の図と説明は変えていない。
- `docs/architecture.md`・`docs/protocol.md`: `project` を「session の名前」「project directory」として書いている。

## 13. 実装の issue

`unagents/bantou` に起票した（2026-12-28）。

| issue | 内容 |
|---|---|
| #223 | 親。決定事項・責務と境界・未決・終了条件 |
| #224 | PRJ-B: Center の記録と配置（リポジトリの定義・`repo/` 起点・作成時の 3 択）。土台 |
| #225 | PRJ-C: GitHub 接続（org の追加・一覧・新規作成） |
| #226 | PRJ-D: Gitea 接続（URL と ID・パスワードからの登録と承認） |
| #227 | PRJ-E: ローカル git から新規リモートへの付け替え |
| #228 | PRJ-F: 既存 session の移行（リセッションで新しい起点へ） |
| #229 | PRJ-G: 画面（初回フロー・全体設定の接続・作成時の 3 択・付け替え） |

依存: #224 が土台。#225・#226 は契約の固定後に独立。#227 は #224 と接続、#228 は #224、#229 は全部の口に依存する。

実装の PR（2026-12-28。merge commit は統合 branch `feat/project-repository-223` の履歴に在る。#230 だけは履歴から確かめていない）:

| PR | issue | 内容 |
|---|---|---|
| #231 | #225 | GitHub の provider（device flow・token の更新・installation・`RepoProvider`・git の認証） |
| #232 | #226 | 接続の台帳、Gitea の接続、接続の MCP の道具と GraphQL |
| #235 | #224 | 置き場（`RepoLayout`）、記録の `repository`、起点 `<path>/repo`、作成時の選び方 |
| #239 | #225 | GitHub の接続の流れを台帳と GraphQL へ繋ぐ。認証の持ち主（account） |
| #240 | #229 | 画面（接続の設定・初回フロー・作成時の 3 択） |
| #242 | #228 | 既存 session の移行 |
| #244 | #227 | ローカル git から新規リモートへの付け替え（`publishTo` と口） |
| #230 | #223 | 統合の PR（`feat/project-repository-223`） |

#229 の付け替えの画面と移行の状態の表示は、PR #246 で足した（歯車のダイアログ）。

## 14. 契約（親 #223 が固定。子はこれに合わせる）

型は `packages/center/src/project-repo/contract.ts`。この節はその説明。利用者が決めた事ではなく、2〜6 節の決定を実装の形に落とした書き手の決めを含む（印を付けた）。

### 14.1 配置の版 1（【書き手の決め】。実測あり）

```
<プロジェクトのパス>/repo/.bare    bare のリポジトリ（実体）
<プロジェクトのパス>/repo/.git     file（`gitdir: ./.bare`）
<プロジェクトのパス>/repo/main/    main ブランチの作業ツリー
<プロジェクトのパス>/repo/<名前>/  サブエージェント用の作業ツリー
```

- 比べた案: (A) `repo/main/` を普通の clone にし、作業ツリーを `git -C main worktree add ../<名前>` で切る。(B) 上の形（bare + `.git` の file）。
- 実測（git 2.36.1、一時 dir）: (A) は `repo/` が git のリポジトリでなく、`repo/` での git の操作が全部失敗する（`-C main` が要る）。(B) は `repo/` で `git worktree add`・`git worktree list`・`git log` が通る。`git status` は (B) でも `repo/` では失敗し（作業ツリーでないため）、`repo/main/` では通る。
- (B) を採った理由: cap の起点は `repo/` で、「repo から worktree を切って作業させる」をそのまま行えるのが (B) だけ。
- 注意: `git worktree add --orphan` は git 2.36.1 に無い。空の最初の commit は `commit-tree` で作る。取得は bare の clone なので、remote 追跡の refspec を明示して足す。

### 14.2 記録

- session の記録（`SavedSession`）に `repository?: ProjectRepository` を足す。
- 無い記録 = この仕組みの前の session。cwd は今まで通り `path`（移行は #228）。
- 在る記録 = cwd は `<path>/repo`。
- 古い client が記録を更新しても、この項目を壊さない（未知の項目として保持される今の作りに乗る）。

### 14.3 作成の口

- `session_create`（と GraphQL の作成）に `repository?: RepositoryChoice` を足す。省略 = `{ mode: "local" }`（指定が無ければローカル git、の決定の通り）。
- 【書き手の決め】center の口の `path` は残す（プロジェクトのパスとして受ける）。利用者の決定は「作成画面のフォルダ欄を無くす」で、画面は `path` を送らなくなる。口から消さない理由は、既存の試験と統括の道具が `path` を使っているため。口からも消すかは利用者の確認が要る。
- center の host に git が無い時は、理由つきで断る（`git_unavailable`）。

### 14.4 接続と権限

- 接続の種類ごとの実装は `RepoProvider`（#225 = github、#226 = gitea）。接続の追加の流れは種類ごとに違うので、共通の interface には入れない。
- git へ渡す認証は `GitAuth`（呼び出しごとの一時の値）。`repo/` の git の設定・remote の URL・credential helper、cap の環境に残さない（6 節の制約）。
- 置き場の操作は `RepoLayout`（#224 が実装。#227 が `publishTo`、#228 が `initLocal` を使う）。

### 14.5 実装で足した決まり（2026-12-28。【書き手の決め】。14.1〜14.4 の文に無かった物。code を読んで書いた）

1. 残った置き場の再利用（#224。`provision.ts`）: session の削除は `path` を消さないので、同じ `path` で作り直すと `repo/` が在る。
   - ローカル git（省略・`local`）で作る時、`repo/` が版 1 の形ならそのまま使う。中身にも remote にも触らない。記録はローカル git になる（置き場に remote が付いていても。center の log に 1 行出る）。
   - 版 1 の形でない `repo/` は `layout_conflict` で断る。`existing`・`new` は、`repo/` が在れば常に `layout_conflict`（接続の先に作る前に断る）。
   - 記録を足せなかった時、作成が消すのは自分で作った `repo/` だけ。再利用した物は消さない。
2. `path` の変更（#224。`sessions.ts` の update）: リポジトリを持つ session の `path` は、移動（`move: true`）でだけ変えられる。新しい `path` を作るだけの変更は断る（`repo/` が付いて来ず、リポジトリとの対応が切れるため）。移動の後、作業ツリーの繋ぎを `git worktree repair` で直す（git の作業ツリーは絶対 path で繋がる）。直せなければ移動を戻す。
3. 断りの出し方: `RepoError` の code（`no_connection` / `needs_reauth` / `exists` / `not_found` / `forbidden` / `git_unavailable` / `layout_conflict` / `failed`）を、GraphQL は `extensions.repoCode`（`extensions.code` は `OPERATION_FAILED`）、MCP の道具は `{ error, code }` で返す。画面はこの code で文を選ぶ。
4. 認証の渡し方（#224・#225・#226。`layout.ts` の冒頭）: 置き場の実装は `-c credential.helper=` を git に渡してはならない。git は環境変数の設定（`GIT_CONFIG_COUNT`）の後に `-c` を読むので、provider が環境変数で足した helper まで消える（git 2.36.1 で実測）。host の credential helper（keychain 等）を外すのは provider の側で、`GitAuth.env` の先頭に空の `credential.helper` を置く。`GitAuth.env` が `GIT_CONFIG_COUNT` を持たない時だけ、置き場の実装が環境変数で空の helper を足す。
5. 付け替え（#227。`publishTo`）: 認証つきの git は、置き場（`repo/`）の中では 1 度も走らせない。置き場の hooks・設定は cap が書けるので、そこで走らせると token を読まれる。送るのは、OS の一時 dir に作る center の物の bare（mode 0700 の dir の中、template 無し）から。中身は `objects/info/alternates` で置き場の object を指し、refs は置き場の答えから作る。置き場で走らせる git（認証なし）は hooks を外し、通信の道を閉じる。送る先は空でなければ断る。送るのは全部の branch と tag（force 無し、`--atomic`）。
   - 接続の先に作った後で失敗した時、作ったリポジトリは残る（消す口は無い）。記録はローカル git のまま。記録の保存に失敗した時は、付けた remote を外して記録と置き場を揃える。
   - 付け替えの口は GraphQL の `publishSessionRepository` だけ（MCP の道具には無い）。
6. GitHub の token の置き場（#225。`connections.ts`・`github/connect.ts`）: token は接続でなく、承認した GitHub の利用者（account）に 1 組だけ置く。その利用者から足した接続（org ごと）が共有する。refresh token は使うたびに切り替わるので、接続ごとに写しを持つと片方の更新でもう片方が使えなくなるため。account が接続し直しを要る状態なら、それを指す接続は全部 `needs-reauth` に見える。承認し直すと、同じ id のまま戻る。
7. 接続の追加の口: Gitea（password を受ける）も GitHub（device flow のコードを返す）も、GraphQL だけ（`connectGitea`・`startGithubConnect` ほか）。エージェントが呼べる道具（MCP）には載せない（D8。道具の引数・返り値は会話の記録に残る）。MCP に在るのは一覧・リポジトリの一覧・切断（`repo_connection_list` / `repo_connection_repos` / `repo_connection_remove`）。
8. 接続の保存: center の状態 dir の `repo-connections.json`（mode 0600。token を持つ）。file が壊れている間は書かない（上書きで token を失わない）。
9. GitHub App の設定: center の config の `github: { clientId, appSlug }`（D5）。使うたびに読み直す。無い center は、接続の追加を始める所で断る（既に在る接続の一覧・切断は動く）。

## 15. 接続の調べ直し（2026-12-28。公式 docs と source の逐語の確認。実機の試験はしていない）

9 節の「要約経由の読み」を、逐語で確かめ直した結果。P4〜P7・11 節の見立てを置き換える。出典は GitHub 公式 docs、Gitea の source（tag v28.5.0 と v1.22.6）と docs。

### 15.1 GitHub

- 【事実】GitHub App の token で org にリポジトリを作れる。要る権限は「Repository creation」(write) か「Administration」(write) のどちらか 1 つ。user access token でも installation access token でも可（REST docs「Create an organization repository」の fine-grained の節、権限表）。
- 【事実】配る app に秘密鍵を入れてはならない、と GitHub が書いている。installation access token は秘密鍵が要るので使わず、user access token だけで一覧・取得・新規作成を行う形になる。device flow は client id だけで動き、token の更新にも secret は要らない。
- 【事実】user access token は 8 時間、refresh token は 6 か月。更新のたびに前の物は使えなくなる。6 か月使わないと接続し直しが要る。
- 【事実】org への install は org の owner だけができる。install の後、`GET /user/installations` を見れば installation が分かる（外から届く戻り先は要らない）。
- 【事実】リポジトリの権限を求める app では、install の画面に「All repositories／Only select repositories」の選択が必ず出る。隠す・強制する設定は docs に無い。installation の `repository_selection`（`all`／`selected`）は API で読める。
  - 4 節の決定「追加時に範囲を絞る選択はさせない」は、GitHub の画面の上では実現できない。bantou の側で `selected` の installation を見分けて、理由つきで断る（または警告する）形になる。どちらにするかは【未決】。
    - 注（2026-12-28）: 書き手が「断る」に決めて実装した（D3。`github/installations.ts`）。利用者は確認していない。
- 【事実】配るには public な GitHub App の登録が要る（private な app は、持ち主の account にしか install できない）。登録は配る側（利用者）の作業。
- 【事実】git へ token を渡す時、remote の URL に埋める形だけが GitHub の docs に在る。URL に書かずに渡す仕組みは git の側に在る（環境変数 `GIT_CONFIG_COUNT` で credential helper を足す、または `GIT_ASKPASS`）。`http.extraHeader` で認証を渡す事は git が非推奨と書いている。
- 【未検証】（登録済みの app と試験用の org が要る）`selected` の installation で作ったリポジトリが自動で範囲に入るか。app を入れていない org への作成が断られるか。org が member の作成を禁じている時の動き。credential helper 経由で取得・送信が通るか。
- OAuth app は採らない見立て: org ごとに付ける形が無く（利用者が入れる全 org に及ぶ）、4 節の「org ごとに追加」と合わない。

### 15.2 Gitea

聞き取りで決めた流れ（URL → ID・パスワード → bantou がアプリを登録 → 承認）を、3 つの形で確かめた。

| 形 | 成り立つか | 妨げ |
|---|---|---|
| (i) ID・パスワードで、bantou 用の access token を API で直接作る | 成り立つ。Gitea の画面の操作は 0 | 下の 4 点 |
| (ii) アプリを登録し、ブラウザで承認する | 登録は自動でできるが、承認は Gitea の画面でのログインと承認が必ず要る（初回）。ブラウザから center の URL へ届く事も要る | (i) の 4 点に加えて、この 2 点 |
| (iii) アプリを登録し、device flow で承認する | 今の正式版（v28.5.0）では不可。29.0.0（未リリース）から | — |

- 【事実】(ii) の承認の口は Gitea へのログインを求める（`routers/web/web.go` の `reqSignIn`）。つまり bantou の画面で ID・パスワードを入れても、Gitea の画面でもう 1 度ログインと承認が要る。聞き取りで書き手が言った「登録と承認まで bantou が続けて行う」は、この形では正しくなかった。
- 【事実】利用者の条件（Gitea の側での準備と token の貼り付けをさせない、bantou の流れの中の操作は許す）を満たすのは (i) だけ。
- 【事実】(i) が使えない設置・account（4 点）:
  1. Gitea が password での API の認証を止めている（`ENABLE_BASIC_AUTHENTICATION=false`。既定は true）。
  2. account が security key・passkey を登録している（password での認証が断られる）。
  3. account が TOTP の 2 要素認証を使っている → 6 桁のコードを一緒に入れれば通る（1 コード 1 回）。
  4. account が外部の SSO だけで、ローカルの password を持たない。
- 【事実】(i) で作る token に要る scope は `write:user`・`write:organization`・`write:repository`（source の middleware から。実機では未確認）。token に期限は無い。password は保存しなくてよい。
- 【確定】(i) を採る（利用者の決定、2026-12-28）。
- 【未決】(i) が使えない 1・2・4 の時にどうするか（接続できないと理由を出すだけにするか、別の道を用意するか）。
  - 注（2026-12-28）: 書き手が「理由を出して断るだけ」に決めて実装した（D6。3 の TOTP は D7）。利用者は確認していない。
- 【未検証】（使い捨ての Gitea が要る）上の scope で一覧・取得・新規作成が通るか。TOTP・security key・password の認証を止めた設置での応答。credential helper 経由の取得・送信。

### 15.3 リリース後に実物で確かめる物（2026-12-28。【未検証】のまとめ）

実装の試験は、偽の応答（差し替えた fetch・偽の Gitea の HTTP server）と本物の git（一時 dir）で行った物（`packages/center/test/project-repo-gitea.test.ts`・`project-repo-github-connect.test.ts` の冒頭の注）。実物の GitHub・Gitea への呼び出しは 1 度も行っていない（実装者の報告。code の側の根拠: GitHub App の登録は利用者の作業（D5）で、済んだ記録が無い。`gitea.ts` の冒頭に「実機では確かめていない」）。次は全部【未検証】。

GitHub（登録済みの GitHub App と試験用の org が要る）:

- device flow の応答（コードの発行、承認待ち・`slow_down`・期限切れ・拒否、token の応答の形）。
- token の更新（refresh token の切り替わり。応答を失った時のやり直し）。
- `GET /user`、`GET /user/installations`、installation のリポジトリの一覧の応答の形。
- org へのリポジトリの新規作成（`POST /orgs/{org}/repos`）。同じ名前が在る時の 422 の本文（今は `errors[]` の `field = name` と `already exists` の文で見分ける）。
- user access token での git の取得・送信（HTTPS。利用者名 `x-access-token`、環境変数の credential helper）。
- 15.1 の【未検証】の 4 点（`selected` の installation・app を入れていない org・member の作成を禁じた org・credential helper）。

Gitea（使い捨ての Gitea が要る）:

- token の作成（`POST /api/v1/users/{username}/tokens`）と、付けた scope（`write:user`・`write:organization`・`write:repository`）で利用者と org の一覧・新規作成が通るか。
- token の削除（Basic の password の欄に token を入れる形）。
- 認証の失敗の応答（TOTP・security key・password の認証を止めた設置・SSO だけの account）。版による文の違い。
- 取得・送信（credential helper）と、付け替えの送信。

移行・エージェント:

- `<path>/repo` で起きた cap が、親フォルダ（`path`）を読み書きできるか（旧環境の後始末に要る。エージェントの権限・sandbox の設定に依る）。
- 本物のエージェントが、移行の依頼（引継ぎを書いて `session_resession`）と、移行の指示（旧環境の後始末）に従うか。
- codex の session での、依頼 → リセッション → 新しい起点での起動の通し。
- JAI の session（代替の引継ぎでの起動し直し）。

## 16. 書き手が決めた事（2026-12-28。利用者の指示「質問禁止」を受けて、残りの未決を書き手が決めた）

利用者が選んだ物ではない。2〜6 節の決定と 15 節の事実から、書き手が決めて実装を進める。違う時は利用者が直す。

| # | 決めた事 | 理由 |
|---|---|---|
| D1 | 7 節の仮置き 1・2・4・5 を、そのまま実装の前提にする（付け替えはローカル git から新規作成したリモートへの向きだけ／`repo` という名前が既に在る session は移さず報告／初回フローの権限の追加は飛ばせる／1 session = 1 プロジェクト） | 聞き取りで示して異論が無かった |
| D2 | GitHub の接続の形は、GitHub App + device flow + user access token（P4） | 「org ごとに追加」「新規作成が必須」「center に付く（ブラウザは別の機械）」「配る物に秘密鍵を入れない」を全部満たすのがこの形だけ（15.1） |
| D3 | `selected`（選んだ物だけ）の installation は、接続として受けずに理由つきで断る | 決定「追加時に範囲を絞る選択はさせない」に最も近い。GitHub の画面の選択は隠せない（15.1） |
| D4 | GitHub の対象は org だけ。個人の account のリポジトリは今回扱わない | 利用者の言葉は「少なくとも org」。足すのは後からできる |
| D5 | GitHub App の client id は center の設定で渡す（code に埋めない）。app の登録は利用者の作業で、登録が済むまで実機の試験はできない | 登録は GitHub の画面での作業で、書き手にはできない |
| D6 | Gitea で token を作れない設置・account（password の認証を止めた設置・security key の account・SSO だけの account）は、理由を出して接続を断るだけにする。別の道（token の貼り付け等）は作らない | 利用者の条件「token の貼り付けをさせない」 |
| D7 | Gitea の TOTP の account は、6 桁のコードを一緒に入れられるようにする（任意の欄） | bantou の流れの中の操作で、利用者が許した範囲 |
| D8 | Gitea の接続（password の入力）は画面用の口（GraphQL）だけに置き、エージェントが呼べる道具（MCP）には載せない | エージェントが呼ぶと password が会話の記録に残る。既存の秘密の入力（`submitAgentCredential`）と同じ形 |
| D9 | 同じ Gitea・同じ利用者で接続し直した時は、接続を増やさず token を差し替える | プロジェクトとの対応が切れない |
| D10 | center の作成の口の `path` は残す（14.3） | 既存の試験と統括の道具が使っている |
| D11 | 既存 session の新しい構造（`repo/` の空のローカル git）は、新しい center が起動した直後、session を起こす前に作る（P3） | 古い center はその code を持たない。「先に掘っておく」の意図（session が動く前に在る）は満たす |
| D12 | 移行で会話を黙って失わせない。動いている session はリセッション、眠っている・止まっている session は既存の引継ぎの仕組み（眠りの引継ぎ・center が履歴から作る代替）で新しい起点へ移す | 5 節の決定（会話の引き継ぎはリセッションの仕組み） |

## 17. 分かっている制限（2026-12-28。実装の中で見つけた物。直していない）

印の無い物は code を読んで確かめた。「実装者の報告」は、この節の書き手が code から確かめられなかった物。

1. `repo/` が消えた session: 記録に `repository` が在る session の起点は `<path>/repo` で、center は起動の時に `repo/` が在るかを確かめず、作り直さない（復帰で作るのは `path` まで）。`repo/` が無いまま起動を試みる。その時に出る文は原因（`repo/` が無い）を示さない（実装者の報告。文は実測していない）。
2. 「新規に作る」で作成した時、接続の先に作った後の取得が失敗すると、接続の先のリポジトリが残る（`provision.ts`。消す口は無い）。session は作られない。同じ名前でやり直すと `exists` になる。
3. 作成（`create`）と付け替え（`publishRepository`）は、session の操作の直列の列（`serial`）の中で接続の先の API と git を走らせる。終わるまで、他の session の操作（作成・更新・起床など）は待つ。
4. `path` 自体が git の作業ツリーだった session: 移行は `<path>/.git` に触らず、履歴を `repo/` へ移さない（移行の指示も「`<path>/.git` は移さない」と書く）。`repo/` は空の最初の commit から始まる。
5. GitHub の token: 期限の前に取り消された token は、API の呼び出しでは 401 で接続し直しの状態になるが、git の認証（`gitAuth`）は GitHub に確かめずに token を渡すので、git の失敗（`failed`）としてだけ表に出る。
6. GitHub の installation: 範囲の検査（`all` か・止められていないか・org か）は接続を足す時だけ。後から `selected` に変わった・止められた installation は見分けない（一覧・作成の失敗として出る）。
7. Gitea の `owners`（リポジトリを作れる owner）は接続した時に 1 回読むだけ。後から入った org・変わった権限は、接続し直すまで反映されない。
8. 再利用した `repo/` に remote が付いていても記録はローカル git（14.5 の 1）。その session の付け替えは「既に remote が付いている」で断られる。
9. （解消。PR #246）付け替えの画面と、移行の状態を出す画面は、歯車のダイアログに足した。
10. 歯車のダイアログは、リポジトリを持つ session の `path` を表示するだけで、変える欄を出さない（center の口は移動を受ける。14.5 の 2）。
11. 既存の E2E の一式は、開発の機械では全部は流していない（実装者の報告）。足した E2E は `packages/desktop/e2e/project-repo-connections.spec.ts`・`project-repo-create.spec.ts`。

## 18. 統合の最後の確認で直した事（2026-12-29）

実装者が、利用者の決定と突き合わせて直した。利用者が選んだ物ではない。

1. 付け替え（`publishSessionRepository`）は GraphQL だけにした。MCP の道具 `session_repository_publish` は外した。MCP の道具 `session_create` は、接続の先を使う選び方（既存から選ぶ・新規に作る）を `forbidden` で断り、ローカル git だけ作れる。
   - 理由: MCP の道具はエージェントも呼べる。center の権限で接続の先にリポジトリを作る・送る・取得する操作を載せると、4 節の決定（bantou が持つ権限と、cap・サブエージェントに公開する権限を分ける）と 6 節（cap がリモートへ送る道は今回作らない）に反する。接続の追加を GraphQL だけにした D8 と同じ扱い。
2. 移行で起点を替える時、旧環境（今までの起点 = プロジェクトのパス）を、その session の参照フォルダ（`settings.addDirs`）に足す。
   - 理由: 新しい起点は `<path>/repo` で、足さないと cap は親フォルダを読み書きできず、後始末の指示（作業 file を `repo/main` へ移す）を実行できない。新しい起点で起動できずに戻す時は、足した分も戻す。参照フォルダが上限（20）の時は足さない。後始末の後、利用者は設定の画面で外せる（center は自動では外さない）。
   - 【未検証】本物のエージェントで、足した参照フォルダで後始末が通るか。参照フォルダの信頼の確認（起動前の関門）で止まらないか（旧環境は今までの起点なので信頼済みのはず、という読みだけ）。
3. center の設定に `migrateSessions`（既定 true）を足した。false にすると、起動の時に置き場を用意せず、移行の依頼も入れない（旧い配置のまま）。前の起動が残した途中の状態も外す。
   - 理由: 止める手段が無いと、center を更新した全部の host で移行が自動で始まる。#223 は「稼働中のホストの切り替えは別の承認」としている。承認の後に始めたい host は、先に false にしてから更新する。
4. 移行の依頼は、その session の一時チャットが在る間は見送る（PR #247。5.1 の依頼の条件に足す）。
