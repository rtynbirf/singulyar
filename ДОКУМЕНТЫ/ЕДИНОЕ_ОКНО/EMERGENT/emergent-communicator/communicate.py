"""communicate.py — пульт устройства Коммуникатора Человека v3.6.

Запуск:
    python3 communicate.py --demo          # полный scripted-прогон механизма
    python3 communicate.py --interactive   # человек отвечает на уточнения сам

Демо показывает ВСЮ механику честно: маршруты и их потери, согласия, подпись и
защиту от повторов, предупреждения верности, уточняющий диалог, безопасную форму,
журнал понимания (understood — только явным действием человека), многозвенный
маршрут и офлайн-очередь (v3.6 «КОНВОЙ»).
"""
import argparse, json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from runtime.device import HumanCommunicatorDevice, DeviceRefusal
from adapters.reference import PlainTextAdapter, LossyASRAdapter, ASR_LOSSES


def manifest_asr():
    return {"id": "asr-reference-lossy", "version": "1.0.0",
            "edges": [{"from": "audio", "to": "text", "latency_p50_ms": 120,
                       "latency_p95_ms": 400, "accuracy_estimate": 0.85,
                       "consent_of": ["self", "counterparty"], "loses": list(ASR_LOSSES)}],
            "permissions": [{"capability": "microphone",
                             "purpose": "распознавание речи по явному согласию"}],
            "privacy_class": "trusted-edge",
            "sdk_contract": {
                "deterministic": True, "directions": ["decode"],
                "uncertainty_policy": "flag_or_refuse",
                "conformance_probes": {
                    "unknown": {"audio_tokens": ["zzq_unknown_probe"], "sample_rate": 16000},
                    "ok": {"audio_tokens": ["w_ya", "w_ne", "w_15", "w_come"]},
                    "malformed": [{"text": "x"}, {"audio_tokens": []}]}}}


def manifest_text():
    return {"id": "text-reference", "version": "1.0.0",
            "edges": [{"from": "text", "to": "user", "latency_p50_ms": 2,
                       "latency_p95_ms": 10, "accuracy_estimate": 1.0,
                       "consent_of": ["self"], "loses": []}],
            "permissions": [], "privacy_class": "local",
            "sdk_contract": {
                "deterministic": True, "directions": ["decode", "encode"],
                "uncertainty_policy": "flag_or_refuse",
                "conformance_probes": {
                    "unknown": {"text": "zxqjkwфрагмент", "language": "ru-RU"},
                    "ok": {"text": "Я приду в 18:00, Анна", "language": "ru-RU"},
                    "malformed": [{"text": 5}, "строка"]}}}


def manifest_relay(from_node, to_node):
    """Промежуточное звено (v3.6): представление → представление."""
    return {"id": f"text-relay-{from_node}-{to_node}", "version": "1.0.0",
            "edges": [{"from": from_node, "to": to_node, "latency_p50_ms": 3,
                       "latency_p95_ms": 12, "accuracy_estimate": 1.0,
                       "consent_of": ["self"], "loses": []}],
            "permissions": [], "privacy_class": "local",
            "sdk_contract": {
                "deterministic": True, "directions": ["decode", "encode"],
                "uncertainty_policy": "flag_or_refuse",
                "conformance_probes": {
                    "unknown": {"text": "zxqjkwфрагмент", "language": "ru-RU"},
                    "ok": {"text": "Я приду в 18:00, Анна", "language": "ru-RU"},
                    "malformed": [{"text": 5}, "строка"]}}}


def build_device():
    dev = HumanCommunicatorDevice("vasya")            # устройство владельца
    dev.add_person("vasya")
    dev.add_person("masha")
    dev.grant_capability("microphone", "распознавание речи", "vasya")
    dev.install(manifest_asr(), LossyASRAdapter)
    dev.install(manifest_text(), PlainTextAdapter)
    # согласия — только явными действиями людей:
    dev.grant_consent("vasya", "recognize", "convey")                    # своё
    dev.grant_consent("masha", "recognize", "convey", recipient="vasya")  # собеседника
    return dev


