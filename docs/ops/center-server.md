# center を server として動かす（bantou-center。形 (b)）と、desktop の center（形 (a)）からの移行

設計: `docs/design/center-graphql-server.md`（決定 1〜9、2.2、2.4、2.7、2.8）。この文書は手順と、移行で何が起きるかだけを書く。

**Linux の host で Center を常駐させる時の配置（実行 user `bantou`、Center HOME `/opt/bantou/center`、Server とは HOME・状態・`.claude` を分ける）は `docs/ops/install-layout.md`。** この文書の `~/.local/share/bantou/` は、Mac で login している利用者の HOME の下を指す（形 (a)・(b) の Mac の配置。設置契約の対象外で、そのまま残す）。

**実機で未確認の事は「確かめる事」の節に手順を書いてある。** launchd の登録・常駐への切り替え・app の更新をまたぐ動きは、実機で確かめてから使う。

## 2 つの形

| | (a) desktop 専用 | (b) server |
|---|---|---|
| 起こす物 | `bantou.app` の設定「center を起動する」 | `bantou-center.app`（Dock に出ない常駐。menu bar に項目。窓は設定の画面と、更新の確かめの画面だけ） |
| 寿命 | desktop と同じ（desktop を閉じると止まる） | launchd の agent `jp.grrow.bantou-center`（login で起動、異常終了で再起動） |
| 設定の file | `~/.local/share/bantou/center.json`（desktop が起動のたびに書く） | `~/.local/share/bantou/center-server.json`（menu bar「設定」の画面で変える。下の「設定を変える（(b)）」） |
| port | desktop の設定の port（`center.json` の `port` に書く。既定 7910） | 既定 7910。別の port にする時だけ、menu bar「設定」の port に入れる（`center-server.json` の `port`） |
| client の認証 | desktop が渡す token | center が初回の接続で渡す鍵（`keyRanges` の範囲の接続元だけ）。config に `token` が在ればそれも通る |
| 状態（session・remote・引継ぎ・`center-id`） | `~/.local/share/bantou/`（同じ場所） | `~/.local/share/bantou/`（同じ場所） |

**(b) を使う Mac の desktop の標準の形: 「center を起動する」を OFF にし、「server の center に接続」の IP に `127.0.0.1` を入れる。** ON のままでも動く（下の `attached`）が、それは 2 つ動かさない為の守りで、常用する形ではない。

**port を合わせる。** 0.1.68 以前の desktop が書いた `center.json` には `port` が無い。desktop の port を 7910 以外にしている時は、切り替えの前に、この版以降の desktop を 1 度起動して `center.json` に port を書かせるか、menu bar「設定」の port を desktop と同じ値にする。port が違うと、2 つの center が同時に動いて状態を奪い合う。

状態の置き場が同じなので、同じ Mac で 2 つを同時に動かさない。守りは 3 つある。

1. desktop は center を起こす前に自分の port を見る。center が居れば起こさず、その center につなぐ（設定画面の状態が `attached`）。center でない物が居れば、間隔を空けて試し直し、5 回続けば理由を出して止まる。
2. center は待ち受ける前に port を見て、使用中なら状態に触れずに終わる。
3. bantou-center は center が終わった時、port を別の center が使っていれば正常終了する（launchd は再起動しない）。

1 は port が同じ時だけ効く。**(a) と (b) の port を別にすると、2 つが同時に動いて状態を奪い合う。port は同じにしておく**（下の移行は、`center.json` に port が在れば引き継ぐ）。

### 「center を起動する」が ON のまま (b) を使う時（`attached`）の動き

