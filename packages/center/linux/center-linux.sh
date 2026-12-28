#!/usr/bin/env bash
# Linux の center の配置を扱う（docs/ops/center-linux.md）。systemctl は呼ばない（止める・起こすのは手順の側）。
#   center-linux.sh render   --user <name> --home <abs> --path <abs:abs...> [--group <name>] [--prefix <abs>] [--bind <addr>] [--config <abs>] [--unit <name>]
#       unit を標準出力へ出す。何も書かない（macOS でも動く）
#   center-linux.sh stage    --binary <file> --version <x.y.z> --sha256 <hex> [--prefix <abs>]
#       hash を確かめて <prefix>/releases/<version>/bantou-center に置く。同じ版が別の hash で在れば断る
#   center-linux.sh switch   --version <x.y.z> [--prefix <abs>]
#       current をその版へ向け、今までの版を previous に残す
#   center-linux.sh rollback [--prefix <abs>]
#       current と previous を入れ替える
#   center-linux.sh status   [--prefix <abs>]
# 置き場: <prefix>/releases/<version>/bantou-center、<prefix>/current・previous（releases/<version> への相対 symlink）。既定の prefix は /opt/bantou-center
set -euo pipefail

die() { echo "center-linux: $*" >&2; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

CMD="${1:-}"
[ $# -gt 0 ] && shift
USER_NAME="" GROUP_NAME="" HOME_DIR="" PATH_VALUE="" PREFIX="/opt/bantou-center" BIND="127.0.0.1" CONFIG="" UNIT="bantou-center" BINARY="" VERSION="" SHA=""
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "$1 に値が無い"
  case "$1" in
    --user) USER_NAME="$2" ;;
    --group) GROUP_NAME="$2" ;;
    --home) HOME_DIR="$2" ;;
    --path) PATH_VALUE="$2" ;;
    --prefix) PREFIX="$2" ;;
    --bind) BIND="$2" ;;
    --config) CONFIG="$2" ;;
    --unit) UNIT="$2" ;;
    --binary) BINARY="$2" ;;
    --version) VERSION="$2" ;;
    --sha256) SHA="$2" ;;
    *) die "不明な引数: $1" ;;
  esac
  shift 2
done

# unit に書く値は、systemd の引用・指定子（%）・空白を含まない文字だけにする
plain() { [[ "$2" =~ ^[A-Za-z0-9_./:@+-]+$ ]] || die "$1 に使えない文字がある: $2"; }
abs_path() {
  plain "$1" "$2"
  [[ "$2" == /* && "$2" != *:* ]] || die "$1 は絶対パスで指定する: $2"
  case "$2/" in */../* | */./*) die "$1 に . や .. を含めない: $2" ;; esac
}
name() { [[ "$2" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "$1 が名前として不正: $2"; }
version() { [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || die "--version が不正: $VERSION"; }
need_linux() { [ "$(uname -s)" = Linux ] || die "$CMD は Linux の host で流す"; }
# symlink を 1 回の rename で置き換える（途中で current が無い瞬間を作らない）
point() {
  local tmp="$PREFIX/.$1.tmp.$$"
  ln -s "$2" "$tmp"
  mv -T "$tmp" "$PREFIX/$1"
}
link_of() { readlink "$PREFIX/$1" 2>/dev/null || true; }

abs_path --prefix "$PREFIX"

case "$CMD" in
  render)
    name --user "$USER_NAME"
    [ "$USER_NAME" != root ] || die "--user に root は使えない（サービスモードは root を断る）"
    GROUP_NAME="${GROUP_NAME:-$USER_NAME}"
    name --group "$GROUP_NAME"
    name --unit "$UNIT"
    abs_path --home "$HOME_DIR"
    CONFIG="${CONFIG:-$HOME_DIR/state/center.json}"
    abs_path --config "$CONFIG"
    plain --bind "$BIND"
    plain --path "$PATH_VALUE"
    # 空の要素（cwd の意味）と相対パスは center が断る（終了 78）。置く前に断る
    case ":$PATH_VALUE:" in *::*) die "--path に空の要素がある: $PATH_VALUE" ;; esac
    IFS=: read -r -a PARTS <<<"$PATH_VALUE"
    for p in "${PARTS[@]}"; do [[ "$p" == /* ]] || die "--path の要素は絶対パスにする: $p"; done
    OUT="$(sed -e "s|@USER@|$USER_NAME|g" -e "s|@GROUP@|$GROUP_NAME|g" -e "s|@HOME@|$HOME_DIR|g" -e "s|@PATH@|$PATH_VALUE|g" \
      -e "s|@PREFIX@|$PREFIX|g" -e "s|@BIND@|$BIND|g" -e "s|@CONFIG@|$CONFIG|g" -e "s|@UNIT@|$UNIT|g" "$HERE/bantou-center.service.in")"
    if printf '%s\n' "$OUT" | grep -v '^#' | grep -qE '@[A-Z_]+@'; then die "埋めていない欄が残っている"; fi
    printf '%s\n' "$OUT"
    ;;
  stage)
    need_linux
    version
    [[ "$SHA" =~ ^[0-9a-f]{64}$ ]] || die "--sha256 は 64 桁の 16 進（小文字）"
    [ -f "$BINARY" ] || die "--binary が無い: $BINARY"
    ACTUAL="$(sha256sum "$BINARY" | cut -d' ' -f1)"
    [ "$ACTUAL" = "$SHA" ] || die "hash が合わない: 期待 $SHA 実際 $ACTUAL"
    DEST="$PREFIX/releases/$VERSION"
    if [ -e "$DEST/bantou-center" ]; then
      [ "$(sha256sum "$DEST/bantou-center" | cut -d' ' -f1)" = "$SHA" ] || die "同じ版が別の hash で在る。上書きしない: $DEST/bantou-center"
      echo "既に在る（同じ hash）: $DEST/bantou-center"
      exit 0
    fi
    install -d -m 0755 "$DEST"
    install -m 0755 "$BINARY" "$DEST/.bantou-center.tmp.$$"
    mv -T "$DEST/.bantou-center.tmp.$$" "$DEST/bantou-center"
    echo "置いた: $DEST/bantou-center ($SHA)"
    ;;
  switch)
    need_linux
    version
    [ -x "$PREFIX/releases/$VERSION/bantou-center" ] || die "その版が置かれていない（先に stage）: $PREFIX/releases/$VERSION/bantou-center"
    CUR="$(link_of current)"
    if [ "$CUR" = "releases/$VERSION" ]; then echo "変更なし: current -> $CUR"; exit 0; fi
    if [ -n "$CUR" ]; then point previous "$CUR"; fi
    point current "releases/$VERSION"
    echo "current -> releases/$VERSION（previous -> ${CUR:-無し}）"
    ;;
  rollback)
    need_linux
    CUR="$(link_of current)"
    PREV="$(link_of previous)"
    [ -n "$PREV" ] || die "previous が無い（戻す先が無い）"
    [ -x "$PREFIX/$PREV/bantou-center" ] || die "previous の先に binary が無い: $PREFIX/$PREV/bantou-center"
    point current "$PREV"
    if [ -n "$CUR" ]; then point previous "$CUR"; fi
    echo "current -> $PREV（previous -> ${CUR:-無し}）"
    ;;
  status)
    echo "current -> $(link_of current)"
    echo "previous -> $(link_of previous)"
    ls -1 "$PREFIX/releases" 2>/dev/null | sed 's/^/release: /' || true
    ;;
  *)
    sed -n '2,13p' "${BASH_SOURCE[0]}" >&2
    exit 2
    ;;
esac
