//! SUCP 0.1 wire-контракт — Rust-зеркало эталона `СВЯЗЬ/SUCP-0.1/sucp.mjs` (Gate 1).
//!
//! Задача WP01 (issue #185): JS, Python и Rust дают идентичные решения, причины
//! отклонения и канонические байты на общем корпусе векторов; негативные случаи
//! отвергаются одинаково; ошибки разбора сырого текста — честный
//! `REJECT_MALFORMED_JSON`, не исключение; fail-closed на неизвестных
//! protocol/version/suite; длины строк — в UTF-16 кодовых единицах
//! (ECMAScript-семантика), как требует профиль 0.1.
//!
//! Проверка байт-в-байт согласованности: тесты ниже сравнивают вердикт Rust
//! с закоммиченным эталонным вердиктом JS (`gate1-js-verdict.json`) и общий
//! fuzz-корпус (`test-fuzz-corpus.json`). Оркестратор трёх реализаций —
//! `СВЯЗЬ/SUCP-0.1/run-conformance.py --rust-bin <sucp-conformance>`.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand_core::RngCore;
use serde_json::{Map, Number, Value};
use std::collections::BTreeMap;

pub const PROTOCOL: &str = "sucp";
pub const VERSION: i128 = 1;
pub const MAX_CIPHERTEXT: usize = 10 * 1024 * 1024;

pub const EVENT_TYPES: [&str; 7] = [
    "message", "attachment", "receipt", "key-package", "device-manifest", "call-control", "system",
];
pub const ACK_STAGES: [&str; 4] = ["queued", "relay_accepted", "device_delivered", "read"];

/// Причины отклонения — точная лексика эталона sucp.mjs: обе другие реализации
/// сверяют reason строку-в-строку, менять формулировки здесь запрещено.
pub mod reason {
    pub const OK: &str = "OK";
    pub const NOT_OBJECT: &str = "REJECT_NOT_OBJECT";
    pub const UNKNOWN_FIELD: &str = "REJECT_UNKNOWN_FIELD";
    pub const MISSING_REQUIRED: &str = "REJECT_MISSING_REQUIRED";
    pub const FAIL_CLOSED_PROTOCOL: &str = "REJECT_FAIL_CLOSED_PROTOCOL";
    pub const FAIL_CLOSED_VERSION: &str = "REJECT_FAIL_CLOSED_VERSION";
    pub const FAIL_CLOSED_SUITE: &str = "REJECT_FAIL_CLOSED_SUITE";
    pub const TYPE: &str = "REJECT_TYPE";
    pub const LIMIT: &str = "REJECT_LIMIT";
    pub const PATTERN: &str = "REJECT_PATTERN";
    pub const VALUE: &str = "REJECT_VALUE";
    pub const MALFORMED_JSON: &str = "REJECT_MALFORMED_JSON";
}

const TOP_FIELDS: [&str; 14] = [
    "protocol", "version", "conversation_id", "event_id", "sender_account", "sender_device",
    "scope", "event_type", "created_at", "expires_at", "content_type", "crypto", "ciphertext",
    "delivery",
];
const CRYPTO_FIELDS: [&str; 4] = ["suite", "nonce", "session_ref", "signature"];
const DELIVERY_FIELDS: [&str; 2] = ["client_sequence", "ack_stage"];

/// Целое по ECMAScript-семантике: 2.0 — целое, 2.5 — нет, boolean — нет,
/// |v| >= 2^53 — вне безопасного диапазона (null).
fn int_or_none(n: &Number) -> Option<i128> {
    const SAFE: i128 = 2i128.pow(53);
    if let Some(i) = n.as_i64() {
        if (i as i128).abs() >= SAFE { return None; }
        return Some(i as i128);
    }
    if let Some(u) = n.as_u64() {
        if (u as i128) >= SAFE { return None; }
        return Some(u as i128);
    }
    let f = n.as_f64()?;
    if !f.is_finite() || f.fract() != 0.0 || f.abs() >= SAFE as f64 { return None; }
    Some(f as i128)
}

/// Длина строки в UTF-16 кодовых единицах (ECMAScript `.length`).
pub fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

fn is_id_charset(s: &str) -> bool {
    s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn as_object<'a>(v: &'a Value) -> Option<&'a Map<String, Value>> {
    v.as_object()
}

