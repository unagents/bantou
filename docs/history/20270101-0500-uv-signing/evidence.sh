#!/usr/bin/env bash
# #278 の互換と来歴の証拠を取り直す。鍵と証明書は毎回作る合成の物。Mac で、repo の root から流す。
# 使い方: docs/history/20270101-0500-uv-signing/evidence.sh <v0.1.131 の bantou.app.tar.gz と dmg を置いた dir>
# 要る物: uv、cargo、node、openssl、codesign、packages/desktop の tauri CLI（bun install）。PyPI と timestamp.apple.com に繋がる。
set -euo pipefail
ROOT="$PWD" REL="$(cd "$1" && pwd)" HERE="$(cd "$(dirname "$0")" && pwd)"
W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT
S="$ROOT/scripts/release" TAURI="$ROOT/packages/desktop/node_modules/.bin/tauri"
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PATH
uvs() { uv run --quiet --locked --script "$@"; }

echo "## 道具"
uv --version; "$TAURI" --version; sw_vers -productVersion

echo "## minisign の相互互換（署名した道具 × Rust の verifier × Node の verifier）"
cp -R "$HERE/verifier" "$W/verifier"
CARGO_TARGET_DIR="$W/target" cargo build --quiet --release --manifest-path "$W/verifier/Cargo.toml"
printf '{"a":1}' >"$W/manifest.json"; cp "$REL/bantou.app.tar.gz" "$W/"
for k in empty nonempty; do
  P=""; [[ $k == nonempty ]] && P=synthetic-pass
  CI=true "$TAURI" signer generate -w "$W/$k.key" -p "$P" >/dev/null 2>&1
  export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$P"
  for f in manifest.json bantou.app.tar.gz; do for form in path inline; do for tool in uv tauri; do
    rm -f "$W/$f.sig"
    if [[ $form == path ]]; then E=(TAURI_SIGNING_PRIVATE_KEY_PATH="$W/$k.key"); else E=(TAURI_SIGNING_PRIVATE_KEY="$(cat "$W/$k.key")"); fi
    if [[ $tool == uv ]]; then (export "${E[@]}"; uvs "$S/sign-updater.py" "$W/$f" --pubkey "$W/$k.key.pub") >/dev/null
    else (export "${E[@]}"; "$TAURI" signer sign "$W/$f") >/dev/null 2>&1; fi
    rust="$("$W/target/release/verifier" "$W/$k.key.pub" "$W/$f" "$W/$f.sig")"
    node "$ROOT/packages/center/scripts/verify-updater.mjs" "$W/$k.key.pub" "$W/$f" "$W/$f.sig" >/dev/null && n=OK || n=NG
    echo "password=$k file=$f key=$form tool=$tool rust=$rust node=$n"
  done; done; done
done

echo "## lock の hash を変えると止まる"
mkdir "$W/lock"; cp "$S/sign-updater.py" "$S/sign-updater.py.lock" "$W/lock/"
sed -E 's/(py_minisign-0\.21\.1-py3.*sha256:)69fa/\10000/' "$S/sign-updater.py.lock" >"$W/lock/sign-updater.py.lock"
if UV_CACHE_DIR="$W/cache" uv run --quiet --locked --script "$W/lock/sign-updater.py" --help >/dev/null 2>"$W/lock/err"; then echo "NG 止まらない"; exit 1; fi
grep -i 'hash mismatch' "$W/lock/err"

echo "## PyPI の attestation"
att() { uvx --quiet pypi-attestations==0.0.32 verify pypi --repository "$1" "pypi:$2" 2>&1; }
att https://github.com/kyleavery/apple-platform-py apple_platform_py-0.1.0-py3-none-manylinux_2_28_x86_64.whl
att https://github.com/kyleavery/apple-platform-py apple_platform_py-0.1.0-py3-none-macosx_11_0_arm64.whl
att https://github.com/x13a/py-minisign py_minisign-0.21.1-py3-none-any.whl
att https://github.com/example/other apple_platform_py-0.1.0-py3-none-macosx_11_0_arm64.whl && exit 1 || echo "（違う repo は拒む）"

echo "## 公開済みの app と dmg を合成証明書で署名し直す"
printf '%s\n' '[req]' distinguished_name=dn x509_extensions=v3 prompt=no '[dn]' 'CN=synthetic' 'O=synthetic' '[v3]' \
  basicConstraints=critical,CA:FALSE keyUsage=critical,digitalSignature extendedKeyUsage=critical,codeSigning subjectKeyIdentifier=hash >"$W/c.cnf"
openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 2 -config "$W/c.cnf" -keyout "$W/k.pem" -out "$W/c.pem" 2>/dev/null
export BANTOU_CODESIGN_CERT_PATH="$W/c.pem" BANTOU_CODESIGN_KEY_PATH="$W/k.pem"
mkdir "$W/pub" "$W/out"; tar -xzf "$REL/bantou.app.tar.gz" -C "$W/pub"
DMG="$(ls "$REL"/*.dmg)"; mkdir "$W/mnt"
hdiutil attach -quiet -readonly -nobrowse -mountpoint "$W/mnt" "$DMG"
cp -R "$W/mnt/bantou-center.app" "$W/pub/"; hdiutil detach -quiet "$W/mnt"
show() { for m in "$1"/Contents/MacOS/*; do echo "[$(basename "$m")]"; codesign -d -r- --entitlements - --verbose=4 "$m" 2>&1 | grep -vE '^Executable=|CDHash|CMSDigest='; done; }
for app in bantou bantou-center; do
  uvs "$S/sign-mac-app.py" "$W/pub/$app.app" --out "$W/out/$app.app" | sed "s#$W/##"
  codesign --verify --deep --strict "$W/out/$app.app"; echo "codesign --verify --deep --strict: $app.app OK"
  show "$W/pub/$app.app" >"$W/a"; show "$W/out/$app.app" >"$W/b"
  echo "公開物との差:"; diff "$W/a" "$W/b" || true
done
uvs "$S/sign-mac-dmg.py" "$DMG" --out "$W/out/$(basename "$DMG")" | sed "s#$W/##"
codesign --verify --strict "$W/out/$(basename "$DMG")"; echo "codesign --verify --strict: dmg OK"
