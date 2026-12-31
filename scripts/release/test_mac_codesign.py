# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["apple-platform-py==0.1.0"]
# ///
"""sign-mac-app.py・sign-mac-dmg.py の試験。証明書と鍵は毎回その場で作る合成の物。TSA には繋がない。

使い方: uv run --locked --script scripts/release/test_mac_codesign.py
"""

import os
import plistlib
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

# clone に __pycache__ を作らない
sys.dont_write_bytecode = True

import apple_platform as ap  # noqa: E402
import mac_codesign as mc  # noqa: E402

HERE = Path(__file__).resolve().parent


def make_identity(dir: Path, name: str, usage: str = "codeSigning") -> tuple[Path, Path]:
    """正式な証明書と同じ形（自己署名、RSA 3072、CA:FALSE、codeSigning）。"""
    cert, key = dir / f"{name}.crt", dir / f"{name}.key"
    config = dir / f"{name}.cnf"
    config.write_text(
        "[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n"
        f"[dn]\nCN={name}\nO=synthetic\n"
        "[v3]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\n"
        f"extendedKeyUsage=critical,{usage}\nsubjectKeyIdentifier=hash\n"
    )
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:3072", "-sha256", "-nodes", "-days", "2",
         "-config", config, "-keyout", key, "-out", cert],
        check=True, capture_output=True,
    )
    return cert, key


def make_macho() -> bytes:
    """合成の Mach-O に LC_BUILD_VERSION（macOS 11.0）を足す。無いと sha1 の digest も付き、実物と形が変わる。"""
    data = bytearray(ap.macho.create_synthetic())
    count, size = struct.unpack_from("<II", data, 16)
    end = 32 + size
    if any(data[end : end + 24]):
        raise AssertionError("load command を足す余白が無い")
    struct.pack_into("<6I", data, end, 0x32, 24, 1, 11 << 16, 15 << 16, 0)
    struct.pack_into("<II", data, 16, count + 1, size + 24)
    return bytes(data)