def show_result(r, label=""):
    print(f"\n--- {label} [{r.status}] msg={r.message_id}")
    if r.route_info:
        ri = r.route_info
        print(f"    маршрут: {'>'.join(ri['path'])} | адаптеры: {', '.join(ri['adapters'])} "
              f"| p95={ri['latency_p95_ms']}ms | приватность: {ri['worst_privacy']}"
              + (f" | потери: {', '.join(ri['loses'])}" if ri['loses'] else ""))
    if r.warning:
        print(f"    ПРЕДУПРЕЖДЕНИЕ ВЕРНОСТИ: {r.warning}")
    if r.assessment is not None:
        print(f"    верность: {r.assessment.decision} (риск {r.assessment.overall_risk:.2f}, "
              f"модель {r.assessment.risk_model})")
    if r.questions:
        for q in r.questions:
            opts = f" варианты: {q['options']}" if q.get("options") else ""
            print(f"    ВОПРОС [{q['category']}]: {q['question']}{opts}")
    if r.safe_form and r.safe_form.get("uncertain"):
        for u in r.safe_form["uncertain"]:
            alts = f" альтернативы: {u['alternatives']}" if u["alternatives"] else ""
            print(f"    НЕУСТАНОВЛЕНО [{u['category']}]: «{u['value']}» "
                  f"(уверенность {u['certainty']}){alts}")
    if r.delivery:
        print(f"    ДОСТАВЛЕНО: {r.delivery['payload']} (provenance цел: "
              f"{r.delivery['provenance_ok']})")
    if r.refusal:
        print(f"    ОТКАЗ: {r.refusal}")


