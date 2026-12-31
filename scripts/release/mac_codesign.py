"""Mac のコード署名の共通部分（sign-mac-app.py・sign-mac-dmg.py から使う）。

証明書と秘密鍵は PEM の file の path で受ける。鍵の中身は apple-platform-py（apple-codesign）だけが読む。
Keychain と macOS の codesign は署名に使わないので、Linux でも動く。
"""

import argparse
import hashlib
import os
import plistlib
import shutil
import ssl
import subprocess
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path
from xml.parsers.expat import ExpatError

import apple_platform as ap
from apple_platform import _native
from cms_verify import APPLE_TSA, CMS_SIGNATURE, CODE_DIRECTORY, CmsError, Tsa, read_superblob, verify_code_cms

CERT_ENV = "BANTOU_CODESIGN_CERT_PATH"
KEY_ENV = "BANTOU_CODESIGN_KEY_PATH"

REPO = Path(__file__).resolve().parents[2]
# 署名してよい app の bundle ID と entitlements（tauri.conf.json の bundle.macOS.entitlements と同じ file）
ENTITLEMENTS = {
    "jp.grrow.bantou": REPO / "packages/desktop/src-tauri/Entitlements.plist",
    "jp.grrow.bantou-center": REPO / "packages/center-app/src-tauri/Entitlements.plist",
}
MACHO_MAGICS = {bytes.fromhex(m) for m in ("cffaedfe", "cefaedfe", "feedfacf", "feedface", "cafebabe", "cafebabf")}


# 正式な証明書「bantou code signing (203)」。この鍵は、下の native library にだけ読ませる
FORMAL_CERT_SHA256 = "df908742156b3e0635a5d4841b5c0a7e539b5b778879167c5fd2d38515abb3fe"
# scripts/release/wheel/ に固定した Linux x86_64 の wheel の中の _native_lib.so（ADR 0001）
TRUSTED_LIBRARY_SHA256 = "560f0d50d96761ed197289d56b6eee075f6f579840db6cb26aa60c50f537a1d8"


class SignError(Exception):
    """利用者に見せてよい文だけを持つ失敗。"""


class Identity:
    """署名に使う証明書と鍵の path。公開証明書だけを読む。"""

    def __init__(self) -> None:
        paths = []
        for name, what in ((CERT_ENV, "証明書"), (KEY_ENV, "秘密鍵")):
            value = os.environ.get(name)
            if not value:
                raise SignError(f"{name}（{what}の PEM の path）が要る。ad-hoc では署名しない")
            if not Path(value).is_file():
                raise SignError(f"{name} の file が無い")
            paths.append(value)
        self.cert, self.key = paths
        try:
            self.der = ssl.PEM_cert_to_DER_cert(Path(self.cert).read_text("ascii").strip())
        except (OSError, ValueError):
            raise SignError(f"{CERT_ENV} が証明書 1 つの PEM でない") from None
        self.sha1 = hashlib.sha1(self.der).hexdigest()
        self.sha256 = hashlib.sha256(self.der).hexdigest()

    def signer(self) -> ap.Signer:
        # PyPI の wheel や、環境変数で差し替えた library に正式な鍵を渡さない
        if self.sha256 == FORMAL_CERT_SHA256 and file_sha256(Path(_native.library_path)) != TRUSTED_LIBRARY_SHA256:
            raise SignError("正式な鍵は、repo に固定した Linux x86_64 の wheel でだけ使える")
        return ap.Signer(pem=ap.PemKey(files=[self.cert, self.key]))


def require(ok: object, message: str) -> None:
    if not ok:
        raise SignError(message)


