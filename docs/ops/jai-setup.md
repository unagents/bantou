# JAI を別のマシンで使えるようにする手順（tokenbox で認証を置く）

bantou の JAI agent を、認証がまだ無いマシンで使えるようにする。上から順に行う。session（agent）が自分で行える。人への依頼は要らない。

最終更新: 2026-12-21。

## 0. 先に知っておく事

- 要る物は 1 つ: **認証の file 2 件**。center が動くマシンの、center を動かす利用者の HOME に置く（2 節）。
- **橋の実行 file `jai-host` は要らなくなった。** bantou は jai-tui の SDK（非公開の package `@jai-tools/agent-sdk`。native addon と ts）を module として読む。**SDK は bantou の配布物（app・npm の package・binary）に入らない。** JAI を使う host ごとに、置き場 `${JAI_SDK_HOME:-${XDG_DATA_HOME:-~/.local/share}/bantou/jai-sdk}/<版>/`（env `JAI_SDK_HOME` は絶対 path の時だけ効く。実行時も `sdk.mjs` も同じ順で見る。`sdk.mjs --dest` は置く時だけの指定で、実行時には伝わらない）へ `packages/agent-bridge/scripts/jai/sdk.mjs` で置く（3 節）。置くまで、その host の JAI だけが理由つきで選べない（ほかは普通に動く）。前に置いた `jai-host` は使われない。
- この形は、SDK を読む修正が入った版（0.1.115 より後の版）から。0.1.115 までの版は `jai-host` を使う（その手順は、この file の git の履歴に在る）。
- 認証は tokenbox の store に入れてある。store の URL と key 名は vault の対応表（`99_System/tokenbox-usage.md` の「JAI の認証 1/2」「JAI の認証 2/2」の行）に在る。**この repo は公開なので、key 名と値をこの repo・log・報告に書かない。** 下の command は対応表から読み、画面に出さない。
- 1 節の道具のうち `cargo`（rustc）は、`jai-host` の build の為の物だったので、もう要らない。1 節で `cargo` だけが無い・古いと出た時は、入れずに先へ進む。
- 各 block はそれだけで動く（変数を block の間で引き継がない）。`NG:` が出たら、そこで止めて行を読む。

## 0.1 この手順が前提にする互換性

bantou は `@jai-tools/agent-sdk` を公開の依存に書かず、`packages/agent-bridge/scripts/jai/sdk.lock.json` に 1 つの版と SHA-256 で固定する（2026-12-25 時点は 0.10.2）。取り方は `docs/ops/release.md` の 1.4 節、版の上げ方は 1.5 節（1.5 節の block が自動で上げるのは 0.2.x の中だけ。0.10.2 へは手で固定を替えた）。bantou は橋の frame・hello・`protocolVersion` を自分では持たない（SDK の中の事）。

| 前提 | bantou の側の根拠 | 崩れた時の出方 |
|---|---|---|
| A. 固定した版の SDK の tgz が、取得元（公開 repo に書かない。env `BANTOU_JAI_SDK_REPO`、または `${XDG_CONFIG_HOME:-~/.config}/bantou/jai-sdk-source` の 1 行 `owner/name`）の Release に在り、置く利用者の `gh` の認証で読める（または、同じ SHA-256 の tgz が手元に在る） | `packages/agent-bridge/scripts/jai/sdk.lock.json`、`packages/agent-bridge/scripts/jai/sdk.mjs` | `sdk.mjs` が置けずに止まる |
| B. package の `native/` に、対象の OS・CPU の addon（`jai-addon.<os>-<cpu>.node`。darwin/linux × arm64/x64）が入っている | `packages/agent-bridge/src/plugins/jai/sdk.ts`（addon が無ければ「置き場が壊れている」、対象外の OS・CPU なら「使えない」と答える） | 3 節の確かめで出る |
| C. SDK の口（`query()` と渡す options、event、道具の許可の問い）の型と意味が保たれる | `packages/center/src/agents/jai/session-child.ts`・`sdk-types.ts`（使う分だけの自前の型）、`packages/center/scripts/jai-sdk-check.ts`、center の test | `jai-sdk-check.ts` か test が落ちる（center の typecheck は SDK を見ないので落ちない）。型に出ない意味の変化は、6.1 節の確かめで出る |
| D. 認証は Project の鍵（project `jai`）で、`JAI_PROJECT_API_KEY` か `~/.config/jai-tui/project.json`（`apiKey`）に在る（SDK 0.2.0 から。個人の認証の file 2 件は使われない） | この手順の 2 節の冒頭の注、`packages/agent-bridge/src/plugins/jai/plugin.ts` の `jaiProjectKeyPlace` | probe が `auth_missing` と答える。鍵が在って使えない時は、起動の時の SDK の error になる（実 JAI では未確認） |