fn str_field<'a>(obj: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    obj.get(key).and_then(Value::as_str)
}

/// Проверка длины: (мин, макс) в UTF-16 единицах; None-значение — без минимума.
fn check_len(s: &str, min: usize, max: usize) -> Result<(), &'static str> {
    let len = utf16_len(s);
    if len < min || len > max { return Err(reason::LIMIT); }
    Ok(())
}

/// Строгая валидация envelope по опубликованной схеме 0.1
/// (`envelope.schema.json` + ARCHITECTURE.md §3C). Порядок проверок и причины
/// совпадают с `sucp.mjs validateEnvelope` байт-в-байт.
pub fn validate_envelope(v: &Value) -> Result<(), &'static str> {
    let obj = match as_object(v) {
        Some(o) => o,
        None => return Err(reason::NOT_OBJECT),
    };

    // additionalProperties:false — раньше проверки обязательных полей.
    for k in obj.keys() {
        if !TOP_FIELDS.contains(&k.as_str()) { return Err(reason::UNKNOWN_FIELD); }
    }

    for k in [
        "protocol", "version", "conversation_id", "event_id", "sender_account", "sender_device",
        "scope", "event_type", "content_type", "crypto", "ciphertext",
    ] {
        if !obj.contains_key(k) { return Err(reason::MISSING_REQUIRED); }
    }

    if str_field(obj, "protocol") != Some(PROTOCOL) { return Err(reason::FAIL_CLOSED_PROTOCOL); }
    let version = obj.get("version").and_then(Value::as_number);
    match version.and_then(int_or_none) {
        Some(n) if n == VERSION => {}
        _ => return Err(reason::FAIL_CLOSED_VERSION),
    }

    // conversation_id: строка, 16..128 UTF-16, [A-Za-z0-9_-]
    let cid = match obj.get("conversation_id") {
        Some(Value::String(s)) => s,
        _ => return Err(reason::TYPE),
    };
    check_len(cid, 16, 128)?;
    if !is_id_charset(cid) { return Err(reason::PATTERN); }

    // event_id: строка, 22..128 UTF-16 (128+ бит), [A-Za-z0-9_-]
    let eid = match obj.get("event_id") {
        Some(Value::String(s)) => s,
        _ => return Err(reason::TYPE),
    };
    check_len(eid, 22, 128)?;
    if !is_id_charset(eid) { return Err(reason::PATTERN); }

    let acc = match obj.get("sender_account") {
        Some(Value::String(s)) => s,
        _ => return Err(reason::TYPE),
    };
    check_len(acc, 16, 128)?;

    let dev = match obj.get("sender_device") {
        Some(Value::String(s)) => s,
        _ => return Err(reason::TYPE),
    };
    check_len(dev, 8, 128)?;

    // scope: строго по варианту oneOf (additionalProperties:false в каждом).
    let scope = match obj.get("scope") {
        Some(s) if s.is_object() => s.as_object().unwrap(),
        _ => return Err(reason::TYPE),
    };
    let kind = scope.get("kind").and_then(Value::as_str);
    let allowed: [&str; 3] = match kind {
        Some("device") => ["kind", "recipient_device", ""],
        Some("account") => ["kind", "recipient_account", ""],
        Some("group") => ["kind", "group_id", "epoch"],
        _ => return Err(reason::VALUE),
    };
    for k in scope.keys() {
        if !allowed.contains(&k.as_str()) { return Err(reason::UNKNOWN_FIELD); }
    }
    match kind {
        Some("device") => {
            let rd = match scope.get("recipient_device").and_then(Value::as_str) {
                Some(s) => s,
                None => return Err(reason::VALUE),
            };
            check_len(rd, 8, 128)?;
        }
        Some("account") => {
            let ra = match scope.get("recipient_account").and_then(Value::as_str) {
                Some(s) => s,
                None => return Err(reason::VALUE),
            };
            check_len(ra, 16, 128)?;
        }
        Some("group") => {
            let gid = match scope.get("group_id").and_then(Value::as_str) {
                Some(s) => s,
                None => return Err(reason::VALUE),
            };
            check_len(gid, 16, 128)?;
            let raw_epoch = scope.get("epoch");
            if raw_epoch.is_none() || raw_epoch == Some(&Value::Null) {
                return Err(reason::VALUE);
            }
            let epoch = raw_epoch.and_then(Value::as_number).and_then(int_or_none);
            match epoch {
                None => return Err(reason::TYPE),
                Some(e) if e < 0 => return Err(reason::VALUE),
                Some(_) => {}
            }
        }
        _ => return Err(reason::VALUE),
    }

    // event_type: перечисление; не-строка — TYPE, неизвестная строка — VALUE.
    match obj.get("event_type") {
        Some(Value::String(s)) => {
            if !EVENT_TYPES.contains(&s.as_str()) { return Err(reason::VALUE); }
        }
        _ => return Err(reason::TYPE),
    }

    // created_at / expires_at: необязательные целые >= 0; null пропускается.
    for k in ["created_at", "expires_at"] {
        match obj.get(k) {
            None | Some(Value::Null) => {}
            Some(n) => match n.as_number().and_then(int_or_none) {
                None => return Err(reason::TYPE),
                Some(i) if i < 0 => return Err(reason::VALUE),
                Some(_) => {}
            },
        }
    }

    // content_type: строка 1..128 UTF-16.
    let ct = match obj.get("content_type") {
        Some(Value::String(s)) => s,
        _ => return Err(reason::TYPE),
    };
    check_len(ct, 1, 128)?;

    // crypto: строго по полям схемы; suite/nonce обязательны.
    let crypto = match obj.get("crypto") {
        Some(c) if c.is_object() => c.as_object().unwrap(),
        _ => return Err(reason::TYPE),
    };
    for k in crypto.keys() {
        if !CRYPTO_FIELDS.contains(&k.as_str()) { return Err(reason::UNKNOWN_FIELD); }
    }
    let suite = match crypto.get("suite") {
        None => return Err(reason::MISSING_REQUIRED),
        Some(Value::String(s)) => s,
        Some(_) => return Err(reason::TYPE),
    };
    check_len(suite, 1, 128)?;
    let nonce = match crypto.get("nonce") {
        None => return Err(reason::MISSING_REQUIRED),
        Some(Value::String(s)) => s,
        Some(_) => return Err(reason::TYPE),
    };
    check_len(nonce, 8, 256)?;
    for (k, lim) in [("session_ref", 256usize), ("signature", 2048usize)] {
        if let Some(v) = crypto.get(k) {
            match v {
                Value::String(s) => {
                    if utf16_len(s) > lim { return Err(reason::LIMIT); }
                }
                _ => return Err(reason::TYPE),
            }
        }
    }

    // ciphertext: строка 1..10 МиБ (символов base64).
    let ci = match obj.get("ciphertext") {
        Some(Value::String(s)) => s,
        _ => return Err(reason::TYPE),
    };
    check_len(ci, 1, MAX_CIPHERTEXT)?;

    // delivery: необязательный блок доставки.
    if let Some(d) = obj.get("delivery") {
        let delivery = match d.as_object() {
            Some(o) => o,
            None => return Err(reason::TYPE),
        };
        for k in delivery.keys() {
            if !DELIVERY_FIELDS.contains(&k.as_str()) { return Err(reason::UNKNOWN_FIELD); }
        }
        if let Some(cs) = delivery.get("client_sequence") {
            match cs.as_number().and_then(int_or_none) {
                None => return Err(reason::TYPE),
                Some(i) if i < 0 => return Err(reason::VALUE),
                Some(_) => {}
            }
        }
        if let Some(st) = delivery.get("ack_stage") {
            match st {
                Value::Null => {}
                Value::String(s) => {
                    if !ACK_STAGES.contains(&s.as_str()) { return Err(reason::VALUE); }
                }
                _ => return Err(reason::TYPE),
            }
        }
    }

    Ok(())
}

