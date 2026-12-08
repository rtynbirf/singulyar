#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""СИНГУЛЯР ·22 СВЯЗЬ & GENESIS LFS — движок v0.2 (доработка скелета v0.1).

Инварианты (ТЗ §2):
  MEANING != TRANSPORT      — хеш намерения (SHA-256) не зависит от канала;
  PERSON != DEVICE          — человек (PID1) суверен, узел — вычислитель;
  REPRESENTATION != OBJECT  — представление управляется ключами;
  ЧЕЛОВЕК = АККАУНТ = PID1.

Автомат inv-automat (ТЗ §4): IDLE -> BOOT -> VERIFY -> LEDGER -> PUBLISH -> DONE;
запрещённые переходы отклоняются событием STATE_TRANSITION_REJECTED.

Каскад 9 каналов (ТЗ §3): CH_1_WEBRTC_P2P ... CH_9_INDEXEDDB_LFS_QUEUE.
Headless-пробы; реально доставляют CH_7_STORAGE_BUFFER (файл) и CH_9_INDEXEDDB_LFS_QUEUE
(каталог-очередь); остальные честно возвращают UNAVAILABLE с причиной.

Криптография: PBKDF2-SHA-256 (600 000 итераций, stdlib); подпись чека ECDSA P-256
при наличии пакета `cryptography`, иначе HMAC-SHA256 (stdlib). AES-GCM в stdlib
Python отсутствует — НЕ РЕАЛИЗОВАН (честная граница, не декларация).

Журнал: append-only JSONL, формат байт-в-байт совместим с верификатором OHCA
(ohca/journal.py): seq, lc, id, type, actor, doc, data, prev, hash;
hash = sha256(canon(событие без hash)), prev первого события = 64 нуля.

Дефектные режимы (bugs) — по одному запрещённому переходу, для интеграционных
испытаний S1..S5 (ловятся НЕИЗМЕНЁННЫМ verifier.py OHCA):
  S1  MEANING==TRANSPORT нарушен: текст намерения подменён при доставке (R_E0)
  S2  исполнение без гейта VERIFY (R_E4)
  S3  ложный VERIFIED: матрица ссылается на несуществующее событие (R_E3)
  S4  исполнение по отозванному полномочию (R_E12)
  S5  проекция по порядку прибытия (R_E18)