- A は SDK を置く host（JAI を使う host。3 節）、B・D は JAI を動かす host、C は 1.5 節で版を上げる時の話。release を流す Mac は、1.5 節の版上げの確かめの外では SDK を取らない・置かない（`docs/ops/release.md` の 0・1.4 節）。
- C が崩れた版が出た時: 固定を上げずに今の版のまま出す（`docs/ops/release.md` の 1.5 節の block が、型の確かめか test が落ちた時に固定を戻す）。崩れた版と中身は `docs/jai-integration-handoff.md` に書く。
- 0.3.0 以上へ上げる時は、中身を見てから `packages/agent-bridge/scripts/jai/sdk.lock.json` を手で書き換える（1.5 節の block は上げない）。

## 1. 道具を確かめる

```bash
# jai-setup: tools
(
PATH="$HOME/.cargo/bin:$PATH"
for c in git curl base64 tokenbox cc cargo; do printf '%s=%s\n' "$c" "$(command -v "$c" || echo 無い)"; done
cargo --version
)
```

「無い」が出た物だけ入れる。

- `tokenbox`: 下の block（macOS・Linux、x86_64 / aarch64）。release の binary を SHA256SUMS で照合してから `~/.local/bin` に置く（別の場所は `TB_DEST`）。brew は使わない（mac200 では login shell が Intel 用の `/usr/local/bin/brew` を拾い、`brew install unagents/tap/tokenbox` が通らなかった）。

```bash
# jai-setup: tokenbox
(
set -u
V=0.1.1; DEST=${TB_DEST:-$HOME/.local/bin}
case $(uname -s) in Darwin) OS=apple-darwin;; *) OS=unknown-linux-gnu;; esac
T=$(uname -m | sed 's/arm64/aarch64/')-$OS; N=tokenbox-v$V-$T.tar.gz; W=$(mktemp -d) || exit 1
U=https://github.com/unagents/tokenbox/releases/download/v$V
curl -fsSL -m 120 -o "$W/$N" "$U/$N" || { echo "NG: $N を取得できない"; exit 1; }
WANT=$(curl -fsSL -m 60 "$U/SHA256SUMS" | awk -v n="$N" '$2==n || $2=="*"n {print $1}')
GOT=$( (shasum -a 256 "$W/$N" 2>/dev/null || sha256sum "$W/$N") | cut -d' ' -f1)
[ -n "$WANT" ] && [ "$WANT" = "$GOT" ] || { echo 'NG: sha256 が合わない。置いていない'; exit 1; }
tar -xzf "$W/$N" -C "$W" && F=$(find "$W" -name tokenbox -type f | head -1) && [ -n "$F" ] && mkdir -p "$DEST" && install -m 755 "$F" "$DEST/tokenbox" || { echo 'NG: 展開できない'; exit 1; }
echo "ok: $DEST/tokenbox $("$DEST/tokenbox" --version 2>&1 | head -1)"
)
```

- `~/.local/bin` が PATH に無い時は、block を流す shell で `export PATH="$HOME/.local/bin:$PATH"` をしてから 2 節へ進む。

