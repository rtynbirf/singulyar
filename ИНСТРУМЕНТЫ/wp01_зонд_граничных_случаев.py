"""WP01 cross-verification probe: граничные случаи поверх базового валидного конверта.

Один и тот же файл гоняется через ДВА независимых Rust-раннера (реализация агента WP01
и независимая реализация верификатора). Любое расхождение решения/причины/байтов —
находка конформанса. Файл не коммитится в векторы: это инструмент сверки, не контракт.
"""
import json
import sys
from copy import deepcopy

SRC = sys.argv[1] if len(sys.argv) > 1 else "test-vectors.json"
OUT = sys.argv[2] if len(sys.argv) > 2 else "probe-vectors.json"

V = json.load(open(SRC, encoding="utf-8"))
base = deepcopy(V["valid"][0]["envelope"])

GROUP = {"kind": "group", "group_id": "grp000000000000001", "epoch": 0}
DEVICE = {"kind": "device", "recipient_device": "dev00000002"}
ACCOUNT = {"kind": "account", "recipient_account": "acct0000000000000002"}

probes = []


def add(name, mutate):
    e = deepcopy(base)
    mutate(e)
    probes.append({"name": name, "envelope": e})


add("valid_control", lambda e: None)
add("group_epoch_zero", lambda e: e.update(scope=dict(GROUP)))
add("epoch_null", lambda e: e.update(scope={**GROUP, "epoch": None}))
add("epoch_missing", lambda e: e.update(scope={"kind": "group", "group_id": "grp000000000000001"}))
add("epoch_negative", lambda e: e.update(scope={**GROUP, "epoch": -1}))
add("epoch_fractional", lambda e: e.update(scope={**GROUP, "epoch": 1.5}))
add("epoch_string", lambda e: e.update(scope={**GROUP, "epoch": "0"}))
add("epoch_bool", lambda e: e.update(scope={**GROUP, "epoch": True}))
add("ack_stage_number", lambda e: e.update(delivery={"ack_stage": 123}))
add("ack_stage_null", lambda e: e.update(delivery={"ack_stage": None}))
add("ack_stage_unknown_string", lambda e: e.update(delivery={"ack_stage": "staged"}))
add("ack_stage_backwards", lambda e: e.update(delivery={"ack_stage": "queued"}))
add("client_sequence_bool", lambda e: e.update(delivery={"client_sequence": True}))
add("client_sequence_fractional", lambda e: e.update(delivery={"client_sequence": 1.5}))
add("version_float_integral", lambda e: e.update(version=1.0))
add("version_fractional", lambda e: e.update(version=1.5))
add("version_bool", lambda e: e.update(version=True))
add("version_string", lambda e: e.update(version="1"))
add("event_type_non_string", lambda e: e.update(event_type=123))
add("event_type_unknown", lambda e: e.update(event_type="order"))
add("scope_kind_number", lambda e: e.update(scope={**DEVICE, "kind": 123}))
add("scope_device_extra_field", lambda e: e.update(scope={**DEVICE, "urgent": True}))
add("scope_group_extra_field", lambda e: e.update(scope={**GROUP, "members": []}))
add("created_at_bool", lambda e: e.update(created_at=True))
add("created_at_fractional", lambda e: e.update(created_at=1.5))
add("created_at_negative", lambda e: e.update(created_at=-5))
add("created_at_null", lambda e: e.update(created_at=None))
add("expires_at_null", lambda e: e.update(expires_at=None))
add("expires_at_fractional", lambda e: e.update(expires_at=2.5))
add("content_type_129_utf16_bmp", lambda e: e.update(content_type="и" * 129))
add("content_type_129_codepoints_258_utf16", lambda e: e.update(content_type="😊" * 129))
add("content_type_128_utf16_astral", lambda e: e.update(content_type="😊" * 64))
add("event_id_129", lambda e: e.update(event_id="A" * 129))
add("event_id_21", lambda e: e.update(event_id="A" * 21))
add("event_id_bad_char", lambda e: e.update(event_id="A" * 21 + "/"))
add("nonce_7", lambda e: e["crypto"].update(nonce="A" * 7))
add("nonce_257", lambda e: e["crypto"].update(nonce="A" * 257))
add("session_ref_257", lambda e: e["crypto"].update(session_ref="A" * 257))
add("signature_2049", lambda e: e["crypto"].update(signature="A" * 2049))
add("crypto_extra_field", lambda e: e["crypto"].update(extra=1))
add("suite_empty", lambda e: e["crypto"].update(suite=""))
add("suite_129", lambda e: e["crypto"].update(suite="A" * 129))
add("protocol_case", lambda e: e.update(protocol="SUCP"))
add("conversation_id_15", lambda e: e.update(conversation_id="A" * 15))
add("conversation_id_nonascii", lambda e: e.update(conversation_id="и" * 16))
add("sender_account_15", lambda e: e.update(sender_account="A" * 15))
add("sender_account_bool", lambda e: e.update(sender_account=True))
add("sender_device_7", lambda e: e.update(sender_device="A" * 7))
add("recipient_device_7", lambda e: e.update(scope={"kind": "device", "recipient_device": "A" * 7}))
add("recipient_account_15", lambda e: e.update(scope={"kind": "account", "recipient_account": "A" * 15}))
add("group_id_15", lambda e: e.update(scope={"kind": "group", "group_id": "A" * 15, "epoch": 0}))
add("ciphertext_empty", lambda e: e.update(ciphertext=""))
add("ciphertext_number", lambda e: e.update(ciphertext=123))
add("top_extra_field", lambda e: e.update(plaintext="leak"))
add("delivery_extra_field", lambda e: e.update(delivery={"client_sequence": 0, "extra": 1}))

out = {
    "$comment": "WP01 cross-verification probe (не контрактный файл): пограничные случаи для двух независимых реализаций",
    "profile": V["profile"],
    "valid": [probes[0], probes[1], probes[14]],  # control, epoch_zero, version 1.0 (целое по ECMAScript)
    "invalid": probes[2:14] + probes[15:],
    "synthetic_cases": [],
    "canonical": [],
    "transport_invariance": [],
    "ack_ordering": {"allowed_progressions": [], "forbidden_progressions": []},
}
json.dump(out, open(OUT, "w", encoding="utf-8"), ensure_ascii=False)
print("probe cases:", len(probes), "->", OUT)
