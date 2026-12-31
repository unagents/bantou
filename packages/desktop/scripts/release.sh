#!/usr/bin/env bash
# desktop の release を mac200（claude-cli）で一通り行う。
# 手順の入口は docs/ops/release.md。先に packages/desktop/scripts/release-preflight.sh <version> で、流す Mac の条件を見る。
# Usage: packages/desktop/scripts/release.sh [--dry-run] [--skip-e2e] [--no-swap] <version>
#   --skip-e2e : clone の中で e2e の全件を流さない（review で通った物と同じ中身の時。packages/desktop/CLAUDE.md）
#   --no-swap  : 公開（release・cask）と後始末までで終わる。末尾の app の入れ替え（sudo -n と koube を使う）をしない
#   version   : 例 0.1.30（先頭の v は付けない）。develop の今の版と違うこと
#   --dry-run : 検査・版上げ・署名ビルド・push 可否の確認まで。push・release・cask・入れ替えはしない
# 流れ: develop を新規 clone → e2e・cargo test（server が npm に無い版なら server の test、build と check:no-jai-sdk）→ 版上げ commit
#       → 署名ビルド → 成果物に JAI の SDK が無い事の検査 → latest.json
#       → server が npm に無い版なら npm pack・その tgz の check:no-jai-sdk の検査・同じ tgz を npm publish
#       → develop を push・main を早送り → gh release → cask → cask の commit を push → 後始末 → npm に tarball が出るのを待つ → mac200 の入れ替え
# 前提（mac200 claude-cli）: gh が GitHub に認証済み、~/.tauri/bantou-updater.key、bun・cargo・jq・/opt/homebrew/bin/brew。
#   server の publish が要る時は npm にもログイン済み（desktop は packages/server/package.json の版を対の版として埋め込むため、先に公開する）。
# 署名 identity は ~/.config/bantou/signing-identity（1 行）があれば APPLE_SIGNING_IDENTITY として渡す。
#   無ければ環境の APPLE_SIGNING_IDENTITY、それも無ければ tauri.conf.json の signingIdentity で署名する（docs/ops/desktop-signing.md の 5 節）。
# BANTOU_RELEASE_DIR: clone（bantou-rel-<版>）と成果物（-out）を置く親 dir。絶対 path。既定 /tmp。
# commit の末尾に足す行があれば ~/.config/bantou/release-trailer に置く（無ければ足さない）。
set -euo pipefail

usage() {
  echo "Usage: $0 [--dry-run] [--skip-e2e] [--no-swap] <version>" >&2
  exit 1
}

DRY_RUN=0
SKIP_E2E=0
NO_SWAP=0
while [[ "${1:-}" == --* ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --skip-e2e) SKIP_E2E=1 ;;
    --no-swap) NO_SWAP=1 ;;
    *) usage ;;
  esac
  shift
done

VERSION="${1:-}"
[[ -z "$VERSION" ]] && usage
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "error: version must look like 0.1.30: $VERSION" >&2; exit 1; }

export PATH="/opt/homebrew/bin:$HOME/.bun/bin:$HOME/.cargo/bin:$PATH"
KEY="$HOME/.tauri/bantou-updater.key"
TRAILER_FILE="$HOME/.config/bantou/release-trailer"
# 署名 identity（codesign の証明書名。docs/ops/desktop-signing.md）。無ければ tauri.conf.json の ad-hoc（"-"）のまま
IDENTITY_FILE="$HOME/.config/bantou/signing-identity"
REPO_URL="https://github.com/unagents/bantou.git"
# clone と成果物の置き場の親 dir は BANTOU_RELEASE_DIR（絶対 path。既定 /tmp）。host で /tmp を共有しない時に替える
# shellcheck source=release-dirs.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/release-dirs.sh"
resolve_release_dirs "$VERSION" || exit 1

step() { echo "== $(date '+%H:%M:%S') $*"; }

# push 前に失敗したら clone を消す（再実行できるように）。push 後の失敗では残し、続きを手で行う
PUSHED=0
on_exit() {
  local rc=$?
  if [[ $rc -ne 0 && "$PUSHED" == 0 ]]; then
    cd "$REL_DIR"
    rm -rf "$WORK" "$OUT"
  elif [[ $rc -ne 0 ]]; then
    echo "error: failed after push; the clone is kept at $WORK (artifacts in $OUT)" >&2
  fi
}

