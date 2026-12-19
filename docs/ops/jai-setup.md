# JAI を別のマシンで使えるようにする手順（tokenbox で認証を置く）

bantou の JAI agent を、認証と橋（`jai-host`）がまだ無いマシンで使えるようにする。上から順に行う。session（agent）が自分で行える。人への依頼は要らない。

最終更新: 2026-12-19。

## 0. 先に知っておく事

- 要る物は 2 つ: **認証の file 2 件**と、**橋の実行 file `jai-host`**。どちらも center が動くマシン（bantou の desktop を動かすマシン）に置く。
- 認証は tokenbox の store に入れてある。store の URL と key 名は vault の対応表（`99_System/tokenbox-usage.md` の「JAI の認証 1/2」「JAI の認証 2/2」の行）に在る。**この repo は公開なので、key 名と値をこの repo・log・報告に書かない。** 下の command は対応表から読み、画面に出さない。
- `jai-host` は配布物に無い（jai-tui の release の tar.gz と Homebrew は `jai-tui` だけ）。非公開の repo `jai-tools/jai-tui` の tag `v0.1.12` から build する。`v0.1.12` は 2026-12-19 時点の最新の release（`v0.1.11` との差に `packages/core`・`packages/io`・`packages/sdk/host` の変更は無く、`Cargo.lock` だけが変わった）。
- desktop の release に `jai-host` は要らない（`docs/ops/release.md` の 0 節）。この手順は JAI agent を**動かす**マシンの用意。
- 各 block はそれだけで動く（変数を block の間で引き継がない）。`NG:` が出たら、そこで止めて行を読む。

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

- `tokenbox`（macOS）: `brew install unagents/tap/tokenbox`
- `tokenbox`（Linux、x86_64 / aarch64）: 下の block。sudo が使えない時は、最後の行の `/usr/local/bin` を PATH に在る自分の dir（`~/.local/bin` など）に変え、`sudo` を外す。

```bash
V=0.1.1; T=$(uname -m)-unknown-linux-gnu
curl -fsSL -o /tmp/tb.tgz https://github.com/unagents/tokenbox/releases/download/v$V/tokenbox-v$V-$T.tar.gz
curl -fsSL https://github.com/unagents/tokenbox/releases/download/v$V/SHA256SUMS | grep "tokenbox-v$V-$T.tar.gz" | sed 's#  .*#  /tmp/tb.tgz#' | sha256sum -c -
sudo tar -xzf /tmp/tb.tgz -C /usr/local/bin tokenbox && rm /tmp/tb.tgz
```

- `cargo`（無い、または 1.88 より古い）: `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal`（`~/.cargo/bin` に入る）。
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
mkdir -p "$(dirname "$SRC")"
if [ ! -d "$SRC/.git" ]; then
  GIT_TERMINAL_PROMPT=0 git -c advice.detachedHead=false clone -q --depth 1 --branch v0.1.12 "$REPO" "$SRC" 2>/dev/null || {
    RAW=http://192.168.1.202/gitea/obsidian/vault/raw/branch/main/99_System/tokenbox-usage.md
    T=$(curl -fsS -m 20 "$RAW")
    TB_URL=$(printf '%s\n' "$T" | grep -m1 -o 'http://[^` ]*tokenbox-store\.git')
    TB_KEY=$(printf '%s\n' "$T" | awk -F'|' 'NF>=5 && index($2,"GitHub の"){print $4}' | tr -d '` ' | head -1)
    export TB_URL TB_KEY
    GIT_TERMINAL_PROMPT=0 git -c advice.detachedHead=false -c credential.helper= -c 'credential.helper=!f() { test "$1" = get && { echo username=tamamushi; echo "password=$(tokenbox -q "$TB_URL" get "$TB_KEY")"; }; }; f' clone -q --depth 1 --branch v0.1.12 "$REPO" "$SRC"
  } || { echo 'NG: jai-tools/jai-tui を clone できない'; exit 1; }
fi
echo "source: $(git -C "$SRC" rev-parse --short HEAD)"
: > "$LOG"
nohup sh -c 'PATH="$HOME/.cargo/bin:$PATH"; cd "$0" && cargo build --locked --release -p jai-host; echo "BUILD_EXIT=$?"' "$SRC" >> "$LOG" 2>&1 < /dev/null &
echo "build を背後で始めた。log: $LOG"
)
```

- `source:` は `32f591a` になる。
- clone は、まずそのマシンの認証（`gh auth` など）で試す。通らない時だけ、対応表の「GitHub の `tamamushi` の gh の OAuth token」を tokenbox で取り出して、その clone の 1 回にだけ使う（git の設定にも file にも残さない）。
- build は背後で流す（stdin は `/dev/null`、出力は log）。終わりを待つ:

```bash
# jai-setup: wait
LOG=$(dirname "${JAI_HOST_SRC:-$HOME/.cache/jai-host-build/jai-tui}")/build.log; S=$(date +%s)
while ! grep -q 'BUILD_EXIT=' "$LOG" && [ $(( $(date +%s) - S )) -lt 300 ]; do sleep 10; done; tail -3 "$LOG"
```

- 末尾が `BUILD_EXIT=0` なら次へ。`BUILD_EXIT=` がまだ無ければ、同じ block をもう 1 回流す。0 以外なら log の error を読む。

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
J=$("${SHELL:-/bin/sh}" -lc 'command -v jai-host' 2>/dev/null | tail -1); [ -x "$J" ] || J=; echo "jai-host: ${J:-見つからない（4 節をやり直す）}"; [ -n "$J" ] &&
printf '%s\n' '{"protocolVersion":1,"kind":"request","id":"hello","payload":{"method":"hello","params":{"sdkVersion":"bantou","protocolVersions":[1],"capabilities":[]}}}' | "$J" 2>/dev/null | head -1
ls -l "${XDG_CONFIG_HOME:-$HOME/.config}/jai-tui/credentials.enc" "${XDG_DATA_HOME:-$HOME/.local/share}/jai-tui/secret.key" | awk '{print $1, $5, $NF}'
```

- 2 行目に `"ok":true`・`"hostVersion":"0.1.0"`・`"protocolVersion":1` が在れば、bantou が話せる橋。center が起動時に送るのと同じ frame。
- 3・4 行目は `-rw-------` で、`secret.key` は 32 byte。
- hello は認証を読まない。認証が通るかは、bantou で JAI の agent を足して 1 回話すまで分からない。

## 6. bantou で使う

- bantou の desktop は 0.1.113 以降（JAI を agent の種類に選べる版）。
- agent の追加で JAI が選べない・橋が無いと出る時は、5 節の hello を見直し、center（desktop）を起こし直してから見る。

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
- `v0.1.12` の `cargo build --locked --release -p jai-host` は rustc 1.98.1・cmake 無しで通り、出来た binary は bantou の `jaiHostVersion`（hello の往復）に `0.1.0` で答えた。

- この doc の block を file から抜き出して流した: 認証の配置（一時の HOME へ 3 回。同じ中身なら控えを作らず、違う中身なら控えを 1 件作る）、一からの clone と build（`v0.1.12` で 41 秒。待ちは 10 秒刻み）、置く、hello。
- git の設定と認証を全部切った環境で、3 節の block が tokenbox の token だけで `v0.1.12` を clone できた（clone の `.git/config` に認証は残らない）。

確かめていない事:

- この Mac 以外（mac200、Linux）でこの手順を通す事。
- 置いた認証で、別のマシンから JAI と実際に話す事。
- rustup の入れ方と Linux の tokenbox の入れ方（この Mac では流していない）。
