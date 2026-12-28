"""Тесты v3.6 «КОНВОЙ»: многозвенные маршруты, офлайн-очередь (outbox),
запечатанная доставка (HPKE/MLS), датасеты верности с участием людей.

Критерии приёмки, покрытые здесь:
- многозвенный конвейер: маршрут из 3 звеньев ведётся; верность оценивается по
  КАЖДОМУ ядру цепочки — критическая неоднозначность останавливает доставку,
  даже если промежуточное звено перемаркировало её; ответ человека →
  переисполнение оставшейся цепочки → доставка;
- outbox: сообщение в очередь ставится ТОЛЬКО явным выбором человека; сброс
  перепроверяет подпись, маршрут и согласия при каждой попытке; TTL никогда
  не отправляет просроченное; лимит попыток → dead_letter (не молчаливая
  потеря); головка очереди блокирует адресата (HOL — честно);
- HPKE: запечатать/распечатать; чужой ключ, подмена шифротекста, чужой AAD —
  SecurityError (fail closed); пустой plaintext — честный отказ;
- MLS: разговор в группе с эпохами; состав меняется только подписанным решением;
  replay и подделка отвергаются; удалённый участник не получает новые ключи
  эпохи; журнал группы не содержит содержания сообщений;
- датасеты: человеческие данные без согласия запрещены; целостность по хешам;
  каппа Коуэна по парам разметчиков; подбор порогов по меткам людей (holdout
  не участвует в подборе); синтетика не выдаёт себя за людей; PSI-дрейф.
"""
import base64
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT); sys.path.insert(0, os.path.join(ROOT, "planner"))

from adapters.reference import PlainTextAdapter, LossyASRAdapter
from runtime.device import HumanCommunicatorDevice, DeviceRefusal
from runtime import device as device_runtime
from runtime.outbox import (Outbox, OutboxError, QUEUED, NEEDS_CLARIFICATION,
                            DELIVERED, EXPIRED, DEAD)
from route_planner import Edge
from secure import hpke
from secure.mls import MLSGroup, Member, SecurityViolation, new_sign_keypair
from core.canonical import canonical, b64e
from core.datasets import (load_dataset, DatasetError, agreement, majority_distorted,
                           fit_thresholds, drift_psi, retract_item)

UTC = timezone.utc
NOW = datetime(2026, 12, 13, 10, 0, 0, tzinfo=UTC)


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


def manifest_text(from_node="text", to_node="user"):
    return {"id": f"text-reference-{from_node}", "version": "1.0.0",
            "edges": [{"from": from_node, "to": to_node, "latency_p50_ms": 2,
                       "latency_p95_ms": 10, "accuracy_estimate": 1.0,
                       "consent_of": ["self"], "loses": []}],
            "permissions": [], "privacy_class": "local",
            "sdk_contract": {"deterministic": True, "directions": ["decode", "encode"],
                             "conformance_probes": {
                                 "unknown": {"text": "zxqjkwфрагмент"},
                                 "ok": {"text": "Я приду в 18:00, Анна"},
                                 "malformed": [{"text": 5}]}}}


def build_device(device_name="device-1"):
    # Keep ConsentRecord.granted_at aligned with the explicit test clock.
    with patch("runtime.device._now_iso", return_value=NOW.isoformat()):
        dev = HumanCommunicatorDevice(device_name)
        dev.add_person("vasya"); dev.add_person("masha")
        dev.grant_capability("microphone", "распознавание речи", "vasya")
        dev.install(manifest_asr(), LossyASRAdapter)
        dev.install(manifest_text(), PlainTextAdapter)
        dev.grant_consent("vasya", "recognize", "convey")
        dev.grant_consent("masha", "recognize", "convey", recipient="vasya")
    return dev


def set_asr_available(dev, available: bool):
    dev.graph.edges = [Edge(**{**e.__dict__, "available": available})
                       if e.adapter_id == "asr-reference-lossy" else e
                       for e in dev.graph.edges]


