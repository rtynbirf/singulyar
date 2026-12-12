import os, sys, json, copy
from datetime import datetime, timedelta, timezone
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT); sys.path.insert(0, os.path.join(ROOT, "planner"))
from core.trust import TrustStore, TrustError, new_keypair, raw_public, sign_manifest, issue_cert
from core.registry import register_adapter
from core.consent import ConsentStore, ConsentDenied, authorize_v2
from core.replay import ReplayGuard, ReplayError, sign_message, ACCEPTED, DUPLICATE
from core.canonical import canonical, b64e
from route_planner import ModalityGraph, Edge, Preferences

UTC = timezone.utc
NOW = datetime(2026, 12, 12, 10, 0, 0, tzinfo=UTC)
iso = lambda d: d.isoformat().replace("+00:00", "Z")
def fails(fn, exc, text=None):
    try: fn()
    except exc as e:
        assert text is None or text in str(e), (text, str(e)); return
    raise AssertionError("ожидался отказ")

MANIFEST = {"id": "ehc.adapter.asr", "version": "1.0.0", "privacy_class": "local", "permissions": [{"capability": "microphone"}],
            "edges": [{"from": "speech-ru", "to": "text-ru", "latency_p50_ms": 100, "latency_p95_ms": 300, "accuracy_estimate": 0.95, "languages": ["ru-RU"], "loses": ["prosody"]}]}

# ---------- TRUST ----------
root = new_keypair(); ts = TrustStore(); ts.add_root("root-1", raw_public(root))
vendor = new_keypair()
cert = issue_cert(root, "root-1", "vendor-1", raw_public(vendor), iso(NOW - timedelta(days=1)), iso(NOW + timedelta(days=30)))
good = sign_manifest(MANIFEST, vendor, "vendor-1", [cert])
assert ts.verify_manifest(good, NOW).adapter_id == "ehc.adapter.asr"

# подмена содержимого
bad = copy.deepcopy(good); bad["edges"][0]["accuracy_estimate"] = 0.999
fails(lambda: ts.verify_manifest(bad, NOW), TrustError)
# подмена цепочки / неизвестный подписант / без подписи
stranger = new_keypair()
fails(lambda: ts.verify_manifest(sign_manifest(MANIFEST, stranger, "evil"), NOW), TrustError, "корнем")
fails(lambda: ts.verify_manifest({k: v for k, v in good.items() if k != "signature"}, NOW), TrustError)
# сертификат вне срока
fails(lambda: ts.verify_manifest(good, NOW + timedelta(days=60)), TrustError, "срока")
# сертификат, выпущенный не корнем
fake = issue_cert(stranger, "root-1", "vendor-1", raw_public(vendor), iso(NOW - timedelta(days=1)), iso(NOW + timedelta(days=30)))
fails(lambda: ts.verify_manifest(sign_manifest(MANIFEST, vendor, "vendor-1", [fake]), NOW), TrustError)
# неподдерживаемый алгоритм = отказ (fail closed)
g2 = copy.deepcopy(good); g2["signature"]["alg"] = "ecdsa-p256"
fails(lambda: ts.verify_manifest(g2, NOW), TrustError, "ed25519")

# подписанный список отзыва + защита от отката
def make_rl(issued, **kw):
    body = {"signer_key_id": "root-1", "issued_at": iso(issued), "revoked_keys": kw.get("keys", []), "revoked_adapters": kw.get("adapters", [])}
    body["signature"] = b64e(root.sign(canonical(body))); return body
ts.apply_revocation_list(make_rl(NOW, adapters=[{"id": "ehc.adapter.asr", "version": "1.0.0"}]))
fails(lambda: ts.verify_manifest(good, NOW), TrustError, "отозван")
fails(lambda: ts.apply_revocation_list(make_rl(NOW - timedelta(hours=1))), TrustError, "отката")
tampered_rl = make_rl(NOW + timedelta(hours=1)); tampered_rl["revoked_keys"] = ["x"]
fails(lambda: ts.apply_revocation_list(tampered_rl), TrustError)

# отзыв ключа издателя
ts2 = TrustStore(); ts2.add_root("root-1", raw_public(root)); ts2.revoke_key("vendor-1")
fails(lambda: ts2.verify_manifest(good, NOW), TrustError, "отозван")

# ---------- REGISTRY: граф меняется только после проверки ----------
ts3 = TrustStore(); ts3.add_root("root-1", raw_public(root)); g = ModalityGraph()
fails(lambda: register_adapter(g, bad, ts3, NOW), TrustError); assert g.edges == []
register_adapter(g, good, ts3, NOW); assert len(g.edges) == 1 and g.edges[0].privacy == "local"