- `cargo`（無い、または 1.88 より古い）: `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal`（`~/.cargo/bin` に入る）。1.88 は `v0.1.12` の `jai-host` の `rust-version`。
- `cc`: macOS は Xcode の command line tools、Linux は distro の C の compiler（Ubuntu なら `build-essential`）。cmake は要らない（macOS で cmake 無しで通った）。

## 2. 認証を置く（tokenbox）

> **SDK 0.2.0 から（Issue #117、2026-12-22）: 認証は Project の鍵（project `jai`）だけ。** SDK は `JAI_PROJECT_API_KEY`、無ければ `${XDG_CONFIG_HOME:-~/.config}/jai-tui/project.json`（`{"apiKey": "..."}` だけの JSON。file は 600）、無ければ旧 jai-studio の設定の profile `jai`（env が production の時だけ）の順で読む。上位が在って空・崩れている時は下位へ落ちない。個人の認証（`credentials.enc`・`secret.key`・`JAI_API_KEY`・`JAI_USER_ID`）は使われない。下の block（個人の認証の file 2 件を置く）は 0.1.x の時の手順で、0.2.0 の SDK では JAI を使えるようにならない。Project の鍵を tokenbox から配る手順はまだ無い（未作成・未確認）。鍵は管理者から受け取り、center を動かす利用者の HOME の `project.json` か center の環境変数に置く。値はこの repo・log・報告に書かない。