def file_sha256(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def is_macho(path: Path) -> bool:
    if path.is_symlink() or not path.is_file():
        return False
    with path.open("rb") as f:
        return f.read(4) in MACHO_MAGICS


def machos(app: Path) -> list[str]:
    return sorted(p.relative_to(app).as_posix() for p in app.rglob("*") if is_macho(p))


def read_info(app: Path) -> dict:
    try:
        with (app / "Contents/Info.plist").open("rb") as f:
            return plistlib.load(f)
    except (OSError, plistlib.InvalidFileException, ExpatError, ValueError):
        raise SignError(f"Contents/Info.plist を読めない: {app}") from None


def check_cms(signature: dict, path: Path, offset: int, identity: Identity, name: str, tsa: Tsa | None) -> None:
    require(signature.get("cms"), f"{name}: 証明書つきの署名でない（ad-hoc か未署名）")
    with path.open("rb") as f:
        f.seek(offset)
        blobs = read_superblob(f.read())
    require(CODE_DIRECTORY in blobs and CMS_SIGNATURE in blobs, f"{name}: 署名の blob が足りない")
    try:
        verify_code_cms(blobs[CMS_SIGNATURE][8:], blobs[CODE_DIRECTORY], identity.der, tsa)
    except CmsError as e:
        raise SignError(f"{name}: {e}") from None
    require(any("Code Signing" in c.get("apple_extended_key_usages", []) for c in signature["cms"]["certificates"]), f"{name}: 証明書の用途がコード署名でない")
    directory = signature["code_directory"]
    require(directory["digest_type"] == "sha256", f"{name}: digest が sha256 でない")


def slot(signature: dict, name: str) -> str:
    for entry in signature["code_directory"]["slot_digests"]:
        key, _, value = entry.partition(": ")
        if key.startswith(f"{name} ("):
            return value
    return ""


def entity_of(entities: list[dict], kind: str) -> dict:
    found = [e["entity"][kind] for e in entities if isinstance(e["entity"], dict) and kind in e["entity"]]
    require(len(found) == 1, "1 arch の署名でない（universal binary は対象外）")
    return found[0]


def verify_app(app: Path, identity: Identity, tsa: Tsa | None) -> None:
    """署名済みの .app の全 Mach-O と、封をした全 file を確かめる。"""
    info = read_info(app)
    bundle_id = info.get("CFBundleIdentifier")
    require(bundle_id in ENTITLEMENTS, f"署名の対象でない bundle ID: {bundle_id}")
    entitlements = plistlib.loads(ENTITLEMENTS[bundle_id].read_bytes())
    main = f"Contents/MacOS/{info.get('CFBundleExecutable')}"
    binaries = machos(app)
    require(main in binaries, f"{main} が Mach-O でない")

    cdhashes = {}
    for name in binaries:
        entity = entity_of(ap.read_signature(app / name), "mach_o")
        signature = entity.get("signature") or {}
        offset = int(entity.get("macho_signature_start_offset", "0").split(" / ")[0])
        check_cms(signature, app / name, offset, identity, name, tsa)
        require(not ap.verify_macho(app / name), f"{name}: 署名の検証に通らない")
        directory = signature["code_directory"]
        identifier = bundle_id if name == main else Path(name).name
        require(directory["identifier"] == identifier, f"{name}: identifier が {identifier} でない")
        require(directory["flags"] == "CodeSignatureFlags(RUNTIME)", f"{name}: flags が runtime だけでない")
        require(plistlib.loads("\n".join(signature.get("entitlements_plist") or []).encode() or b"<plist><dict/></plist>") == entitlements, f"{name}: entitlements が違う")
        expected = f'(identifier "{identifier}") and (certificate root = H"{identity.sha1}")'
        require(any(r.startswith("designated") and expected in r for r in signature.get("code_requirements", [])), f"{name}: designated requirement が証明書を指さない")
        cdhashes[name] = bytes.fromhex(next(b["sha256"] for b in signature["blobs"] if b["slot"].startswith("CodeDirectory")))[:20]
        if name == main:
            main_signature = signature

    resources = app / "Contents/_CodeSignature/CodeResources"
    require(resources.is_file(), "CodeResources が無い")
    require(slot(main_signature, "Resources") == file_sha256(resources), "CodeResources が署名と合わない")
    require(slot(main_signature, "Info") == file_sha256(app / "Contents/Info.plist"), "Info.plist が署名と合わない")
    sealed = plistlib.loads(resources.read_bytes())["files2"]
    skip = {"Info.plist", "PkgInfo", "_CodeSignature/CodeResources", main.removeprefix("Contents/")}
    contents = app / "Contents"
    actual = {p.relative_to(contents).as_posix() for p in contents.rglob("*") if p.is_symlink() or not p.is_dir()} - skip
    require(actual == set(sealed) - skip, "CodeResources の一覧と実際の file が違う")
    require([p.name for p in app.iterdir()] == ["Contents"], ".app の直下に Contents 以外が在る")
    for name in actual:
        entry = sealed[name]
        path = contents / name
        if "symlink" in entry:
            ok = path.is_symlink() and os.readlink(path) == entry["symlink"]
        elif "cdhash" in entry:
            ok = cdhashes.get(f"Contents/{name}") == entry["cdhash"]
        else:
            ok = not path.is_symlink() and file_sha256(path) == entry["hash2"].hex()
        require(ok, f"{name}: 封の hash が合わない")
    apple_verify(["--deep", "--strict"], app)


def verify_dmg(dmg: Path, source: Path, identity: Identity, tsa: Tsa | None) -> None:
    """署名済みの dmg の署名と、中身が入力から変わっていない事を確かめる。"""
    entity = entity_of(ap.read_signature(dmg), "dmg")
    signature = entity.get("signature") or {}
    check_cms(signature, dmg, entity.get("code_signature_offset", 0), identity, dmg.name, tsa)
    directory = signature["code_directory"]
    require(directory["identifier"] == dmg.stem, f"identifier が {dmg.stem} でない")
    require(directory["flags"] == "CodeSignatureFlags(0x0)", "flags が付いている")
    # 末尾の 512 byte（UDIF の trailer）は署名の位置を書くので変わる。その前は 1 byte も変わらない
    size = source.stat().st_size - 512
    require(directory["signed_entity_size"] == size, "署名の範囲が dmg の全体でない")
    with source.open("rb") as a, dmg.open("rb") as b:
        while size > 0:
            n = min(size, 1 << 20)
            require(a.read(n) == b.read(n), "dmg の中身が入力と違う")
            size -= n
    apple_verify(["--strict"], dmg)


def apple_verify(options: list[str], path: Path) -> None:
    """Mac で流した時は、Apple の検証も通す。Linux には無い。"""
    if sys.platform != "darwin":
        return
    r = subprocess.run(["/usr/bin/codesign", "--verify", *options, str(path)], capture_output=True)
    require(r.returncode == 0, "codesign --verify に通らない")


def produce(out: Path, make: Callable[[Path], None]) -> None:
    """同じ dir の一時 dir で作り、検証まで済んだ物だけを out に置く。"""
    require(not os.path.lexists(out), f"出力が既に在る: {out}")
    require(out.parent.is_dir(), f"出力の親 dir が無い: {out.parent}")
    work = Path(tempfile.mkdtemp(prefix=".sign-", dir=out.parent))
    try:
        make(work / out.name)
        require(not os.path.lexists(out), f"出力が既に在る: {out}")
        os.rename(work / out.name, out)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def sign_app(src: Path, out: Path, tsa: Tsa | None) -> Identity:
    require(src.is_dir() and not src.is_symlink(), f"入力の .app が無い: {src}")
    require(out.suffix == ".app", "--out は .app の path にする")
    require(not out.resolve().is_relative_to(src.resolve()), "--out を入力の中には置けない")
    info = read_info(src)
    bundle_id = info.get("CFBundleIdentifier")
    require(bundle_id in ENTITLEMENTS, f"署名の対象でない bundle ID: {bundle_id}")
    main = f"Contents/MacOS/{info.get('CFBundleExecutable')}"
    binaries = machos(src)
    require(main in binaries, f"{main} が Mach-O でない")
    identity = Identity()

    def make(work: Path) -> None:
        shutil.copytree(src, work, symlinks=True)
        shutil.rmtree(work / "Contents/_CodeSignature", ignore_errors=True)
        # runtime と entitlements は内包の Mach-O に引き継がれないので、1 つずつ指定する
        paths = {
            "@main" if name == main else name: ap.PathSettings(
                code_signature_flags=["runtime"], entitlements_xml_file=ENTITLEMENTS[bundle_id]
            )
            for name in binaries
        }
        ap.sign(work, signer=identity.signer(), paths=paths, timestamp_url=tsa.url if tsa else "none")
        verify_app(work, identity, tsa)

    produce(out, make)
    return identity


def sign_dmg(src: Path, out: Path, tsa: Tsa | None) -> Identity:
    require(src.is_file() and not src.is_symlink() and ap.path_type(src) == "dmg", f"入力が dmg でない: {src}")
    require(out.suffix == ".dmg", "--out は .dmg の path にする")
    require(not entity_of(ap.read_signature(src), "dmg").get("signature"), "入力の dmg が既に署名済み")
    identity = Identity()

    def make(work: Path) -> None:
        shutil.copyfile(src, work)
        ap.sign(work, signer=identity.signer(), binary_identifier=out.stem, timestamp_url=tsa.url if tsa else "none")
        verify_dmg(work, src, identity, tsa)

    produce(out, make)
    return identity


def main(prog: str, what: str, sign: Callable[[Path, Path, Tsa | None], Identity], tsa: Tsa | None = APPLE_TSA) -> int:
    """正式な入口は常に Apple の TSA を使う。tsa を替えられるのは、この関数を呼ぶ試験だけ。"""
    parser = argparse.ArgumentParser(prog=prog, description=f"{what} にコード署名する")
    parser.add_argument("source", type=Path, help=f"未署名の {what}（変えない）")
    parser.add_argument("--out", type=Path, required=True, help=f"まだ無い {what} の path")
    args = parser.parse_args()
    try:
        identity = sign(args.source, args.out, tsa)
    except SignError as e:
        print(f"{prog}: {e}", file=sys.stderr)
        return 1
    except ap.errors.ApplePlatformError as e:  # 詳細は file の内容を含み得るので、種類だけを出す
        print(f"{prog}: 署名の library が失敗した（{type(e).__name__}）", file=sys.stderr)
        return 1
    except Exception as e:
        print(f"{prog}: 想定外の失敗（{type(e).__name__}）", file=sys.stderr)
        return 1
    print(f"署名: {args.out}（検証済み。証明書の SHA-256 {identity.sha256}）")
    return 0
