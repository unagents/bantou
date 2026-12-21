#!/usr/bin/env bash
# release-dirs.sh の確かめ。公開・clone・build はしない。path の解決だけを見る。
# Usage: bash packages/desktop/scripts/test-release-dirs.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=release-dirs.sh
source "$HERE/release-dirs.sh"

fail=0
eq() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: got '$2' want '$3'" >&2; fail=1; fi; }

T="$(mktemp -d "${TMPDIR:-/tmp}/release-dirs-test.XXXXXX")"
trap 'rm -rf "$T"' EXIT

# 既定は今までと同じ /tmp
unset BANTOU_RELEASE_DIR
resolve_release_dirs 0.1.122
eq "default REL_DIR" "$REL_DIR" "/tmp"
eq "default WORK" "$WORK" "/tmp/bantou-rel-0.1.122"
eq "default OUT" "$OUT" "/tmp/bantou-rel-0.1.122-out"

# 指定した dir の下に揃う（末尾の / は落とす）
BANTOU_RELEASE_DIR="$T/rel/" resolve_release_dirs 0.1.122
eq "custom REL_DIR" "$REL_DIR" "$T/rel"
eq "custom WORK" "$WORK" "$T/rel/bantou-rel-0.1.122"
eq "custom OUT" "$OUT" "$T/rel/bantou-rel-0.1.122-out"

# 後始末（release.sh の on_exit と同じ形）が、その dir の中だけを消す
mkdir -p "$T/rel" "$WORK" "$OUT"
mkdir -p "$T/keep"
( cd "$REL_DIR" && rm -rf "$WORK" "$OUT" )
[[ ! -e "$WORK" && ! -e "$OUT" && -d "$T/keep" ]] && echo "ok   cleanup removes WORK/OUT only" || { echo "FAIL cleanup" >&2; fail=1; }

# 相対 path・/ は断る
if (BANTOU_RELEASE_DIR="rel" resolve_release_dirs 0.1.122) 2>/dev/null; then echo "FAIL relative accepted" >&2; fail=1; else echo "ok   relative path refused"; fi
if (BANTOU_RELEASE_DIR="/" resolve_release_dirs 0.1.122) 2>/dev/null; then echo "FAIL / accepted" >&2; fail=1; else echo "ok   / refused"; fi

exit "$fail"