```bash
# jai-setup: creds
(
set -u; umask 077
RAW=http://192.168.1.202/gitea/obsidian/vault/raw/branch/main/99_System/tokenbox-usage.md
T=$(curl -fsS -m 20 "$RAW") || { echo 'NG: 対応表を読めない'; exit 1; }
URL=$(printf '%s\n' "$T" | grep -m1 -o 'http://[^` ]*tokenbox-store\.git')
key() { printf '%s\n' "$T" | awk -F'|' -v p="$1" 'index($2,p){print $4}' | grep -o '`[^`]*`' | tr -d '`' | head -1; }
N1=$(key 'JAI の認証 1/2'); N2=$(key 'JAI の認証 2/2')
[ -n "$URL" ] && [ -n "$N1" ] && [ -n "$N2" ] || { echo 'NG: 対応表から store の URL か key 名を読めない'; exit 1; }
C=${XDG_CONFIG_HOME:-$HOME/.config}/jai-tui; D=${XDG_DATA_HOME:-$HOME/.local/share}/jai-tui
mkdir -p "$C" "$D" && chmod 700 "$C" "$D"
tokenbox -q "$URL" get "$N1" | base64 -d > "$C/credentials.enc.new"
tokenbox -q "$URL" get "$N2" | base64 -d > "$D/secret.key.new"
S1=$(wc -c < "$C/credentials.enc.new" | tr -d ' '); S2=$(wc -c < "$D/secret.key.new" | tr -d ' ')
if [ "$S1" -lt 100 ] || [ "$S2" != 32 ]; then rm -f "$C/credentials.enc.new" "$D/secret.key.new"; echo "NG: 取り出した大きさが合わない（credentials=$S1 secret=$S2）。今の file は変えていない"; exit 1; fi
TS=$(date +%Y%m%d-%H%M%S)
for f in "$C/credentials.enc" "$D/secret.key"; do [ -e "$f" ] && ! cmp -s "$f" "$f.new" && cp -p "$f" "$f.bak-$TS"; done
mv -f "$C/credentials.enc.new" "$C/credentials.enc" && mv -f "$D/secret.key.new" "$D/secret.key" && chmod 600 "$C/credentials.enc" "$D/secret.key"
echo "ok: credentials.enc $S1 byte / secret.key $S2 byte"
)
```

- 置き場所: `~/.config/jai-tui/credentials.enc` と `~/.local/share/jai-tui/secret.key`（dir は 700、file は 600）。JAI の SDK と `jai-tui` はこの 2 件を組で読む。
- **center を動かす利用者の HOME に置く。** JAI の SDK は center の子 process の中で動き、その利用者の HOME の 2 件を読む。ssh の利用者と center の利用者が違うマシン（mac200 は ssh が `claude-cli`、center が `koube`）では、この手順の block を center の利用者で流す（block を file に抜き出し、`sudo -n -H -u <利用者> bash -s < <file>`）。流す前に、その shell の `echo $HOME` が center の利用者の HOME かを見る。別の HOME に置くと、bantou で「start: internal 資格情報がない」と出る。
- 取得は無認証（対応表も store も読める）。Gitea の token は要らない。
- そのマシンに既に別の認証が在った時は、中身が違う物だけ `*.bak-<日時>` に控えてから置き換える。戻す時は控えを元の名前へ戻す。
- SDK 0.2.0 は `JAI_API_KEY`・`JAI_USER_ID` を認証に使わない（上流 v0.2.0 の `packages/io/src/project_key.rs` の読み順による。実 JAI では未確認）。

## 3. SDK を置く（JAI を使う host で、app を上げるたびに確かめる）

app・server を上げた後に行う。SDK は成果物に入らないので、置くまでその host の JAI だけが使えない。**0.1.121 までの app から上げた host は、app の中に在った SDK を新しい版では使わないので、上げた後に必ずこの節を行う。** JAI が使えない時の理由の文（画面と log）は、置けば直る物（無い・版違い・壊れ）なら「手順は docs/ops/jai-setup.md の 3 節」とこの節を指す。

取得元の設定（`sdk.mjs` が gh の認証で Release から取る時だけ要る。`--tgz` で手元の tgz から置く時は要らない）。次のどちらか 1 つ。両方在れば環境変数が先に効く。値（`owner/name`）は管理者から受け取り、この repo・log・報告に書かない。

- 環境変数 `BANTOU_JAI_SDK_REPO` に `owner/name`（例: center・server を起こす shell の env）。
- 設定 file `${XDG_CONFIG_HOME:-~/.config}/bantou/jai-sdk-source` の 1 行目に `owner/name`（`XDG_CONFIG_HOME` は絶対 path の時だけ効く。無ければ `~/.config`）。

どちらも無いと `sdk.mjs` は「SDK の取得元が未設定」と、書く場所（環境変数の名前と設定 file の path）を示して止まる。形が `owner/name` でなければ、値を出さずに止まる。置く利用者の `gh` がその Release を読める事も要る（0.1 節の A）。

```bash
# jai-setup: addon
node packages/agent-bridge/scripts/jai/sdk.mjs check                      # 置いてあるか（repo の無い host は sdk.mjs と sdk.lock.json の 2 file を置いた dir で流す）
node packages/agent-bridge/scripts/jai/sdk.mjs                            # 置く（gh の認証で取る）。手元の tgz なら --tgz <file>
ls "${JAI_SDK_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/bantou/jai-sdk}/"   # <版> の dir が在る事
```

- `JAI_SDK_HOME` で SDK を置いた時は、center・server を動かす service（launchd など）の env にも同じ `JAI_SDK_HOME` を入れる（入れないと実行時は既定の置き場を見る）。
- `jai-sdk: OK（… を置いた）` が出れば済み。center の起こし直しは要らない（次に agent の一覧を開いた時に使えると読む。画面を開き直す）。
- 置いた SDK は版ごとに残る。前の版を消すのは `--prune` を付けた時だけ。
- SDK を読む順は `packages/agent-bridge/src/plugins/jai/sdk.ts`: env `JAI_SDK_DIR` > 置き場 > 開発用の repo の `.jai-sdk/<版>/`。addon は 設定の path > env `JAI_ADDON_PATH` > その SDK の `native/`。0.1.121 までの app の `Contents/Resources/jai-sdk/` の addon は使わない（SDK の code と版が揃わない）。
- 理由の文（画面と log）: 「SDK がこの host に置かれていません」→ 上を流す（取得元が未設定ならその設定から）。「版が違います」→ 固定の版を置き直す。「この OS・CPU では使えません」→ 対象外（macOS・Linux の arm64/x64 のみ）。「壊れているか途中で止まっています」→ 置き直す（完了の印が無い置き場は無いのと同じ）。

## 4.（欠番）

`jai-host` を PATH に置く段は無くなった。

## 5. 確かめる

```bash
# jai-setup: creds-check
ls -l "${XDG_CONFIG_HOME:-$HOME/.config}/jai-tui/credentials.enc" "${XDG_DATA_HOME:-$HOME/.local/share}/jai-tui/secret.key" | awk '{print $1, $5, $NF}'
```

- 2 行とも `-rw-------` で、`secret.key` は 32 byte。center を動かす利用者で流す。
- 起動と会話まで通るかは、6.1 節の script で確かめる（画面は要らない）。

## 6. bantou で使う

- bantou の desktop は 0.1.113 以降（JAI を agent の種類に選べる版）。
- 0.1.114 より後の版では、JAI の設定は model だけ（ほかの agent と同じ）。会話する JAI の agent は jai-tui の既定の agent に固定で、Studio の project は渡さない（利用者の key で話す）。0.1.113・0.1.114 で保存した `agent`・`project` は読まれない（見直しと cleanup は `docs/ops/jai-agent-cleanup.md`）。
- 道具の許可: JAI を auto で動かす修正が入った版では、session の `permissionMode` が `auto`（省略時の既定）か `bypassPermissions` の時、center が道具の許可の問いに broker へ問わずに許可で答える。ほかの mode の時は broker に問う。マシンの側で足す設定は無い。
- agent の追加で JAI が選べないと出る時は、出た理由を読み、3 節で SDK を置き直してから見る（起こし直しは要らない）。

### 6.1 bantou の中で JAI を 1 回起動して確かめる（画面なし。作業する session が自分で流す）

**この確かめは、手順を流している session が下の block で行う。利用者に画面の操作を頼まない。誰が行うかを質問しない。**

- script（`packages/center/scripts/jai-verify.mjs`）が、動いている center へ繋ぎ、JAI の session を 1 つ作り、1 回話し、返事を見て、その session を消す。
- center の鍵は、script が center の利用者の `~/.local/share/bantou/center.json` から読む。表示しない。この読み取りはこの手順の決まった動きで、許可を取り直さない。鍵を手で取り出したり、API を手で呼んだりしない。
- 流す場所: center が動いているマシンの、bantou の repo の root（この file が在る clone）。
- 流す利用者: center を動かす利用者。ssh の利用者と違うマシンでは `CENTER_USER` で指す（mac200 は `CENTER_USER=koube`。`sudo -n` が通る）。
- 要る物: node 18 以降（block が `/opt/homebrew/bin/node` → `/usr/local/bin/node` → PATH の順で探す）。npm の package は要らない。
- 後に残る物: JAI の agent の行が無かった時に作る 1 行（画面で JAI を選ぶ時に使う。消さない）と、center の log の行。session と一時の directory は消える。

```bash
# jai-setup: verify
(
set -u
R=$(cd "${BANTOU_REPO:-$PWD}" && pwd); S=$R/packages/center/scripts/jai-verify.mjs
[ -f "$S" ] || { echo "NG: $S が無い（bantou の repo の root で流すか、BANTOU_REPO で指す）"; exit 1; }
N=; for c in /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node)"; do [ -x "$c" ] && [ "$("$c" -p 'Number(process.versions.node.split(".")[0])>=18' 2>/dev/null)" = true ] && { N=$c; break; }; done
[ -n "$N" ] || { echo 'NG: node 18 以降が無い'; exit 1; }
U=${CENTER_USER:-$(id -un)}
cd /  # sudo で替わった利用者が repo の directory を読めないと node が落ちる（EACCES: uv_cwd）。script は標準入力から渡すので cwd は問わない
if [ "$U" = "$(id -un)" ]; then "$N" --input-type=module - --timeout 180 < "$S"; else sudo -n -H -u "$U" "$N" --input-type=module - --timeout 180 < "$S"; fi
echo "exit=$?"
)
```

mac200 では、頭に `CENTER_USER=koube` を付けて流す（`export CENTER_USER=koube` をしてから block を流す）。

結果の読み方:

- 末尾が `jai-verify: RESULT: OK` と `exit=0`: 確かめは済み。bantou の center で JAI が起動し、返事を返した。これで終わり。画面での確かめは足さない。
- `exit=2`: 確かめは通ったが、session が残った。出力に出た session 名で、block の `--timeout 180` を `--delete <session 名>` に替えて 1 回流す。
- `exit=1`: `jai-verify: NG:` の行の理由で、下の表の手を 1 回だけ打ち、block を流し直す。

| `NG:` の理由 | 次の手 |
|---|---|
| `資格情報がない`（0.1.x の SDK の時） | 2 節の block を center の利用者で流し直す（HOME がその利用者の物かを見る）。0.2.0 の SDK では、2 節の冒頭の注の Project の鍵を確かめる |
| `JAI の SDK がこの host に置かれていません`・`JAI の SDK の版`・`壊れている` | 3 節を流す（`node packages/agent-bridge/scripts/jai/sdk.mjs`）。置いた後の起こし直しは要らない。**release をする session は 3 節を流さない**（SDK を取らない・置かない。出力を報告して終える。`docs/ops/release.md` の 0・1.4 節） |
| `addonを読み込めない`（`dlopen(` … `have different Team IDs`） | center の app の署名に `disable-library-validation` の entitlement が無い（0.1.116 以前。自己署名の app は、別署名の addon を hardened runtime の library validation が断る）。マシン側で直す手は無い。0.1.117 以降へ上げてから流し直す（直しは `desktop-signing.md` の 10 節） |
| `agent の種類に jai を持たない` | center（desktop）の版が古い。0.1.113 以降へ上げてから流す |
| `center の config を読めない` | `CENTER_USER` が center の利用者かを見る。center が 1 回も起きていないマシンでは、この確かめは対象外 |
| `center に繋がらない` | center が動いていない。release の入れ替えの直後なら 60 秒待って流し直す |
| `center が鍵を断った（401）` | 60 秒待って流し直す（center の起こし直しの途中） |
| この script が答えない問いが出た・起動や返事が時間切れ | そのまま流し直す |

- 表の手を打っても通らない時、表に無い理由の時: **質問をせず**、block の出力の全文と、center の log（`~/.local/share/bantou/center-logs/` の中の `jai` を含む末尾 20 行）を報告に書いて、この確かめを「通らなかった」で終える。release の他の段は止めない・取り消さない。

## 7. 認証を入れ直した時（登録する側のマシン）

Personal API key を発行し直した時・`jai-tui --login` をし直した時は、その認証を持つマシンで、同じ key 名へ 2 件とも入れ直す。その後、使う各マシンで 2 節を流し直す。`register` は store へ push するので、Gitea の認証（対応表の `claude.cli` の token）が要る。

```bash
(
set -u
RAW=http://192.168.1.202/gitea/obsidian/vault/raw/branch/main/99_System/tokenbox-usage.md
T=$(curl -fsS -m 20 "$RAW") || exit 1
URL=$(printf '%s\n' "$T" | grep -m1 -o 'http://[^` ]*tokenbox-store\.git')
key() { printf '%s\n' "$T" | awk -F'|' -v p="$1" 'index($2,p){print $4}' | grep -o '`[^`]*`' | tr -d '`' | head -1; }
base64 < "$HOME/.config/jai-tui/credentials.enc" | tr -d '\n' | tokenbox -q "$URL" register "$(key 'JAI の認証 1/2')" --stdin >/dev/null
base64 < "$HOME/.local/share/jai-tui/secret.key" | tr -d '\n' | tokenbox -q "$URL" register "$(key 'JAI の認証 2/2')" --stdin >/dev/null
)
```

## 8. 確かめた事・確かめていない事（2026-12-19、MacBook-Pro2023、arm64）

確かめた事:

- store への登録と取り出し: `register` の後、`get` → `base64 -d` で戻した 2 件は、元の file と sha256 が合った（275 byte と 32 byte、mode 600、dir 700）。
- 対応表（raw の URL）と store は、認証なしで読めた。
- `v0.1.12` と `v0.1.11` の `cargo build --locked --release -p jai-host` は rustc 1.98.1・cmake 無しで通り、出来た binary は bantou の `jaiHostVersion`（hello の往復）に `0.1.0` で答えた。
- この doc の block を file から抜き出して流した: 認証の配置（一時の HOME へ 3 回。同じ中身なら控えを作らず、違う中身なら控えを 1 件作る）。
- 3 節の block は、`JAI_TUI_REF` 無しで GitHub の latest の release と同じ tag（`v0.1.12`）を選び、一からの取得と build（43 秒。待ちは 10 秒刻み）、置く、hello まで通った。
- git の設定と認証を全部切った環境で、3 節の block が tokenbox の token だけで tag の一覧と取得を通した。`JAI_TUI_REF=v0.1.11` の指定と、同じ dir での最新の tag への切り替えも通った（`.git/config` に認証は残らない）。
- `v0.1.13`（`8df0e7d`、2026-12-19 夜）: `v0.1.12` との差に `packages/sdk/host` と `docs/sdk` の変更は無い（io 側で、道具と MCP の子 process を端末から切り離す変更が入った）。`cargo build --locked --release -p jai-host` は通り、center と同じ hello に `ok: true`・`protocolVersion` 1・`hostVersion` 0.1.0 で答えた（MacBook-Pro2023）。mac200 に置いてある `jai-host` も同じ hello に同じ返事を返した（どの tag の build かは確かめていない）。`v0.1.13` の build で会話を流す事はしていない。
- mac200（2026-12-19、arm64、center の利用者 `koube`）: 2 節の block を file から抜き出して `koube` で流し、置いた 2 件はこの Mac の file と sha256 が合った（275 byte と 32 byte、mode 600）。同じ利用者で 5 節の `start` と同じ frame を流し、`"ok":true` と `sessionId` が返った。`tokenbox` と `jai-host` は `~/.local/bin` に既に在った物を使った。置く前は、bantou で「start: internal 資格情報がない」と出ていた。

- mac200（2026-12-19 22:26 JST、center の利用者 `koube`、動いている center は port 7910）: 6.1 節の script を `koube` で標準入力から流し、`RESULT: OK`・exit 0 だった（起動は `connected`、返事は「OK」、session は消えて `sessions.json` に残らない）。node は `/opt/homebrew/bin/node`（`/usr/local/bin/node` は v16 で使えない）。同じ script は、偽の橋を付けた手元の center でも、file から流す形と標準入力から流す形の両方が通った。 6.1 節の block そのもの（`cd /` を足した後の物）も、mac200 の `claude-cli` で `CENTER_USER=koube` を付け、`claude-cli` だけが読める directory を cwd にして流し、`RESULT: OK`・`exit=0` だった（session は残らない）。`cd /` を足す前の block は、同じ形で node が `EACCES: uv_cwd` で落ちた。

- SDK への載せ替え（2026-12-20、MacBook-Pro2023）: center の typecheck と test の全件は fail 0。`build:bin` は addon と `jai-addon.version` を binary の隣へ写した。`tauri build` で出来た app の `Contents/Resources/jai-sdk/` は、この Mac では見ていない（GitHub Packages を読める token がこの Mac に無く、release の dry-run を流せない）。

確かめていない事:

- Linux でこの手順を通す事。mac200 では 2 節と 5 節の `start` だけを流した（1・3・4 節は流していない）。
- bantou の画面を操作しての会話（6.1 節の script は画面を通さない）。mac200 以外のマシンで 6.1 節を流す事。
- `v0.1.12` より後の release でこの手順を通す事。前提 A・B が保たれているかは、その時の 3・5 節で分かる。
- rustup の入れ方（流していない）。1 節の tokenbox の block は、この Mac で一時の dir へ流しただけ（Linux と mac200 では流していない）。
