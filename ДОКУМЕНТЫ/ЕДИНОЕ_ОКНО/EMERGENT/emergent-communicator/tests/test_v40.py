"""Тесты v4.0 «ДОСТАВКА»: единый механизм реальной доставки между устройствами.

Критерии приёмки, покрытые здесь:
- транспорт: HTTP/1.1 на stdlib (клиент urllib, сервер ThreadingHTTPServer) —
  реальная сетевая петля; битое тело и сбой обработчика не роняют соединение;
  недоступный адресат — TransportError (ретраится outbox'ом);
- двух-устройств доставка: wire-конверт запечатан адресату (E2EE, AAD = имя
  устройства-отправителя), уходит по сети; «delivered» — только после принятой
  расписки; perceived на устройстве получателя; understood — только явным
  действием человека на ЕГО устройстве;
- честность канала: plaintext НЕ виден в конверте; подмена шифротекста, подмена
  отправителя (AAD), чужой ключ запечатывания — SECURITY (fail closed);
  незарегистрированный отправитель — UNKNOWN_PEER;
- at-least-once: повтор того же конверта — идемпотентная расписка duplicate,
  повторной записи нет; тот же idempotency_key с другим содержанием — REPLAY;
- офлайн → очередь → сеть: при недоступном адресате (по явному выбору человека)
  сообщение в очереди; сброс доставляет по сети; неудача → бэкофф (due_at в
  будущем, немедленный повторный сброс ничего не берёт);
- MLS-группа на устройстве: welcome по сети (join/apply), групповая доставка
  wire-конверта ключом эпохи, replay конверта — SECURITY, исключённый участник
  не получает новые эпохи и не значится в фан-ауте;
- release gate: 10 схем; journals целы; CLI-демо со сценой «ДОСТАВКА v4.0».
"""
import json
import os
import subprocess
import sys
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT); sys.path.insert(0, os.path.join(ROOT, "planner"))

from adapters.reference import PlainTextAdapter, LossyASRAdapter
from runtime.device import HumanCommunicatorDevice
from runtime.transport import HTTPTransportClient, HTTPTransportServer, TransportError
from runtime.wire import WIRE_VERSION, seal_wire
from secure import hpke
from core.replay import sign_message
from core.canonical import b64e
from core.trust import raw_public


def fails(fn, exc, text=None):
    try:
        fn()
    except exc as e:
        assert text is None or text in str(e), (text, str(e))
        return
    raise AssertionError("ожидался отказ")


def manifest_asr():
    return {"id": "asr-reference-lossy", "version": "1.0.0",
            "edges": [{"from": "audio", "to": "text", "latency_p50_ms": 120,
                       "latency_p95_ms": 400, "accuracy_estimate": 0.85,
                       "consent_of": ["self", "counterparty"], "loses": ["prosody", "emotion"]}],
            "permissions": [{"capability": "microphone", "purpose": "распознавание речи"}],
            "privacy_class": "trusted-edge",
            "sdk_contract": {"deterministic": True, "directions": ["decode"],
                             "conformance_probes": {
                                 "unknown": {"audio_tokens": ["zzq_unknown_probe"]},
                                 "ok": {"audio_tokens": ["w_ya", "w_ne", "w_15", "w_come"]},
                                 "malformed": [{"text": "x"}]}}}


def manifest_text():
    return {"id": "text-reference", "version": "1.0.0",
            "edges": [{"from": "text", "to": "user", "latency_p50_ms": 2,
                       "latency_p95_ms": 10, "accuracy_estimate": 1.0,
                       "consent_of": ["self"], "loses": []}],
            "permissions": [], "privacy_class": "local",
            "sdk_contract": {"deterministic": True, "directions": ["decode", "encode"],
                             "conformance_probes": {
                                 "unknown": {"text": "zxqjkwфрагмент"},
                                 "ok": {"text": "Я приду в 18:00, Анна"},
                                 "malformed": [{"text": 5}]}}}


def build_device(name):
    """Отправляющее устройство: участники vasya+masha, согласия, ASR+текст."""
    dev = HumanCommunicatorDevice(name)
    dev.add_person("vasya"); dev.add_person("masha")
    dev.grant_capability("microphone", "распознавание речи", "vasya")
    dev.install(manifest_asr(), LossyASRAdapter)
    dev.install(manifest_text(), PlainTextAdapter)
    dev.grant_consent("vasya", "recognize", "convey")
    dev.grant_consent("masha", "recognize", "convey", recipient="vasya")
    return dev


