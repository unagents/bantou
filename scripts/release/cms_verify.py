"""コード署名の CMS と、その中の timestamp token を、署名した library とは別に検証する。

rcodesign の検証は、証明書が期待どおりの物か、timestamp がこの署名の物か、TSA を信頼できるかを見ない。
"""

import hashlib
import struct
from dataclasses import dataclass

from asn1crypto import cms, tsp  # noqa: F401（tsp は TSTInfo の型を cms に登録する）
from asn1crypto import x509 as asn1_x509
from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

HASHES = {"sha1": hashes.SHA1, "sha256": hashes.SHA256, "sha384": hashes.SHA384, "sha512": hashes.SHA512}
CODE_DIRECTORY, CMS_SIGNATURE = 0, 0x10000


class CmsError(Exception):
    """利用者に見せてよい文だけを持つ失敗。"""


@dataclass(frozen=True)
class Tsa:
    url: str
    root_sha256: str


# rcodesign の既定と同じ TSA。root は Apple Root CA（https://www.apple.com/certificateauthority/）
APPLE_TSA = Tsa(
    "http://timestamp.apple.com/ts01",
    "b0b1730ecbc7ff4505142c49f1295e6eda6bcaed7e2c68c5be91b5a11001f024",
)


def require(ok: object, message: str) -> None:
    if not ok:
        raise CmsError(message)


def read_superblob(data: bytes) -> dict[int, bytes]:
    """コード署名の入れ物から、slot ごとの blob（header つき）を取り出す。"""
    magic, length, count = struct.unpack_from(">III", data)
    require(magic == 0xFADE0CC0 and length <= len(data), "コード署名の入れ物の形が不正")
    blobs = {}
    for i in range(count):
        kind, offset = struct.unpack_from(">II", data, 12 + 8 * i)
        size = struct.unpack_from(">I", data, offset + 4)[0]
        require(kind not in blobs and offset + size <= length, "コード署名の入れ物の形が不正")
        blobs[kind] = data[offset : offset + size]
    return blobs


def signed_data(der: bytes) -> cms.SignedData:
    info = cms.ContentInfo.load(der)
    require(info["content_type"].native == "signed_data", "CMS が SignedData でない")
    return info["content"]


def verify_signer(data: cms.SignedData, content: bytes, content_type: str, what: str) -> tuple[cms.SignerInfo, asn1_x509.Certificate]:
    """署名者がちょうど 1 人で、content に対する署名が CMS の中の証明書で検証できる事を確かめる。"""
    signers = data["signer_infos"]
    require(len(signers) == 1, f"{what}の署名者が 1 人でない")
    signer = signers[0]
    sid = signer["sid"]
    certificates = [c.chosen for c in data["certificates"]]
    if sid.name == "issuer_and_serial_number":
        found = [c for c in certificates if c.issuer == sid.chosen["issuer"] and c.serial_number == sid.chosen["serial_number"].native]
    else:
        found = [c for c in certificates if c.key_identifier == sid.chosen.native]
    require(len(found) == 1, f"{what}の署名者の証明書が決まらない")

    digest = signer["digest_algorithm"]["algorithm"].native
    require(digest in HASHES, f"{what}の digest が未対応")
    attributes = {}
    for attribute in signer["signed_attrs"]:
        require(attribute["type"].native not in attributes and len(attribute["values"]) >= 1, f"{what}の署名の属性が不正")
        attributes[attribute["type"].native] = attribute["values"]
    for name, value in (("content_type", content_type), ("message_digest", hashlib.new(digest, content).digest())):
        require(name in attributes and len(attributes[name]) == 1 and attributes[name][0].native == value, f"{what}の {name} が中身と合わない")

    key = x509.load_der_x509_certificate(found[0].dump()).public_key()
    require(isinstance(key, rsa.RSAPublicKey) and signer["signature_algorithm"].signature_algo == "rsassa_pkcs1v15", f"{what}の署名の方式が未対応")
    try:
        key.verify(signer["signature"].native, signer["signed_attrs"].untag().dump(), padding.PKCS1v15(), HASHES[digest]())
    except InvalidSignature:
        raise CmsError(f"{what}を証明書で検証できない（鍵の組が違う）") from None
    return signer, found[0]


def verify_timestamp(token: bytes, signature: bytes, tsa: Tsa):
    """token が signature に対する物で、TSA の証明書が決めた root まで繋がる事を確かめ、時刻を返す。"""
    data = signed_data(token)
    encapsulated = data["encap_content_info"]
    require(encapsulated["content_type"].native == "tst_info", "timestamp の中身が TSTInfo でない")
    _, leaf = verify_signer(data, bytes(encapsulated["content"]), "tst_info", "timestamp")
    info = encapsulated["content"].parsed
    imprint = info["message_imprint"]
    algorithm = imprint["hash_algorithm"]["algorithm"].native
    require(algorithm in HASHES and algorithm != "sha1", "timestamp の message imprint の方式が未対応")
    require(imprint["hashed_message"].native == hashlib.new(algorithm, signature).digest(), "timestamp がこの署名の物でない")

    time = info["gen_time"].native
    current = x509.load_der_x509_certificate(leaf.dump())
    try:
        usage = current.extensions.get_extension_for_class(x509.ExtendedKeyUsage)
    except x509.ExtensionNotFound:
        raise CmsError("timestamp の証明書の用途が違う") from None
    require(usage.critical and list(usage.value) == [x509.ExtendedKeyUsageOID.TIME_STAMPING], "timestamp の証明書の用途が違う")
    pool = [x509.load_der_x509_certificate(c.chosen.dump()) for c in data["certificates"]]
    for _ in range(len(pool)):
        require(current.not_valid_before_utc <= time <= current.not_valid_after_utc, "timestamp の証明書の期限が合わない")
        if current.fingerprint(hashes.SHA256()).hex() == tsa.root_sha256:
            return time
        current = next((c for c in pool if c != current and issued_by(current, c)), None)
        require(current is not None, "timestamp の証明書が信頼する root に繋がらない")
    raise CmsError("timestamp の証明書が信頼する root に繋がらない")


def issued_by(child: x509.Certificate, parent: x509.Certificate) -> bool:
    try:
        child.verify_directly_issued_by(parent)
        return parent.extensions.get_extension_for_class(x509.BasicConstraints).value.ca
    except (InvalidSignature, ValueError, TypeError, x509.ExtensionNotFound):
        return False


def verify_code_cms(der: bytes, code_directory: bytes, certificate: bytes, tsa: Tsa | None) -> None:
    """コード署名の CMS が、certificate（DER）の鍵による code_directory への署名である事を確かめる。"""
    data = signed_data(der)
    embedded = [c.chosen.dump() for c in data["certificates"]]
    want = hashlib.sha256(certificate).digest()
    require(len(embedded) == 1 and hashlib.sha256(embedded[0]).digest() == want, "署名者の証明書が、指定した証明書と違う")
    signer, _ = verify_signer(data, code_directory, "data", "コード署名")
    tokens = [v for a in signer["unsigned_attrs"] if a["type"].native == "signature_time_stamp_token" for v in a["values"]]
    if tsa is None:
        return
    require(len(tokens) == 1, "timestamp が 1 つでない")
    time = verify_timestamp(tokens[0].dump(), signer["signature"].native, tsa)
    own = x509.load_der_x509_certificate(certificate)
    require(own.not_valid_before_utc <= time <= own.not_valid_after_utc, "署名の時刻が証明書の期限の外")