# ---------- 1. HPKE: запечатывание получателю, подделки вскрываются ----------
priv_a, pub_a = hpke.new_enc_keypair()
priv_b, pub_b = hpke.new_enc_keypair()
env = hpke.seal(pub_a, "секретная фраза".encode("utf-8"), aad=b"ctx-1")
assert hpke.open_sealed(env, priv_a, aad=b"ctx-1") == "секретная фраза".encode("utf-8")
fails(lambda: hpke.open_sealed(env, priv_b, aad=b"ctx-1"), hpke.SecurityError)      # чужой ключ
tampered = dict(env)
ct = bytearray(base64.b64decode(tampered["ct"])); ct[0] ^= 0xFF
tampered["ct"] = base64.b64encode(bytes(ct)).decode("ascii")
fails(lambda: hpke.open_sealed(tampered, priv_a, aad=b"ctx-1"), hpke.SecurityError)  # подмена
fails(lambda: hpke.open_sealed(env, priv_a, aad=b"ctx-2"), hpke.SecurityError)       # чужой AAD
fails(lambda: hpke.seal(pub_a, b""), hpke.SecurityError, "пустой")                   # честный отказ

# ---------- 2. MLS: группа с эпохами, состав, replay, честные границы ----------
a_sign, b_sign = new_sign_keypair(), new_sign_keypair()
a_enc, b_enc = hpke.new_enc_keypair(), hpke.new_enc_keypair()
alice = Member("alice", a_sign[1], a_enc[1])
bob = Member("bob", b_sign[1], b_enc[1])
g_a = MLSGroup("kitchen", alice)
m1 = g_a.send("alice", a_sign[0], "печём пирог".encode("utf-8"))
assert g_a.receive(m1) == "печём пирог".encode("utf-8")
tam = dict(m1); ct = bytearray(base64.b64decode(m1["ct"])); ct[-1] ^= 1
tam["ct"] = base64.b64encode(bytes(ct)).decode("ascii")
fails(lambda: g_a.receive(tam), SecurityViolation)                    # подмена шифротекста
fails(lambda: g_a.receive(m1), SecurityViolation, "повтор")           # replay
# чужой «участник» с валидной подписью, но вне состава — приём запрещён
c_sign = new_sign_keypair()
forged = {"kind": "app", "v": 1, "group_id": "kitchen", "epoch": 0,
          "sender": "carol", "seq": 1, "nonce": b64e(os.urandom(12)),
          "ct": b64e(os.urandom(32))}
forged["sig"] = b64e(c_sign[0].sign(canonical(forged)))
fails(lambda: g_a.receive(forged), SecurityViolation, "не в составе")
# добавление bob: welcome запечатывается каждому; чужой welcome не распечатывается
welcomes = g_a.add_member(bob, "alice", a_sign[0])
assert g_a.epoch == 1
g_b, opened = None, 0
for w in welcomes:
    try:
        g_b = MLSGroup.join(w, b_enc[0]); opened += 1
    except SecurityViolation:
        continue
assert opened == 1 and g_b is not None, "свой welcome открывается ровно один"
assert g_b.epoch == 1 and set(g_b.roster) == {"alice", "bob"}
assert g_a.receive(g_b.send("bob", b_sign[0], "готово".encode("utf-8"))) == "готово".encode("utf-8")
assert g_b.receive(g_a.send("alice", a_sign[0], "а я печю".encode("utf-8"))) == "а я печю".encode("utf-8")
# удаление bob: решение подписано участником состава; bob новую эпоху не получает
removes = g_a.remove_member("bob", "alice", a_sign[0])
assert g_a.epoch == 2 and len(removes) == 1
m2 = g_a.send("alice", a_sign[0], "новая эпоха".encode("utf-8"))
fails(lambda: g_b.receive(m2), SecurityViolation, "эпох")            # ключей новой эпохи нет
# bob шлёт в СТАРУЮ эпоху — честный отказ по времени
m3 = g_b.send("bob", b_sign[0], "я ещё тут".encode("utf-8"))
fails(lambda: g_a.receive(m3), SecurityViolation, "эпохи")
# и даже сообщение, подписанное bob, в ТЕКУЩЕЙ эпохе отвергается: bob вне состава
out_of_roster = {"kind": "app", "v": 1, "group_id": "kitchen", "epoch": g_a.epoch,
                 "sender": "bob", "seq": 99, "nonce": b64e(os.urandom(12)),
                 "ct": b64e(os.urandom(32))}