def receiver_device(name):
    """Устройство получателя: человек и ключ запечатывания; адаптеры не нужны —
    представление приходит готовым (собрано конвейером отправителя)."""
    dev = HumanCommunicatorDevice(name)
    dev.add_person("masha")
    dev.enable_sealing()
    return dev


class Capture(HTTPTransportClient):
    """Клиент, запоминающий тела конвертов (для честных проверок канала)."""

    def __init__(self):
        super().__init__()
        self.bodies = []

    def post(self, endpoint, body):
        self.bodies.append(body)
        return super().post(endpoint, body)


# ---------- 1. Транспорт: реальная HTTP-петля на stdlib ----------
echo = HTTPTransportServer(lambda body: {"pong": body.get("ping", 0) + 1,
                                         "accepted": True})
echo.start()
cli = HTTPTransportClient(timeout_s=5.0)
got = cli.post(echo.endpoint, {"ping": 1})
assert got["pong"] == 2 and got["accepted"] is True
# битое тело (не JSON) сервер не роняет: честная расписка с отказом
import urllib.request
req = urllib.request.Request(echo.endpoint, data=b"\xff\xfe" + "битые байты".encode("utf-8"),
                             headers={"Content-Type": "application/json"}, method="POST")
with urllib.request.urlopen(req, timeout=5.0) as resp:
    bad = json.loads(resp.read().decode("utf-8"))
assert bad["accepted"] is False and bad["error"] == "MALFORMED_BODY", bad
# сбой обработчика — соединение живо, отказ честный
boom = HTTPTransportServer(lambda body: 1 / 0)
boom.start()
rec = cli.post(boom.endpoint, {"x": 1})
assert rec["accepted"] is False and rec["error"].startswith("HANDLER"), rec
boom.stop()
echo.stop()
dead_endpoint = echo.endpoint                    # адрес живого уже сервера
fails(lambda: cli.post(dead_endpoint, {"ping": 1}), TransportError)
print("группа 1 OK: транспорт HTTP/1.1 (stdlib), петля, битые тела, сбой обработчика, TransportError")

# ---------- 2. Двух-устройств реальная доставка: E2EE + расписка + understood получателя ----------
devA = build_device("vasya")
devB = receiver_device("masha")
sealB = devB.seal_pub
srvB = HTTPTransportServer(lambda body: devB.receive_wire(body))
srvB.start()
devA.register_peer("masha", seal_pub_b64=b64e(sealB), endpoint=srvB.endpoint)
devA.bind_transport(HTTPTransportClient())
devB.register_peer("vasya", sign_pub_b64=devA.person_sign_key("vasya"))
r1 = devA.send("vasya", {"audio_tokens": ["w_greet", "w_time18"]},
               counterparty="masha", chosen_by_person=True)
assert r1.status == "delivered", (r1.status, r1.refusal)
assert r1.delivery["transport"]["e2ee"] is True
assert r1.delivery["transport"]["receipt"]["accepted"] is True
assert r1.delivery["transport"]["receipt"]["duplicate"] is False
assert len(devB.inbox) == 1 and devB.inbox[0]["from"] == "vasya"
assert devB.inbox[0]["representation"] == r1.delivery["payload"]
assert devB.ledger.perceived_confirmed(r1.message_id)
devB.confirm_understood(r1.message_id, by="masha")
assert devB.ledger.understood_confirmed(r1.message_id)
assert devA.journal_ok() and devB.journal_ok()
fails(lambda: devB.confirm_understood("msg-нет-такого", by="masha"),
      Exception, "не доставлено")
print("группа 2 OK: доставка по сети с E2EE; perceived/understood на устройстве получателя")

# ---------- 3. Честность канала: plaintext не виден; подделки — fail closed ----------
devA3 = build_device("vasya")
devB3 = receiver_device("masha")
cap = Capture()
srvB3 = HTTPTransportServer(lambda body: devB3.receive_wire(body))
srvB3.start()
devA3.register_peer("masha", seal_pub_b64=b64e(devB3.seal_pub), endpoint=srvB3.endpoint)
devA3.bind_transport(cap)
devB3.register_peer("vasya", sign_pub_b64=devA3.person_sign_key("vasya"))
r3 = devA3.send("vasya", {"audio_tokens": ["w_greet", "w_time18"]},
                counterparty="masha", chosen_by_person=True)