/// Валидация + fail-closed политика 0.1 (известные suites).
pub fn accept_envelope(v: &Value, suites: &[&str]) -> Result<(), &'static str> {
    validate_envelope(v)?;
    let suite = v.get("crypto").and_then(|c| c.get("suite")).and_then(Value::as_str);
    if suite.map(|s| suites.contains(&s)) != Some(true) {
        return Err(reason::FAIL_CLOSED_SUITE);
    }
    Ok(())
}

/// Разбор сырого текста: любая ошибка разбора — честный REJECT_MALFORMED_JSON.
/// Глубокая вложенность за пределами рекурсивного лимита парсера — тоже
/// REJECT_MALFORMED_JSON (fail-closed, без паники), как в эталоне.
pub fn validate_raw_json(raw: &str) -> Result<(), &'static str> {
    match serde_json::from_str::<Value>(raw) {
        Ok(v) => validate_envelope(&v),
        Err(_) => Err(reason::MALFORMED_JSON),
    }
}

// ---------- Каноническая сериализация (JCS-совместимое подмножество RFC 8785) ----------

/// Ошибка канонизации: число вне профиля 0.1 (дробное, не-конечное, |v| >= 2^53)
/// или не-JSON тип. Эталон sucp.mjs в таких же случаях бросает исключение.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CanonicalError(pub String);

