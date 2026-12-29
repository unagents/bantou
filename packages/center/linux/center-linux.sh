#!/usr/bin/env bash
# Linux の center の配置を扱う（docs/ops/center-linux.md）。systemctl は呼ばない（止める・起こすのは手順の側）。
#   center-linux.sh render      --path <abs:abs...> [--user <name>] [--group <name>] [--home <abs>] [--bin-dir <abs>] [--supervisor-dir <abs>] [--unit <name>]
#       systemd の unit を標準出力へ出す。何も書かない（macOS でも動く）
#   center-linux.sh render-conf --path <abs:abs...> [--home <abs>] [--bin-dir <abs>] [--supervisor-dir <abs>] [--bind <addr>] [--config <abs>] [--unit <name>]
#       supervisord の config を標準出力へ出す。何も書かない（macOS でも動く）
#   center-linux.sh supervisord [--binary <file>] [--arch <amd64|arm64>] [--bin-dir <abs>] [--replace yes]
#       Go 版 supervisord の固定版を、この script が持つ digest と照合して <bin-dir>/supervisord に置く。--binary が無ければ公式の release から取る
#   center-linux.sh place       --binary <file> --sha256 <hex> [--bin-dir <abs>] [--replace yes]
#       hash を確かめて <bin-dir>/bantou-center に置く。別の hash の物が在れば --replace yes が無い限り断る
#   center-linux.sh updater     [--bin-dir <abs>] [--replace yes]
#       更新の script（update-center-linux.sh）を <bin-dir> に置く。unit の ExecStartPre / ExecStartPost が呼ぶので、unit を入れる前に置く
#   center-linux.sh status      [--bin-dir <abs>]
# 置き場（固定。版ごとの dir も symlink も作らない）: <bin-dir>/bantou-center、<bin-dir>/supervisord。既定の bin-dir は /opt/bantou/bin
# 既定: user bantou、home /opt/bantou/center、supervisor-dir <home>/supervisor、config <home>/.local/state/bantou-center/center.json
set -euo pipefail

die() { echo "center-linux: $*" >&2; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Go 版 supervisord の固定版（ochinchina/supervisord。digest は GitHub の release API の値）
SV_VERSION="v0.7.7"
SV_URL="https://github.com/ochinchina/supervisord/releases/download/$SV_VERSION"
SV_SHA_AMD64="8efcdadcfcbd57de4a451a2fa5c7efbeb2c04b51239616ead6891ddbb3116d12"
SV_SHA_ARM64="ad0f3fa383ef07cbe0598a61f4af22aa8379922226cdc7a399f7dc934d119a1b"

CMD="${1:-}"
[ $# -gt 0 ] && shift
USER_NAME="bantou" GROUP_NAME="" HOME_DIR="/opt/bantou/center" PATH_VALUE="" BIN_DIR="/opt/bantou/bin" SUPERVISOR_DIR="" BIND="127.0.0.1" CONFIG="" UNIT="bantou-center" BINARY="" SHA="" ARCH="" REPLACE=""
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "$1 に値が無い"
  case "$1" in
    --user) USER_NAME="$2" ;;
    --group) GROUP_NAME="$2" ;;
    --home) HOME_DIR="$2" ;;
    --path) PATH_VALUE="$2" ;;
    --bin-dir) BIN_DIR="$2" ;;
    --supervisor-dir) SUPERVISOR_DIR="$2" ;;
    --bind) BIND="$2" ;;
    --config) CONFIG="$2" ;;
    --unit) UNIT="$2" ;;
    --binary) BINARY="$2" ;;
    --sha256) SHA="$2" ;;
    --arch) ARCH="$2" ;;
    --replace) REPLACE="$2" ;;
    *) die "不明な引数: $1" ;;
  esac
  shift 2
done