- desktop は center を起こさず、port に居る center につなぐ。まず自分の token で、断られたら鍵を取りに行く（`keyRanges` に `127.0.0.1` が要る）。どちらも通らなければ、設定画面の状態に理由が出る（成功の色にはならない）。
- この app が起こす center にしか効かない欄（port・IP・token・workspace・claudePath）は無効になる。
- **つないだ center が止まっても、desktop は自分の center を起こさない。** 状態に「つないでいた center が居ない」と出る。bantou-center を起動し直せば、そのままつながる。desktop の center（(a)）に戻す時は、desktop を起動し直す（起動の時に port が空いていれば自分の center を起こす）。
- 例外: desktop の起動の時に見つけた center が、起動から 20 秒以内に居なくなった時だけ、desktop が自分の center を起こす。前の起動で残った desktop 自身の center（親が居なくなると自分で終わる）につないでしまった時の為。desktop は、相手の center が bantou-center の物か、自分の残りかを見分けられない（center が自分の起動の形を答える項目が無い）ので、時間で分けている。**desktop を起動してから 20 秒の間は、bantou-center を止めない。**

## (a) から (b) へ移る

今 desktop の「center を起動する」で動かしている Mac を、常駐の center に切り替える手順。session・remote の記録・引継ぎ・鍵の file は `~/.local/share/bantou/` にそのまま残り、(b) の center が同じ物を読む。

1. desktop（`bantou.app`）を、この版以降に更新して 1 度起動する（`center.json` に port が書かれる）。
2. session の作業が止まってよい時に行う。切り替えで center が起動し直され、session の claude は 1 度止まって `--continue` で戻る。
3. desktop を終了する（center が止まり、port が空く）。
4. `bantou-center.app` を起動する。
   - `center-server.json` が無ければ、`center.json` から次を引き継いで作る（0600。既に在る file は書き換えない）: `workspace`、`remoteControl`（claude の path）、`publicHost`、`port`（既定の 7910 の時は書かない）、`token`。**`token` を引き継ぐかは未決（設計の #37）。今の実装は引き継ぐ。**
   - launchd に登録され、以後は login のたびに起動する。log は `~/.local/share/bantou/center-app.log`。center を動かすのは launchd が起こした instance で、Finder から起動した instance は登録と確認だけをして終わる（下の「止める・起動し直す」）。
5. menu bar「設定」を開き、「鍵を渡す IP の範囲」に `127.0.0.1` を足して「保存して center を起動し直す」を押す。
6. desktop を起動し、「center を起動する」を OFF にして「server の center に接続」の IP に `127.0.0.1` を入れて保存する（標準の形。鍵でつながる）。
   - ON のままにした時は、起動前の確認で center が見つかり、起こさずにつなぐ（状態 `attached`。上の節）。token を引き継いでいるので、そのままつながる。

引き継いだ `token` の意味（未決 #37。決定ではない）: 設計は (b) の認証を鍵に置き換えるとしているが、今の実装は切り替えで接続を切らない為に引き継ぐ。token は `keyRanges` に関係なくどの接続元からも通り、消すまで残る。動いている remote-cap の worker の接続先と、以前の版の接続設定（別 host の desktop に貼った URL + token、`claude mcp add` で登録した物）が、切り替えの後もそのまま通る。token を使う client が無くなったら、menu bar「設定」で「token を消す」を選んで「保存して center を起動し直す」を押すと、center は自分用の token を `internal-token` に作り、client は鍵だけでつながる形になる。

`center-server.json` を先に作ってしまっていた場合（0.1.67 / 0.1.68 の bantou-center を起動した事がある）: 引き継ぎは走らない。`center.json` の `workspace`・claude の path・`publicHost`・`port`（・`token`）を、menu bar「設定」の画面に手で写す。

## 設定を変える（(b)）

center の設定は、center の側（menu bar の bantou-center の「設定」）で変える。desktop（`bantou.app`）の画面からは変えない（利用者の決定、2026-12-02）。

| 項目 | 入れる物 | 空にした時 |
|---|---|---|
| workspace | session の置き場所の親。絶対 path | 設定しない |
| claude の path | claude の実行 file | center が自動で探す |
| port | 1〜65535。**空が普通** | 既定の 7910 |
| 鍵を渡す IP の範囲 | 1 行に 1 つ。IP か CIDR（例 `192.168.1.0/24`） | 鍵を渡さない |
| publicHost | worker から center へ届く address を手で足す | 設定しない |
| token | 12 文字以上。画面には値を出さない（設定済みかどうかだけ）。変える時だけ新しい値を入れる。「token を消す」で消せる | 今のまま |