[[ -f "$KEY" ]] || { echo "error: signing key not found: $KEY" >&2; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "error: gh is not logged in to github.com" >&2; exit 1; }
mkdir -p "$REL_DIR"
[[ -e "$WORK" || -e "$OUT" ]] && { echo "error: $WORK or $OUT already exists (left by an earlier run?)" >&2; exit 1; }
if gh release view "v$VERSION" -R unagents/bantou >/dev/null 2>&1; then
  echo "error: release v$VERSION already exists (to add the Mac artifacts to it, see docs/ops/release-by-os.md)" >&2
  exit 1
fi

commit() {
  local msg="$1"; shift
  if [[ -s "$TRAILER_FILE" ]]; then
    git commit -q -m "$msg" -m "$(cat "$TRAILER_FILE")" "$@"
  else
    git commit -q -m "$msg" "$@"
  fi
}

# 出来た成果物に JAI の SDK の物が入っていない事（公開の成果物に SDK を入れない。docs/ops/release.md の 1.4 節）。入っていれば止める
check_no_jai_sdk() {
  node packages/agent-bridge/scripts/jai/check-no-jai-sdk.mjs "$@" || { echo "error: a release artifact holds the JAI SDK (see above); do not publish" >&2; exit 1; }
}

# 出来た成果物に公式・私有のアダプタの実体が入っていない事（#82）。切り替えは env BANTOU_AGENT_PLUGIN_CHECK（既定 warn = 見つけた物を出して続ける。#82 の移動の PR で strict にする）
check_no_agent_plugin() {
  node packages/agent-bridge/scripts/jai/check-no-agent-plugin.mjs "--${BANTOU_AGENT_PLUGIN_CHECK:-warn}" "$@" || { echo "error: a release artifact holds an agent plugin (see above); do not publish" >&2; exit 1; }
}

trap on_exit EXIT
step "clone develop"
git clone -q --branch develop "$REPO_URL" "$WORK"
mkdir -p "$OUT"
cd "$WORK"
git config user.name claude.cli
git config user.email claude.cli@local.host
OLD="$(jq -r .version packages/desktop/package.json)"
[[ "$OLD" != "$VERSION" ]] || { echo "error: develop is already $VERSION" >&2; exit 1; }
echo "develop $(git rev-parse --short HEAD), version $OLD -> $VERSION"
SERVER_VERSION="$(jq -r .version packages/server/package.json)"
if [[ "$(npm view "bantou@$SERVER_VERSION" version 2>/dev/null || true)" == "$SERVER_VERSION" ]]; then
  PUBLISH_SERVER=0
  echo "server $SERVER_VERSION is on npm"
else
  PUBLISH_SERVER=1
  echo "server $SERVER_VERSION is not on npm; it will be published"
  npm whoami >/dev/null 2>&1 || { echo "error: server $SERVER_VERSION needs npm publish, but npm is not logged in" >&2; exit 1; }
fi

step "install and test"
# protocol は file: 依存で、bun install の時点の中身が写される。dist を作ってから入れ直す
bun install
(cd packages/protocol && npm run build)
bun install
git checkout -- bun.lock # bun install が書き換えることがある
if [[ "$SKIP_E2E" == 1 ]]; then
  echo "skip e2e (--skip-e2e)"
  (cd packages/desktop && bun run build:sidecar)
else
  (cd packages/desktop && bun run build:sidecar && bun run e2e)
fi
(cd packages/desktop/src-tauri && cargo test)
if [[ "$PUBLISH_SERVER" == 1 ]]; then
  (cd packages/server && npm test)
fi

# server を公開する時は、署名 build より前に server の package の中身（prepack と同じ nuxt build の後の bin・.output・protocol）に
# JAI の SDK の物が入っていない事を見て、入っていれば早く止める（docs/ops/release.md の 1.4 節・5 節）。dry-run でも同じ。
# publish する tgz そのものは、publish の前にもう一度 npm pack して調べる（下）
if [[ "$PUBLISH_SERVER" == 1 ]]; then
  step "check the server package for the JAI SDK"
  (cd packages/server && npm run build && npm run check:no-jai-sdk) || { echo "error: the server package holds the JAI SDK or could not be checked (see above); do not publish" >&2; exit 1; }
  # server の test（上）・e2e・この build は版上げの commit（-a）より前なので、packages/server の追跡している file を変えていない事を見る（変えていれば版上げに混ざる）
  [[ -z "$(git status --porcelain --untracked-files=no -- packages/server)" ]] || { echo "error: tracked files under packages/server changed before the version bump (e.g. by the server test, e2e or build); they would go into the bump commit:" >&2; git status --short --untracked-files=no -- packages/server >&2; exit 1; }