# ---------- CONSENT ----------
cs = ConsentStore()
g = ModalityGraph()
g.register([Edge("video-sign", "text-ru", 400, 900, 0.9, 1.0, "local", (), ("counterparty",), ("gesture_nuance",), "sign-asr", scopes=("record", "recognize"))])
route = g.routes("video-sign", "text-ru")[0]
assert route.status == "needs_consent" and route.consent_scopes == ["recognize", "record"]

fails(lambda: authorize_v2(route, cs, "anna", "boris", "chat", NOW), ConsentDenied, "нет действующего согласия собеседника")
rec = {"id": "c1", "subject": "boris", "scope": ["record"], "purpose": "chat", "recipient": "anna", "granted_at": iso(NOW - timedelta(hours=1))}
cs.grant(rec)
fails(lambda: authorize_v2(route, cs, "anna", "boris", "chat", NOW), ConsentDenied, "recognize")   # не хватает области
cs.grant({**rec, "scope": ["record", "recognize"]})                                                  # новая версия
assert cs.records["c1"][-1]["version"] == 2
assert authorize_v2(route, cs, "anna", "boris", "chat", NOW)
fails(lambda: authorize_v2(route, cs, "anna", "boris", "другая цель", NOW), ConsentDenied)            # цель
fails(lambda: authorize_v2(route, cs, "carl", "boris", "chat", NOW), ConsentDenied)                   # получатель
# выбор человека НЕ заменяет согласие собеседника
fails(lambda: authorize_v2(route, ConsentStore(), "anna", "boris", "chat", NOW, chosen_by_person=True), ConsentDenied)
# отзыв действует немедленно
cs.revoke("c1", iso(NOW + timedelta(minutes=1)))
assert authorize_v2(route, cs, "anna", "boris", "chat", NOW)                                          # до отзыва
fails(lambda: authorize_v2(route, cs, "anna", "boris", "chat", NOW + timedelta(minutes=2)), ConsentDenied)
# срок действия
cs.grant({**rec, "id": "c2", "scope": ["record", "recognize"], "expires_at": iso(NOW + timedelta(minutes=5))})
assert authorize_v2(route, cs, "anna", "boris", "chat", NOW + timedelta(minutes=1))
fails(lambda: authorize_v2(route, cs, "anna", "boris", "chat", NOW + timedelta(minutes=6)), ConsentDenied)
# аудит цепочкой хешей
assert cs.audit_ok() and len(cs.audit) > 5
cs.audit[2]["data"]["result"] = "подделка"; assert not cs.audit_ok()

# своё согласие: облако требует согласия владельца ИЛИ явного выбора человека
g = ModalityGraph(); g.register([Edge("speech-ru", "text-ru", 150, 300, 0.98, 1.0, "cloud", ("ru-RU",), (), (), "asr-cloud")])
cr = g.routes("speech-ru", "text-ru")[0]; assert "cloud" in cr.consent_scopes
cs2 = ConsentStore()
fails(lambda: authorize_v2(cr, cs2, "anna", None, "chat", NOW), ConsentDenied, "владельца")
assert authorize_v2(cr, cs2, "anna", None, "chat", NOW, chosen_by_person=True)     # человек сам решил для себя

# ---------- REPLAY ----------
sender = new_keypair(); spub = raw_public(sender)
def msg(i="m1", nonce="n1", idem="k1", text="Я приду в шесть", exp=NOW + timedelta(hours=1)):
    return sign_message({"id": i, "sender": "anna", "nonce": nonce, "idempotency_key": idem, "expires_at": iso(exp),
                         "timestamps": {"captured": iso(NOW)}, "representations": [{"content": text}]}, sender)
rg = ReplayGuard()
m1 = msg(); assert rg.accept(m1, spub, NOW) == ACCEPTED
assert rg.accept(m1, spub, NOW) == DUPLICATE                                   # идемпотентный повтор
fails(lambda: rg.accept(msg(i="m2", idem="k2"), spub, NOW), ReplayError, "nonce")      # тот же nonce = replay
fails(lambda: rg.accept(msg(nonce="n9", text="Я приду в семь"), spub, NOW), ReplayError, "idempotency_key")  # конфликт
t = copy.deepcopy(m1); t["representations"][0]["content"] = "подмена"
fails(lambda: rg.accept(t, spub, NOW), ReplayError, "подпись")
fails(lambda: rg.accept(msg(i="m3", nonce="n3", idem="k3", exp=NOW - timedelta(seconds=1)), spub, NOW), ReplayError, "истёк")
other = raw_public(new_keypair())
fails(lambda: rg.accept(msg(i="m4", nonce="n4", idem="k4"), other, NOW), ReplayError, "подпись")
assert rg.accept(msg(i="m5", nonce="n5", idem="k5"), spub, NOW) == ACCEPTED
rg.purge(NOW + timedelta(hours=2))
assert rg.db.execute("select count(*) from seen").fetchone()[0] == 0

print("OK v3.2: trust, registry, consent, replay — all tests passed")