assert r3.status == "delivered", (r3.status, r3.refusal)
body = cap.bodies[0]
assert body["wire_v"] == WIRE_VERSION and body["sender_device"] == "vasya"
assert "sealed" in body, "конверт должен быть запечатан (ключ адресата зарегистрирован)"
raw_body = json.dumps(body, ensure_ascii=False)
assert "w_greet" not in raw_body, "plaintext сообщения НЕ должен быть на проводе"
assert "привет" not in raw_body, "plaintext представления НЕ должен быть на проводе"
srvB3.stop()
# повтор того же тела напрямую — идемпотентная расписка (см. группу 4); здесь:
# распечатка чужим ключом — SecurityError на приёме
wrong_priv, wrong_pub = hpke.new_enc_keypair()
wire3 = {"signed_message": r3.signed_message, "representation": r3.delivery["payload"],
         "route": r3.route_info,
         "provenance_root": r3.delivery["hops"][-1]["provenance_root"]}
body_wrong = seal_wire(wire3, wrong_pub, "vasya")
rec = devB3.receive_wire(body_wrong)
assert rec["accepted"] is False and rec["error"].startswith("SECURITY"), rec
# подмена шифротекста — SecurityError (fail closed)
body_t = json.loads(json.dumps(body))
ct = body_t["sealed"]["ct"]
body_t["sealed"]["ct"] = ("A" if ct[0] != "A" else "B") + ct[1:]
rec = devB3.receive_wire(body_t)
assert rec["accepted"] is False and rec["error"].startswith("SECURITY"), rec
# подмена заявленного отправителя — AAD вскрывает подмену
body_s = json.loads(json.dumps(body))
body_s["sender_device"] = "eve-device"
rec = devB3.receive_wire(body_s)
assert rec["accepted"] is False and rec["error"].startswith("SECURITY"), rec
# незарегистрированный отправитель — UNKNOWN_PEER (незапечатанный режим проб)
devB4 = receiver_device("masha")
body_u = {**wire3, "wire_v": WIRE_VERSION, "sender_device": "vasya"}
rec = devB4.receive_wire(body_u)
assert rec["accepted"] is False and "UNKNOWN_PEER" in rec["error"], rec
print("группа 3 OK: plaintext не на проводе; подмена ct/AAD/ключ — SECURITY; чужой отправитель — UNKNOWN_PEER")

# ---------- 4. at-least-once: дедупликация и конфликт идемпотентности ----------
before = len(devB3.inbox)
rec = devB3.receive_wire(body)               # тот же конверт повторно
assert rec["accepted"] is True and rec["duplicate"] is True, rec
assert len(devB3.inbox) == before, "повтор не должен добавлять запись в inbox"
# тот же idempotency_key с ДРУГИМ содержанием (переподписано тем же человеком) — REPLAY
forged_body_msg = {k: v for k, v in r3.signed_message.items() if k != "signature"}
forged_body_msg["payload"] = {"audio_tokens": ["w_greet"]}
forged = sign_message(forged_body_msg, devA3.persons["vasya"])
body_f = seal_wire({**wire3, "signed_message": forged}, devB3.seal_pub, "vasya")
rec = devB3.receive_wire(body_f)
assert rec["accepted"] is False and rec["error"].startswith("REPLAY"), rec
assert devB3.journal_ok()
print("группа 4 OK: at-least-once дедуплицируется ReplayGuard'ом; конфликт идемпотентности вскрывается")

# ---------- 5. Офлайн → очередь → сеть; бэкофф при недоступном адресате ----------
devA2 = build_device("vasya")
dev_m2 = receiver_device("masha")
dead = HTTPTransportServer(lambda body: dev_m2.receive_wire(body))
dead.start(); dead.stop()                     # адрес известен, устройство офлайн
devA2.register_peer("masha", seal_pub_b64=b64e(dev_m2.seal_pub), endpoint=dead.endpoint)
devA2.bind_transport(HTTPTransportClient())
dev_m2.register_peer("vasya", sign_pub_b64=devA2.person_sign_key("vasya"))
q = devA2.send("vasya", {"audio_tokens": ["w_greet", "w_time18"]},
               counterparty="masha", chosen_by_person=True, queue_if_unavailable=True)
