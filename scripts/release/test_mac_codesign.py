# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = [
#   "apple-platform-py==0.1.0 ; (sys_platform == 'linux' and platform_machine == 'x86_64') or (sys_platform == 'darwin' and platform_machine == 'arm64')",
#   "asn1crypto==1.5.1",
#   "cryptography==51.0.1",
# ]
#
# # Linux x86_64 は、照合済みの source から自分で作った wheel を使う（ADR 0001）。Mac は PyPI の wheel で、合成鍵の試験だけに使う。
# # ほかの環境には入れない（import に失敗して止まる）。
# [tool.uv.sources]
# apple-platform-py = { path = "wheel/apple_platform_py-0.1.0-py3-none-manylinux_2_28_x86_64.whl", marker = "sys_platform == 'linux'" }
# ///
"""sign-mac-app.py・sign-mac-dmg.py の試験。証明書と鍵は毎回その場で作る合成の物。TSA も 127.0.0.1 に立てる合成の物で、外には繋がない。

使い方: uv run --locked --script scripts/release/test_mac_codesign.py
"""

import contextlib
import hashlib
import http.server
import inspect
import io
import os
import plistlib
import shutil
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

# clone に __pycache__ を作らない
sys.dont_write_bytecode = True

import apple_platform as ap  # noqa: E402
import cms_verify as cv  # noqa: E402
import mac_codesign as mc  # noqa: E402
from asn1crypto import cms, x509  # noqa: E402
from cryptography.hazmat.primitives import hashes, serialization  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import padding  # noqa: E402

HERE = Path(__file__).resolve().parent


def openssl(*args: object) -> None:
    subprocess.run(["openssl", *map(str, args)], check=True, capture_output=True)


def make_identity(dir: Path, name: str, usage: str = "codeSigning", cn: str = "", issuer=None) -> tuple[Path, Path]:
    """正式な証明書と同じ形（自己署名、RSA 3072、CA:FALSE、codeSigning）。issuer を渡すとその CA が発行する。"""
    cert, key, config = (dir / f"{name}.{suffix}" for suffix in ("crt", "key", "cnf"))
    config.write_text(
        "[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n"
        f"[dn]\nCN={cn or name}\nO=synthetic\n"
        "[v3]\nsubjectKeyIdentifier=hash\n"
        + ("basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\n" if usage == "ca"
           else f"basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,{usage}\n")
    )
    new = ["req", "-newkey", "rsa:3072", "-sha256", "-nodes", "-config", config, "-keyout", key]
    if issuer is None:
        openssl(*new, "-x509", "-days", 2, "-out", cert)
    else:
        openssl(*new, "-out", dir / f"{name}.csr")
        openssl("x509", "-req", "-in", dir / f"{name}.csr", "-CA", issuer[0], "-CAkey", issuer[1], "-set_serial", 2, "-days", 2,
                "-sha256", "-extfile", config, "-extensions", "v3", "-out", cert)
    return cert, key


def fingerprint(cert: Path) -> str:
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert.read_text())).hexdigest()


