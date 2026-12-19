#!/usr/bin/env bash
# release を流す Mac が、desktop の release の条件を満たすかを見る。手順は docs/ops/release.md。
# Usage: packages/desktop/scripts/release-preflight.sh <version>
#   version : これから出す版（例 0.1.113。先頭の v は付けない）
# 読むだけで、repo・remote・keychain の中身は変えない。署名の試しだけ、一時 dir に写した /usr/bin/true に署名して、その dir を消す。
# 終了コード: 0 = NG が無い、1 = NG が在る（NG の行を直すか、別の Mac で流す）、2 = 使い方の誤り
# jai-host は見ない（使わない）。JAI の SDK は、GitHub Packages を読めるかだけを見る。
set -u

VERSION="${1:-}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Usage: $0 <version>  (例 0.1.113)" >&2; exit 2; }

# release.sh と同じ PATH
export PATH="/opt/homebrew/bin:$HOME/.bun/bin:$HOME/.cargo/bin:$PATH"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONF="$SCRIPT_DIR/../src-tauri/tauri.conf.json"
KEY="$HOME/.tauri/bantou-updater.key"
IDENTITY_FILE="$HOME/.config/bantou/signing-identity"
GH_REPO_NAME="unagents/bantou"

rc=0
ok() { echo "ok   $*"; }
ng() { echo "NG   $*"; rc=1; }
note() { echo "note $*"; }

echo "== host: $(hostname) user: $(id -un) version: $VERSION"

echo "== 道具"
for c in git bun node npm cargo jq gh codesign hdiutil shasum security; do
  if p="$(command -v "$c" 2>/dev/null)"; then ok "$c: $p"; else ng "$c が PATH に無い"; fi
done
[[ -x /opt/homebrew/bin/brew ]] && ok "brew: /opt/homebrew/bin/brew" || note "/opt/homebrew/bin/brew が無い（app の入れ替えを brew でする時だけ要る）"
command -v bun >/dev/null 2>&1 && note "bun $(bun --version 2>&1 | head -1)（center の bun の組 test:bun は 1.3.13 では落ち、1.4.4 で通った。build:sidecar は 1.4.4 で通った）"
command -v node >/dev/null 2>&1 && note "node $(node --version 2>&1 | head -1)"
command -v cargo >/dev/null 2>&1 && note "$(cargo --version 2>&1 | head -1)"

echo "== updater の鍵"
if [[ -s "$KEY" ]]; then ok "$KEY が在る（中身は出さない）"; else ng "$KEY が無い（この Mac では updater の署名が出来ない。鍵は copy しない）"; fi

