#!/usr/bin/env bash
# release.sh の clone（WORK）と成果物（OUT）の置き場を決める。source して使う（単体では何もしない）。
# BANTOU_RELEASE_DIR: その親 dir（絶対 path）。無ければ /tmp（今までと同じ）。
# resolve_release_dirs <version> → REL_DIR・WORK・OUT を設定する。失敗は return 1。
resolve_release_dirs() {
  local version="$1"
  REL_DIR="${BANTOU_RELEASE_DIR:-/tmp}"
  case "$REL_DIR" in
    /*) ;;
    *) echo "error: BANTOU_RELEASE_DIR must be an absolute path: $REL_DIR" >&2; return 1 ;;
  esac
  REL_DIR="${REL_DIR%/}"
  [[ -n "$REL_DIR" ]] || { echo "error: BANTOU_RELEASE_DIR must not be /" >&2; return 1; }
  WORK="$REL_DIR/bantou-rel-$version"
  OUT="$REL_DIR/bantou-rel-$version-out"
}