- 「保存」: `center-server.json` に書くだけ。**反映には center の起動し直しが要る**（center は起動の時にだけ読む）。
- 「保存して center を起動し直す」: 確認が 1 回出る。**session が全部 一度止まって戻る**（`--continue`）ので、止めてよい時に押す。app は終わらず、center だけが起動し直る。
- 入力が通らない時は、項目ごとに理由が出て、保存されない。
- 画面に無い項目（`brokerUrl` など）は `~/.local/share/bantou/center-server.json` を直接直す（画面の保存は、画面に無い項目に触らない）。file が JSON として読めない時は、画面は理由だけを出して書き換えない。file を直してから開き直す。
- port を変える時は、同じ Mac の desktop の port と合わせる（上の「port を合わせる」）。

## 止める・起動し直す（(b)）

- **止める**: menu bar「止める」。center が止まり、app は正常終了する。launchd は起こし直さない（job は launchd に載ったまま、止まっている）。
- **設定を変えた後の起動し直し**: 設定の画面の「保存して center を起動し直す」（上の節）。
- **止めた後に起動し直す**: `bantou-center.app` を開く。開いた instance は、launchd の instance が動いているかを見て、動いていなければ `launchctl kickstart` で起こして終わる（log に「launchd の instance が動いていない。launchctl kickstart で起こした」、続いて「start（launchd の instance）」「center を起動した」）。手で `launchctl` を打つ必要は無い。
- 既に動いている時に開いても何も起きない（log に「launchd の instance が動いている。任せて終わる」）。
- 設定の port に別の center（desktop の center など）が居る時は、起こさずに終わる（log に「port … に center が居る。起こさずに終わる」）。その center を止めてから、もう 1 度開く。
- kickstart が出来なかった時は、理由が log に出て、開いた instance が自分で center を動かす（launchd の再起動は効かない形。次の login からは launchd の instance が動く）。
- login 項目で OFF にしている・承認待ちの時は、開いた instance が自分で center を動かす（今までどおり）。

## center を更新する（(b)）

常駐の center は自動では更新されない。menu bar か desktop で押した時だけ、新しい版に入れ替わる。この機能が入る前の版からの最初の 1 回は、今までどおり手で入れ替える。

1. menu bar の bantou-center の「center を更新」>「更新を確認」を押す（この時だけ GitHub に聞く）。menu を開き直すと、「最新」に版と確認した時刻が出る。調べられなかった時は、そこに理由が出る。
2. 新しい版が在れば「X.Y.Z に更新…」が押せる。押すと確かめの画面が開く。まだ何も変わらない。
3. Mac の名前、今の版 → 新しい版、作業中の session を見て、「更新する」を押す。**全 session が止まって戻る**（約 40 秒。`--continue`）。作業中の session が在る時と、確かめられない時は、「作業中の session が止まってよい」を入れるまで押せない。「やめる」なら何も変わらない。
4. center を止める前に、配布物（sha256・署名・版）と今の状態を検査する。通らなければ center は止めない。入れ替えた後に新しい版が使えなければ、前の版に自動で戻す。

desktop からの依頼は、つないでいる center を通って、その center の Mac の bantou-center に届く。入れ替えの中身は同じ。

### 結果の見方

menu bar の「center を更新」の一番下の「最後の更新」に出る。次の更新まで残る。

