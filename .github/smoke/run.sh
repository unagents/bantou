#!/usr/bin/env bash
# 配布候補のスモーク（.github/workflows/package-smoke.yml と手元で同じ物を流す。説明は docs/ops/ci-package-smoke.md）。
#   bash .github/smoke/run.sh server [prepare|pack|install|check|artifact|start]
#   bash .github/smoke/run.sh macos  [prepare|center-build|center-start|desktop-build|check|desktop-start]
# 段を省くと順に全部流す。server の置き場は $RUNNER_TEMP か $TMPDIR の下（repo の外）。macos は今の checkout の中で build する。
set -euo pipefail
shopt -s nullglob

# repo の中の path はここだけに書く
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SMOKE="$REPO/.github/smoke"
SERVER=packages/server
CENTER=packages/center
DESKTOP=packages/desktop
PROTOCOL=packages/protocol
CENTER_OUT="$REPO/$CENTER/dist-bin"
DESKTOP_SIDECAR="$REPO/$DESKTOP/src-tauri/binaries"
DESKTOP_BUNDLE="$REPO/$DESKTOP/src-tauri/target/release/bundle"
DESKTOP_APP="$DESKTOP_BUNDLE/macos/bantou.app"

TMP_ROOT="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
WORK="${TMP_ROOT%/}/bantou-smoke"
export BANTOU_CI_DIR="$WORK/src" NUXT_TELEMETRY_DISABLED=1
# 認証情報と、動いている session の印は渡さない
unset JAI_NPM_TOKEN GH_TOKEN GITHUB_TOKEN NODE_AUTH_TOKEN ANTHROPIC_API_KEY OPENAI_API_KEY BANTOU_SESSION_TOKEN

version_of() { node -p 'require(process.argv[1]).version' "$REPO/$1/package.json"; }
# 前の実行の成果物を見ないように、build の前に自分の出力先を消す。1 つでも自分の置き場の中に無ければ、何も消さずに止まる
clean() {
  local p
  for p in "$@"; do
    if [[ -z "$REPO" || "$WORK" != */bantou-smoke || "/$p/" == */../* || ( "$p" != "$WORK"/?* && "$p" != "$REPO"/packages/?*/?* ) ]]; then
      echo "消してよい出力先でないので止める: '$p'" >&2
      exit 1
    fi
  done
  rm -rf -- "$@"
}

step() {
  case "$1" in
    # 写しの中に、server の要る workspace だけを lock のとおりに入れる（PR の検証と同じ script）
    server:prepare) bash "$REPO/.github/ci/check.sh" server prepare ;;
    server:pack) clean "$WORK/pack" "$WORK/install" && mkdir -p "$WORK/pack" && (cd "$BANTOU_CI_DIR/server/$SERVER" && npm pack --pack-destination "$WORK/pack") ;;
    server:install)
      local tgz=("$WORK"/pack/bantou-*.tgz)
      [[ ${#tgz[@]} -eq 1 ]] || { echo "tgz が 1 つでない: ${#tgz[@]}" >&2; exit 1; }
      clean "$WORK/install" && mkdir -p "$WORK/install" && (cd "$WORK/install" && npm install --no-fund --no-audit "${tgz[0]}")
      ;;
    server:check) node "$SMOKE/check-artifact.mjs" "$WORK/install/node_modules/bantou" ;;
    # 配る形の検査（中身・能力・起動の依頼・止める・SIGTERM の時間）。置き場は $WORK/artifact の中
    server:artifact) BANTOU_ARTIFACT_DIR="$WORK/artifact" BANTOU_ARTIFACT_PEER="$BANTOU_CI_DIR/server/$SERVER/test/fixtures/peer.mjs" node "$SMOKE/server-artifact.mjs" "$WORK"/pack/bantou-*.tgz ;;
    server:start) (cd "$WORK/install" && node "$SMOKE/server.mjs" "$WORK/install" "$(version_of "$SERVER")") ;;

    macos:prepare) (cd "$REPO" && bun install --frozen-lockfile && cd "$PROTOCOL" && npm run build) ;;
    macos:center-build) clean "$CENTER_OUT" && (cd "$REPO/$CENTER" && npm run build:bin) ;;
    macos:center-start) node "$SMOKE/center.mjs" "$CENTER_OUT/bantou-center" ;;
    # 署名・updater の鍵・dmg なし。sidecar（center）と画面は beforeBuildCommand が作る
    macos:desktop-build) clean "$DESKTOP_SIDECAR" "$DESKTOP_BUNDLE" && (cd "$REPO/$DESKTOP" && bun run tauri build --ci --no-sign --bundles app --config '{"bundle":{"createUpdaterArtifacts":false}}') ;;
    macos:check) node "$SMOKE/check-artifact.mjs" "$CENTER_OUT" "$DESKTOP_APP" ;;
    macos:desktop-start) node "$SMOKE/desktop.mjs" "$DESKTOP_APP" "$(version_of "$DESKTOP")" ;;
    *) echo "usage: run.sh server [prepare|pack|install|check|start] | macos [prepare|center-build|center-start|desktop-build|check|desktop-start]" >&2; exit 2 ;;
  esac
}

# smoke.test.mjs が source した時は、関数だけを渡す
[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0

JOB="${1:-}"
if [[ $# -ge 2 ]]; then step "$JOB:$2"; exit; fi
case "$JOB" in
  server) for s in prepare pack install check artifact start; do step "server:$s"; done ;;
  macos) for s in prepare center-build center-start desktop-build check desktop-start; do step "macos:$s"; done ;;
  *) step "$JOB:" ;;
esac
