# JAI を別のマシンで使えるようにする手順（tokenbox で認証を置く）

bantou の JAI agent を、認証と橋（`jai-host`）がまだ無いマシンで使えるようにする。上から順に行う。session（agent）が自分で行える。人への依頼は要らない。

最終更新: 2026-12-19。

## 0. 先に知っておく事

- 要る物は 2 つ: **認証の file 2 件**と、**橋の実行 file `jai-host`**。どちらも center が動くマシン（bantou の desktop を動かすマシン）に置く。
- 認証は tokenbox の store に入れてある。store の URL と key 名は vault の対応表（`99_System/tokenbox-usage.md` の「JAI の認証 1/2」「JAI の認証 2/2」の行）に在る。**この repo は公開なので、key 名と値をこの repo・log・報告に書かない。** 下の command は対応表から読み、画面に出さない。
- `jai-host` は、2026-12-19 時点（jai-tui `v0.1.13`）では配布物に無い（release の tar.gz と Homebrew は `jai-tui` だけ）。非公開の repo `jai-tools/jai-tui` の source から build する。既定は**その時の最新の release の tag**で、版は固定しない。この手順が前提にする互換性は 0.1 節。
- desktop の release に `jai-host` は要らない（`docs/ops/release.md` の 0 節）。この手順は JAI agent を**動かす**マシンの用意。
- 各 block はそれだけで動く（変数を block の間で引き継がない）。`NG:` が出たら、そこで止めて行を読む。

## 0.1 この手順が前提にする互換性（jai-tui の版を固定しない理由）

3 節は、`jai-tools/jai-tui` の**その時の最新の release の tag**（`vX.Y.Z` の形で、版が最大の物）から build する。2026-12-19 時点では `v0.1.13`。版を固定しないので、手順が成り立つ条件を下に書く。どの版でも、A と B が保たれているかは 3 節の build と 5 節の hello で分かる。

| 前提 | bantou が求める根拠 | jai-tui 側の記述（`v0.1.12` で読んだ物） | 崩れた時の出方 |
|---|---|---|---|
| A. source に package `jai-host`（`packages/sdk/host` の bin）が在り、`cargo build --locked --release -p jai-host` で作れる | center は `jai-host` という名前の実行 file を探す（`packages/center/src/agents/jai/path.ts`） | **約束は無い。** `RELEASE.md` は「リリースでは jai-host の bin をビルドも添付もしない」と書く。SDK 自身は子 process の `jai-host` を使わない | 3 節が `BUILD_EXIT=0` にならない |
| B. 引数なしで起き、stdin・stdout の 1 行 1 JSON の frame で、hello に `protocolVersion` 1 で答える（`ok: true`、空でない `hostVersion`） | `path.ts` の `JAI_HOST_PROTOCOL_VERSION = 1`。`hostVersion` の値は条件にしない | `docs/sdk/contract-ipc.md` の 7 節「互換の規則（案）」: 同じ `protocolVersion` の中では任意項目の追加だけを行い、必須項目の追加・意味の変更・項目の削除は `protocolVersion` を上げる。**見出しは「案」で、確定した約束ではない** | 5 節の hello に `"ok":true` と `"protocolVersion":1` が出ない。bantou は「橋を話せない」と出す |
| C. hello の後の会話の frame も、`protocolVersion` 1 のまま意味が変わらない | bantou の JAI の driver（`packages/center/src/agents/jai/`） | B と同じ規則（案） | hello は通るが、JAI の agent と話すと error になる |
| D. 認証は `~/.config/jai-tui/credentials.enc` と `~/.local/share/jai-tui/secret.key` の組で、登録した時の形式のまま読める | この手順の 2 節の置き場所 | README に置き場所の記述が在る。形式を保つ約束は、読んだ範囲（README・`docs/sdk/`）には無い | hello では分からない。JAI の agent と話すと認証の error になる |