def run_demo():
    print("УСТРОЙСТВО КОММУНИКАТОРА ЧЕЛОВЕКА v3.6 «КОНВОЙ» — демо-прогон механизма")
    dev = build_device()
    print(f"устройство: {dev.name}; участники: vasya, masha; "
          f"адаптеры: {', '.join(dev.adapters)}")
    print("согласия выданы явно: vasya (своё), masha (собеседника, получатель vasya)")
    print("возможности: microphone — выдана владельцем явно на цель «распознавание речи»")

    # --- сообщение 1: чистое, но маршрут с заявленными потерями ---
    r1 = dev.send("vasya", {"audio_tokens": ["w_greet", "w_time18"]},
                  counterparty="masha", chosen_by_person=True)
    show_result(r1, "vasya → masha: [привет, 18:00]")
    assert r1.status == "delivered" and r1.warning
    dev.confirm_understood(r1.message_id, by="masha")
    print("    masha ПОДТВЕРДИЛА ПОНИМАНИЕ явно (understood записан только её действием)")

    # --- сообщение 2: критически неоднозначное — уточняющий диалог ---
    r2 = dev.send("vasya", {"audio_tokens": ["w_ya", "w_ne", "w_15", "w_come"]},
                  counterparty="masha", chosen_by_person=True)
    show_result(r2, "vasya → masha: [я, не/но, пятнадцать/пятьдесят, прийти]")
    assert r2.status == "needs_clarification" and r2.delivery is None, \
        "неоднозначное НЕ доставляется как однозначное"
    print("    >>> доставка остановлена: устройство не выдаёт неоднозначное за однозначное")
    r3 = dev.answer_clarification(r2.message_id,
                                  {"negation": "не", "number": "пятнадцать"},
                                  answered_by="vasya")
    show_result(r3, "vasya ответил на уточнения")
    assert r3.status == "delivered"
    dev.confirm_understood(r3.message_id, by="masha")
    print("    masha ПОДТВЕРДИЛА ПОНИМАНИЕ явно")

    # --- сообщение 4: защита от повторов ---
    print("\n--- повтор того же подписанного сообщения (replay-защита)")
    r4 = dev.resubmit(r1.signed_message)
    show_result(r4, "тот же байт-в-байт")
    assert r4.status == "duplicate"
    forged = dict(r2.signed_message)
    forged["payload"] = {"audio_tokens": ["w_greet"]}     # то же idempotency_key, другое содержание
    r5 = dev.resubmit(forged)
    show_result(r5, "подделка с тем же ключом идемпотентности")
    assert r5.status == "refused"

    # --- v3.6 КОНВОЙ: многозвенный маршрут и офлайн-очередь ---
    print("\n=== КОНВОЙ v3.6: многозвенный маршрут (3 звена) ===")
    dev3 = HumanCommunicatorDevice("vasya")
    dev3.add_person("vasya"); dev3.add_person("masha")
    dev3.grant_capability("microphone", "распознавание речи", "vasya")
    dev3.install(manifest_asr(), LossyASRAdapter)          # audio → text
    dev3.install(manifest_relay("text", "relay"), PlainTextAdapter)   # text → relay
    dev3.install(manifest_relay("relay", "user"), PlainTextAdapter)   # relay → user
    dev3.grant_consent("vasya", "recognize", "convey")
    dev3.grant_consent("masha", "recognize", "convey", recipient="vasya")
    rc = dev3.send("vasya", {"audio_tokens": ["w_ya", "w_ne", "w_15", "w_come"]},
                   counterparty="masha", chosen_by_person=True)
    show_result(rc, "vasya → masha через relay: [я, не/но, пятнадцать/пятьдесят, прийти]")
    assert rc.status == "needs_clarification", (rc.status, rc.refusal)
    print("    >>> верность по ВСЕЙ цепочке: промежуточное звено не спрятало неоднозначность")
    rd = dev3.answer_clarification(rc.message_id, {"negation": "не", "number": "пятнадцать"},
                                   answered_by="vasya")
    show_result(rd, "vasya ответил; оставшаяся цепочка довезла")
    assert rd.status == "delivered"
    dev3.confirm_understood(rd.message_id, by="masha")
    print("    masha ПОДТВЕРДИЛА ПОНИМАНИЕ явно (многозвенный маршрут)")

    print("\n=== КОНВОЙ v3.6: офлайн-очередь (outbox) ===")
    from route_planner import Edge
    dev2 = build_device()
    dev2.graph.edges = [Edge(**{**e.__dict__, "available": False})
                        if e.adapter_id == "asr-reference-lossy" else e
                        for e in dev2.graph.edges]           # ASR «ушёл офлайн»
    q = dev2.send("vasya", {"audio_tokens": ["w_greet", "w_time18"]}, counterparty="masha",
                  chosen_by_person=True, queue_if_unavailable=True)
    show_result(q, "vasya → masha: маршрут недоступен, человек ЯВНО попросил очередь")
    assert q.status == "queued" and "в очереди" in (q.warning or "")
    dev2.graph.edges = [Edge(**{**e.__dict__, "available": True})
                        if e.adapter_id == "asr-reference-lossy" else e
                        for e in dev2.graph.edges]           # ASR вернулся
    flushed = dev2.flush_outbox()
    for fr in flushed:
        show_result(fr, "сброс очереди: согласия перепроверены при доставке")
        assert fr.status == "delivered", (fr.status, fr.refusal)
    print("    ДОСТАВЛЕНО ИЗ ОЧЕРЕДИ: " + str(dev2.outbox.stats()))

    # --- v4.0 ДОСТАВКА: реальная доставка между устройствами (HTTP + E2EE) ---
    print("\n=== ДОСТАВКА v4.0: два устройства — реальная доставка по сети (E2EE) ===")
    from runtime.transport import HTTPTransportClient, HTTPTransportServer
    devA = build_device()
    devB = HumanCommunicatorDevice("masha")
    devB.add_person("masha")
    sealB = devB.enable_sealing()          # ключ запечатывания устройства masha
    srvB = HTTPTransportServer(lambda body: devB.receive_wire(body))
    srvB.start()
    devA.register_peer("masha", seal_pub_b64=sealB, endpoint=srvB.endpoint)
    devA.bind_transport(HTTPTransportClient())
    devB.register_peer("vasya", sign_pub_b64=devA.person_sign_key("vasya"))
    rA = devA.send("vasya", {"audio_tokens": ["w_greet", "w_time18"]},
                   counterparty="masha", chosen_by_person=True)
    show_result(rA, "vasya → masha: конверт запечатан адресату, доставлен по HTTP")
    assert rA.status == "delivered" and rA.delivery["transport"]["e2ee"] is True
    got = devB.read_inbox()
    print(f"    inbox masha: {len(got)} сообщение; perceived записан: "
          f"{devB.ledger.perceived_confirmed(got[0]['message_id'])}")
    devB.confirm_understood(got[0]["message_id"], by="masha")
    print("    masha ПОДТВЕРДИЛА ПОНИМАНИЕ на СВОЁМ устройстве (understood — её действием)")

    print("\n=== ДОСТАВКА v4.0: офлайн → очередь → сеть ===")
    srvB.stop()                            # устройство masha ушло офлайн
    q = devA.send("vasya", {"audio_tokens": ["w_greet", "w_time18"]},
                  counterparty="masha", chosen_by_person=True, queue_if_unavailable=True)
    show_result(q, "адресат недоступен — человек ЯВНО попросил очередь")
    assert q.status == "queued" and "в очереди" in (q.warning or "")
    srvB2 = HTTPTransportServer(lambda body: devB.receive_wire(body))
    srvB2.start()                          # masha вернулась — новый адрес устройства
    devA.register_peer("masha", seal_pub_b64=sealB, endpoint=srvB2.endpoint)
    flushed = devA.flush_outbox()
    for fr in flushed:
        show_result(fr, "сброс очереди: доставлено по сети (E2EE, согласия перепроверены)")
        assert fr.status == "delivered"
    print(f"    ДОСТАВЛЕНО ПО СЕТИ: inbox masha = {len(devB.read_inbox())} сообщений")
    srvB2.stop()

    # --- итоги механизма ---
    print("\n=== СОСТОЯНИЕ МЕХАНИЗМА ===")
    print(f"журналы целы (устройство/согласия/брокер/очередь): {dev3.journal_ok() and dev2.journal_ok()}")
    print(f"журналы целы (доставка v4.0, устройства A/B): {devA.journal_ok() and devB.journal_ok()}")
    print(f"perceived записан: {dev.ledger.perceived_confirmed(r1.message_id) and dev.ledger.perceived_confirmed(r2.message_id)}")
    print(f"understood только явно: {dev.ledger.understood_confirmed(r1.message_id) and dev.ledger.understood_confirmed(r3.message_id)}")
    try:
        dev.ledger.record("msg-x", "understood", "автомат", "2026-12-13T00:00:00Z", method="auto")
        print("ОШИБКА: авто-understood прошёл — такого не должно быть")
        return 1
    except ValueError as e:
        print(f"авто-understood невозможен ({e})")
    print("REVE=РЕВО")
    return 0


