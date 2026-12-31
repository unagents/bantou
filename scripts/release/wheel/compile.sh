#!/usr/bin/env bash
# build.sh が container の中で流す。network なしで wheel を 1 つ作り、/out に置く。
set -euo pipefail
(cd /inputs && sha256sum -c --quiet /recipe/inputs.sha256)
source /recipe/setup-toolchain.sh
cp /inputs/vendor.toml "$CARGO_HOME/config.toml"
# 時刻と並びで中身が変わらないようにする。値は 0.1.0 の公開日（2026-08-12T00:00:00Z）
export SOURCE_DATE_EPOCH=1786492800 PYTHONHASHSEED=0 LC_ALL=C TZ=UTC CARGO_NET_OFFLINE=true CARGO_INCREMENTAL=0
PY=/opt/python/cp312-cp312/bin
$PY/pip install --quiet --root-user-action ignore --disable-pip-version-check --no-index --no-deps \
  --find-links /inputs/wheels --require-hashes -r /recipe/build-requirements.txt
cd /build/src
before="$(sha256sum Cargo.lock)"
$PY/pip wheel --disable-pip-version-check --no-index --no-deps --no-build-isolation -w /build/raw .
[[ "$(sha256sum Cargo.lock)" == "$before" ]] || { echo "error: build が Cargo.lock を変えた" >&2; exit 1; }
auditwheel repair --plat manylinux_2_28_x86_64 -w /out /build/raw/*.whl
{
  rustc --version; cargo --version; gcc --version | head -1; ld --version | head -1; $PY/python --version; auditwheel --version
  echo "Cargo.lock $before"
  cat /recipe/inputs.sha256
} >/out/build-info.txt
