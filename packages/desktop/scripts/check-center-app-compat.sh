#!/bin/bash
# Release prep (Mac, local): does a built bantou-center.app pass the bundle check of an OLD updater?
# Usage: scripts/check-center-app-compat.sh <bantou-center.app dir> [old-tag ...]   (default old tags: v0.1.100 v0.1.101)
#
# For each old tag, the required-file list is taken mechanically from that tag's
# packages/center-app/scripts/update-center.sh (the `for f in ... ; do [ -e "$SRC/$f" ]` loop in the dmg check, not a
# retyped list) and applied to the app. Also: the stub runs and exits non-zero, codesign --verify --deep --strict passes.
# Exit 0 = pass, 1 = fail. Needs git (tags fetched) and, for the signature check, macOS codesign.
set -u
APP="${1:-}"
[ -d "$APP" ] || { echo "usage: $0 <bantou-center.app> [old-tag ...]" >&2; exit 2; }
shift
TAGS=("$@")
[ "${#TAGS[@]}" -gt 0 ] || TAGS=(v0.1.100 v0.1.101)
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)" || exit 2
LABEL="jp.grrow.bantou-center"
rc=0
for tag in "${TAGS[@]}"; do
  src="$(git -C "$ROOT" show "${tag}:packages/center-app/scripts/update-center.sh")" || { echo "FAIL: ${tag} を読めない" >&2; rc=1; continue; }
  line="$(printf '%s\n' "$src" | grep -E '^for f in .*; do$' | grep 'Contents/MacOS' | head -n 1)"
  [ -n "$line" ] || { echo "FAIL: ${tag} の要求の一覧を取り出せない" >&2; rc=1; continue; }
  list="${line#for f in }"
  list="${list%; do}"
  # 一覧は ${LABEL} だけを展開する（取り出した行は評価しない）
  files=()
  for w in $list; do
    w="${w%\"}"; w="${w#\"}"
    files+=("${w//\$\{LABEL\}/$LABEL}")
  done
  [ "${#files[@]}" -gt 0 ] || { echo "FAIL: ${tag} の要求の一覧が 0 件" >&2; rc=1; continue; }
  for f in ${files[@]+"${files[@]}"}; do
    if [ -e "$APP/$f" ]; then echo "ok   ${tag}: $f"; else echo "FAIL ${tag}: $f が無い" >&2; rc=1; fi
  done
done
stub="$APP/Contents/MacOS/bantou-pty-wrapper"
if [ -x "$stub" ]; then
  "$stub" >/dev/null 2>"${TMPDIR:-/tmp}/.stub-err.$$"; code=$?
  if [ "$code" -ne 0 ] && [ "$(wc -l <"${TMPDIR:-/tmp}/.stub-err.$$" | tr -d ' ')" = 1 ]; then echo "ok   stub: exit ${code}, stderr 1 行"; else echo "FAIL stub: exit ${code} / stderr が 1 行でない" >&2; rc=1; fi
  rm -f "${TMPDIR:-/tmp}/.stub-err.$$"
else
  echo "FAIL stub: 実行できない" >&2; rc=1
fi
if command -v codesign >/dev/null 2>&1; then
  if codesign --verify --deep --strict "$APP" 2>/dev/null; then echo "ok   codesign --verify --deep --strict"; else echo "FAIL codesign が通らない" >&2; rc=1; fi
else
  echo "skip codesign (macOS 以外)"
fi
[ "$rc" -eq 0 ] && echo "PASS" || echo "FAILED" >&2
exit "$rc"