fi

step "bump $OLD -> $VERSION"
OLD_RE="${OLD//./\\.}"
# desktop・center-app・web は同じ版で出す（版上げは 8 file。bun.lock は 3 行）
for p in desktop center-app web; do
  [[ "$(jq -r .version "packages/$p/package.json")" == "$OLD" ]] || { echo "error: packages/$p is not $OLD" >&2; exit 1; }
  sed -i '' "s/\"version\": \"$OLD_RE\"/\"version\": \"$VERSION\"/" "packages/$p/package.json"
done
# bun.lock の packages/desktop の版は古いまま残っていることがあるので、今の値によらず packages/desktop の欄だけ書き換える
awk -v v="$VERSION" '/^ *"packages\/(desktop|center-app|web)": \{/ { d = 1 } d && /"version":/ { sub(/"version": "[^"]*"/, "\"version\": \"" v "\""); d = 0 } { print }' bun.lock >bun.lock.new
mv bun.lock.new bun.lock
sed -i '' "s/^version = \"$OLD_RE\"\$/version = \"$VERSION\"/" packages/desktop/src-tauri/Cargo.toml
# Cargo.lock には同じ版の別 crate があり得る（例: schannel 0.1.30）。name = "bantou" の直後の版だけ書き換える
awk -v v="$VERSION" '/^name = "bantou"$/ { b = 1; print; next } b && /^version = / { $0 = "version = \"" v "\""; b = 0 } { print }' packages/desktop/src-tauri/Cargo.lock >packages/desktop/src-tauri/Cargo.lock.new
mv packages/desktop/src-tauri/Cargo.lock.new packages/desktop/src-tauri/Cargo.lock
sed -i '' "s/^version = \"$OLD_RE\"\$/version = \"$VERSION\"/" packages/center-app/src-tauri/Cargo.toml
awk -v v="$VERSION" '/^name = "bantou-center-app"$/ { b = 1; print; next } b && /^version = / { $0 = "version = \"" v "\""; b = 0 } { print }' packages/center-app/src-tauri/Cargo.lock >packages/center-app/src-tauri/Cargo.lock.new
mv packages/center-app/src-tauri/Cargo.lock.new packages/center-app/src-tauri/Cargo.lock
n="$(git diff -U0 bun.lock | grep -c '^+[^+]' || true)"
[[ "$n" == 3 ]] || { echo "error: bun.lock changed $n lines (expected 3)" >&2; exit 1; }
for f in packages/desktop/package.json packages/center-app/package.json packages/web/package.json \
  packages/desktop/src-tauri/Cargo.toml packages/desktop/src-tauri/Cargo.lock \
  packages/center-app/src-tauri/Cargo.toml packages/center-app/src-tauri/Cargo.lock; do
  n="$(git diff -U0 "$f" | grep -c '^+[^+]' || true)"
  [[ "$n" == 1 ]] || { echo "error: $f changed $n lines (expected 1)" >&2; exit 1; }
done
commit "bantou $VERSION" -a
SHA="$(git rev-parse HEAD)"

step "signed build"
if [[ -s "$IDENTITY_FILE" ]]; then
  # 先頭の「空でも # で始まってもいない行」を identity にする（CRLF と前後の空白は除く。bash 3.2 でも動く書き方）
  ID=""
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    if [[ -n "$line" && "${line:0:1}" != "#" ]]; then
      ID="$line"
      break
    fi
  done <"$IDENTITY_FILE"
  [[ -n "$ID" ]] || { echo "error: $IDENTITY_FILE has no identity line (empty or comments only)" >&2; exit 1; }
  APPLE_SIGNING_IDENTITY="$ID"
  export APPLE_SIGNING_IDENTITY
  echo "signing identity: $APPLE_SIGNING_IDENTITY"
else
  echo "signing identity: ${APPLE_SIGNING_IDENTITY:-ad-hoc (no $IDENTITY_FILE)}"
