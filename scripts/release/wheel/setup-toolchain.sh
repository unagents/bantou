# fetch.sh と compile.sh の共通部分。固定した Rust と source を /build に展開する。
mkdir -p /build/src /build/rust /build/cargo
tar -xJf /inputs/rust-1.94.0-x86_64-unknown-linux-gnu.tar.xz -C /tmp
/tmp/rust-1.94.0-x86_64-unknown-linux-gnu/install.sh --prefix=/build/rust \
  --components=rustc,cargo,rust-std-x86_64-unknown-linux-gnu --disable-ldconfig >/dev/null
tar -xzf /inputs/apple_platform_py-0.1.0.tar.gz -C /build/src --strip-components 1 --no-same-owner
export PATH="/build/rust/bin:$PATH" CARGO_HOME=/build/cargo