- jai-tui の release の版（0.1.12）と、hello の `hostVersion`（`v0.1.12` で build した物は 0.1.0）は別の番号。どちらの値も条件ではない。
- 最新の release で A か B が崩れた時: 最後に通った tag を `JAI_TUI_REF` で指して 3 節を流す（2026-12-19 に build と hello が通った物は `v0.1.13`・`v0.1.12`・`v0.1.11`）。崩れた前提と版は `docs/jai-integration-handoff.md` に書く。
- B が `protocolVersion` 2 以上だけになった時は、置き直しでは直らない。bantou 側（`path.ts` と driver）の対応が要る。
- jai-tui が `jai-host` を配布物に入れた時（release の tar.gz・Homebrew など）: 3 節の build の代わりにそれを使ってよい。条件は同じで、4 節のとおり login shell の PATH に在り、5 節の hello が通る事。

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

- 置き場所: `~/.config/jai-tui/credentials.enc` と `~/.local/share/jai-tui/secret.key`（dir は 700、file は 600）。`jai-host` と `jai-tui` はこの 2 件を組で読む。
- **center を動かす利用者の HOME に置く。** `jai-host` は center の子として動き、その利用者の HOME の 2 件を読む。ssh の利用者と center の利用者が違うマシン（mac200 は ssh が `claude-cli`、center が `koube`）では、この手順の block を center の利用者で流す（block を file に抜き出し、`sudo -n -H -u <利用者> bash -s < <file>`）。流す前に、その shell の `echo $HOME` が center の利用者の HOME かを見る。別の HOME に置くと、bantou で「start: internal 資格情報がない」と出る。
- 取得は無認証（対応表も store も読める）。Gitea の token は要らない。
- そのマシンに既に別の認証が在った時は、中身が違う物だけ `*.bak-<日時>` に控えてから置き換える。戻す時は控えを元の名前へ戻す。
- center の環境に `JAI_API_KEY` と `JAI_USER_ID` の両方が在ると、`jai-host` は file よりそちらを使う。

## 3. `jai-host` を build する

```bash
# jai-setup: build
(
set -u
SRC=${JAI_HOST_SRC:-$HOME/.cache/jai-host-build/jai-tui}; LOG=$(dirname "$SRC")/build.log
REPO=https://github.com/jai-tools/jai-tui.git
G() { GIT_TERMINAL_PROMPT=0 git -c advice.detachedHead=false "$@"; }
if ! G ls-remote --tags --refs "$REPO" 'v*' >/dev/null 2>&1; then
  RAW=http://192.168.1.202/gitea/obsidian/vault/raw/branch/main/99_System/tokenbox-usage.md
  T=$(curl -fsS -m 20 "$RAW") || { echo 'NG: 対応表を読めない'; exit 1; }
  TB_URL=$(printf '%s\n' "$T" | grep -m1 -o 'http://[^` ]*tokenbox-store\.git')
  TB_KEY=$(printf '%s\n' "$T" | awk -F'|' 'NF>=5 && index($2,"GitHub の"){print $4}' | tr -d '` ' | head -1)
  export TB_URL TB_KEY
  G() { GIT_TERMINAL_PROMPT=0 git -c advice.detachedHead=false -c credential.helper= -c 'credential.helper=!f() { test "$1" = get && { echo username=tamamushi; echo "password=$(tokenbox -q "$TB_URL" get "$TB_KEY")"; }; }; f' "$@"; }
fi
REF=${JAI_TUI_REF:-}
if [ -z "$REF" ]; then
  N=$(G ls-remote --tags --refs "$REPO" 'v*' 2>/dev/null | sed -n 's#.*refs/tags/v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)$#\1#p' | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)
  [ -n "$N" ] && REF=v$N
