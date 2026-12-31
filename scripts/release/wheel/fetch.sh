#!/usr/bin/env bash
# build.sh が container の中で流す。build の入力を全部取り、hash を照合して /inputs に置く。
set -euo pipefail
cd /inputs
curl -fsSLO https://files.pythonhosted.org/packages/source/a/apple-platform-py/apple_platform_py-0.1.0.tar.gz
curl -fsSLO https://static.rust-lang.org/dist/rust-1.94.0-x86_64-unknown-linux-gnu.tar.xz
sha256sum -c /recipe/inputs.sha256
/opt/python/cp312-cp312/bin/pip download --quiet --disable-pip-version-check --no-deps --only-binary :all: \
  --require-hashes -r /recipe/build-requirements.txt -d wheels
# crate は Cargo.lock の checksum と照合される
source /recipe/setup-toolchain.sh
mkdir vendor
(cd /build/src && cargo vendor --locked --versioned-dirs /inputs/vendor >/inputs/vendor.toml)