| 「最後の更新」 | `status.json` の `state` | する事 |
|---|---|---|
| 成功 X.Y.Z | `succeeded` | 無し。理由の文が付いていれば、それに従う |
| X.Y.Z への更新の途中（段階） | `downloading`・`checking`・`staging`・`stopping`・`replacing`・`starting`・`verifying`・`rolling_back` | 待つ |
| 失敗 X.Y.Z（理由） | `failed` | 理由を直して、もう 1 度更新する |
| 失敗 X.Y.Z。前の版に戻した（理由） | `rolled_back` | 前の版で動いている。理由を見る |
| 失敗 X.Y.Z。前の版に戻せなかった（理由） | `rollback_failed` | 下の「手で戻す」 |
| 途中で止まった X.Y.Z（段階） | 途中の段階のまま、`pid` の process が居ない、または `updatedAt` が 10 分より古い | center が動いていれば、もう 1 度更新する。動いていなければ、下の「手で戻す」 |

file の置き場は `~/.local/share/bantou/center-update/`。`status.json` に、段階（`state`）、版（`from`・`to`）、時刻、理由（`message`）、始めた時に作業中だった session（`workingSessions`）が在る。menu では長い文を切るので、全文はここで見る。入れ替え役のした事は同じ場所の `log`、始めた事は `~/.local/share/bantou/center-app.log` に出る。

### 手で戻す（前の版に戻せなかった時・途中で止まった時）

center が動いていないと、menu bar も desktop も使えない。Terminal で行う。

1. どこで止まったかを見る: `cat ~/.local/share/bantou/center-update/status.json`。`pid` の process がまだ動いていれば（`ps -p <pid>`）、終わるまで待つ。
2. 今の app の版を見る: `/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' /Applications/bantou-center.app/Contents/Info.plist`。前の版（`status.json` の `from`）と同じなら、入れ替わる前に止まっているか、戻した app が起動していない。4 を飛ばす。違う時と、app が無い時は、前の版の app を用意する: 入れ替え役は、前の app を `~/.local/share/bantou/center-update/bak/<時刻>/bantou-center.app` に移している（時刻の一番新しい物。版が `from` と同じ事を、同じ command で確かめる）。無ければ、GitHub Releases の `v<前の版>` の dmg から `bantou-center.app` を取り出す。
3. 止まりかけの job を外す: `launchctl bootout gui/$(id -u)/jp.grrow.bantou-center`（「No such process」「Could not find service」なら、既に外れている）。
4. 今の app をよけて、前の版を置く:
   ```bash
   mv /Applications/bantou-center.app ~/.local/share/bantou/center-update/bantou-center.app.broken   # 無ければ飛ばす
   ditto <前の版の app> /Applications/bantou-center.app
   ```
5. 開く: `open /Applications/bantou-center.app`。app が自分で launchd に登録し直す（最大 約 81 秒）。`launchctl kickstart` は使わない（入れ替えた直後の job は、登録し直さないと起動しない）。
6. 確かめる: `launchctl print gui/$(id -u)/jp.grrow.bantou-center | grep -m1 state` が `running`、`curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:7910/graphql` が `401`（port を変えている時はその port）。session は `--continue` で戻る。

## (b) から (a) へ戻す

1. menu bar の bantou-center の「止める」（center が止まり、launchd は再起動しない）。次の login で起動させないなら、System 設定 > 一般 > ログイン項目で bantou-center を OFF にする。
2. desktop で「center を起動する」を ON にして保存する（OFF で使っていた時）。ON のまま `attached` で使っていた時は、desktop を起動し直す（待っても desktop は自分の center を起こさない）。

(b) の間に center の画面から変えた設定（session・全 session 共通の設定）は状態の置き場に在るので、そのまま (a) でも効く。`center-server.json` にだけ書いた項目（`keyRanges` など）は (a) では使われない。

## 別の PC の desktop からつなぐ