fi
(cd packages/desktop && TAURI_SIGNING_PRIVATE_KEY="$(cat "$KEY")" TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" CI=true bun run tauri build)
BUNDLE="packages/desktop/src-tauri/target/release/bundle"
DMG="$BUNDLE/dmg/bantou_${VERSION}_aarch64.dmg"
# bantou-center.app を build して dmg に足す（updater の tar.gz には入らない）
packages/desktop/scripts/bundle-center-app.sh "$DMG"
check_no_jai_sdk "$BUNDLE/macos/bantou.app" packages/center-app/src-tauri/target/release/bundle/macos/bantou-center.app "$BUNDLE"/macos/*.tar.gz
check_no_agent_plugin "$BUNDLE/macos/bantou.app" packages/center-app/src-tauri/target/release/bundle/macos/bantou-center.app "$BUNDLE"/macos/*.tar.gz
APP_DR="$(codesign -d -r- "$BUNDLE/macos/bantou.app" 2>&1 | grep '^designated' || true)"
echo "designated requirement: $APP_DR"
# identity を指定した（"-" = ad-hoc 以外）のに DR が読めない、または cdhash（ad-hoc）のままなら、許可が更新で外れる署名になっている。
# identity 無し・"-" は従来どおり検査しない
SIGN_ID="${APPLE_SIGNING_IDENTITY:-}"
if [[ -n "$SIGN_ID" && "$SIGN_ID" != "-" ]]; then
  [[ -n "$APP_DR" ]] || { echo "error: could not read the designated requirement of the built app (codesign -d -r-)" >&2; exit 1; }
  if [[ "$APP_DR" == *cdhash* ]]; then
    echo "error: APPLE_SIGNING_IDENTITY is set but the app is still ad-hoc signed (DR uses cdhash)" >&2
    exit 1
  fi
fi
for f in "$DMG" "$BUNDLE/macos/bantou.app.tar.gz" "$BUNDLE/macos/bantou.app.tar.gz.sig"; do
  [[ -s "$f" ]] || { echo "error: build output missing: $f" >&2; exit 1; }
  cp "$f" "$OUT/"
done
packages/desktop/scripts/make-latest-json.sh "$VERSION" "$OUT/bantou.app.tar.gz.sig" "$OUT/latest.json"
DMG_SHA="$(shasum -a 256 "$OUT/$(basename "$DMG")" | cut -d' ' -f1)"
git checkout -- bun.lock
# 追跡外（bun build の .bun-build など）は commit に入らないので見ない
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || { echo "error: the build left changes in the clone:" >&2; git status --short --untracked-files=no >&2; exit 1; }

# server を公開する時は、publish する tarball そのものを npm pack で作り（prepack の nuxt build が走る）、その tgz に JAI の SDK の物が
# 入っていない事を check-no-jai-sdk.mjs（check:no-jai-sdk と同じ検査。tgz は開いて見る）で見てから、同じ tgz を npm publish する
# （検査した物と出す物を同じにする。docs/ops/release.md の 1.4 節・5 節）。入っていれば止める。dry-run も同じ形（npm publish --dry-run <tgz>）
SERVER_TGZ=""
if [[ "$PUBLISH_SERVER" == 1 ]]; then
  step "pack the server and check the tarball for the JAI SDK"
  PACK_DIR="$OUT/npm"
  mkdir "$PACK_DIR"
  (cd packages/server && npm pack --pack-destination "$PACK_DIR") || { echo "error: npm pack of the server failed (see above); do not publish" >&2; exit 1; }
  shopt -s nullglob
  TGZS=("$PACK_DIR"/*.tgz)
  shopt -u nullglob
  [[ "${#TGZS[@]}" == 1 ]] || { echo "error: expected one tarball in $PACK_DIR, found ${#TGZS[@]}" >&2; ls -l "$PACK_DIR" >&2; exit 1; }
  SERVER_TGZ="${TGZS[0]}"
  PACKED="$(tar -xOzf "$SERVER_TGZ" package/package.json | jq -r '.name + "@" + .version' || true)"
  [[ "$PACKED" == "bantou@$SERVER_VERSION" ]] || { echo "error: the tarball is $PACKED, expected bantou@$SERVER_VERSION" >&2; exit 1; }
  check_no_jai_sdk "$SERVER_TGZ"
  check_no_agent_plugin "$SERVER_TGZ"
fi

if [[ "$DRY_RUN" == 1 ]]; then
  step "dry-run: check push and tap access"
  git push --dry-run origin develop
  git push --dry-run origin "$SHA:refs/heads/main"
  packages/desktop/scripts/publish-cask.sh --dry-run "$VERSION" "$DMG_SHA"
  git checkout -- packages/desktop/Casks/bantou.rb
  if [[ "$PUBLISH_SERVER" == 1 ]]; then
    (cd packages/server && npm publish --dry-run "$SERVER_TGZ")
  fi
  ls -l "$OUT"
  cd "$REL_DIR"
  rm -rf "$WORK" "$OUT"
  echo "dry-run ok: $VERSION (sha $SHA, dmg sha256 $DMG_SHA); nothing was pushed or published"
  exit 0
fi

PUSHED=1
if [[ "$PUBLISH_SERVER" == 1 ]]; then
  step "npm publish server $SERVER_VERSION"
  # 上で検査した tgz をそのまま出す（tarball を渡すと npm は build し直さない）
  (cd packages/server && npm publish "$SERVER_TGZ")
fi

step "push develop and fast-forward main"
git push origin develop
git push origin "$SHA:refs/heads/main"

step "GitHub release v$VERSION"
gh release create "v$VERSION" "$OUT/$(basename "$DMG")" "$OUT/bantou.app.tar.gz" "$OUT/bantou.app.tar.gz.sig" "$OUT/latest.json" \
  -R unagents/bantou --target "$SHA" --title "v$VERSION" --notes ""

step "cask"
packages/desktop/scripts/publish-cask.sh "$VERSION" "$DMG_SHA"
commit "bantou $VERSION cask" packages/desktop/Casks/bantou.rb
git push origin develop

step "clean up"
cd "$REL_DIR"
rm -rf "$WORK" "$OUT"

if [[ "$PUBLISH_SERVER" == 1 ]]; then
  # 新しい center は起動すると server に update_server を送る。npm に tarball が出る前だと server 側が取得に失敗するので、
  # packument と tarball が取れるようになるまで待ってから入れ替える（最長 20 分。待ち切れなければ center が 5 分おきに再指示する）
  step "wait for npm to serve bantou@$SERVER_VERSION"
  for i in $(seq 1 60); do
    TARBALL="$(curl -fsS "https://registry.npmjs.org/bantou/$SERVER_VERSION" 2>/dev/null | jq -r '.dist.tarball // empty' || true)"
    if [[ -n "$TARBALL" ]] && curl -fsSIL -o /dev/null "$TARBALL"; then
      echo "npm serves $TARBALL"
      break
    fi
    [[ "$i" == 60 ]] && echo "warn: bantou@$SERVER_VERSION is not served by npm yet; the center will retry the update later" >&2
    sleep 20
  done
fi

if [[ "$NO_SWAP" == 1 ]]; then
  echo "released $VERSION (sha $SHA, dmg sha256 $DMG_SHA); the app on this Mac was not swapped (--no-swap)"
  exit 0
fi

step "swap the app on mac200"
brew update
brew upgrade --cask unagents/tap/bantou
APP_UID="$(id -u koube)"
INSTALLED="$(defaults read /Applications/bantou.app/Contents/Info.plist CFBundleShortVersionString)"
[[ "$INSTALLED" == "$VERSION" ]] || { echo "error: mac200 has $INSTALLED installed, expected $VERSION" >&2; exit 1; }
for pid in $(pgrep -u koube -f '^/Applications/bantou.app/Contents/MacOS/bantou$' || true); do
  sudo -n -u koube kill "$pid"
done
# アプリを止めると center・wrapper も後を追って終わる。残ったら新しいアプリと port がぶつかるので止める
for _ in $(seq 1 30); do
  pgrep -u koube -f '/Applications/bantou.app/Contents/MacOS/' >/dev/null || break
  sleep 1
done
if pgrep -u koube -f '/Applications/bantou.app/Contents/MacOS/' >/dev/null; then
  echo "error: old bantou processes are still running on mac200:" >&2
  pgrep -u koube -fl '/Applications/bantou.app/Contents/MacOS/' >&2
  exit 1
fi
sudo -n launchctl asuser "$APP_UID" sudo -n -H -u koube open /Applications/bantou.app
NEW_PID=""
for _ in $(seq 1 30); do
  NEW_PID="$(pgrep -u koube -f '^/Applications/bantou.app/Contents/MacOS/bantou$' || true)"
  [[ -n "$NEW_PID" ]] && break
  sleep 1
done
[[ -n "$NEW_PID" ]] || { echo "error: bantou did not start on mac200" >&2; exit 1; }
echo "released $VERSION (sha $SHA, dmg sha256 $DMG_SHA); mac200 runs $INSTALLED (pid $NEW_PID)"
