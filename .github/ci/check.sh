#!/usr/bin/env bash
# 公開の検証の 1 job 分（.github/workflows/pr-checks.yml と手元で同じ物を流す。説明は docs/ops/ci.md）。
#   bash .github/ci/check.sh <center|server|contracts> [prepare|typecheck|test|build|all]
# 置き場: $BANTOU_CI_DIR（無ければ $RUNNER_TEMP か $TMPDIR の下の bantou-ci）/<job>。all（既定）は終わりに消す。
set -euo pipefail

JOB="${1:-}"
STEP="${2:-all}"
case "$JOB" in
  center | server | contracts) ;;
  *) echo "usage: check.sh <center|server|contracts> [prepare|typecheck|test|build|all]（build は server だけ）" >&2; exit 2 ;;
esac
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP_ROOT="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
DIR="${BANTOU_CI_DIR:-${TMP_ROOT%/}/bantou-ci}/$JOB"

# 認証情報と、動いている session の印は、検証へ渡さない
unset JAI_NPM_TOKEN GH_TOKEN GITHUB_TOKEN NODE_AUTH_TOKEN ANTHROPIC_API_KEY OPENAI_API_KEY BANTOU_SESSION_TOKEN
export NUXT_TELEMETRY_DISABLED=1

in_pkg() { echo "== packages/$1: ${*:2}"; (cd "$DIR/packages/$1" && "${@:2}"); }
# #3・#4 の workspace は、在る時だけ流す（在って script が無い・落ちるのは失敗）
contracts() {
  in_pkg protocol npm run "$1"
  local p
  for p in agent-runtime agent-plugins; do
    if [[ -d "$DIR/packages/$p" ]]; then in_pkg "$p" npm run "$1"; else echo "== packages/$p: まだ無い（#3・#4）"; fi
  done
}
center_typecheck() {
  if [[ -f "$DIR/packages/center/tsconfig.public.json" ]]; then in_pkg center node_modules/.bin/tsc --noEmit -p tsconfig.public.json; else in_pkg center npm run typecheck; fi
}

step() {
  case "$JOB:$1" in
    center:prepare | server:prepare | contracts:prepare) node "$REPO/.github/ci/prepare.mjs" "$JOB" "$DIR" ;;
    center:typecheck) center_typecheck ;;
    center:test) in_pkg center node "$DIR/.github/ci/center-test.mjs" ;;
    server:test | server:typecheck | server:build) in_pkg server npm run "$1" ;;
    contracts:typecheck | contracts:test) contracts "$1" ;;
    *) echo "$JOB に $1 の段は無い" >&2; exit 2 ;;
  esac
}

if [[ "$STEP" != all ]]; then step "$STEP"; exit; fi
trap 'rm -rf "$DIR"' EXIT
step prepare
step typecheck
step test
if [[ "$JOB" == server ]]; then step build; fi
