#!/usr/bin/env bash
# JAI の SDK（@jai-tools/agent-sdk）を bun の cache へ置く。
# GitHub Packages を読めない利用者が release を流す Mac で、読める利用者が 1 回流す（docs/ops/release.md の 1.4 節）。
# Usage: packages/desktop/scripts/jai-sdk-cache.sh [--for <user>] [--lock <bun.lock>]
#   --for  : 置く先の利用者（sudo -n で成れる事）。省くと自分の cache へ置く
#   --lock : 版・URL・sha512 を読む bun.lock。省くとこの repo の物
# 取る版は bun.lock の版だけ。tarball の sha512 が bun.lock と違えば置かない。token の値は出さない。
set -euo pipefail
export LC_ALL=C
FOR=""
LOCK="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/bun.lock"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --for) FOR="$2"; shift 2 ;;
    --lock) LOCK="$2"; shift 2 ;;
    *) echo "usage: $0 [--for <user>] [--lock <bun.lock>]" >&2; exit 2 ;;
  esac
done
[[ -f "$LOCK" ]] || { echo "jai-sdk-cache: NG（bun.lock が無い: $LOCK）" >&2; exit 1; }
LINE="$(grep '"@jai-tools/agent-sdk@[0-9]' "$LOCK" | head -1)"
VER="$(sed -E 's/.*"@jai-tools\/agent-sdk@([0-9][^"]*)".*/\1/' <<<"$LINE")"
URL="$(grep -o 'https://npm.pkg.github.com/download/[^"]*' <<<"$LINE" | head -1)"
SUM="$(grep -o 'sha512-[A-Za-z0-9+/=]*' <<<"$LINE" | head -1)"
[[ -n "$LINE" && -n "$VER" && -n "$URL" && -n "$SUM" ]] || { echo "jai-sdk-cache: NG（bun.lock に @jai-tools/agent-sdk の版・URL・sha512 が無い）" >&2; exit 1; }
TOKEN="${JAI_NPM_TOKEN:-$(gh auth token 2>/dev/null || true)}"
[[ -n "$TOKEN" ]] || { echo "jai-sdk-cache: NG（JAI_NPM_TOKEN が空で、gh auth token も値を返さない）" >&2; exit 1; }
TMP="$(mktemp -d /tmp/jai-sdk-cache.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT
CODE="$(curl -s -L -m 300 -o "$TMP/sdk.tgz" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$URL" || true)"
[[ "$CODE" == 200 ]] || { echo "jai-sdk-cache: NG（tarball を取れない。http=$CODE。この利用者の token は GitHub Packages を読めない）" >&2; exit 1; }
GOT="sha512-$(openssl dgst -sha512 -binary "$TMP/sdk.tgz" | base64 | tr -d '\n')"
[[ "$GOT" == "$SUM" ]] || { echo "jai-sdk-cache: NG（tarball の sha512 が bun.lock と違う。置かない）" >&2; exit 1; }
mkdir "$TMP/pkg"
tar -xzf "$TMP/sdk.tgz" -C "$TMP/pkg" --strip-components 1
compgen -G "$TMP/pkg/native/*.node" >/dev/null || { echo "jai-sdk-cache: NG（tarball に native の addon が無い）" >&2; exit 1; }
chmod -R a+rX "$TMP"
# bun の cache の dir 名（bun 1.3.13 と 1.4.2 で確かめた形）: <name>@<version>@@<registry の host>@@@1
NAME="agent-sdk@${VER}@@npm.pkg.github.com@@@1"
PLACE='set -e; D="${BUN_INSTALL_CACHE_DIR:-$HOME/.bun/install/cache}/@jai-tools"; mkdir -p "$D"; rm -rf "$D/$2.tmp"; cp -R "$1" "$D/$2.tmp"; rm -rf "$D/$2"; mv "$D/$2.tmp" "$D/$2"; echo "$D/$2"'
if [[ -n "$FOR" && "$FOR" != "$(id -un)" ]]; then
  DEST="$(sudo -n -H -u "$FOR" bash -c "$PLACE" _ "$TMP/pkg" "$NAME")" || { echo "jai-sdk-cache: NG（sudo -n で $FOR に成れない、または置けない）" >&2; exit 1; }
else
  DEST="$(bash -c "$PLACE" _ "$TMP/pkg" "$NAME")"
fi
echo "jai-sdk-cache: OK（@jai-tools/agent-sdk $VER を ${FOR:-$(id -un)} の cache へ置いた: $DEST）"