out_of_roster["sig"] = b64e(b_sign[0].sign(canonical(out_of_roster)))
fails(lambda: g_a.receive(out_of_roster), SecurityViolation, "не в составе")
for w in removes:
    fails(lambda w=w: g_b.apply_update(w, b_enc[0]), SecurityViolation, "welcome")
# rotate: старые сообщения не читаются даже внутри (честная односторонность времени)
g_a.rotate("alice", a_sign[0])
assert g_a.epoch == 3
fails(lambda: g_a.receive(m2), SecurityViolation, "старой эпохи")
jd = json.dumps(g_a.journal.entries, ensure_ascii=False)
assert "пирог" not in jd and "готово" not in jd, "содержание сообщений в журнале запрещено"
assert g_a.journal.ok()

# ---------- 3. Outbox: TTL, бэкофф, dead_letter, журнал ----------
ob = Outbox(":memory:", max_attempts=2, base_backoff_s=2.0)
oid1 = ob.enqueue("m1", "masha", {"id": "m1"}, now=NOW)
fails(lambda: ob.enqueue("m1", "masha", {"id": "m1"}, now=NOW), OutboxError)
assert ob.due(NOW)[0]["outbox_id"] == oid1
oid2 = ob.enqueue("m2", "masha", {"id": "m2"}, now=NOW, ttl=timedelta(seconds=1))
assert ob.expire(NOW + timedelta(seconds=2)) == 1
assert ob.entry(oid2)["state"] == EXPIRED
assert all(e["outbox_id"] != oid2 for e in ob.due(NOW + timedelta(seconds=2)))
r = ob.mark_failed(oid1, "нет маршрута", NOW)
assert r["state"] == QUEUED and r["due_at"] == (NOW + timedelta(seconds=2)).isoformat()
r = ob.mark_failed(oid1, "нет маршрута", NOW + timedelta(seconds=2))
assert r["state"] == DEAD and ob.stats()[DEAD] == 1 and ob.stats()[EXPIRED] == 1
assert ob.chain_ok()

# ---------- 4. Устройство + очередь: явный выбор, HOL, отзыв согласия ----------
dev = build_device()
set_asr_available(dev, False)                    # ASR «ушёл офлайн»
q1 = dev.send("vasya", {"audio_tokens": ["w_greet", "w_time18"]}, counterparty="masha",
              chosen_by_person=True, now=NOW, queue_if_unavailable=True)
assert q1.status == "queued" and q1.warning and "очереди" in q1.warning
assert dev.outbox.stats()[QUEUED] == 1
# человек НЕ просил очередь — без неё честный отказ (очередь не угадывается)
q1b = dev.send("vasya", {"audio_tokens": ["w_kto"]}, counterparty="masha",
               chosen_by_person=True, now=NOW + timedelta(seconds=1))
assert q1b.status == "refused" and "UNSUPPORTED_ROUTE" in q1b.refusal
# сброс при недоступном маршруте: попытка, бэкофф
rs = dev.flush_outbox(NOW + timedelta(seconds=2))
assert len(rs) == 1 and rs[0].status == "refused" and "UNSUPPORTED_ROUTE" in rs[0].refusal
e1 = dev.outbox.find_by_message(q1.message_id)
assert e1["attempts"] == 1 and e1["due_at"] == (NOW + timedelta(seconds=4)).isoformat()
# второе сообщение в очередь того же адресата
q2 = dev.send("vasya", {"audio_tokens": ["w_greet"]}, counterparty="masha",
              chosen_by_person=True, now=NOW + timedelta(seconds=3), queue_if_unavailable=True)