1. center の host で、menu bar「設定」を開き、「鍵を渡す IP の範囲」に、つなぐ PC の IP か範囲を足す（1 行に 1 つ。例: `127.0.0.1` と `192.168.1.0/24`）。「保存して center を起動し直す」を押す。
2. つなぐ PC の desktop の設定で「center を起動する」を OFF にし、「server の center に接続」の IP に center の host の IP を入れて保存する。port は center 側で 7910 から変えた時だけ入れる。
3. 初めてつないだ時に center が鍵を渡し、desktop が覚える。保存先は `~/Library/Application Support/jp.grrow.bantou/settings.json` の `centerKeys`（平文。自分の center の token と同じ file）。鍵を返す command は無く、設定画面にも出さない。範囲の外だと、設定画面と center の状態画面に「center が鍵を渡さない」と理由が出る（center の側で範囲を直した後は、理由の横の更新ボタンか設定の保存で、すぐ取り直す）。
4. 鍵を受け取った後は、IP の欄を範囲の外の物（例: Tailscale の `100.x.y.z`）に替えても、同じ center ならその鍵で入れる（鍵は IP でなく設定の server に結び付けて覚える）。範囲の外からは鍵を受け取れないので、最初は範囲の内の IP（例: LAN の `192.168.1.200`）でつなぐ。別の center の IP に替えると、その center の範囲の内でだけ鍵を取り直し、前の鍵と置き換える。

以前の版の「接続設定の貼り付け」（URL + token）は、保存済みの物も新しく貼る物も今までどおり動く。IP と両方がある時は IP の方につなぐ。

## 接続設定の IP と worker の宛先は別になった（protocol 2.1.0）

以前は、設定画面の「接続設定の IP」（center の設定の `publicHost`）1 個が、別の PC の desktop 用の接続先と、server の worker が状況を書き込む宛先（launch の `ws`）の両方を兼ねていた。server ごとに届く network が違うと、届かない server では worker が動いていても「止まっている」に見えた。

| 事 | 今の形 |
|---|---|
| 別の PC の desktop・MCP client の接続先 | 今までどおり、設定画面の「接続設定の IP」（snippet の host）と、`center-server.json` の `keyRanges` |
| worker が状況を書き込む宛先 | center が自分の interface の address を全部、候補として server に知らせる（launch の `center` と `center-info`）。server は全部へ同時に繋ぎ、届いた 1 個を使う。設定は要らない |
| center の IP が変わった・後から network が上がった | center が 5 秒の見直しで気付き、控え（`remotes.json`）に在る server へ知らせ直す。動いている worker は次の繋ぎ直しから新しい宛先を使う。center を起動し直す必要は無い |
| `publicHost`（`center.json` / `center-server.json`） | 「手で足す候補」。在れば候補の先頭に足される（NAT の外側の address や DNS 名を書ける）。無くても動く。今の desktop は「接続設定の IP」をここに書くので、その IP が候補の先頭に入る（他の候補も一緒に渡る） |
| 旧い server（npm `bantou` が protocol 2.0.0 の版） | 候補を読まず、launch の `ws` 1 個にだけ書く。その host は `publicHost` が在ればそれ、無ければ候補の先頭（LAN の address が先）。旧い server に届かない時は、server を更新するか、`publicHost` に届く address を書く |

届いているかの見方:

- center の log（`center-logs/center.log`）: `center-info を送る（起動時）: hosts=[…] port=…` に候補が出る。worker が繋ぐと `worker ws: 接続 local=<受けた address> from=<server の address>`。
- server の log（`server.log`）: `center の居場所を覚えた: center=… hosts=[…] port=…`、`tracker: ws が開いた: ws://<host>:<port>/ws/worker?***`。届かない時は `tracker: center の候補の全部に繋げない: …` と `center-info を聞いた（候補の全部に繋げない）`。
- 届かない事は log にだけ出る（画面の「止まっている」は、1 回も届いていない事と区別しない）。

## 確かめる事（実機。利用者の session を支えている Mac では、止めてよい時に）

