#!/usr/bin/env bash
# #273 x64 受入の準備。正式 asset を認証なしで取り、sha256 を照合して npm package を組み立てる。root 不要。
# 使い方: bash prepare.sh <作業 dir（新規の絶対 path）>
set -euo pipefail
die() { echo "prepare: $*" >&2; exit 1; }
BASE=83f64f212bc5d907c02730e3bee11931ea509529
HERE="$(cd "$(dirname "$0")" && pwd)"; REPO="$(cd "$HERE/../.." && pwd)"
W="${1:-}"
[[ "$W" =~ ^/[A-Za-z0-9_./-]+$ ]] || die "作業 dir を絶対 path で渡す（英数字と _ . / - だけ）"
[ ! -e "$W" ] || die "$W が既に在る"
[ "$(id -u)" != 0 ] || die "root では流さない"
[ "$(uname -sm)" = "Linux x86_64" ] || die "Linux x86_64 ではない: $(uname -sm)"
for c in git curl node npm npx sha256sum systemctl; do command -v "$c" >/dev/null || die "$c が無い"; done
[ "$(node -p 'Number(process.versions.node.split(".")[0])')" -ge 22 ] || die "node 22 以上が要る: $(node -v)"
systemctl --user show-environment >/dev/null || die "systemd の user manager に繋げない（権限を変えずに中止して報告する）"
for p in 14873 17910; do ! (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null || die "port $p が使用中"; done
git -C "$REPO" diff --quiet "$BASE" HEAD -- packages/center LICENSE || die "packages/center か LICENSE が $BASE と違う"
[ -z "$(git -C "$REPO" status --porcelain -- packages/center LICENSE)" ] || die "packages/center に未 commit の変更が在る"

mkdir -p "$W"
for v in 0.1.130 0.1.131; do
  mkdir -p "$W/rel/$v"
  for f in "bantou-center-$v-linux-x64" "bantou-center-$v-linux-arm64" manifest.json; do
    curl -fsSL --retry 2 -o "$W/rel/$v/$f" "https://github.com/unagents/bantou/releases/download/v$v/$f"
  done
done
(cd "$W" && sha256sum -c "$HERE/SHA256SUMS.assets")
for v in 0.1.130 0.1.131; do
  node "$REPO/packages/center/scripts/build-npm.mjs" --manifest "$W/rel/$v/manifest.json" --bindir "$W/rel/$v" --outdir "$W/pkgs/$v"
done
(cd "$W" && sha256sum -c "$HERE/SHA256SUMS.packages")
# 隔離 registry。arm64 の試験と同じ版。公開 npm から取るだけで、公開はしない
npm install --prefix "$W/registry" --cache "$W/npm-cache" --no-fund --no-audit --loglevel=error verdaccio@6.11.6
echo "準備完了: $W"