def run_interactive():
    dev = build_device()
    print("ИНТЕРАКТИВНЫЙ РЕЖИМ: вводите токены аудио через запятую")
    print("доступные токены:", "w_greet w_time18 w_ya w_ne w_15 w_50 w_kto w_come w_tomorrow zzq_unknown")
    while True:
        try:
            raw = input("\ntокены (или 'выход'): ").strip()
        except (EOFError, KeyboardInterrupt):
            print(); return 0
        if raw.lower() in ("выход", "exit", "q"):
            print("REVE=РЕВО"); return 0
        tokens = [t.strip() for t in raw.split(",") if t.strip()]
        if not tokens:
            continue
        try:
            r = dev.send("vasya", {"audio_tokens": tokens},
                         counterparty="masha", chosen_by_person=True)
        except DeviceRefusal as e:
            print(f"ОТКАЗ: {e}"); continue
        show_result(r, "vasya → masha")
        if r.status == "needs_clarification":
            answers = {}
            for q in r.questions or []:
                opts = " / ".join(q.get("options", [])) or "свободный ответ"
                a = input(f"  {q['question']} [{opts}]: ").strip()
                if a:
                    answers[q["category"]] = a
            if answers:
                r = dev.answer_clarification(r.message_id, answers, answered_by="vasya")
                show_result(r, "после ответов человека")
        if r.status == "delivered":
            a = input("  Собеседник понял? (да/нет): ").strip().lower()
            if a == "да":
                dev.confirm_understood(r.message_id, by="masha")
                print("  understood записан явным действием masha")


def main():
    ap = argparse.ArgumentParser(description="Устройство Коммуникатора Человека v3.6")
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--demo", action="store_true", help="scripted-прогон всего механизма")
    g.add_argument("--interactive", action="store_true", help="живой диалог с уточнениями")
    args = ap.parse_args()
    return run_demo() if args.demo else run_interactive()


if __name__ == "__main__":
    sys.exit(main())
