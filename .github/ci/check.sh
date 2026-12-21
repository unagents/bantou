#!/usr/bin/env bash
# 公開の検証の 1 job 分（.github/workflows/pr-checks.yml と手元で同じ物を流す。説明は docs/ops/ci.md）。
#   bash .github/ci/check.sh <center|server|contracts|screens> [prepare|typecheck|test|build|all]
# 置き場: $BANTOU_CI_DIR（無ければ $RUNNER_TEMP か $TMPDIR の下の bantou-ci）/<job>。all（既定）は、自分で作った置き場だけを終わりに消す。
set -euo pipefail

JOB="${1:-}"
STEP="${2:-all}"
case "$JOB" in
  center | server | contracts | screens) ;;
  *) echo "usage: check.sh <center|server|contracts|screens> [prepare|typecheck|test|build|all]（build は server だけ）" >&2; exit 2 ;;
esac
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP_ROOT="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
DIR="${BANTOU_CI_DIR:-${TMP_ROOT%/}/bantou-ci}/$JOB"

# 認証情報と、動いている session の印は、検証へ渡さない
unset JAI_NPM_TOKEN GH_TOKEN GITHUB_TOKEN NODE_AUTH_TOKEN ANTHROPIC_API_KEY OPENAI_API_KEY BANTOU_SESSION_TOKEN
export NUXT_TELEMETRY_DISABLED=1

in_pkg() { echo "== packages/$1: ${*:2}"; (cd "$DIR/packages/$1" && "${@:2}"); }
# test が 1 件も流れていない（file が見つからない等）のに成功にしない。log の「# tests N」（node）・「Ran N tests」（bun）の合計が 1 以上である事を確かめる
count_tests() {
  local n
  n=$(grep -hE '^# tests [0-9]+|^Ran [0-9]+ tests?' "$1" | grep -oE '[0-9]+' | awk '{s+=$1} END {print s+0}')
  if [[ "$n" -lt 1 ]]; then echo "$2: 流れた test が 0 件（test の file が見つからない等）。落とす" >&2; return 1; fi
}
# in_pkg の test 版: 流して、件数が 1 以上である事も確かめる（$1 = package、$2 以降 = 命令）
in_pkg_test() {
  local log; log="$(mktemp "$DIR/.test-log.XXXXXX")"
  in_pkg "$@" 2>&1 | tee "$log" || { rm -f "$log"; return 1; }
  count_tests "$log" "packages/$1" || { rm -f "$log"; return 1; }
  rm -f "$log"
}
# protocol と、prepare.mjs が決めた agent の契約の package（印の file に 1 行ずつ）を流す
contracts() {
  local run=in_pkg; [[ "$1" != test ]] || run=in_pkg_test
  $run protocol npm run "$1"
  [[ -s "$DIR/.bantou-ci" ]] || { echo "agent の契約の package が決まっていない。先に prepare を流す" >&2; exit 1; }
  local p
  while IFS= read -r p; do $run "$p" npm run "$1" </dev/null; done <"$DIR/.bantou-ci"
}

# screens の test: ui・center-client・web は互いに独立なので並行に流し、どれが落ちても最後まで流して、全部の結果で判定する
screens_test() {
  local logs="$DIR/.screens-logs" names=(ui center-client web) pids=() n i fail=0
  mkdir -p "$logs"
  for n in "${names[@]}"; do
    case "$n" in ui) (cd "$DIR/packages/ui" && bun test test) ;; *) (cd "$DIR/packages/$n" && npm test) ;; esac >"$logs/$n.log" 2>&1 </dev/null &
    pids+=("$!")
  done
  for i in "${!names[@]}"; do
    if wait "${pids[$i]}" && count_tests "$logs/${names[$i]}.log" "packages/${names[$i]}" 2>"$logs/${names[$i]}.cnt"; then echo "== packages/${names[$i]}: 成功"; else echo "== packages/${names[$i]}: 失敗"; fail=1; fi
    cat "$logs/${names[$i]}.log" "$logs/${names[$i]}.cnt" 2>/dev/null
  done
  [[ $fail -eq 0 ]] || { echo "screens: 落ちた物がある" >&2; exit 1; }
}

step() {
  case "$JOB:$1" in
    center:prepare | server:prepare | contracts:prepare | screens:prepare) node "$REPO/.github/ci/prepare.mjs" "$JOB" "$DIR" ;;
    center:test) in_pkg_test center node "$DIR/.github/ci/center-test.mjs" ;;
    server:test) in_pkg_test server npm run test && bash "$REPO/packages/desktop/scripts/test-release-dirs.sh" ;;
    center:typecheck | server:typecheck | server:build) in_pkg "$JOB" npm run "$1" ;;
    contracts:typecheck | contracts:test) contracts "$1" ;;
    screens:typecheck) in_pkg center-client npm run typecheck ;;
    screens:test) screens_test ;;
    *) echo "$JOB に $1 の段は無い" >&2; exit 2 ;;
  esac
}

if [[ "$STEP" != all ]]; then step "$STEP"; exit; fi
# prepare が通った後だけ片付ける。通らない時（置き場が他人の dir で断られた時も）は何も消さない
step prepare
trap '[[ ! -f "$DIR/.bantou-ci" ]] || rm -rf "$DIR"' EXIT
step typecheck
step test
if [[ "$JOB" == server ]]; then step build; fi