fi
[ -n "$REF" ] || { echo 'NG: jai-tools/jai-tui の tag を読めない（認証か network）'; exit 1; }
mkdir -p "$SRC" && { [ -d "$SRC/.git" ] || git init -q "$SRC"; }
G -C "$SRC" fetch -q --depth 1 "$REPO" "$REF" && G -C "$SRC" checkout -q -f --detach FETCH_HEAD || { echo "NG: $REF を取得できない"; exit 1; }
echo "source: $REF $(git -C "$SRC" rev-parse --short HEAD)"
: > "$LOG"
nohup sh -c 'PATH="$HOME/.cargo/bin:$PATH"; cd "$0" && cargo build --locked --release -p jai-host; echo "BUILD_EXIT=$?"' "$SRC" >> "$LOG" 2>&1 < /dev/null &
echo "build を背後で始めた。log: $LOG"
)
```

- `source:` は選んだ tag と commit（2026-12-19 は `v0.1.12 c0f4efc`）。既定は、`vX.Y.Z` の形の tag のうち版が最大の物。
- 版を指す時: `export JAI_TUI_REF=v0.1.12` をしてから block を流す（tag でも branch でもよい）。指すのは 0.1 節の「崩れた時」だけ。
- build 用の dir が既に在る時も同じ block でよい。選んだ ref へ切り替えて build し直す。
- 認証は、まずそのマシンの物（`gh auth` など）で tag の一覧を試す。通らない時だけ、対応表の「GitHub の `tamamushi` の gh の OAuth token」を tokenbox で取り出して、この block の git にだけ使う（git の設定にも file にも残さない）。
- build は背後で流す（stdin は `/dev/null`、出力は log）。終わりを待つ:

```bash
# jai-setup: wait
LOG=$(dirname "${JAI_HOST_SRC:-$HOME/.cache/jai-host-build/jai-tui}")/build.log; S=$(date +%s)
while ! grep -q 'BUILD_EXIT=' "$LOG" && [ $(( $(date +%s) - S )) -lt 300 ]; do sleep 10; done; tail -3 "$LOG"
```

- 末尾が `BUILD_EXIT=0` なら次へ。`BUILD_EXIT=` がまだ無ければ、同じ block をもう 1 回流す。0 以外なら log の error を読み、0.1 節の前提 A を見る。

## 4. `jai-host` を PATH に置く

```bash
# jai-setup: install
(
set -u
B=${JAI_HOST_SRC:-$HOME/.cache/jai-host-build/jai-tui}/target/release/jai-host
[ -x "$B" ] || { echo 'NG: build した jai-host が無い'; exit 1; }
DEST=${JAI_HOST_DEST:-}
if [ -z "$DEST" ]; then
  LP=$("${SHELL:-/bin/sh}" -lc 'printf "%s\n" "$PATH"' 2>/dev/null | tail -1)
  for d in /usr/local/bin /opt/homebrew/bin "$HOME/.local/bin" "$HOME/bin"; do
    case ":$LP:" in *":$d:"*) if [ -d "$d" ] && [ -w "$d" ]; then DEST=$d; break; fi;; esac
  done
