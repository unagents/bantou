# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["apple-platform-py==0.1.0", "asn1crypto==1.5.1", "cryptography==51.0.1"]
# ///
""".app にコード署名し、検証まで通った複製を --out に置く。入力は変えない。

使い方: uv run --locked --script scripts/release/sign-mac-app.py <未署名の .app> --out <まだ無い .app の path>
  証明書: BANTOU_CODESIGN_CERT_PATH（PEM の path）
  秘密鍵: BANTOU_CODESIGN_KEY_PATH（暗号化なしの PKCS#8 PEM の path）
終了コード: 0 は、署名と検証が両方通った時だけ。失敗した時は出力を残さない。
"""

import sys

# clone に __pycache__ を作らない
sys.dont_write_bytecode = True

import mac_codesign  # noqa: E402

if __name__ == "__main__":
    sys.exit(mac_codesign.main("sign-mac-app", ".app", mac_codesign.sign_app))
