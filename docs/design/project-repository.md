# プロジェクトとリポジトリ（project-repository）

- 作成: 2026-12-28
- 範囲: 利用者への聞き取りで決まった事の記録。code・設定は変えていない。既存の文書は `docs/concept.md` に「プロジェクト」節を足しただけ。
- 書き方: 【確定】は利用者が答えた事（原文つき）。【仮置き】は書き手が置いた前提で、利用者は確認していない。【未決】は決まっていない事。【未検証】は実測していない事。【事実】は repo の文書・code、公式 docs、実機を開いて確かめた事。
- 実装の issue: 13 節。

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
- 【確定】新しく作るプロジェクトの置き場所はユーザーが指定しない。center が自分の管理下に名前で作り、作成画面のフォルダ欄は無くす。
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
| P2 | 書き手が決めた（利用者は未確認） | `repo/` の下の git の構成（3.2）→ 14.1 の形。利用者に見える配置（`repo/main/` と `repo/<名前>/`）は聞き取りの通り |
| P3 | 未決 | 既存 session の新しい構造を作る時機と主体（5 節） |
| P4 | 未決 | GitHub の接続の形（GitHub App か OAuth app か）。4 節の「org ごとに追加・新規作成が必須」を満たす形として GitHub App が候補。利用者は形の名前では選んでいない |
| P5 | 未検証 | GitHub App で org にリポジトリを作るのに要る権限の名前と、追加時の範囲の指定 |
| P6 | 未検証 | 別ホストの center での Gitea の承認（11 節） |
| P7 | 未検証 | Gitea の登録の口の認証（2 要素認証・パスワード無効の設置） |
| P8 | 未検証 | リセッションでの起点の切り替えが JAI・codex の session で動くか |
| P9 | 未確認 | 7 節の仮置き 5 点 |

## 11. Gitea の承認が成り立つかの懸念（【未検証】）

- 権限は center に付く（4 節）。center が別ホストに在る時、ユーザーのブラウザは center のホストに無い。
- 確かめられた戻り先は `http://127.0.0.1` だけ。ブラウザが center と別の機械に在ると、この戻り先は center に届かない。
- 取り得る形は 3 つで、どれも実測していない。
  - bantou がアプリを登録する時に、center の URL を戻り先として登録する（center がブラウザから届く事が条件）。
  - device flow を使う（Gitea 29.0.0 向け。リリースと、対象の Gitea の版が条件）。
  - 承認の画面を挟まず、ID・パスワードで得た認証から bantou 用の token を作る（「token を貼らせない」は満たすが、「承認」の形は変わる）。
- どれを採るかは実測の後に利用者が決める。

## 12. 既存文書との不整合（調整していない）

この設計を実装すると、次の記述と食い違う。どれも編集していない。対応は実装の issue の中で、利用者の合意を得て行う。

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

## 15. 接続の調べ直し（2026-12-28。公式 docs と source の逐語の確認。実機の試験はしていない）

9 節の「要約経由の読み」を、逐語で確かめ直した結果。P4〜P7・11 節の見立てを置き換える。出典は GitHub 公式 docs、Gitea の source（tag v28.5.0 と v1.22.6）と docs。

### 15.1 GitHub

- 【事実】GitHub App の token で org にリポジトリを作れる。要る権限は「Repository creation」(write) か「Administration」(write) のどちらか 1 つ。user access token でも installation access token でも可（REST docs「Create an organization repository」の fine-grained の節、権限表）。
- 【事実】配る app に秘密鍵を入れてはならない、と GitHub が書いている。installation access token は秘密鍵が要るので使わず、user access token だけで一覧・取得・新規作成を行う形になる。device flow は client id だけで動き、token の更新にも secret は要らない。
- 【事実】user access token は 8 時間、refresh token は 6 か月。更新のたびに前の物は使えなくなる。6 か月使わないと接続し直しが要る。
- 【事実】org への install は org の owner だけができる。install の後、`GET /user/installations` を見れば installation が分かる（外から届く戻り先は要らない）。
- 【事実】リポジトリの権限を求める app では、install の画面に「All repositories／Only select repositories」の選択が必ず出る。隠す・強制する設定は docs に無い。installation の `repository_selection`（`all`／`selected`）は API で読める。
  - 4 節の決定「追加時に範囲を絞る選択はさせない」は、GitHub の画面の上では実現できない。bantou の側で `selected` の installation を見分けて、理由つきで断る（または警告する）形になる。どちらにするかは【未決】。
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
- 【未検証】（使い捨ての Gitea が要る）上の scope で一覧・取得・新規作成が通るか。TOTP・security key・password の認証を止めた設置での応答。credential helper 経由の取得・送信。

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