impl std::fmt::Display for CanonicalError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}
impl std::error::Error for CanonicalError {}

fn escape_string(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{09}' => out.push_str("\\t"),
            '\u{0A}' => out.push_str("\\n"),
            '\u{0C}' => out.push_str("\\f"),
            '\u{0D}' => out.push_str("\\r"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

/// Каноническая строка (JCS-подмножество профиля 0.1): ключи сортируются по
/// UTF-16 кодовым единицам, целые — plain digits, дробные числа — вне профиля.
pub fn canonical_json(value: &Value) -> Result<String, CanonicalError> {
    let mut out = String::new();
    canonical_into(value, &mut out)?;
    Ok(out)
}

fn canonical_into(value: &Value, out: &mut String) -> Result<(), CanonicalError> {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(true) => out.push_str("true"),
        Value::Bool(false) => out.push_str("false"),
        Value::Number(n) => {
            const SAFE: f64 = 9007199254740992.0; // 2^53
            if let Some(i) = n.as_i64() {
                let _ = std::fmt::Write::write_fmt(out, format_args!("{}", i));
            } else if let Some(u) = n.as_u64() {
                if (u as f64) >= SAFE {
                    return Err(CanonicalError("non-integer numbers are outside profile 0.1".into()));
                }
                let _ = std::fmt::Write::write_fmt(out, format_args!("{}", u));
            } else {
                let f = n.as_f64().ok_or_else(|| CanonicalError("unsupported number".into()))?;
                if !f.is_finite() || f.fract() != 0.0 || f.abs() >= SAFE {
                    return Err(CanonicalError("non-integer numbers are outside profile 0.1".into()));
                }
                // ECMAScript String(n) для целого числа: 2.0 -> "2", -0 -> "0".
                let _ = std::fmt::Write::write_fmt(out, format_args!("{}", f as i128));
            }
        }
        Value::String(s) => escape_string(s, out),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 { out.push(','); }
                canonical_into(item, out)?;
            }
            out.push(']');
        }
        Value::Object(map) => {
            // JCS: сортировка ключей по UTF-16 кодовым единицам.
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            out.push('{');
            for (i, k) in keys.iter().enumerate() {
                if i > 0 { out.push(','); }
                escape_string(k, out);
                out.push(':');
                canonical_into(&map[k.as_str()], out)?;
            }
            out.push('}');
        }
    }
    Ok(())
}

/// Канонические байты envelope (UTF-8).
pub fn canonical_envelope_bytes(v: &Value) -> Result<Vec<u8>, CanonicalError> {
    Ok(canonical_json(v)?.into_bytes())
}

// ---------- Генераторы идентификаторов (128+ бит, base64url без padding) ----------

fn random_bytes(n: usize) -> Vec<u8> {
    let mut b = vec![0u8; n];
    rand_core::OsRng.fill_bytes(&mut b);
    b
}