assert q.status == "queued" and "в очереди" in (q.warning or ""), (q.status, q.warning)
# без явного выбора человека — честный отказ, очередь не угадывается
q_no = devA2.send("vasya", {"audio_tokens": ["w_greet", "w_time18"]},
                  counterparty="masha", chosen_by_person=True)
assert q_no.status == "refused" and q_no.refusal.startswith("TRANSPORT"), (q_no.status, q_no.refusal)
# адресат вернулся (новый адрес) — сброс очереди доставляет по сети
alive = HTTPTransportServer(lambda body: dev_m2.receive_wire(body))
alive.start()
devA2.register_peer("masha", seal_pub_b64=b64e(dev_m2.seal_pub), endpoint=alive.endpoint)
flushed = devA2.flush_outbox()
assert len(flushed) == 1 and flushed[0].status == "delivered", (flushed[0].status, flushed[0].refusal)
assert flushed[0].delivery["transport"]["e2ee"] is True
assert len(dev_m2.inbox) == 1
# адресат снова офлайн: сообщение в очереди; сброс неудачен → бэкофф, не молчаливая потеря
alive.stop()
q2 = devA2.send("vasya", {"audio_tokens": ["w_greet", "w_time18"]},
                counterparty="masha", chosen_by_person=True, queue_if_unavailable=True)
assert q2.status == "queued"
now2 = datetime.now(timezone.utc)
res = devA2.flush_outbox(now=now2)
assert len(res) == 1 and res[0].status == "refused" and res[0].refusal.startswith("TRANSPORT")
entry = devA2.outbox.find_by_message(q2.message_id)
assert entry["state"] == "queued" and entry["attempts"] == 1, entry
assert datetime.fromisoformat(entry["due_at"]) > now2, "бэкофф: повтор не раньше due_at"
assert devA2.flush_outbox(now=now2) == [], "до due_at повторных попыток нет (честный бэкофф)"
assert devA2.journal_ok() and dev_m2.journal_ok()
print("группа 5 OK: офлайн → очередь (только явный выбор) → сеть; бэкофф и молчаливая потеря исключены")

# ---------- 6. MLS-группа на устройстве: welcome по сети, эпохи, replay, исключение ----------
devV = build_device("vasya")
devM = receiver_device("masha")
devK = HumanCommunicatorDevice("kolya"); devK.add_person("kolya"); devK.enable_sealing()
srvM = HTTPTransportServer(lambda body: devM.receive_wire(body)); srvM.start()
srvK = HTTPTransportServer(lambda body: devK.receive_wire(body)); srvK.start()
devV.register_peer("masha", sign_pub_b64=b64e(raw_public(devM.root_priv)),
                   seal_pub_b64=b64e(devM.seal_pub), endpoint=srvM.endpoint)
devV.register_peer("kolya", sign_pub_b64=b64e(raw_public(devK.root_priv)),
                   seal_pub_b64=b64e(devK.seal_pub), endpoint=srvK.endpoint)
devM.register_peer("vasya", sign_pub_b64=devV.person_sign_key("vasya"))
devK.register_peer("vasya", sign_pub_b64=devV.person_sign_key("vasya"))
devV.bind_transport(Capture())
capV = devV.transport

devV.group_create("kvartira")
devV.group_add("masha")                      # welcome по сети → masha входит (эпоха 1)
assert devM.group is not None and devM.group.epoch == 1 and devM.group.group_id == "kvartira"
r6 = devV.send("vasya", {"audio_tokens": ["w_greet", "w_time18"]},
               counterparty="masha", chosen_by_person=True)
assert r6.status == "delivered"
g = devV.group_transmit(r6.signed_message, r6.delivery["payload"],
                        r6.route_info, r6.delivery["hops"])
assert g["epoch"] == 1 and set(g["receipts"]) == {"masha"}, g
assert g["receipts"]["masha"]["accepted"] is True and g["receipts"]["masha"]["duplicate"] is True, \
    "1:1 уже доставила — группа дедуплицируется, повторной записи нет"