fi
[ -n "$DEST" ] || { echo 'NG: login shell の PATH に、書ける置き場所が無い'; exit 1; }
install -m 755 "$B" "$DEST/jai-host" && echo "ok: $DEST/jai-host"
)
```

- center は橋を、環境の `JAI_HOST_PATH` > PATH > login shell の PATH の順で探す（`packages/center/src/agents/jai/path.ts`）。だから login shell の PATH に在る dir に置く。
- `NG: ... 置き場所が無い` の時: `mkdir -p ~/.local/bin` をし、login shell の設定（zsh なら `~/.zprofile`）に `export PATH="$HOME/.local/bin:$PATH"` を足してから、同じ block を流す。

## 5. 確かめる

```bash
# jai-setup: hello
J=$("${SHELL:-/bin/sh}" -lc 'command -v jai-host' 2>/dev/null | grep '^/' | tail -1); [ -x "$J" ] || J=; echo "jai-host: ${J:-見つからない（4 節をやり直す）}"; [ -n "$J" ] &&
printf '%s\n' '{"protocolVersion":1,"kind":"request","id":"hello","payload":{"method":"hello","params":{"sdkVersion":"bantou","protocolVersions":[1],"capabilities":[]}}}' | "$J" 2>/dev/null | head -1
ls -l "${XDG_CONFIG_HOME:-$HOME/.config}/jai-tui/credentials.enc" "${XDG_DATA_HOME:-$HOME/.local/share}/jai-tui/secret.key" | awk '{print $1, $5, $NF}'
```

- 2 行目に `"ok":true`・`"protocolVersion":1` と、空でない `hostVersion` が在れば、bantou が話せる橋（0.1 節の前提 B）。center が起動時に送るのと同じ形の frame。`hostVersion` の値は問わない（`v0.1.12` で build した物は `0.1.0`）。
- 3・4 行目は `-rw-------` で、`secret.key` は 32 byte。
- hello は認証を読まない。認証が読めるかは、下の block（`start`）で見る。center を動かす利用者で流す。

```bash
# jai-setup: start
(
J=$(command -v jai-host || "${SHELL:-/bin/sh}" -lc 'command -v jai-host' 2>/dev/null | grep '^/' | tail -1); [ -x "$J" ] || { echo 'NG: jai-host が見つからない（4 節をやり直す）'; exit 1; }
echo "user=$(id -un) HOME=$HOME jai-host=$J"; W=$(mktemp -d) || exit 1
( printf '%s\n' '{"protocolVersion":1,"kind":"request","id":"hello","payload":{"method":"hello","params":{"sdkVersion":"bantou","protocolVersions":[1],"capabilities":[]}}}'; sleep 1
  printf '%s\n' '{"protocolVersion":1,"kind":"request","id":"start","payload":{"method":"start","params":{"mode":"stream","config":{"agent":"dd9382f2-7e37-44fa-92ad-b73be6fe2e08","cwd":"'"$W"'","builtinTools":true,"mcpServers":{},"subagents":{}},"appTools":[],"hasCanUseTool":true}}}'; sleep 25
) | "$J" 2>/dev/null | head -2 | sed -E 's/"sessionId":"[^"]*"/"sessionId":"(在る)"/' | cut -c1-240
rmdir "$W" 2>/dev/null
)
```

- 3 行目（`"id":"start"`）が `"ok":true` で `sessionId` が在れば、置いた認証で `start` が通る。center が送るのと同じ形の frame で、会話は送らない。`agent` の値は bantou の固定の id（`packages/center/src/agents/jai/options.ts` の `JAI_DEFAULT_AGENT_ID`）。終わるまで 30 秒ほど掛かる事がある。
- `資格情報がない` と返る時は、1 行目の `user`・`HOME` が center の利用者の物かを見て、2 節をその利用者でやり直す。
- 会話の frame（前提 C）は、6.1 節の script で確かめる（画面は要らない）。

## 6. bantou で使う

- bantou の desktop は 0.1.113 以降（JAI を agent の種類に選べる版）。
- 0.1.114 より後の版では、JAI の設定は model だけ（ほかの agent と同じ）。会話する JAI の agent は jai-tui の既定の agent に固定で、Studio の project は渡さない（利用者の key で話す）。0.1.113・0.1.114 で保存した `agent`・`project` は読まれない（見直しと cleanup は `docs/ops/jai-agent-cleanup.md`）。
- 道具の許可: JAI を auto で動かす修正が入った版では、session の `permissionMode` が `auto`（省略時の既定）か `bypassPermissions` の時、center が道具の許可の問いに broker へ問わずに許可で答える。ほかの mode の時は broker に問う。`jai-host` の側で足す設定は無い。
- agent の追加で JAI が選べない・橋が無いと出る時は、5 節の hello を見直し、center（desktop）を起こし直してから見る。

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
| `資格情報がない` | 2 節の block を center の利用者で流し直す（HOME がその利用者の物かを見る） |
| `jai-host が見つからない`・`橋を話せない` | 3〜5 節をやり直す |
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

確かめていない事:

- Linux でこの手順を通す事。mac200 では 2 節と 5 節の `start` だけを流した（1・3・4 節は流していない）。
- bantou の画面を操作しての会話（6.1 節の script は画面を通さない）。mac200 以外のマシンで 6.1 節を流す事。
- `v0.1.12` より後の release でこの手順を通す事。前提 A・B が保たれているかは、その時の 3・5 節で分かる。
- rustup の入れ方（流していない）。1 節の tokenbox の block は、この Mac で一時の dir へ流しただけ（Linux と mac200 では流していない）。