class MacCodesign(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.keys = Path(tempfile.mkdtemp(prefix="mac-codesign-keys-"))
        cls.addClassCleanup(shutil.rmtree, cls.keys)
        cls.good = make_identity(cls.keys, "synthetic")
        cls.other = make_identity(cls.keys, "other")
        cls.server = make_identity(cls.keys, "server", "serverAuth")

    def setUp(self) -> None:
        self.dir = Path(tempfile.mkdtemp(prefix="mac-codesign-"))
        self.addCleanup(shutil.rmtree, self.dir)
        self.app = self.make_app("jp.grrow.bantou", "bantou", ["bantou-center"])
        self.out = self.dir / "out" / "bantou.app"
        self.out.parent.mkdir()

    def make_app(self, bundle_id: str, main: str, nested: list[str]) -> Path:
        contents = self.dir / f"{main}.app" / "Contents"
        (contents / "MacOS").mkdir(parents=True)
        (contents / "Resources").mkdir()
        info = {"CFBundleIdentifier": bundle_id, "CFBundleExecutable": main, "CFBundlePackageType": "APPL", "CFBundleName": main}
        (contents / "Info.plist").write_bytes(plistlib.dumps(info))
        (contents / "Resources/icon.icns").write_bytes(b"icon")
        for name in [main, *nested]:
            (contents / "MacOS" / name).write_bytes(make_macho())
            (contents / "MacOS" / name).chmod(0o755)
        return contents.parent

    def make_dmg(self) -> Path:
        dmg = self.dir / "bantou_0.0.1_aarch64.dmg"
        ap.packaging.dmg_create(self.app, dmg, volume_label="bantou")
        return dmg

    def run_script(self, kind: str, source: Path, out: Path, identity=None, *extra: str, env=None):
        cert, key = identity or self.good
        full = {**os.environ, mc.CERT_ENV: str(cert), mc.KEY_ENV: str(key), **(env or {})}
        r = subprocess.run(
            [sys.executable, HERE / f"sign-mac-{kind}.py", source, "--out", out, "--timestamp-url", "none", *extra],
            capture_output=True, text=True, env=full,
        )
        for _, secret in (self.good, self.other, self.server):
            for line in secret.read_text().splitlines()[1:-1]:
                self.assertNotIn(line, r.stdout + r.stderr)
        return r

    def assert_refused(self, r, message: str) -> None:
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn(message, r.stderr)
        self.assertEqual(list(self.out.parent.iterdir()), [])

    def identity(self) -> mc.Identity:
        cert, key = map(str, self.good)
        with mock.patch.dict(os.environ, {mc.CERT_ENV: cert, mc.KEY_ENV: key}):
            return mc.Identity()

    def test_signs_both_apps_without_touching_the_input(self) -> None:
        center = self.make_app("jp.grrow.bantou-center", "bantou-center-app", ["bantou-center", "bantou-pty-wrapper"])
        for app in (self.app, center):
            before = {p: p.read_bytes() for p in app.rglob("*") if p.is_file()}
            out = self.out.parent / app.name
            r = self.run_script("app", app, out)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn(self.identity().sha256, r.stdout)
            mc.verify_app(out, self.identity(), timestamp=False)
            self.assertEqual({p: p.read_bytes() for p in app.rglob("*") if p.is_file()}, before)

    def test_replaces_an_existing_ad_hoc_signature(self) -> None:
        ap.sign(self.app)
        self.assertEqual(self.run_script("app", self.app, self.out).returncode, 0)
        mc.verify_app(self.out, self.identity(), timestamp=False)

    def test_refuses_bad_identity(self) -> None:
        self.assert_refused(self.run_script("app", self.app, self.out, env={mc.KEY_ENV: ""}), "ad-hoc では署名しない")
        self.assert_refused(self.run_script("app", self.app, self.out, env={mc.CERT_ENV: str(self.dir / "none")}), "file が無い")
        self.assert_refused(self.run_script("app", self.app, self.out, (self.good[0], self.other[1])), "検証に通らない")
        self.assert_refused(self.run_script("app", self.app, self.out, self.server), "用途がコード署名でない")
        broken = self.dir / "broken.key"
        broken.write_text(self.good[1].read_text()[:400])
        self.assert_refused(self.run_script("app", self.app, self.out, (self.good[0], broken)), "sign-mac-app: ")

    def test_refuses_bad_input(self) -> None:
        self.assert_refused(self.run_script("app", self.dir / "none.app", self.out), "入力の .app が無い")
        (self.app / "Contents/MacOS/bantou").write_bytes(b"#!/bin/sh\n")
        self.assert_refused(self.run_script("app", self.app, self.out), "Mach-O でない")
        self.assert_refused(self.run_script("app", self.make_app("com.example.other", "other", []), self.out), "署名の対象でない")
        self.assert_refused(self.run_script("dmg", self.app / "Contents/Info.plist", self.out.with_suffix(".dmg")), "dmg でない")

    def test_keeps_an_existing_output(self) -> None:
        self.out.mkdir()
        r = self.run_script("app", self.app, self.out)
        self.assertEqual(r.returncode, 1)
        self.assertIn("既に在る", r.stderr)
        self.assertEqual(list(self.out.iterdir()), [])

    def test_timestamp_failure_leaves_nothing(self) -> None:
        # 閉じた port。TSA に届かない時は、timestamp なしの署名で済ませない
        r = self.run_script("app", self.app, self.out, None, "--timestamp-url", "http://127.0.0.1:9/")
        self.assert_refused(r, "失敗した")

    def test_verification_rejects_tampering(self) -> None:
        identity = self.identity()
        self.assertEqual(self.run_script("app", self.app, self.out).returncode, 0)

        def resign_nested(app: Path, **settings) -> None:
            path = app / "Contents/MacOS/bantou-center"
            path.write_bytes(make_macho())
            ap.sign(path, timestamp_url="none", **settings)

        def append(name: str):
            return lambda app: (app / name).write_bytes((app / name).read_bytes() + b"x")

        def flip_code(app: Path) -> None:
            path = app / "Contents/MacOS/bantou"
            data = bytearray(path.read_bytes())
            data[0x40] ^= 1
            path.write_bytes(data)

        cases = {
            "resource": append("Contents/Resources/icon.icns"),
            "info": append("Contents/Info.plist"),
            "code resources": append("Contents/_CodeSignature/CodeResources"),
            "added": lambda app: (app / "Contents/Resources/new").write_bytes(b"x"),
            "added at the root": lambda app: (app / "new").write_bytes(b"x"),
            "removed": lambda app: (app / "Contents/Resources/icon.icns").unlink(),
            "code": flip_code,
            "nested ad-hoc": resign_nested,
            "nested without runtime": lambda app: resign_nested(app, signer=identity.signer()),
        }
        for name, tamper in cases.items():
            with self.subTest(name):
                copy = Path(tempfile.mkdtemp(dir=self.dir)) / "bantou.app"
                shutil.copytree(self.out, copy)
                mc.verify_app(copy, identity, timestamp=False)
                tamper(copy)
                with self.assertRaises(mc.SignError):
                    mc.verify_app(copy, identity, timestamp=False)
        with self.assertRaisesRegex(mc.SignError, "timestamp"):
            mc.verify_app(self.out, identity, timestamp=True)

    def test_dmg(self) -> None:
        dmg = self.make_dmg()
        before = dmg.read_bytes()
        out = self.out.parent / dmg.name
        self.assert_refused(self.run_script("dmg", dmg, out, (self.good[0], self.other[1])), "鍵の組が違う")
        r = self.run_script("dmg", dmg, out)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(dmg.read_bytes(), before)
        identity = self.identity()
        mc.verify_dmg(out, dmg, identity, timestamp=False)
        r = self.run_script("dmg", out, self.out.parent / "again.dmg")
        self.assertEqual(r.returncode, 1)
        self.assertIn("既に署名済み", r.stderr)
        data = bytearray(out.read_bytes())
        data[100] ^= 1
        out.write_bytes(data)
        with self.assertRaisesRegex(mc.SignError, "入力と違う"):
            mc.verify_dmg(out, dmg, identity, timestamp=False)


if __name__ == "__main__":
    unittest.main()