# kolya ещё НЕ в группе: тот же групповой конверт ему — честный отказ NO_GROUP
epoch1_body = [b for b in capV.bodies if b.get("kind") == "group_app"
               and b.get("envelope", {}).get("epoch") == 1][-1]
rec = devK.receive_wire(json.loads(json.dumps(epoch1_body)))
assert rec["accepted"] is False and "NO_GROUP" in rec["error"], rec
assert len(devK.inbox) == 0
# новое сообщение после добавления kolya: эпоха 2, kolya получает первым приёмом
devV.group_add("kolya")
assert devM.group.epoch == 2 and devK.group.epoch == 2
r7 = devV.send("vasya", {"audio_tokens": ["w_greet", "w_time18"]},
               counterparty="masha", chosen_by_person=True)
assert r7.status == "delivered"
g2 = devV.group_transmit(r7.signed_message, r7.delivery["payload"],
                         r7.route_info, r7.delivery["hops"])
assert g2["epoch"] == 2
assert g2["receipts"]["kolya"]["accepted"] is True and g2["receipts"]["kolya"]["duplicate"] is False
assert len(devK.inbox) == 1 and devK.inbox[0]["message_id"] == r7.message_id
# replay того же группового конверта — MLS fail closed
group_bodies = [b for b in capV.bodies
                if b.get("kind") == "group_app"
                and b.get("group_id") == "kvartira"
                and b.get("envelope", {}).get("epoch") == 2]
last_group_body = group_bodies[-1]
rec = devK.receive_wire(json.loads(json.dumps(last_group_body)))
assert rec["accepted"] is False and rec["error"].startswith("SECURITY"), rec
# исключение kolya: эпоха 3, kolya остаётся в эпохе 2 и не значится в фан-ауте
devV.group_remove("kolya")
assert devM.group.epoch == 3 and devK.group.epoch == 2
r8 = devV.send("vasya", {"audio_tokens": ["w_greet", "w_time18"]},
               counterparty="masha", chosen_by_person=True)
assert r8.status == "delivered"
g3 = devV.group_transmit(r8.signed_message, r8.delivery["payload"],
                         r8.route_info, r8.delivery["hops"])
assert g3["epoch"] == 3 and set(g3["receipts"]) == {"masha"}
assert g3["receipts"]["masha"]["accepted"] is True
assert len(devK.inbox) == 1, "исключённому новые сообщения не доставляются"
assert devV.journal_ok() and devM.journal_ok() and devK.journal_ok()
srvM.stop(); srvK.stop()
print("группа 6 OK: MLS-группа на устройстве — welcome по сети, эпохи, replay fail closed, исключение честно")

# ---------- 7. Release gate: схемы и журналы ----------
p = subprocess.run([sys.executable, os.path.join(ROOT, "tests", "check_schemas.py")],
                   capture_output=True, text=True)
assert p.returncode == 0, p.stderr[-2000:]
assert "10 схем" in p.stdout, p.stdout
assert devA.journal_ok() and devB.journal_ok() and devA2.journal_ok()
print("группа 7 OK: release gate — 10 схем, все $ref разрешаются; журналы устройств целы")

# ---------- 8. CLI-демо: сцена «ДОСТАВКА v4.0» видна владельцу ----------
p = subprocess.run([sys.executable, os.path.join(ROOT, "communicate.py"), "--demo"],
                   capture_output=True, text=True)
assert p.returncode == 0, p.stderr[-2000:]
for marker in ("ДОСТАВКА v4.0", "доставлен по HTTP", "ПОДТВЕРДИЛА ПОНИМАНИЕ",
               "офлайн → очередь → сеть", "ДОСТАВЛЕНО ПО СЕТИ", "REVE=РЕВО"):
    assert marker in p.stdout, marker
# прежние маркеры конвейера не потеряны
for marker in ("КОНВОЙ v3.6", "многозвенный маршрут", "в очереди", "ДОСТАВЛЕНО ИЗ ОЧЕРЕДИ"):
    assert marker in p.stdout, marker

print("OK v4.0: real cross-device delivery over HTTP, wire E2EE, at-least-once dedup, "
      "offline queue over network, MLS group on device — all tests passed")