assert q2.status == "queued"
# HOL: головка должная и не доставленная — вторая не attempted в этом сбросе
rs = dev.flush_outbox(NOW + timedelta(seconds=10))
assert len(rs) == 1 and rs[0].message_id == q1.message_id
e2 = dev.outbox.find_by_message(q2.message_id)
assert e2["attempts"] == 0 and e2["state"] == QUEUED, "головка блокирует адресата (HOL)"
# ASR вернулся: обе доставляются в порядке очереди
set_asr_available(dev, True)
captured_contexts = []
original_device_ctx = device_runtime._device_ctx
def capture_device_ctx(*args, **kwargs):
    context = original_device_ctx(*args, **kwargs)
    captured_contexts.append(context)
    return context
with patch("runtime.device._device_ctx", side_effect=capture_device_ctx):
    rs = dev.flush_outbox(NOW + timedelta(seconds=20))
assert captured_contexts and all(ctx.owner == "vasya" for ctx in captured_contexts), captured_contexts
assert [x.status for x in rs] == ["delivered", "delivered"], [(x.status, x.refusal) for x in rs]
assert rs[0].message_id == q1.message_id
assert dev.outbox.stats()[DELIVERED] == 2
assert dev.journal_ok()

# отзыв согласия: при КАЖДОЙ попытке перепроверяется; лимит попыток → dead_letter
dev_c = build_device()
set_asr_available(dev_c, False)
qc = dev_c.send("vasya", {"audio_tokens": ["w_greet"]}, counterparty="masha",
                chosen_by_person=True, now=NOW, queue_if_unavailable=True)
assert qc.status == "queued"
dev_c.consent.revoke("c-masha-recognize-convey", (NOW + timedelta(seconds=1)).isoformat())
set_asr_available(dev_c, True)
for t_off in (2, 5, 10, 19, 35):
    dev_c.flush_outbox(NOW + timedelta(seconds=t_off))
st = dev_c.outbox.stats()
assert st[DEAD] == 1 and st[DELIVERED] == 0, st
assert dev_c.consent.audit_ok() and dev_c.journal_ok()

# очередь + верность: неоднозначное из очереди останавливается человеком, не тихой доставкой
dev_q = build_device()
set_asr_available(dev_q, False)
qq = dev_q.send("vasya", {"audio_tokens": ["w_ya", "w_ne", "w_15", "w_come"]},
                counterparty="masha", chosen_by_person=True, now=NOW, queue_if_unavailable=True)
assert qq.status == "queued"
set_asr_available(dev_q, True)
rs = dev_q.flush_outbox(NOW + timedelta(seconds=1))
assert len(rs) == 1 and rs[0].status == "needs_clarification"
assert dev_q.outbox.find_by_message(qq.message_id)["state"] == NEEDS_CLARIFICATION
captured_contexts.clear()
with patch("runtime.device._device_ctx", side_effect=capture_device_ctx):
    rd = dev_q.answer_clarification(qq.message_id, {"negation": "не", "number": "пятнадцать"},
                                    answered_by="vasya")
assert captured_contexts[-1].owner == "vasya", captured_contexts[-1]
assert rd.status == "delivered", (rd.status, rd.refusal)
assert rd.delivery["payload"]["text"].startswith("я не пятнадцать")
assert dev_q.outbox.stats()[NEEDS_CLARIFICATION] == 1

# ---------- 5. Многозвенный маршрут: верность по ВСЕЙ цепочке ----------
with patch("runtime.device._now_iso", return_value=NOW.isoformat()):
    dev3 = HumanCommunicatorDevice("device-1")
    dev3.add_person("vasya"); dev3.add_person("masha")
    dev3.grant_capability("microphone", "распознавание речи", "vasya")
    dev3.install(manifest_asr(), LossyASRAdapter)
    dev3.install(manifest_text("text", "text2"), PlainTextAdapter)  # text → text2
    dev3.install(manifest_text("text2", "user"), PlainTextAdapter)  # text2 → user
    dev3.grant_consent("vasya", "recognize", "convey")
    dev3.grant_consent("masha", "recognize", "convey", recipient="vasya")
r3 = dev3.send("vasya", {"audio_tokens": ["w_ya", "w_ne", "w_15", "w_come"]},
               counterparty="masha", chosen_by_person=True, now=NOW)
