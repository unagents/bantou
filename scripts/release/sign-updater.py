# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["py-minisign==0.21.1"]
# ///
"""更新用の成果物（manifest.json、bantou.app.tar.gz）に、Tauri updater と同じ形式で署名する。

使い方: uv run --locked --script scripts/release/sign-updater.py <対象file> --pubkey <公開鍵file>
  秘密鍵   : TAURI_SIGNING_PRIVATE_KEY_PATH または TAURI_SIGNING_PRIVATE_KEY（どちらか一方）
  password : TAURI_SIGNING_PRIVATE_KEY_PASSWORD（未設定は空と同じ。尋ねない）
出力: <対象file>.sig（minisign 形式を base64 で包んだもの。末尾の改行なし）
終了コード: 0 は、署名と、公開鍵による検証が両方通った時だけ。失敗した時は .sig を残さない。
鍵と password の値は出力しない。鍵は作らない。
"""

import argparse
import base64
import os
import sys
import tempfile
import time
from pathlib import Path

import minisign

UNTRUSTED_COMMENT = "signature from tauri secret key"


class SignError(Exception):
    """利用者に見せてよい文だけを持つ失敗。"""


def unwrap(text: bytes, what: str) -> bytes:
    """Tauri の鍵と署名は、minisign の本文を base64 で包んである。"""
    try:
        return base64.b64decode(text.strip(), validate=True)
    except ValueError:
        raise SignError(f"{what}の形が不正（base64 でない）") from None


def load_public_key(path: Path) -> minisign.PublicKey:
    try:
        raw = path.read_bytes()
    except OSError:
        raise SignError(f"公開鍵を読めない: {path}") from None
    try:
        return minisign.PublicKey.from_bytes(unwrap(raw, "公開鍵"))
    except minisign.Error:
        raise SignError("公開鍵の形が不正") from None


def load_secret_key() -> minisign.SecretKey:
    path = os.environ.get("TAURI_SIGNING_PRIVATE_KEY_PATH")
    inline = os.environ.get("TAURI_SIGNING_PRIVATE_KEY")
    if path and inline:
        raise SignError("TAURI_SIGNING_PRIVATE_KEY_PATH と TAURI_SIGNING_PRIVATE_KEY の両方が在る。片方だけにする")
    if path:
        try:
            raw = Path(path).read_bytes()
        except OSError:
            raise SignError("TAURI_SIGNING_PRIVATE_KEY_PATH の file を読めない") from None
    elif inline:
        raw = inline.encode()
    else:
        raise SignError("TAURI_SIGNING_PRIVATE_KEY_PATH か TAURI_SIGNING_PRIVATE_KEY が要る（鍵は作らない）")
    try:
        key = minisign.SecretKey.from_bytes(unwrap(raw, "秘密鍵"))
    except minisign.Error:
        raise SignError("秘密鍵の形が不正") from None
    try:
        key.decrypt(os.environ.get("TAURI_SIGNING_PRIVATE_KEY_PASSWORD", ""))
    except minisign.Error:
        key.wipe()
        raise SignError("秘密鍵を開けない（password が違うか、鍵が壊れている）") from None
    return key


def write_atomic(path: Path, data: bytes) -> None:
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def sign(artifact: Path, pubkey: Path) -> Path:
    # 古い署名を成功と取り違えないよう、他の入力を読む前に消す（どの理由で失敗しても .sig は残らない）
    signature = artifact.with_name(f"{artifact.name}.sig")
    signature.unlink(missing_ok=True)
    if not artifact.is_file():
        raise SignError(f"対象の file が無い: {artifact}")
    public_key = load_public_key(pubkey)

    data = artifact.read_bytes()
    with load_secret_key() as key:
        try:
            body = bytes(
                key.sign(
                    data,
                    prehash=True,
                    untrusted_comment=UNTRUSTED_COMMENT,
                    trusted_comment=f"timestamp:{int(time.time())}\tfile:{artifact.name}",
                )
            )
        except minisign.Error:
            raise SignError("署名できなかった") from None
    # Tauri の出力は 4 行目の後ろにも改行が在る
    wrapped = base64.b64encode(body.rstrip(b"\n") + b"\n")

    # 書き出す bytes そのものを読み直して検証する
    try:
        public_key.verify(data, minisign.Signature.from_bytes(base64.b64decode(wrapped)))
    except minisign.Error:
        raise SignError("署名を公開鍵で検証できなかった（鍵の組が違う）") from None
    write_atomic(signature, wrapped)
    return signature


def main() -> int:
    parser = argparse.ArgumentParser(description="更新用の成果物に Tauri updater の形式で署名する")
    parser.add_argument("artifact", type=Path)
    parser.add_argument("--pubkey", type=Path, required=True)
    args = parser.parse_args()
    try:
        signature = sign(args.artifact, args.pubkey)
    except SignError as e:
        print(f"sign-updater: {e}", file=sys.stderr)
        return 1
    except Exception as e:  # 想定外の失敗でも、値を含み得る traceback は出さない
        print(f"sign-updater: 想定外の失敗（{type(e).__name__}）", file=sys.stderr)
        return 1
    print(f"署名: {signature}（公開鍵で検証済み）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
