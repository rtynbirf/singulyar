"""Доверие к адаптерам: подпись манифеста (Ed25519), цепочка сертификатов, отзыв.

ВАЖНО: референсная реализация на библиотеке `cryptography`, не проходила независимый аудит.
Принцип: fail closed — любая неясность = отказ.
Ограничения v3.2: только ed25519; минимальная PKI (цепочка до локального корня); отзыв —
локальный список (+ подписанный список с защитой от отката), онлайн-статуса (OCSP-подобного) нет.
"""
from dataclasses import dataclass
from datetime import datetime
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives import serialization
from .canonical import canonical, b64e, b64d


class TrustError(Exception):
    pass


def new_keypair():
    return Ed25519PrivateKey.generate()


def raw_public(priv_or_pub) -> bytes:
    pub = priv_or_pub.public_key() if hasattr(priv_or_pub, "public_key") else priv_or_pub
    return pub.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)


def _pub(raw: bytes) -> Ed25519PublicKey:
    return Ed25519PublicKey.from_public_bytes(raw)


def _ts(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def _verify(pub_raw: bytes, sig_b64: str, payload: bytes):
    try:
        _pub(pub_raw).verify(b64d(sig_b64), payload)
    except (InvalidSignature, ValueError, Exception) as e:  # любые ошибки разбора = отказ
        raise TrustError(f"подпись не прошла проверку: {type(e).__name__}")


# ---------- сертификаты ----------
def issue_cert(issuer_priv, issuer_key_id, subject_key_id, subject_pub_raw, not_before, not_after):
    cert = {"subject_key_id": subject_key_id, "public_key": b64e(subject_pub_raw), "issuer_key_id": issuer_key_id,
            "not_before": not_before, "not_after": not_after}
    cert["signature"] = b64e(issuer_priv.sign(canonical(cert)))
    return cert


def _cert_body(cert):
    return {k: v for k, v in cert.items() if k != "signature"}


# ---------- манифесты ----------
def _manifest_payload(manifest: dict) -> bytes:
    m = dict(manifest)
    sig = dict(m["signature"])
    sig.pop("value", None)          # подпись покрывает alg, key_id и cert_chain
    m["signature"] = sig
    return canonical(m)


def sign_manifest(manifest: dict, priv, key_id: str, cert_chain=None) -> dict:
    m = {k: v for k, v in manifest.items() if k != "signature"}
    m["signature"] = {"alg": "ed25519", "key_id": key_id, "cert_chain": cert_chain or []}
    m["signature"]["value"] = b64e(priv.sign(_manifest_payload(m)))
    return m


@dataclass
class Verified:
    adapter_id: str
    version: str
    signer_key_id: str


class TrustStore:
    def __init__(self):
        self.roots: dict[str, bytes] = {}
        self.revoked_keys: set[str] = set()
        self.revoked_adapters: set[tuple] = set()     # (adapter_id, version | "*")
        self._rl_issued_at = None

    def add_root(self, key_id: str, pub_raw: bytes):
        self.roots[key_id] = pub_raw

    # --- отзыв ---
    def revoke_key(self, key_id): self.revoked_keys.add(key_id)
    def revoke_adapter(self, adapter_id, version="*"): self.revoked_adapters.add((adapter_id, version))

    def is_adapter_revoked(self, adapter_id, version):
        return (adapter_id, "*") in self.revoked_adapters or (adapter_id, version) in self.revoked_adapters

    def apply_revocation_list(self, rl: dict):
        """Подписанный корнем список отзыва. Откат на более старый список запрещён."""
        root = rl.get("signer_key_id")
        if root not in self.roots:
            raise TrustError("список отзыва подписан неизвестным корнем")
        body = {k: v for k, v in rl.items() if k != "signature"}
        _verify(self.roots[root], rl.get("signature", ""), canonical(body))
        issued = _ts(rl["issued_at"])
        if self._rl_issued_at and issued <= self._rl_issued_at:
            raise TrustError("список отзыва старее или равен уже применённому (защита от отката)")
        self._rl_issued_at = issued
        for k in rl.get("revoked_keys", []): self.revoked_keys.add(k)
        for a in rl.get("revoked_adapters", []): self.revoked_adapters.add((a["id"], a.get("version", "*")))

    # --- проверка ---
    def _resolve_signer(self, sig: dict, now: datetime) -> bytes:
        key_id = sig.get("key_id")
        chain = sig.get("cert_chain") or []
        if key_id in self.revoked_keys:
            raise TrustError(f"ключ {key_id} отозван")
        if not chain:
            if key_id in self.roots:
                return self.roots[key_id]
            raise TrustError("ключ не является доверенным корнем и нет цепочки сертификатов")
        if chain[0]["subject_key_id"] != key_id:
            raise TrustError("лист цепочки не соответствует key_id подписи")
        if len(chain) > 4:
            raise TrustError("цепочка слишком длинная")
        for i, cert in enumerate(chain):
            if cert["subject_key_id"] in self.revoked_keys:
                raise TrustError(f"сертификат {cert['subject_key_id']} отозван")
            if not (_ts(cert["not_before"]) <= now <= _ts(cert["not_after"])):
                raise TrustError(f"сертификат {cert['subject_key_id']} вне срока действия")
            issuer = cert["issuer_key_id"]
            if issuer in self.revoked_keys:
                raise TrustError(f"издатель {issuer} отозван")
            if i + 1 < len(chain):
                if chain[i + 1]["subject_key_id"] != issuer:
                    raise TrustError("цепочка разорвана")
                issuer_pub = b64d(chain[i + 1]["public_key"])
            elif issuer in self.roots:
                issuer_pub = self.roots[issuer]
            else:
                raise TrustError("цепочка не приводит к доверенному корню")
            _verify(issuer_pub, cert["signature"], canonical(_cert_body(cert)))
        return b64d(chain[0]["public_key"])

    def verify_manifest(self, manifest: dict, now: datetime) -> Verified:
        sig = manifest.get("signature")
        if not isinstance(sig, dict) or sig.get("alg") != "ed25519":
            raise TrustError("поддерживается только подпись ed25519 (иное — отказ)")
        signer_pub = self._resolve_signer(sig, now)
        _verify(signer_pub, sig.get("value", ""), _manifest_payload(manifest))
        if self.is_adapter_revoked(manifest["id"], manifest["version"]):
            raise TrustError("адаптер отозван")
        return Verified(manifest["id"], manifest["version"], sig["key_id"])