# промежуточное звено перемаркирует «не»→other, но гейт по КАЖДОМУ ядру видит
# критическую неоднозначность входной интерпретации: доставка ОСТАНОВЛЕНА
assert r3.status == "needs_clarification", (r3.status, r3.refusal)
assert {"negation", "number"} <= {q["category"] for q in r3.questions}
rd3 = dev3.answer_clarification(r3.message_id, {"negation": "не", "number": "пятнадцать"},
                                answered_by="vasya")
assert rd3.status == "delivered", (rd3.status, rd3.refusal)
# многозвенность честно меняет поверхность: слово «пятнадцать» промежуточное
# представление нормализует в «15» (значение сохранено), модальность остаётся
# помеченной неуверенностью — не выдаётся за однозначную
assert "не" in rd3.delivery["payload"]["text"] and "15" in rd3.delivery["payload"]["text"], \
    rd3.delivery["payload"]
assert [h["op"] for h in rd3.delivery["hops"]] == ["render", "interpret", "render"]

# ---------- 6. Датасеты верности: согласие, целостность, каппа, пороги, дрейф ----------
ex_path = os.path.join(ROOT, "examples", "fidelity_dataset.example.json")
ex = json.load(open(ex_path, encoding="utf-8"))
ds = load_dataset(ex)
assert ds.source == "synthetic" and len(ds.items) == 4
bad = json.loads(json.dumps(ex)); bad["items"][0]["signal"] = "подменено задним числом"
fails(lambda: load_dataset(bad), DatasetError, "digest")
bad2 = json.loads(json.dumps(ex)); bad2["source"] = "human"
bad2["items"][0].pop("consent_ids")
fails(lambda: load_dataset(bad2), DatasetError, "consent_ids")
bad3 = json.loads(json.dumps(ex)); bad3["items"].append(json.loads(json.dumps(bad3["items"][0])))
fails(lambda: load_dataset(bad3), DatasetError, "дубликат")
bad4 = json.loads(json.dumps(ex))
bad4["items"][0]["votes"]["made_up"] = [{"by": "x", "distorted": True}]
fails(lambda: load_dataset(bad4), DatasetError, "таксономии")
bad5 = json.loads(json.dumps(ex))
bad5["items"][0]["votes"]["negation"].append({"by": "ann-a", "distorted": False})
fails(lambda: load_dataset(bad5), DatasetError, "дважды")

ds_k = load_dataset({"name": "kappa", "version": "1", "source": "synthetic",
                     "protocol_id": "p", "items": [
    {"item_id": "i1", "split": "train",
     "votes": {"negation": [{"by": "a", "distorted": True}, {"by": "b", "distorted": False}]}},
    {"item_id": "i2", "split": "train",
     "votes": {"negation": [{"by": "a", "distorted": False}, {"by": "b", "distorted": False}]}}]})
ag = agreement(ds_k, "negation")
assert ag["negation"]["percent_agreement"] == 0.5 and ag["negation"]["kappa"] == 0.0, ag
assert majority_distorted(ds_k.items[0], "negation") is None     # ничья — честная неопределённость

# подбор порогов: механика на синтетике — только с allow_synthetic, честная метка остаётся
def mk_items(source="synthetic", holdout_risk=0.35):
    def votes(d, bys=("ann-a", "ann-b")):
        return {"number": [{"by": b, "distorted": d} for b in bys]}
    its = []
    for i in range(4):
        its.append({"item_id": f"d{i}", "split": "train", "votes": votes(True),
                    "consent_ids": [f"c-{i}"], "signal": f"dist {i}"})
    for i in range(4):
        its.append({"item_id": f"c{i}", "split": "calibration", "votes": votes(False),
                    "consent_ids": [f"c-c{i}"], "signal": f"clean {i}"})
    its.append({"item_id": "t1", "split": "holdout", "votes": votes(True, ("ann-b", "ann-c")),
                "consent_ids": ["c-t1"], "signal": "dist holdout"})
    its.append({"item_id": "t2", "split": "holdout", "votes": votes(False, ("ann-b", "ann-c")),
                "consent_ids": ["c-t2"], "signal": "clean holdout", "_risk": holdout_risk})
    its.append({"item_id": "tie1", "split": "calibration",
                "votes": {"number": [{"by": "ann-a", "distorted": True},
                                     {"by": "ann-b", "distorted": False}]},
                "consent_ids": ["c-tie"], "signal": "tie"})
    return its