echo "== 署名の証明書"
ID=""
SRC=""
if [[ -s "$IDENTITY_FILE" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    if [[ -n "$line" && "${line:0:1}" != "#" ]]; then ID="$line"; break; fi
  done <"$IDENTITY_FILE"
  SRC="$IDENTITY_FILE"
elif [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  ID="$APPLE_SIGNING_IDENTITY"
  SRC="env APPLE_SIGNING_IDENTITY"
elif command -v jq >/dev/null 2>&1 && [[ -f "$CONF" ]]; then
  ID="$(jq -r '.bundle.macOS.signingIdentity // empty' "$CONF" 2>/dev/null)"
  SRC="tauri.conf.json"
fi
if [[ -z "$ID" ]]; then
  ng "署名の identity の名前が決まらない（${IDENTITY_FILE}・APPLE_SIGNING_IDENTITY・tauri.conf.json のどれにも無い）"
elif [[ "$ID" == "-" ]]; then
  ng "identity が '-'（ad-hoc）。ad-hoc では出さない（docs/ops/desktop-signing.md）"
else
  note "identity: '$ID'（出どころ: ${SRC}）"
  if security find-identity -p codesigning 2>/dev/null | grep -F -q "\"$ID\""; then
    ok "keychain に '$ID' が在る"
  else
    ng "keychain に '$ID' が無い（security find-identity -p codesigning に出ない）"
  fi
  if command -v codesign >/dev/null 2>&1; then
    T="$(mktemp -d "${TMPDIR:-/tmp}/bantou-preflight.XXXXXX")"
    cp /usr/bin/true "$T/probe"
    if ERR="$(codesign --force -s "$ID" "$T/probe" 2>&1)"; then
      ok "'$ID' で一時 file に署名できた"
    else
      ng "'$ID' で署名できない: $(printf '%s' "$ERR" | tail -1)（ssh 越しだと keychain が開かず失敗する。画面の Terminal で流す）"
    fi
    rm -rf "$T"
  fi
fi

echo "== GitHub（gh）"
if gh auth status >/dev/null 2>&1; then
  ok "gh は認証済み"
  # @jai-tools/agent-sdk（JAI の SDK）は GitHub Packages から入れる（bunfig.toml）。token の値は出さない
  JAI_SDK_VER="$(grep -o '"@jai-tools/agent-sdk@[0-9][^"]*"' "$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/bun.lock" 2>/dev/null | head -1 | sed -E 's/.*@([^"@]*)"/\1/')"
  JAI_SDK_DIR="${BUN_INSTALL_CACHE_DIR:-$HOME/.bun/install/cache}/@jai-tools/agent-sdk@${JAI_SDK_VER}@@npm.pkg.github.com@@@1"
  if [[ "$(curl -s -m 30 -o /dev/null -w '%{http_code}' -H "Authorization: Bearer ${JAI_NPM_TOKEN:-$(gh auth token 2>/dev/null)}" https://npm.pkg.github.com/@jai-tools%2fagent-sdk)" == 200 ]]; then ok "GitHub Packages の @jai-tools/agent-sdk を読める"
  elif compgen -G "$JAI_SDK_DIR/native/*.node" >/dev/null; then ok "GitHub Packages は読めないが、bun の cache に @jai-tools/agent-sdk ${JAI_SDK_VER} が在る（release はこれを使う）"
  else ng "GitHub Packages の @jai-tools/agent-sdk を読めず、bun の cache（$JAI_SDK_DIR）にも無い（docs/ops/release.md の 1.4 節）"; fi
  if gh release view "v$VERSION" -R "$GH_REPO_NAME" >/dev/null 2>&1; then ng "release v$VERSION が既に在る"; else ok "release v$VERSION はまだ無い"; fi
  if gh api "repos/$GH_REPO_NAME/git/ref/tags/v$VERSION" >/dev/null 2>&1; then ng "tag v$VERSION が既に在る"; else ok "tag v$VERSION はまだ無い"; fi
  if gh api "repos/unagents/homebrew-tap/contents/Casks/bantou.rb?ref=main" --jq .sha >/dev/null 2>&1; then ok "tap（unagents/homebrew-tap）の cask を読める"; else ng "tap（unagents/homebrew-tap）の Casks/bantou.rb を読めない"; fi
  PUSH="$(gh api "repos/$GH_REPO_NAME" --jq .permissions.push 2>/dev/null)"
  [[ "$PUSH" == "true" ]] && ok "$GH_REPO_NAME へ push できる権限" || ng "$GH_REPO_NAME へ push できる権限が無い（permissions.push=${PUSH}）"
  DEV_SHA="$(gh api "repos/$GH_REPO_NAME/commits/develop" --jq .sha 2>/dev/null | cut -c1-8)"
  MAIN_SHA="$(gh api "repos/$GH_REPO_NAME/commits/main" --jq .sha 2>/dev/null | cut -c1-8)"
  note "develop=$DEV_SHA main=$MAIN_SHA"
  BEHIND="$(gh api "repos/$GH_REPO_NAME/compare/main...develop" --jq .behind_by 2>/dev/null)"
  AHEAD="$(gh api "repos/$GH_REPO_NAME/compare/main...develop" --jq .ahead_by 2>/dev/null)"
  if [[ "$BEHIND" == "0" ]]; then ok "main は develop へ早送りできる（develop が $AHEAD commit 先）"; else ng "main に develop に無い commit が在る（behind_by=${BEHIND}）。早送りできない"; fi
  if command -v jq >/dev/null 2>&1; then
    DEV_VER="$(gh api "repos/$GH_REPO_NAME/contents/packages/desktop/package.json?ref=develop" --jq .content 2>/dev/null | base64 -d 2>/dev/null | jq -r .version 2>/dev/null)"
    if [[ -z "$DEV_VER" ]]; then ng "develop の desktop の版を読めない"
    elif [[ "$DEV_VER" == "$VERSION" ]]; then ng "develop は既に ${VERSION}（版上げ済み。違う版を渡す）"
    else ok "develop の版は ${DEV_VER}（$VERSION へ上げる）"; fi
    SRV_VER="$(gh api "repos/$GH_REPO_NAME/contents/packages/server/package.json?ref=develop" --jq .content 2>/dev/null | base64 -d 2>/dev/null | jq -r .version 2>/dev/null)"
    if [[ -n "$SRV_VER" ]] && command -v npm >/dev/null 2>&1; then
      if [[ "$(npm view "bantou@$SRV_VER" version 2>/dev/null || true)" == "$SRV_VER" ]]; then
        ok "server $SRV_VER は npm に在る（server の公開は要らない）"
      elif npm whoami >/dev/null 2>&1; then
        note "server $SRV_VER は npm に無い。desktop の前に npm publish が要る（npm は login 済み）"
      else
        ng "server $SRV_VER は npm に無く、npm に login していない（desktop の前に npm publish が要る）"
      fi
    fi
  fi
else
  ng "gh が github.com に認証していない（gh auth status）"
fi

echo "== 結果"
if [[ "$rc" == 0 ]]; then echo "preflight ok: この Mac で $VERSION を release できる条件が揃っている"; else echo "preflight NG: 上の NG の行を直すか、条件の揃った Mac で流す"; fi
exit "$rc"