# unit・config に書く値は、引用・指定子（%）・空白を含まない文字だけにする
# @ も断る（値の中の @欄@ が、後の置換で別の欄の値に書き換わる）
plain() { [[ "$2" =~ ^[A-Za-z0-9_./:+-]+$ ]] || die "$1 に使えない文字がある: $2"; }
abs_path() {
  plain "$1" "$2"
  [[ "$2" == /* && "$2" != *:* ]] || die "$1 は絶対パスで指定する: $2"
  case "$2/" in */../* | */./*) die "$1 に . や .. を含めない: $2" ;; esac
}
name() { [[ "$2" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "$1 が名前として不正: $2"; }
need_linux() { [ "$(uname -s)" = Linux ] || die "$CMD は Linux の host で流す"; }
sha_of() { sha256sum "$1" | cut -d' ' -f1; }
# render と render-conf に共通の値を確かめる
common() {
  name --unit "$UNIT"
  abs_path --home "$HOME_DIR"
  SUPERVISOR_DIR="${SUPERVISOR_DIR:-$HOME_DIR/supervisor}"
  abs_path --supervisor-dir "$SUPERVISOR_DIR"
  [ -n "$PATH_VALUE" ] || die "--path が無い"
  plain --path "$PATH_VALUE"
  # 空の要素（cwd の意味）と相対パスは center が断る（終了 78）。置く前に断る
  case ":$PATH_VALUE:" in *::*) die "--path に空の要素がある: $PATH_VALUE" ;; esac
  IFS=: read -r -a PARTS <<<"$PATH_VALUE"
  for p in "${PARTS[@]}"; do [[ "$p" == /* ]] || die "--path の要素は絶対パスにする: $p"; done
}
# 埋めていない欄が残っていれば断る（$1 は注釈の行頭の字）
emit() {
  if printf '%s\n' "$2" | grep -v "^$1" | grep -qE '@[A-Z_]+@'; then die "埋めていない欄が残っている"; fi
  printf '%s\n' "$2"
}
# hash を確かめて <bin-dir>/<名前> に 1 回の rename で置く（途中で file が無い瞬間を作らない）
put() {
  local actual dest="$BIN_DIR/$3"
  actual="$(sha_of "$1")"
  [ "$actual" = "$2" ] || die "hash が合わない: 期待 $2 実際 $actual"
  if [ -e "$dest" ]; then
    if [ "$(sha_of "$dest")" = "$2" ]; then echo "既に在る（同じ hash）: $dest"; return 0; fi
    [ "$REPLACE" = yes ] || die "別の hash の物が在る。上書きしない（置き換える時は --replace yes）: $dest"
  fi
  install -d -m 0755 "$BIN_DIR"
  install -m 0755 "$1" "$BIN_DIR/.$3.tmp.$$"
  mv -T "$BIN_DIR/.$3.tmp.$$" "$dest"
  echo "置いた: $dest ($2)"
}

abs_path --bin-dir "$BIN_DIR"
[ -z "$REPLACE" ] || [ "$REPLACE" = yes ] || die "--replace の値は yes だけ: $REPLACE"

case "$CMD" in
  render)
    name --user "$USER_NAME"
    [ "$USER_NAME" != root ] || die "--user に root は使えない（サービスモードは root を断る）"
    GROUP_NAME="${GROUP_NAME:-$USER_NAME}"
    name --group "$GROUP_NAME"
    common
    emit '#' "$(sed -e "s|@USER@|$USER_NAME|g" -e "s|@GROUP@|$GROUP_NAME|g" -e "s|@HOME@|$HOME_DIR|g" -e "s|@PATH@|$PATH_VALUE|g" \
      -e "s|@BIN_DIR@|$BIN_DIR|g" -e "s|@SUPERVISOR_DIR@|$SUPERVISOR_DIR|g" -e "s|@UNIT@|$UNIT|g" "$HERE/bantou-center.service.in")"
    ;;
  render-conf)
    common
    CONFIG="${CONFIG:-$HOME_DIR/.local/state/bantou-center/center.json}"
    abs_path --config "$CONFIG"
    plain --bind "$BIND"
    emit ';' "$(sed -e "s|@HOME@|$HOME_DIR|g" -e "s|@PATH@|$PATH_VALUE|g" -e "s|@BIN_DIR@|$BIN_DIR|g" -e "s|@SUPERVISOR_DIR@|$SUPERVISOR_DIR|g" \
      -e "s|@BIND@|$BIND|g" -e "s|@CONFIG@|$CONFIG|g" -e "s|@UNIT@|$UNIT|g" "$HERE/supervisord.conf.in")"
    ;;
  supervisord)
    need_linux
    case "${ARCH:-$(uname -m)}" in
      x86_64 | amd64) ARCH=amd64 WANT="$SV_SHA_AMD64" ;;
      aarch64 | arm64) ARCH=arm64 WANT="$SV_SHA_ARM64" ;;
      *) die "対応していない CPU: ${ARCH:-$(uname -m)}" ;;
    esac
    if [ -z "$BINARY" ]; then
      TMP="$(mktemp)"
      trap 'rm -f "$TMP"' EXIT
      curl -fsSL --max-time 300 -o "$TMP" "$SV_URL/supervisord_linux_$ARCH" || die "取得に失敗: $SV_URL/supervisord_linux_$ARCH"
      BINARY="$TMP"
    fi
    [ -f "$BINARY" ] || die "--binary が無い: $BINARY"
    put "$BINARY" "$WANT" supervisord
    echo "supervisord $SV_VERSION linux/$ARCH"
    ;;
  place)
    need_linux
    [[ "$SHA" =~ ^[0-9a-f]{64}$ ]] || die "--sha256 は 64 桁の 16 進（小文字）"
    [ -f "$BINARY" ] || die "--binary が無い: $BINARY"
    put "$BINARY" "$SHA" bantou-center
    ;;
  updater)
    need_linux
    [ -f "$HERE/update-center-linux.sh" ] || die "update-center-linux.sh が無い: $HERE"
    put "$HERE/update-center-linux.sh" "$(sha_of "$HERE/update-center-linux.sh")" update-center-linux.sh
    ;;
  status)
    need_linux
    for f in bantou-center supervisord update-center-linux.sh; do
      if [ -f "$BIN_DIR/$f" ]; then echo "$BIN_DIR/$f $(sha_of "$BIN_DIR/$f")"; else echo "$BIN_DIR/$f 無し"; fi
    done
    echo "supervisord の固定版: $SV_VERSION（amd64 $SV_SHA_AMD64、arm64 $SV_SHA_ARM64）"
    ;;
  *)
    sed -n '2,15p' "${BASH_SOURCE[0]}" >&2
    exit 2
    ;;
esac