fn b64url(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn new_event_id() -> String { b64url(&random_bytes(16)) }
pub fn new_conversation_id() -> String { b64url(&random_bytes(32)) }
pub fn new_nonce() -> String { b64url(&random_bytes(16)) }

// ---------- Ack-семантика и дедупликация ----------

fn ack_rank(stage: &str) -> Option<usize> {
    ACK_STAGES.iter().position(|s| *s == stage)
}

/// Монотонность доставки: подъём и повтор разрешены, откат запрещён.
pub fn ack_can_advance(prev: Option<&str>, next: &str) -> bool {
    let next_rank = match ack_rank(next) { Some(r) => r, None => return false };
    match prev {
        None => true,
        Some(p) => match ack_rank(p) { Some(r) => next_rank >= r, None => false },
    }
}

/// Дедупликация event_id с привязкой содержимого: повтор того же ciphertext —
/// duplicate; коллизия event_id с другим содержимым — отказ (не accepted).
pub struct DedupRegistry {
    seen: BTreeMap<String, String>,
}

impl DedupRegistry {
    pub fn new() -> Self { Self { seen: BTreeMap::new() } }

    /// Возвращает (accepted, duplicate) — как DedupRegistry.check в sucp.mjs.
    pub fn check(&mut self, event_id: &str, ciphertext: &str) -> (bool, bool) {
        match self.seen.get(event_id) {
            Some(prior) => {
                if prior != ciphertext { return (false, false); }
                (true, true)
            }
            None => {
                self.seen.insert(event_id.to_string(), ciphertext.to_string());
                (true, false)
            }
        }
    }
}

impl Default for DedupRegistry {
    fn default() -> Self { Self::new() }
}

#[cfg(test)]
mod tests {
    use super::*;

    const VECTORS: &str = include_str!("../../../../СВЯЗЬ/SUCP-0.1/test-vectors.json");
    const GOLDEN: &str = include_str!("../../../../СВЯЗЬ/SUCP-0.1/gate1-js-verdict.json");
    const FUZZ: &str = include_str!("../../../../СВЯЗЬ/SUCP-0.1/test-fuzz-corpus.json");

    fn policy() -> Vec<String> {
        let v: Value = serde_json::from_str(VECTORS).unwrap();
        v["profile"]["policy_suites"].as_array().unwrap()
            .iter().map(|s| s.as_str().unwrap().to_string()).collect()
    }

    fn suites() -> Vec<&'static str> {
        // Утечка допустима в тестах: данные живут до конца процесса.
        policy().leak().iter().map(String::as_str).collect()
    }

    #[test]
    fn ecmascript_integer_semantics() {
        assert_eq!(int_or_none(&Number::from(2)), Some(2));
        assert_eq!(int_or_none(&serde_json::from_str::<Number>("2.0").unwrap()), Some(2));
        assert_eq!(int_or_none(&serde_json::from_str::<Number>("2.5").unwrap()), None);
        assert_eq!(int_or_none(&serde_json::from_str::<Number>("-0").unwrap()), Some(0));
        assert_eq!(int_or_none(&serde_json::from_str::<Number>("9007199254740991").unwrap()), Some(9007199254740991));
        assert_eq!(int_or_none(&serde_json::from_str::<Number>("9007199254740992").unwrap()), None);
        assert_eq!(int_or_none(&serde_json::from_str::<Number>("-9007199254740991").unwrap()), Some(-9007199254740991));
    }

    #[test]
    fn canonical_number_forms_match_ecmascript() {
        assert_eq!(canonical_json(&serde_json::from_str::<Value>("2.0").unwrap()).unwrap(), "2");
        assert_eq!(canonical_json(&serde_json::from_str::<Value>("-0").unwrap()).unwrap(), "0");
        assert_eq!(canonical_json(&serde_json::from_str::<Value>("-0.0").unwrap()).unwrap(), "0");
        assert!(canonical_json(&serde_json::from_str::<Value>("2.5").unwrap()).is_err());
        assert!(canonical_json(&serde_json::from_str::<Value>("9007199254740992.0").unwrap()).is_err());
    }

    #[test]
    fn utf16_lengths_match_ecmascript() {
        assert_eq!(utf16_len("abc"), 3);
        assert_eq!(utf16_len("и"), 1);
        assert_eq!(utf16_len("😊"), 2); // суррогатная пара
        assert_eq!(utf16_len("\u{1F600}\u{1F600}"), 4);
    }

    #[test]
    fn canonical_key_order_is_utf16_not_utf8() {
        // U+FFFD (BMP) vs U+1F600 (не-BMP): UTF-16 порядок — 😀 раньше U+FFFD,
        // хотя байтовый порядок UTF-8 обратный.
        let v: Value = serde_json::json!({ "\u{FFFD}": 1, "\u{1F600}": 2 });
        let got = canonical_json(&v).unwrap();
        assert_eq!(got, "{\"\u{1F600}\":2,\"\u{FFFD}\":1}");
    }

    #[test]
    fn escape_forms_match_ecmascript_json() {
        let v: Value = serde_json::from_str("\"a\\u0008\\t\\n\\u000c\\r\\u0001\\\"\\\\\"").unwrap();
        assert_eq!(canonical_json(&v).unwrap(), "\"a\\b\\t\\n\\f\\r\\u0001\\\"\\\\\"");
    }

    #[test]
    fn canonical_is_idempotent_for_valid_vectors() {
        let v: Value = serde_json::from_str(VECTORS).unwrap();
        for c in v["valid"].as_array().unwrap() {
            let once = canonical_json(&c["envelope"]).unwrap();
            let twice = canonical_json(&serde_json::from_str::<Value>(&once).unwrap()).unwrap();
            assert_eq!(once, twice, "idempotence: {}", c["name"]);
        }
    }

    #[test]
    fn every_gate1_vector_decision_and_reason_matches_js_golden() {
        let vectors: Value = serde_json::from_str(VECTORS).unwrap();
        let golden: Value = serde_json::from_str(GOLDEN).unwrap();
        let mut checked = 0;
        for group in ["valid", "invalid"] {
            for c in vectors[group].as_array().unwrap() {
                let name = format!("{}/{}", group, c["name"].as_str().unwrap());
                let g = &golden["cases"][&name];
                assert!(!g.is_null(), "golden case {name} отсутствует");
                let env = &c["envelope"];
                let verdict = validate_envelope(env);
                let (decision, validate_reason) = match verdict {
                    Ok(()) => ("accept", reason::OK),
                    Err(r) => ("reject", r),
                };
                assert_eq!(decision, g["decision"], "decision: {name}");
                assert_eq!(validate_reason, g["validate_reason"], "validate_reason: {name}");
                let accept = accept_envelope(env, &suites());
                let (accept_decision, accept_reason) = match accept {
                    Ok(()) => ("accept", reason::OK),
                    Err(r) => ("reject", r),
                };
                assert_eq!(accept_decision, g["accept_decision"], "accept_decision: {name}");
                assert_eq!(accept_reason, g["accept_reason"], "accept_reason: {name}");
                if decision == "accept" {
                    let canonical = canonical_json(env).unwrap();
                    let hexed: String = canonical.as_bytes().iter()
                        .map(|b| format!("{b:02x}")).collect();
                    assert_eq!(
                        Some(hexed.as_str()),
                        g["canonical_hex"].as_str(),
                        "канонические байты разошлись с JS: {name}"
                    );
                    if let Some(expected) = c.get("expected_canonical") {
                        assert_eq!(canonical, expected.as_str().unwrap(),
                            "канонические байты разошлись с expected_canonical вектора: {name}");
                    }
                }
                checked += 1;
            }
        }
        assert_eq!(checked, golden["cases"].as_object().unwrap().len() - 4,
            "золотой вердикт содержит ровно векторные случаи + 4 synthetic");
    }

    #[test]
    fn synthetic_raw_cases_match_js_golden() {
        let vectors: Value = serde_json::from_str(VECTORS).unwrap();
        let golden: Value = serde_json::from_str(GOLDEN).unwrap();
        let base = &vectors["valid"][0]["envelope"];
        let raw_full = canonical_json(base).unwrap();
        let mut cases: Vec<(String, String)> = Vec::new(); // (имя, raw)
        for s in vectors["synthetic_cases"].as_array().unwrap() {
            let name = format!("synthetic/{}", s["name"].as_str().unwrap());
            match s["synthetic"].as_str().unwrap() {
                "raw_truncated" => {
                    let cut = raw_full[..raw_full.len() * 7 / 10].to_string();
                    cases.push((name, cut));
                }
                "raw_deep_nesting" => {
                    cases.push((name, format!("{}{}{}", "{\"a\":".repeat(10000), "1", "}".repeat(10000))));
                }
                "raw_invalid_escape" => {
                    cases.push((name, r#"{"protocol":"\x41","version":1}"#.to_string()));
                }
                _ => {}
            }
        }
        for (name, raw) in cases {
            let g = &golden["cases"][&name];
            let decision = match validate_raw_json(&raw) {
                Ok(()) => "accept",
                Err(_) => "reject",
            };
            assert_eq!(decision, g["decision"], "synthetic decision: {name}");
        }
        // oversize ciphertext — объектный случай, сравнивается по решению и причине.
        let mut over = base.clone();
        over["ciphertext"] = Value::String("A".repeat(10 * 1024 * 1024 + 1));
        let g = &golden["cases"]["synthetic/oversize_ciphertext_over_10MiB"];
        assert_eq!(validate_envelope(&over).unwrap_err(), g["validate_reason"].as_str().unwrap());
    }

    #[test]
    fn fuzz_corpus_decisions_match_js_exactly_and_never_crash() {
        let golden: Value = serde_json::from_str(GOLDEN).unwrap();
        let corpus: Vec<Value> = serde_json::from_str(FUZZ).unwrap();
        let js = golden["fuzz"]["decisions"].as_array().unwrap();
        assert_eq!(corpus.len(), js.len(), "корпус и эталон одной длины");
        let mut ours = Vec::with_capacity(corpus.len());
        for fc in &corpus {
            let decision = if fc.get("raw_json").is_some() {
                match validate_raw_json(fc["raw_json"].as_str().unwrap()) {
                    Ok(()) => "accept".to_string(),
                    Err(_) => "reject".to_string(),
                }
            } else {
                match validate_envelope(&fc["envelope"]) {
                    Ok(()) => "accept".to_string(),
                    Err(_) => "reject".to_string(),
                }
            };
            ours.push(Value::String(decision));
        }
        assert_eq!(ours, js.iter().cloned().collect::<Vec<_>>(), "fuzz-решения обязаны совпасть с JS байт-в-байт");
        assert_eq!(golden["fuzz"]["crashed"].as_i64(), Some(0));
    }

    #[test]
    fn canonical_and_transport_and_ack_and_dedup_match_js_golden() {
        let vectors: Value = serde_json::from_str(VECTORS).unwrap();
        let golden: Value = serde_json::from_str(GOLDEN).unwrap();

        // канонические векторы
        for c in vectors["canonical"].as_array().unwrap() {
            let got = canonical_json(&c["input"]).unwrap();
            assert_eq!(&got, &golden["canonical"][c["name"].as_str().unwrap()]["got"],
                "canonical got: {}", c["name"]);
            if let Some(expected) = c.get("expected") {
                assert_eq!(got, expected.as_str().unwrap(), "canonical exact: {}", c["name"]);
            }
        }

        // инвариант транспорта: байты envelope одинаковы через любые каналы
        for t in vectors["transport_invariance"].as_array().unwrap() {
            let env_bytes: std::collections::HashSet<String> = vec![canonical_json(&t["envelope"]).unwrap()]
                .into_iter().collect();
            assert_eq!(env_bytes.len(), 1);
            let channels = t["channels"].as_array().unwrap();
            let parsed: Vec<Value> = channels.iter().map(|ch| {
                serde_json::from_str::<Value>(&canonical_json(&serde_json::json!({
                    "transport": ch, "envelope": t["envelope"]
                })).unwrap()).unwrap()["envelope"].clone()
            }).collect();
            let all_valid = parsed.iter().all(|e| validate_envelope(e).is_ok());
            assert!(all_valid, "transport: {}", t["name"]);
        }

        // ack-монотонность
        let ack = &vectors["ack_ordering"];
        for pair in ack["allowed_progressions"].as_array().unwrap() {
            let prev = pair[0].as_str();
            let next = pair[1].as_str().unwrap();
            assert!(ack_can_advance(prev, next), "ack allowed {prev:?}->{next}");
        }
        for pair in ack["forbidden_progressions"].as_array().unwrap() {
            let prev = pair[0].as_str();
            let next = pair[1].as_str().unwrap();
            assert!(!ack_can_advance(prev, next), "ack forbidden {prev:?}->{next}");
        }

        // дедупликация + генераторы
        let mut reg = DedupRegistry::new();
        let eid = new_event_id();
        let d1 = reg.check(&eid, "payload-A");
        let d2 = reg.check(&eid, "payload-A");
        let d3 = reg.check(&eid, "payload-B");
        assert_eq!(d1, (true, false));
        assert_eq!(d2, (true, true));
        assert_eq!(d3, (false, false));
        let re_ok = |s: &str| !s.is_empty()
            && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        let eid2 = new_event_id();
        assert!(eid.len() == 22 && re_ok(&eid));
        assert!((22..=128).contains(&new_conversation_id().len()));
        assert!(new_nonce().len() >= 8);
        assert_ne!(eid, eid2);
    }
}
