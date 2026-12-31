#!/usr/bin/env bash
# Linux の center を npx の入口で起こす systemd unit を描く（#273。docs/ops/center-npx.md）。
# systemctl は呼ばない。何も書かない（標準出力へ出すだけ。macOS でも動く）。
#   center-npx.sh render --path <abs:abs...> [--version <latest|x.y.z>] [--npx <abs>] [--user <name>] [--group <name>]
#                        [--home <abs>] [--config <abs>] [--bind <addr>]
# 既定: version latest、npx /usr/bin/npx、user bantou、home /opt/bantou/center、
#       config <home>/.local/state/bantou-center/center.json、bind 127.0.0.1
# --path には npx の在る dir を含める（npx は同じ dir の node で動く）。npm も同じ dir の物を使う。
# 既存の入口（center-linux.sh。supervisord + 固定 binary）とは別。同じ state で両方を同時に動かさない。
set -euo pipefail

die() { echo "center-npx: $*" >&2; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

CMD="${1:-}"
[ $# -gt 0 ] && shift
USER_NAME="bantou" GROUP_NAME="" HOME_DIR="/opt/bantou/center" PATH_VALUE="" BIND="127.0.0.1" CONFIG="" VERSION="latest" NPX="/usr/bin/npx"
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "$1 に値が無い"
  case "$1" in
    --user) USER_NAME="$2" ;;
    --group) GROUP_NAME="$2" ;;
    --home) HOME_DIR="$2" ;;
    --path) PATH_VALUE="$2" ;;
    --bind) BIND="$2" ;;
    --config) CONFIG="$2" ;;
    --version) VERSION="$2" ;;
    --npx) NPX="$2" ;;
    *) die "不明な引数: $1" ;;
  esac
  shift 2
done

# unit に書く値は、引用・指定子（%）・空白を含まない文字だけにする。@ も断る（後の置換で別の欄の値に書き換わる）
plain() { [[ "$2" =~ ^[A-Za-z0-9_./:+-]+$ ]] || die "$1 に使えない文字がある: $2"; }
abs_path() {
  plain "$1" "$2"
  [[ "$2" == /* && "$2" != *:* ]] || die "$1 は絶対パスで指定する: $2"
  case "$2/" in */../* | */./*) die "$1 に . や .. を含めない: $2" ;; esac
}
name() { [[ "$2" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "$1 が名前として不正: $2"; }

case "$CMD" in
  render)
    name --user "$USER_NAME"
    [ "$USER_NAME" != root ] || die "--user に root は使えない（サービスモードは root を断る）"
    GROUP_NAME="${GROUP_NAME:-$USER_NAME}"
    name --group "$GROUP_NAME"
    abs_path --home "$HOME_DIR"
    CONFIG="${CONFIG:-$HOME_DIR/.local/state/bantou-center/center.json}"
    abs_path --config "$CONFIG"
    abs_path --npx "$NPX"
    plain --bind "$BIND"
    # 版は latest か x.y.z だけ（範囲や他の tag は、起こし直しで何が起きるかが読めなくなる）
    [[ "$VERSION" == latest || "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "--version は latest か x.y.z: $VERSION"
    [ -n "$PATH_VALUE" ] || die "--path が無い"
    plain --path "$PATH_VALUE"
    # 空の要素（cwd の意味）と相対パスは center が断る（終了 78）。描く前に断る
    case ":$PATH_VALUE:" in *::*) die "--path に空の要素がある: $PATH_VALUE" ;; esac
    IFS=: read -r -a PARTS <<<"$PATH_VALUE"
    for p in "${PARTS[@]}"; do [[ "$p" == /* ]] || die "--path の要素は絶対パスにする: $p"; done
    case ":$PATH_VALUE:" in *":$(dirname "$NPX"):"*) ;; *) die "--path に npx の dir が無い（node を見つけられない）: $(dirname "$NPX")" ;; esac
    # 固定版は cache に在っても同じ版なので、起動の前の確定は要らない
    if [ "$VERSION" = latest ]; then KEEP=LATEST DROP=PINNED; else KEEP=PINNED DROP=LATEST; fi
    OUT="$(sed -e "/^@$DROP@/d" -e "s|^@$KEEP@||" -e "s|@NPM@|$(dirname "$NPX")/npm|g" -e "s|@USER@|$USER_NAME|g" -e "s|@GROUP@|$GROUP_NAME|g" -e "s|@HOME@|$HOME_DIR|g" -e "s|@PATH@|$PATH_VALUE|g" \
      -e "s|@NPX@|$NPX|g" -e "s|@VERSION@|$VERSION|g" -e "s|@BIND@|$BIND|g" -e "s|@CONFIG@|$CONFIG|g" "$HERE/bantou-center-npx.service.in")"
    # 埋めていない欄が残っていれば断る（注釈の行は見ない）
    LEFT="$(printf '%s\n' "$OUT" | grep -v '^#' | grep -cE '@[A-Z_]+@' || true)"
    [ "$LEFT" = 0 ] || die "埋めていない欄が残っている"
    printf '%s\n' "$OUT"
    ;;
  *)
    sed -n '2,9p' "${BASH_SOURCE[0]}" >&2
    exit 2
    ;;
esac