mk = {"name": "mech", "version": "1", "source": "synthetic", "protocol_id": "p",
      "items": mk_items()}
ds_m = load_dataset(mk)
rows = []
for it in ds_m.items:
    mj = majority_distorted(it, "number")
    if mj is True:
        risk = 0.6
    elif it.get("_risk") is not None:       # holdout-«чистый» элемент с заданным риском
        risk = it["_risk"]
    else:
        risk = 0.1
    rows.append({"item_id": it["item_id"], "risks": {"number": risk}})
fails(lambda: fit_thresholds(ds_m, rows), DatasetError, "allow_synthetic")
res = fit_thresholds(ds_m, rows, allow_synthetic=True)
assert res["fit_label"] == "synthetic_fit_not_validated"
assert res["n_ties_excluded"] == 1
assert res["thresholds"]["clarify_above"] == 0.3 and res["thresholds"]["critical_clarify_above"] == 0.3
assert res["fit_cost"] == 0.0
# holdout (чистый элемент с риском 0.35) НЕ участвовал в подборе: пороги остались 0.30,
# а честная оценка на holdout видит лишнюю остановку
assert res["holdout"]["needless_stop"] == 1 and res["holdout"]["miss"] == 0
assert any("НЕ валидация" in c or "не валидация" in c for c in res["caveats"])
policy = res["policy"]
assert policy.clarify_above == 0.3 and policy.critical_clarify_above == 0.3

# human-источник: согласие обязательно, метка честности иная
mk_h = {"name": "human-mech", "version": "1", "source": "human", "protocol_id": "p",
        "items": mk_items()}
ds_h = load_dataset(mk_h)   # consent_ids указаны для каждого элемента
res_h = fit_thresholds(ds_h, rows)
assert res_h["fit_label"] == "human_fit_not_independently_validated"

# право на удаление — без записанной причины запрещено
assert retract_item(ds_h, "tie1", "запрос человека на удаление") is True
assert ds_h.item("tie1") is None
fails(lambda: retract_item(ds_h, "d0", ""), DatasetError, "причины")

# PSI-дрейф
base = {"number": [0.1 + 0.02 * (i % 3) for i in range(60)]}
cur_stable = {"number": [0.1 + 0.02 * (i % 3) for i in range(60)]}
cur_drift = {"number": [0.7 + 0.02 * (i % 3) for i in range(60)]}
psi_stable = drift_psi(base, cur_stable)["number"]
psi_drift = drift_psi(base, cur_drift)["number"]
assert psi_stable["drift"] is False and psi_drift["drift"] is True
assert drift_psi({"number": [0.1]}, cur_stable)["number"] is None   # мало данных — честно None

# ---------- 7. Release gate и честный журнал устройства ----------
p = subprocess.run([sys.executable, os.path.join(ROOT, "tests", "check_schemas.py")],
                   capture_output=True, text=True)
assert p.returncode == 0, p.stderr[-2000:]
m = re.search(r"(\d+) схем", p.stdout)
assert m and int(m.group(1)) >= 9, p.stdout   # release gate растёт с волнами (v4.0: 10 схем)
assert dev3.journal_ok() and dev.journal_ok()

# ---------- 8. CLI-демо: сцена «КОНВОЙ» видна владельцу ----------
p = subprocess.run([sys.executable, os.path.join(ROOT, "communicate.py"), "--demo"],
                   capture_output=True, text=True)
assert p.returncode == 0, p.stderr[-2000:]
for marker in ("КОНВОЙ v3.6", "многозвенный маршрут", "в очереди",
               "ДОСТАВЛЕНО ИЗ ОЧЕРЕДИ", "верность по ВСЕЙ цепочке",
               "REVE=РЕВО"):
    assert marker in p.stdout, marker

print("OK v3.6: multi-hop chain gate, offline outbox, HPKE/MLS, human fidelity datasets — all tests passed")