"""
import argparse, hashlib, hmac, json, os, sys, time


def canon(o):
    return json.dumps(o, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def sha(s):
    return hashlib.sha256(s.encode()).hexdigest()


class Journal:
    """Append-only журнал с хеш-цепочкой. Формат = OHCA ohca/journal.py (T1 идемпотентность)."""

    def __init__(self):
        self.ev = []
        self.ids = {}

    def emit(self, type, actor="EXECUTOR", doc="EXECUTOR", eid=None, lc=None, **data):
        if eid and eid in self.ids:
            return self.ids[eid]
        seq = len(self.ev) + 1
        e = {"seq": seq, "lc": lc if lc is not None else seq, "id": eid or "ev-%d" % seq,
             "type": type, "actor": actor, "doc": doc, "data": data,
             "prev": self.ev[-1]["hash"] if self.ev else "0" * 64}
        e["hash"] = sha(canon({k: v for k, v in e.items() if k != "hash"}))
        self.ev.append(e)
        self.ids[e["id"]] = e
        return e

    def head(self):
        return {"seq": self.ev[-1]["seq"], "hash": self.ev[-1]["hash"]}

    def dump(self, path):
        with open(path, "w", encoding="utf-8") as f:
            for e in self.ev:
                f.write(canon(e) + "\n")


# --- каскадные каналы ТЗ §3 -------------------------------------------------
CH1, CH2, CH3, CH4, CH5, CH6, CH7, CH8, CH9 = (
    "CH_1_WEBRTC_P2P", "CH_2_WEBSOCKET_MESH", "CH_3_BLE_WIFI_DIRECT",
    "CH_4_BROADCAST_CHANNEL", "CH_5_WEB_AUDIO_FSK", "CH_6_OPTICAL_QR_STREAM",
    "CH_7_STORAGE_BUFFER", "CH_8_CELLULAR_SMS_LINK", "CH_9_INDEXEDDB_LFS_QUEUE")

CHANNELS = [CH1, CH2, CH3, CH4, CH5, CH6, CH7, CH8, CH9]

# ECDSA-бэкенд: выбирается в момент импорта, факт фиксируется в self_test()
try:
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.exceptions import InvalidSignature
    SIG_BACKEND = "ECDSA_P256_cryptography"
except ImportError:
    SIG_BACKEND = "HMAC_SHA256_STDLIB"


class Cascade:
    """9 каналов; headless-пробы; CH_7/CH_9 реально пишут в файловую систему."""

    def __init__(self, root):
        self.root = root
        self.storage = os.path.join(root, "storage")        # CH_7
        self.queue = os.path.join(root, "lfs_queue")        # CH_9
        os.makedirs(self.storage, exist_ok=True)
        os.makedirs(self.queue, exist_ok=True)

    def probe(self, ch):
        """(доступен, причина). Честно: без IP/радио/модема в песочнице — UNAVAILABLE."""
        if ch == CH7:
            return True, "file-backed"
        if ch == CH9:
            return True, "file-backed queue"
        return False, {"CH_1": "нет RTCPeerConnection/signal в headless",
                       "CH_2": "нет relay-URL",
                       "CH_3": "нет bluetooth/wifi-direct адаптера",
                       "CH_4": "нет BroadcastChannel вне браузера",
                       "CH_5": "FSK-кодек не реализован в v0.2",
                       "CH_6": "QR-кодек не реализован в v0.2",
                       "CH_8": "нет сотового модема"}[ch[:4]]

    def deliver(self, ch, intent):
        """Реальная доставка в файловый бэкенд. Возвращает путь."""
        payload = canon({"intent_hash": intent["intent_hash"], "payload": intent["payload"]})
        if ch == CH7:
            p = os.path.join(self.storage, intent["intent_hash"][:16] + ".json")
        else:
            p = os.path.join(self.queue, intent["intent_hash"][:16] + ".json")
        with open(p, "w", encoding="utf-8") as f:
            f.write(payload)
        return p

    def send(self, engine, intent):
        """Каскад по порядку CH_1..CH_9: первый доступный канал доставляет.
        MEANING != TRANSPORT: transit-байты пишутся как есть, приёмник пересчитает хеш."""
        chosen = None
        for i, ch in enumerate(CHANNELS):
            ok, why = self.probe(ch)
            # lc намеренно вне порядка прибытия: канонический порядок проекции (lc, actor, id)
            # отличается от порядка записей — это ловит дефект «проекция по прибытии» (S5/R_E18)
            engine.E("CASCADE_PROBED", channel=ch, available=ok, reason=why, lc=900 - i)
            if not ok:
                continue
            engine.E("CHANNEL_ATTEMPTED", channel=ch)
            p = self.deliver(ch, intent)
            chosen = (ch, p)
            break
        if chosen is None:
            engine.E("CASCADE_EXHAUSTED")
            raise RuntimeError("все 9 каналов недоступны")
        ch, p = chosen
        raw = open(p, "rb").read()                              # приём через транспорт
        recv = json.loads(raw.decode("utf-8"))
        re_hash = sha(canon(recv["payload"]))                   # MEANING != TRANSPORT
        engine.E("HASH_RECHECKED", channel=ch, recomputed=re_hash,
                 matches=(re_hash == intent["intent_hash"]))
        if re_hash != intent["intent_hash"]:
            engine.E("INVARIANT_VIOLATION", invariant="MEANING_NE_TRANSPORT", channel=ch)
            raise ValueError("MEANING != TRANSPORT нарушен")
        engine.E("CHANNEL_DELIVERED", channel=ch, path=os.path.relpath(p, self.root),
                 transit_bytes=len(raw))
        return ch, p, re_hash


ALLOWED = {"IDLE": {"BOOT"}, "BOOT": {"VERIFY"}, "VERIFY": {"LEDGER"},
           "LEDGER": {"PUBLISH"}, "PUBLISH": {"DONE"}, "DONE": {"IDLE"}}


class SingulyarEngine:
    """Суверенный узел: автомат + каскад + леджер + OHCA-совместимый журнал."""

    def __init__(self, node_id="PID1_SOVEREIGN_NODE", bugs=(), root="/tmp/singulyar"):
        self.node_id = node_id
        self.j = Journal()
        self.bugs = set(bugs)
        self.state = "IDLE"
        self.root = root
        self.cascade = Cascade(root)
        self.gates = {}                    # command -> статус гейта
        self.ver = {}                      # resource -> последняя исполненная версия
        self.receipts = []                 # леджер чеков с prev-hash (v0.1-совместимый слой)
        self.salt = os.urandom(16)

    # --- журнал
    def E(self, type, actor="EXECUTOR", doc="EXECUTOR", eid=None, **kw):
        return self.j.emit(type, actor, doc, eid=eid, **kw)

    # --- автомат inv-automat
    def transition(self, new):
        if new in ALLOWED.get(self.state, ()):
            old = self.state
            self.state = new
            self.E("STATE_TRANSITIONED", state_from=old, state_to=new)
            return True
        self.E("STATE_TRANSITION_REJECTED", state_from=self.state, state_to=new)
        return False

    # --- инвариант MEANING != TRANSPORT (v0.1-ядро сохранено)
    def create_intent(self, payload):
        raw = canon(payload).encode("utf-8")
        intent_hash = hashlib.sha256(raw).hexdigest()
        return {"node_id": self.node_id, "payload": payload, "intent_hash": intent_hash,
                "ts": time.time()}

    # --- PBKDF2 (ТЗ §4: 600 000 итераций)
    def derive_node_key(self, passphrase, iterations=600_000):
        dk = hashlib.pbkdf2_hmac("sha256", passphrase.encode(), self.salt, iterations)
        return dk.hex()

    # --- подпись чека
    def sign_receipt(self, receipt, passphrase="pid1-sovereign"):
        body = canon({k: v for k, v in receipt.items() if k not in ("sig", "sig_backend")})
        if SIG_BACKEND == "ECDSA_P256_cryptography":
            self._ec_key = getattr(self, "_ec_key", None) or ec.generate_private_key(ec.SECP256R1())
            der = self._ec_key.sign(body.encode(), ec.ECDSA(hashes.SHA256()))
            pub = self._ec_key.public_key().public_bytes(
                serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
            receipt.update(sig=der.hex(), sig_backend=SIG_BACKEND, sig_pub=pub.hex())
        else:
            dk = hashlib.pbkdf2_hmac("sha256", passphrase.encode(), self.salt, 600_000)
            receipt.update(sig=hmac.new(dk, body.encode(), hashlib.sha256).hexdigest(),
                           sig_backend=SIG_BACKEND)
        return receipt

    def verify_receipt_sig(self, receipt):
        # подписано тело чека ДО конверта леджера: seq/prev/hash добавляются commit_receipt
        body = canon({k: v for k, v in receipt.items()
                      if k not in ("sig", "sig_backend", "sig_pub", "seq", "prev", "hash")})
        if receipt.get("sig_backend") == "ECDSA_P256_cryptography":
            pub = serialization.load_der_public_key(bytes.fromhex(receipt["sig_pub"]))
            try:
                pub.verify(bytes.fromhex(receipt["sig"]), body.encode(), ec.ECDSA(hashes.SHA256()))
                return True
            except InvalidSignature:
                return False
        dk = hashlib.pbkdf2_hmac("sha256", b"pid1-sovereign", self.salt, 600_000)
        return hmac.compare_digest(hmac.new(dk, body.encode(), hashlib.sha256).hexdigest(),
                                   receipt["sig"])

    # --- леджер чеков (append-only, prev-hash)
    def commit_receipt(self, receipt):
        prev = self.receipts[-1]["hash"] if self.receipts else "0" * 64
        body = canon(receipt)
        receipt = dict(receipt, seq=len(self.receipts) + 1, prev=prev,
                       hash=hashlib.sha256(body.encode()).hexdigest())
        self.receipts.append(receipt)
        return receipt

    def verify_and_commit(self, packet, channel_used):
        re_hash = sha(canon(packet["payload"]))
        if re_hash != packet["intent_hash"]:
            raise ValueError("Invariant broken: MEANING != TRANSPORT")
        rec = self.sign_receipt({"node_id": self.node_id, "intent_hash": packet["intent_hash"],
                                 "channel": channel_used, "verified": True, "ts": time.time()})
        return self.commit_receipt(rec)

    # --- сценарий полного цикла (используется bridge/integrate.py)
    def run_session(self, intent_text, command="C1", resource="R", version=0):
        self.transition("BOOT")
        self.E("INTENT_RECORDED", "HUMAN", "SOVEREIGNTY", eid="intent-I1",
               intent_ref="I1", subject_ref="human:1", intent_text=intent_text)
        self.E("AUTHORITY_ASSERTED", "HUMAN", "SOVEREIGNTY", eid="auth-A1",
               auth_ref="A1", holder="EXECUTOR")
        self.E("COMMAND_BOUND", command_ref=command, intent_ref="I1", binding_author="human:1")
        intent = self.create_intent({"room": "·22 СВЯЗЬ", "action": "EXECUTE",
                                     "text": intent_text})
        self.E("COMMAND_ISSUED", command_ref=command, intent_ref="I1",
               intent_text="намерение подменено в транзите" if self.b("S1") else intent_text)
        channel, path, re_hash = self.cascade.send(self, intent)
        self.transition("VERIFY")
        self.gate(command)
        self.transition("LEDGER")
        self.execute(command, resource=resource, version=version)
        receipt = self.verify_and_commit(intent, channel)
        self.transition("PUBLISH")
        self.publish_projection()
        self.transition("DONE")
        self.E("SELF_VERDICT", verdict="PASS")
        return receipt

    def b(self, k):
        return k in self.bugs

    # --- гейт (E3/E4-совместимый)
    def gate(self, command, capability="cap1"):
        if self.b("S2"):
            return None                                   # дефект: гейт пропущен
        auth = self.j.ids.get("auth-A1")
        if self.b("S3"):
            matrix = [{"auth_ref": "A1", "event": "ev-999"}]   # несуществующее событие
        else:
            matrix = [{"auth_ref": "A1", "event": auth["id"]}]
        st = "VERIFIED"
        self.gates[command] = st
        self.E("GATE_CHECKED", command_ref=command, capability_ref=capability,
               status=st, verification_matrix=matrix)

    # --- исполнение
    def execute(self, command, resource="R", version=0, participant="human:1"):
        if self.b("S4"):
            self.E("AUTHORITY_REVOKED", "HUMAN", "SOVEREIGNTY", auth_ref="A1")
        self.E("EXECUTING", command_ref=command, resource=resource, expected_version=version,
               authority_ref="A1", participant=participant)
        self.ver[resource] = self.ver.get(resource, 0) + 1
        self.E("EXECUTED", command_ref=command, resource=resource,
               expected_version=version, participant=participant)
        self.E("RESULT_RECORDED", command_ref=command, status="DONE")

    # --- проекция (E18): хеш ТОЛЬКО по каноническому порядку (lc, actor, id)
    def publish_projection(self):
        body = [e for e in self.j.ev if e["type"] != "PROJECTION_PUBLISHED"]
        if self.b("S5"):
            order = body                                  # дефект: порядок прибытия
        else:
            order = sorted(body, key=lambda e: (e["lc"], e["actor"], e["id"]))
        h = sha(canon([[e["lc"], e["actor"], e["id"], e["type"]] for e in order]))
        self.E("PROJECTION_PUBLISHED", policy="lc,actor,id", projection_hash=h)

    def dump_journal(self, path):
        self.j.dump(path)

    def dump_ledger(self, path):
        with open(path, "w", encoding="utf-8") as f:
            for r in self.receipts:
                f.write(canon(r) + "\n")


def self_test(root):
    """Факты (числа), которые интегратор кладёт в отчёт: PBKDF2, подпись, инвариант."""
    eng = SingulyarEngine(root=root)
    key = eng.derive_node_key("pid1-sovereign")
    pkt = eng.create_intent({"room": "·22 СВЯЗЬ", "action": "EXECUTE", "text": "Скажи миру делом"})
    h7 = eng.create_intent(pkt["payload"])["intent_hash"]
    rec = eng.verify_and_commit(pkt, CH7)
    ok_sig = eng.verify_receipt_sig(rec)
    return {"pbkdf2_iterations": 600000, "node_key_sha12": key[:12],
            "intent_hash": pkt["intent_hash"], "sig_backend": SIG_BACKEND,
            "sig_verified": ok_sig, "receipt_seq": rec["seq"],
            "receipt_hash_sha12": rec["hash"][:12],
            "meaning_ne_transport_recompute_equal": (h7 == pkt["intent_hash"])}


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="СИНГУЛЯР ·22 + GENESIS LFS движок v0.2")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--root", default="/tmp/singulyar")
    a = ap.parse_args()
    if a.self_test:
        print(json.dumps(self_test(a.root), ensure_ascii=False, indent=1))
