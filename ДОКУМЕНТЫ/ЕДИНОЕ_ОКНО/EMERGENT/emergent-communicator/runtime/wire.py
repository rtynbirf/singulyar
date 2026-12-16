"""Wire-конверт доставки (v4.0 «ДОСТАВКА», ADR-023) — стык между устройствами.

Собран из существующих органов пакета, ничего нового не изобретено:
- тело wire — подписанное человеком сообщение (`core/replay.py`) + финальное
  представление выходного адаптера + сведения маршрута + корень provenance
  последнего звена (`runtime/device.py`);
- запечатывание — `secure/hpke.py` (X25519 + HKDF-SHA256 + AES-256-GCM):
  конверт адресату, AAD = имя устройства-отправителя (подмена отправителя
  вскрывается распечаткой — fail closed);
- дедупликация на приёме — ReplayGuard (`core/replay.py`): at-least-once
  транспорт не даёт повторной обработки (идемпотентная расписка DUPLICATE).

Честные границы:
- управление ключами участников — ручной обмен реестром peers устройства
  (автоматический обмен/ротация ключей — незакрытый этап 3.2);
- незапечатанный режим (без `sealed`) существует для локальных проб и честно
  помечается в расписке; в реальном канале устройство запечатывает всегда,
  когда у адресата зарегистрирован ключ запечатывания.
"""
from core.canonical import canonical
from secure import hpke

WIRE_VERSION = 1
WIRE_PATH = "/ehc/v1"          # единый путь HTTP-транспорта (ADR-024)


class WireError(Exception):
    """Некорректный wire-конверт (формат/версия). Fail closed."""


def wire_of(signed_message: dict, representation: dict, route_info: dict,
            provenance_root: str) -> dict:
    """Тело wire: подписанное сообщение + представление + маршрут + provenance."""
    return {"signed_message": signed_message, "representation": representation,
            "route": route_info, "provenance_root": provenance_root}


def seal_wire(wire: dict, recipient_seal_pub: bytes, sender_device: str) -> dict:
    """Запечатать wire адресату. AAD = имя устройства-отправителя: подмена
    заявленного отправителя делает распечатку невозможной."""
    if not isinstance(sender_device, str) or not sender_device:
        raise WireError("имя устройства-отправителя обязательно")
    sealed = hpke.seal(recipient_seal_pub, canonical(wire),
                       aad=sender_device.encode("utf-8"))
    return {"wire_v": WIRE_VERSION, "sender_device": sender_device, "sealed": sealed}


def open_wire(body: dict, recipient_priv) -> dict:
    """Распечатать wire-конверт. Любая подделка — SecurityError (fail closed)."""
    if not isinstance(body, dict):
        raise WireError("конверт не является объектом")
    sender_device = body.get("sender_device")
    if not isinstance(sender_device, str) or not sender_device:
        raise WireError("конверт без имени устройства-отправителя")
    if "sealed" not in body:
        raise WireError("конверт без запечатанного тела")
    import json
    try:
        raw = hpke.open_sealed(body["sealed"], recipient_priv,
                               aad=sender_device.encode("utf-8"))
        wire = json.loads(raw.decode("utf-8"))
    except hpke.SecurityError:
        raise
    except Exception as e:
        raise WireError(f"тело wire не распаковано: {type(e).__name__}") from e
    if not isinstance(wire, dict) or not isinstance(wire.get("signed_message"), dict):
        raise WireError("тело wire без подписанного сообщения")
    return wire


def receipt(accepted: bool, **kw) -> dict:
    """Расписка приёма: содержания сообщения в расписке нет (только факт)."""
    out = {"wire_v": WIRE_VERSION, "accepted": bool(accepted)}
    out.update(kw)
    return out