@contextlib.contextmanager
def synthetic_tsa(dir: Path, signer: tuple[Path, Path], ca: Path):
    """RFC 3161 の要求に openssl ts で答える。"""
    config = dir / "tsa.cnf"
    (dir / "serial").write_text("01")
    config.write_text(
        f"[tsa]\ndefault_tsa=t\n[t]\nserial={dir / 'serial'}\nsigner_digest=sha256\ndefault_policy=1.2.3\n"
        "digests=sha256\nordering=no\ntsa_name=no\ness_cert_id_chain=no\n"
    )

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            (dir / "query").write_bytes(self.rfile.read(int(self.headers["Content-Length"])))
            openssl("ts", "-reply", "-config", config, "-queryfile", dir / "query", "-signer", signer[0], "-inkey", signer[1],
                    "-chain", ca, "-out", dir / "reply")
            self.send_response(200)
            self.send_header("Content-Type", "application/timestamp-reply")
            self.end_headers()
            self.wfile.write((dir / "reply").read_bytes())

        def log_message(self, *_) -> None:
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield cv.Tsa(f"http://127.0.0.1:{server.server_port}/", fingerprint(ca))
    finally:
        server.shutdown()
        server.server_close()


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
        # 名前が同じで鍵だけが違う証明書
        cls.twin = make_identity(cls.keys, "twin", cn="synthetic")
        cls.ca = make_identity(cls.keys, "ca", "ca")
        cls.tsa = make_identity(cls.keys, "tsa", "timeStamping", issuer=cls.ca)
        cls.stray_tsa = make_identity(cls.keys, "stray-tsa", "timeStamping")
        cls.bad_tsa = make_identity(cls.keys, "bad-tsa", "timeStamping,codeSigning", issuer=cls.ca)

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

    def run_script(self, kind: str, source: Path, out: Path, identity=None, *, env=None, tsa=None):
        """sign-mac-<kind>.py と同じ入口を、合成の TSA（既定は無し）で呼ぶ。"""
        cert, key = identity or self.good
        stdout, stderr = io.StringIO(), io.StringIO()
        with (
            mock.patch.dict(os.environ, {mc.CERT_ENV: str(cert), mc.KEY_ENV: str(key), **(env or {})}),
            mock.patch.object(sys, "argv", [f"sign-mac-{kind}", str(source), "--out", str(out)]),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            code = mc.main(f"sign-mac-{kind}", f".{kind}", getattr(mc, f"sign_{kind}"), tsa)
        r = subprocess.CompletedProcess([], code, stdout.getvalue(), stderr.getvalue())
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
            mc.verify_app(out, self.identity(), None)
            self.assertEqual({p: p.read_bytes() for p in app.rglob("*") if p.is_file()}, before)

    def test_replaces_an_existing_ad_hoc_signature(self) -> None:
        ap.sign(self.app)
        self.assertEqual(self.run_script("app", self.app, self.out).returncode, 0)
        mc.verify_app(self.out, self.identity(), None)

    def test_refuses_bad_identity(self) -> None:
        self.assert_refused(self.run_script("app", self.app, self.out, env={mc.KEY_ENV: ""}), "ad-hoc では署名しない")
        self.assert_refused(self.run_script("app", self.app, self.out, env={mc.CERT_ENV: str(self.dir / "none")}), "file が無い")
        self.assert_refused(self.run_script("app", self.app, self.out, (self.good[0], self.other[1])), "鍵の組が違う")
        self.assert_refused(self.run_script("app", self.app, self.out, self.server), "用途がコード署名でない")
        broken = self.dir / "broken.key"
        broken.write_text(self.good[1].read_text()[:400])
        self.assert_refused(self.run_script("app", self.app, self.out, (self.good[0], broken)), "sign-mac-app: ")

    @unittest.skipIf(sys.platform == "linux", "Linux の library は正式な鍵に使える物")
    def test_keeps_the_formal_key_from_other_libraries(self) -> None:
        with mock.patch.object(mc, "FORMAL_CERT_SHA256", fingerprint(self.good[0])):
            self.assert_refused(self.run_script("app", self.app, self.out), "固定した Linux x86_64 の wheel でだけ")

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

    def test_real_entry_always_uses_the_apple_tsa(self) -> None:
        self.assertEqual(inspect.signature(mc.main).parameters["tsa"].default, cv.APPLE_TSA)
        for kind in ("app", "dmg"):
            r = subprocess.run(
                [sys.executable, HERE / f"sign-mac-{kind}.py", self.app, "--out", self.out, "--timestamp-url", "none"],
                capture_output=True, text=True,
            )
            self.assertEqual(r.returncode, 2)
            self.assertIn("unrecognized arguments", r.stderr)
        self.assertEqual(list(self.out.parent.iterdir()), [])

    def test_unreachable_tsa_leaves_nothing(self) -> None:
        # 閉じた port。TSA に届かない時は、timestamp なしの署名で済ませない
        self.assert_refused(self.run_script("app", self.app, self.out, tsa=cv.Tsa("http://127.0.0.1:9/", "0" * 64)), "失敗した")

    # macOS の codesign は合成の TSA を信頼しないので、この試験だけは呼ばない
    @mock.patch.object(mc, "apple_verify", lambda *_: None)
    def test_timestamp(self) -> None:
        identity = self.identity()
        dmg = self.make_dmg()
        with synthetic_tsa(self.dir, self.tsa, self.ca[0]) as tsa:
            self.assert_refused(self.run_script("app", self.app, self.out, tsa=cv.Tsa(tsa.url, "0" * 64)), "信頼する root に繋がらない")
            r = self.run_script("dmg", dmg, self.out.parent / dmg.name, tsa=tsa)
            self.assertEqual(r.returncode, 0, r.stderr)
            r = self.run_script("app", self.app, self.out, tsa=tsa)
            self.assertEqual(r.returncode, 0, r.stderr)

        # 署名済みの 2 つの Mach-O から CMS を取り出し、token だけを差し替える
        def blobs(name: str) -> dict[int, bytes]:
            path = self.out / "Contents/MacOS" / name
            offset = int(mc.entity_of(ap.read_signature(path), "mach_o")["macho_signature_start_offset"].split(" / ")[0])
            return cv.read_superblob(path.read_bytes()[offset:])

        def token_of(data: cms.ContentInfo):
            return next(a for a in data["content"]["signer_infos"][0]["unsigned_attrs"] if a["type"].native == "signature_time_stamp_token")

        main, nested = blobs("bantou"), blobs("bantou-center")
        original = main[cv.CMS_SIGNATURE][8:]
        directory = main[cv.CODE_DIRECTORY]
        cv.verify_code_cms(original, directory, identity.der, tsa)

        info = cms.ContentInfo.load(original)
        token = token_of(info)["values"][0].dump()
        signature = info["content"]["signer_infos"][0]["signature"].native
        cv.verify_timestamp(token, signature, tsa)
        other = token_of(cms.ContentInfo.load(nested[cv.CMS_SIGNATURE][8:]))["values"][0].dump()
        with self.assertRaisesRegex(cv.CmsError, "この署名の物でない"):
            cv.verify_timestamp(other, signature, tsa)

        def edited(edit) -> bytes:
            t = cms.ContentInfo.load(token)
            edit(t["content"])
            return t.dump(force=True)

        def empty_signers(data) -> None:
            data["signer_infos"] = cms.SignerInfos([])

        def flip_signature(data) -> None:
            value = bytearray(data["signer_infos"][0]["signature"].native)
            value[0] ^= 1
            data["signer_infos"][0]["signature"] = bytes(value)

        for edit, message in ((empty_signers, "署名者が 1 人でない"), (flip_signature, "証明書で検証できない")):
            with self.assertRaisesRegex(cv.CmsError, message):
                cv.verify_timestamp(edited(edit), signature, tsa)

        def signed_by(identity: tuple[Path, Path]):
            """同じ TSTInfo に、別の証明書で正しく署名し直す。"""
            def edit(data) -> None:
                certificate = x509.Certificate.load(ssl.PEM_cert_to_DER_cert(identity[0].read_text()))
                key = serialization.load_pem_private_key(identity[1].read_bytes(), None)
                signer = data["signer_infos"][0]
                issuer = {"issuer": certificate.issuer, "serial_number": certificate.serial_number}
                signer["sid"] = cms.SignerIdentifier({"issuer_and_serial_number": issuer})
                signer["signature"] = key.sign(signer["signed_attrs"].untag().dump(), padding.PKCS1v15(), hashes.SHA256())
                ca = x509.Certificate.load(ssl.PEM_cert_to_DER_cert(self.ca[0].read_text()))
                data["certificates"] = cms.CertificateSet([cms.CertificateChoices("certificate", c) for c in (certificate, ca)])
            return edit

        cv.verify_timestamp(edited(signed_by(self.tsa)), signature, tsa)
        with self.assertRaisesRegex(cv.CmsError, "用途が違う"):
            cv.verify_timestamp(edited(signed_by(self.bad_tsa)), signature, tsa)
        with self.assertRaisesRegex(cv.CmsError, "root に繋がらない"):
            cv.verify_timestamp(edited(signed_by(self.stray_tsa)), signature, tsa)
        with self.assertRaisesRegex(cv.CmsError, "中身と合わない"):
            cv.verify_code_cms(original, nested[cv.CODE_DIRECTORY], identity.der, tsa)

    def test_requires_a_timestamp(self) -> None:
        self.assertEqual(self.run_script("app", self.app, self.out).returncode, 0)
        with self.assertRaisesRegex(mc.SignError, "timestamp が 1 つでない"):
            mc.verify_app(self.out, self.identity(), cv.APPLE_TSA)

    def test_rejects_another_certificate_with_the_same_name(self) -> None:
        dmg = self.make_dmg()
        signed = self.out.parent / dmg.name
        self.assertEqual(self.run_script("app", self.app, self.out, self.twin).returncode, 0)
        self.assertEqual(self.run_script("dmg", dmg, signed, self.twin).returncode, 0)
        with self.assertRaisesRegex(mc.SignError, "指定した証明書と違う"):
            mc.verify_app(self.out, self.identity(), None)
        with self.assertRaisesRegex(mc.SignError, "指定した証明書と違う"):
            mc.verify_dmg(signed, dmg, self.identity(), None)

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
                mc.verify_app(copy, identity, None)
                tamper(copy)
                with self.assertRaises(mc.SignError):
                    mc.verify_app(copy, identity, None)

    def test_dmg(self) -> None:
        dmg = self.make_dmg()
        before = dmg.read_bytes()
        out = self.out.parent / dmg.name
        self.assert_refused(self.run_script("dmg", dmg, out, (self.good[0], self.other[1])), "鍵の組が違う")
        r = self.run_script("dmg", dmg, out)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(dmg.read_bytes(), before)
        identity = self.identity()
        mc.verify_dmg(out, dmg, identity, None)
        r = self.run_script("dmg", out, self.out.parent / "again.dmg")
        self.assertEqual(r.returncode, 1)
        self.assertIn("既に署名済み", r.stderr)
        data = bytearray(out.read_bytes())
        data[100] ^= 1
        out.write_bytes(data)
        with self.assertRaisesRegex(mc.SignError, "入力と違う"):
            mc.verify_dmg(out, dmg, identity, None)


if __name__ == "__main__":
    unittest.main()