- [ ] `bantou-center.app` を起動して、`center-app.log` に「launchd の登録の状態」「center を起動した」が出る。`launchctl print gui/$(id -u)/jp.grrow.bantou-center` に job が在る。
- [ ] 初回（未登録）: Finder から起動した instance が「launchd に登録した」の後に「…任せて終わる」と書き、launchd の instance が「start（launchd の instance）」を書いて center を起こす（0.1.69 までは、launchd の instance が single-instance の確認で `start` の前に終わる事が在った。mac200 の 2026-11-24 の log）。
- [ ] menu bar「止める」の後に `bantou-center.app` を開くと、「launchctl kickstart で起こした」「start（launchd の instance）」「center を起動した」が出て、center が 1 つだけ動く（`pgrep -fl bantou-center`）。動いている時にもう 1 度開いても増えない。
- [ ] 上の移行の 3〜5 を通し、`center-server.json` に引き継いだ項目が入り、desktop の session 一覧が切り替えの前と同じに出る。session が `--continue` で戻る。
- [ ] 「center を起動する」ON のままの desktop が `attached` になり、設定画面に説明が出て、port などの欄が無効になる。menu bar「止める」の後、状態に「つないでいた center が居ない」と出て、desktop は自分の center を起こさない。bantou-center を起動し直すと、そのままつながる。
- [ ] desktop を強制終了して（center が残る）すぐ起動し直した時、残った center が終わった後に desktop が自分の center を起こす。
- [ ] menu bar「設定」で window が前面に出て、文字の入力（日本語を含む）と貼り付け（⌘V）が出来る。Dock には出ない。window を閉じても center は動いたまま（`pgrep -fl bantou-center`）。もう 1 度「設定」を押すと開き直る。
- [ ] 設定の画面で「保存」: `center-server.json` の該当の key だけが変わり（他の key・順はそのまま、mode は 600）、「反映には center の起動し直しが要る」と出る。入力の誤り（port に 0 など）は項目の下に理由が出て、file は変わらない。
- [ ] 設定の画面で「保存して center を起動し直す」: 確認が 1 回出る。押すと `center-app.log` に「center を起動し直す」「center を止める」「center を起動した」が出て、app（menu bar の項目）は残り、center の pid が変わり、session が `--continue` で戻る。launchd は app を起こし直していない（log に `start` が増えない）。
- [ ] 別の PC の desktop から IP でつなぎ、`keyRanges` の中なら鍵を取ってつながる。外なら理由が出る。
- [ ] logout / login・Mac の再起動の後に center が起動し、claude の認証が通る（login keychain）。
- [ ] `bantou.app` を更新（updater）しても (b) の center が止まらない。`bantou-center.app` は updater では更新されない（cask の upgrade で入れ替わる）。入れ替えの後、menu bar「止める」→ 起動で新しい版になる。
- [ ] bantou-center.app からの LAN 宛ての接続（remote の server・broker）が通る（Local Network の許可。`docs/ops/desktop-signing.md`）。
- [ ] menu bar「center を更新」: 開いただけでは「最新: 未確認」のまま。「更新を確認」の後に開き直すと、版と時刻が出る。network を切って押すと、理由が出て center は動き続ける。
- [ ] 「X.Y.Z に更新…」で確かめの画面が前面に出て、Mac の名前・版・作業中の session が合っている。作業中の session が在る時は、checkbox を入れるまで「更新する」を押せない。「やめる」で何も変わらない。
- [ ] 「更新する」で center が止まり、新しい版で戻り、session が `--continue` で戻る。menu bar の「最後の更新」が「成功」になる（入れ替え役が app の停止に巻き込まれない。新しい app が launchd の instance として動く: log に「start（launchd の instance）」）。

## JAI の SDK（app・server を上げた後）

- app（`bantou-center.app`）にも server の npm package にも、JAI の SDK は入らない。**app・server を上げた後に、JAI を使う host で SDK を置く**（`node packages/agent-bridge/scripts/jai/sdk.mjs`。手順は `jai-setup.md` の 3 節）。置くまで JAI だけが「SDK がこの host に置かれていません」で使えない（ほかは普通に動く）。置いた後の center の起こし直しは要らない。
- 0.1.121 までの app に入っていた addon は、新しい版では使わない。旧い app からの更新では、この 1 手が要る。
