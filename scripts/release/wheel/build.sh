#!/usr/bin/env bash
# 照合済みの source から、apple-platform-py の Linux x86_64 の wheel を、入力と手順を固定して作る（docs/adr/0001-release-signing-with-uv.md）。
# 使い方: scripts/release/wheel/build.sh <まだ無い出力 dir>
# 要る物: linux/amd64 の container を流せる docker。鍵も本番の環境も使わない。container は毎回捨てる。
# 流れ: 入力の取得と hash の照合（network あり）→ build（network なし）。もう一度流して同じ hash になるかは未確認
set -euo pipefail
IMAGE="quay.io/pypa/manylinux_2_28_x86_64@sha256:25f75f7332e4b98ba5076ee23a4214d7e4234a558dd926fc547dac0b6f7400be"
HERE="$(cd "$(dirname "$0")" && pwd)"
[[ $# == 1 && ! -e "$1" ]] || { echo "使い方: $0 <まだ無い出力 dir>" >&2; exit 2; }
mkdir -p "$1"
OUT="$(cd "$1" && pwd)"
mkdir "$OUT/inputs" "$OUT/build"
run() { docker run --rm --platform linux/amd64 --cap-drop ALL --security-opt no-new-privileges -v "$HERE:/recipe:ro" "$@"; }

run -v "$OUT/inputs:/inputs" "$IMAGE" bash /recipe/fetch.sh
run --network none -v "$OUT/inputs:/inputs:ro" -v "$OUT/build:/out" "$IMAGE" bash /recipe/compile.sh
cp "$OUT"/build/*.whl "$OUT/"
{ echo "image $IMAGE"; cat "$OUT/build/build-info.txt"; } >"$OUT/build-info.txt"
(cd "$OUT" && shasum -a 256 ./*.whl | sed 's#\./##' | tee SHA256SUMS)
