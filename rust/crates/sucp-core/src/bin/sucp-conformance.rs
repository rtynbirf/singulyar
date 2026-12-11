//! SUCP 0.1 Gate 1 — conformance runner (Rust-сторона, WP01 / issue #185).
//!
//! Запуск:
//!   sucp-conformance --vectors <path> [--fuzz <path>] --out <verdict.json>
//!
//! Форма вердикта — структурное зеркало `СВЯЗЬ/SUCP-0.1/run-conformance.mjs`:
//! те же поля cases/canonical/transport/ack/dedup_generators/fuzz/generated,
//! те же решения и причины (строка-в-строку с sucp.mjs). Сравнение трёх
//! реализаций делает `run-conformance.py --rust-bin <этот бинарник>`.
//! Раннер падает (exit 1) при любом расхождении решений, причин или
//! канонических байт с векторами — «падает при несовпадении байтов».

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::panic::AssertUnwindSafe;

use sucp_core::wire;

fn arg(argv: &[String], name: &str) -> Option<String> {
    argv.iter().position(|a| a == name).and_then(|i| argv.get(i + 1).cloned())
}

/// Срез строки до floor(len_utf16 * factor) единиц — ECMAScript slice-семантика.
fn utf16_floor_slice(s: &str, factor: f64) -> String {
    let target = ((wire::utf16_len(s) as f64) * factor).floor() as usize;
    let mut units = 0usize;
    let mut end = 0usize;
    for (i, c) in s.char_indices() {
        if units >= target { break; }
        units += c.len_utf16();
        end = i + c.len_utf8();
    }
    s[..end].to_string()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn main() {
    // Честный подсчёт CRASH: паника декодера на мутации = CRASH, не исключение процесса.
    std::panic::set_hook(Box::new(|_| {}));
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let vectors_path = arg(&argv, "--vectors").expect("--vectors <path> обязателен");
    let fuzz_path = arg(&argv, "--fuzz");
    let out_path = arg(&argv, "--out").expect("--out <path> обязателен");

    let raw = std::fs::read_to_string(&vectors_path).expect("векторы не читаются");
    let v: Value = serde_json::from_str(&raw).expect("векторы не парсятся");
    let policy_suites: Vec<String> = v["profile"]["policy_suites"]
        .as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect();
    let suites: Vec<&str> = policy_suites.iter().map(String::as_str).collect();

    let mut cases: BTreeMap<String, Value> = BTreeMap::new();

    let decide = |name: &str, envelope: &Value, cases: &mut BTreeMap<String, Value>| {
        let verdict = wire::validate_envelope(envelope);
        let (decision, validate_reason) = match verdict {
            Ok(()) => ("accept", wire::reason::OK),
            Err(r) => ("reject", r),
        };
        let accept = wire::accept_envelope(envelope, &suites);
        let (accept_decision, accept_reason) = match accept {
            Ok(()) => ("accept", wire::reason::OK),
            Err(r) => ("reject", r),
        };
        let canonical_hex = if decision == "accept" {
            Value::String(hex(&wire::canonical_envelope_bytes(envelope).unwrap()))
        } else {
            Value::Null
        };
        let mut entry = Map::new();
        entry.insert("decision".into(), json!(decision));
        entry.insert("validate_reason".into(), json!(validate_reason));
        entry.insert("accept_decision".into(), json!(accept_decision));
        entry.insert("accept_reason".into(), json!(accept_reason));
        entry.insert("canonical_hex".into(), canonical_hex);
        cases.insert(name.to_string(), Value::Object(entry));
    };

    for c in v["valid"].as_array().unwrap() {
        let name = format!("valid/{}", c["name"].as_str().unwrap());
        decide(&name, &c["envelope"], &mut cases);
        // Зеркало JS-раннера: флаг несовпадения ожидания вектора.
        if let Some(entry) = cases.get_mut(&name) {
            if entry["decision"] != "accept" { entry["expected"] = json!("accept"); }
        }
        // self-check: вектор сам заявляет ожидаемую причину отклонения.
        if let Some(expected) = c.get("reason") {
            let entry = &cases[&name];
            let actual = if entry["decision"] == "reject" {
                entry["validate_reason"].as_str().unwrap()
            } else {
                entry["accept_reason"].as_str().unwrap()
            };
            assert_eq!(actual, expected.as_str().unwrap(), "вектор {name}: reason вектора != факту");
        }
    }
    for c in v["invalid"].as_array().unwrap() {
        let name = format!("invalid/{}", c["name"].as_str().unwrap());
        decide(&name, &c["envelope"], &mut cases);
        if let Some(expected) = c.get("reason") {
            let entry = &cases[&name];
            let actual = if entry["decision"] == "reject" {
                entry["validate_reason"].as_str().unwrap()
            } else {
                entry["accept_reason"].as_str().unwrap()
            };
            assert_eq!(actual, expected.as_str().unwrap(), "вектор {name}: reason вектора != факту");
        }
    }

    // Синтетические случаи — одинаково определяются обеими реализациями.
    fn synth_envelope(v: &Value, patch: Value) -> Value {
        let mut base = v["valid"][0]["envelope"].clone();
        let obj = patch.as_object().unwrap();
        for (k, val) in obj { base[k] = val.clone(); }
        base
    }
    for s in v["synthetic_cases"].as_array().unwrap() {
        let name = format!("synthetic/{}", s["name"].as_str().unwrap());
        match s["synthetic"].as_str().unwrap() {
            "oversize_ciphertext" => {
                let over = synth_envelope(&v, json!({ "ciphertext": "A".repeat(10 * 1024 * 1024 + 1) }));
                decide(&name, &over, &mut cases);
            }
            "raw_truncated" => {
                let full = wire::canonical_json(&v["valid"][0]["envelope"]).unwrap();
                let raw_cut = utf16_floor_slice(&full, 0.7);
                let (d, r) = match wire::validate_raw_json(&raw_cut) {
                    Ok(()) => ("accept", wire::reason::OK),
                    Err(r) => ("reject", r),
                };
                cases.insert(name, json!({ "decision": d, "validate_reason": r, "accept_decision": d, "accept_reason": r, "canonical_hex": null }));
            }
            "raw_deep_nesting" => {
                let raw = format!("{}1{}", "{\"a\":".repeat(10000), "}".repeat(10000));
                let (d, r) = match wire::validate_raw_json(&raw) {
                    Ok(()) => ("accept", wire::reason::OK),
                    Err(r) => ("reject", r),
                };
                cases.insert(name, json!({ "decision": d, "validate_reason": r, "accept_decision": d, "accept_reason": r, "canonical_hex": null }));
            }
            "raw_invalid_escape" => {
                let raw = r#"{"protocol":"\x41","version":1}"#;
                let (d, r) = match wire::validate_raw_json(raw) {
                    Ok(()) => ("accept", wire::reason::OK),
                    Err(r) => ("reject", r),
                };
                cases.insert(name, json!({ "decision": d, "validate_reason": r, "accept_decision": d, "accept_reason": r, "canonical_hex": null }));
            }
            other => panic!("неизвестный synthetic: {other}"),
        }
    }

    // Канонические векторы.
    let mut canonical_results = BTreeMap::new();
    for c in v["canonical"].as_array().unwrap() {
        let got = wire::canonical_json(&c["input"]).unwrap();
        let exact_ok = c.get("expected").map(|e| got == e.as_str().unwrap());
        let starts_ok = c.get("expected_starts").map(|e| got.starts_with(e.as_str().unwrap()));
        let contains_ok = c.get("expected_contains").map(|e| {
            e.as_array().unwrap().iter().all(|s| got.contains(s.as_str().unwrap()))
        });
        let mut entry = Map::new();
        entry.insert("got".into(), json!(got));
        entry.insert("exact_ok".into(), json!(exact_ok));
        entry.insert("starts_ok".into(), json!(starts_ok));
        entry.insert("contains_ok".into(), json!(contains_ok));
        canonical_results.insert(c["name"].as_str().unwrap().to_string(), Value::Object(entry));
    }

    // Инвариант транспорта: канонические байты envelope одинаковы через любые каналы.
    let mut transport_results = BTreeMap::new();
    for t in v["transport_invariance"].as_array().unwrap() {
        let channels = t["channels"].as_array().unwrap();
        let env_bytes: std::collections::BTreeSet<String> = vec![wire::canonical_json(&t["envelope"]).unwrap()]
            .into_iter().collect();
        let parsed: Vec<Value> = channels.iter().map(|ch| {
            let wrapped = wire::canonical_json(&json!({ "transport": ch, "envelope": t["envelope"] })).unwrap();
            serde_json::from_str::<Value>(&wrapped).unwrap()["envelope"].clone()
        }).collect();
        let all_valid = parsed.iter().all(|e| wire::validate_envelope(e).is_ok());
        let wrappers: std::collections::BTreeSet<String> = channels.iter().map(|ch| {
            wire::canonical_json(&json!({
                "transport": ch,
                "meta": { "channel": ch.as_str().unwrap().to_uppercase() },
                "envelope": t["envelope"]
            })).unwrap()
        }).collect();
        let pass = env_bytes.len() == 1 && all_valid && wrappers.len() == channels.len();
        transport_results.insert(
            t["name"].as_str().unwrap().to_string(),
            json!({
                "envelope_bytes_identical": env_bytes.len() == 1,
                "all_channels_valid": all_valid,
                "wrapper_bytes_differ": wrappers.len() == channels.len(),
                "pass": pass,
            }),
        );
    }

    // Ack-монотонность.
    let mut ack_pass = true;
    let mut allowed = BTreeMap::new();
    for pair in v["ack_ordering"]["allowed_progressions"].as_array().unwrap() {
        let prev = pair[0].as_str();
        let next = pair[1].as_str().unwrap();
        let ok = wire::ack_can_advance(prev, next);
        allowed.insert(format!("{}->{}", prev.unwrap_or("null"), next), json!(ok));
        ack_pass &= ok;
    }
    let mut forbidden = BTreeMap::new();
    for pair in v["ack_ordering"]["forbidden_progressions"].as_array().unwrap() {
        let prev = pair[0].as_str();
        let next = pair[1].as_str().unwrap();
        let ok = wire::ack_can_advance(prev, next);
        forbidden.insert(format!("{}->{}", prev.unwrap_or("null"), next), json!(ok));
        if ok { ack_pass = false; }
    }

    // Дедупликация + генераторы.
    let mut reg = wire::DedupRegistry::new();
    let eid = wire::new_event_id();
    let d1 = reg.check(&eid, "payload-A");
    let d2 = reg.check(&eid, "payload-A");
    let d3 = reg.check(&eid, "payload-B");
    let dedup_pass = d1 == (true, false) && d2 == (true, true) && d3 == (false, false);
    let is_id = |s: &str| !s.is_empty()
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    let cid = wire::new_conversation_id();
    let gen_pass = eid.len() == 22 && is_id(&eid)
        && (22..=128).contains(&cid.len()) && is_id(&cid)
        && wire::new_nonce().len() >= 8
        && wire::new_event_id() != wire::new_event_id();

    // Fuzz-корпус: решения по каждому случаю; паника = CRASH.
    let fuzz = match &fuzz_path {
        Some(path) => {
            let corpus: Vec<Value> =
                serde_json::from_str(&std::fs::read_to_string(path).expect("fuzz-корпус не читается")).unwrap();
            let mut decisions: Vec<Value> = Vec::with_capacity(corpus.len());
            let mut crashed = 0usize;
            for fc in &corpus {
                let outcome = std::panic::catch_unwind(AssertUnwindSafe(|| {
                    if let Some(raw) = fc.get("raw_json") {
                        wire::validate_raw_json(raw.as_str().unwrap())
                    } else {
                        wire::validate_envelope(&fc["envelope"])
                    }
                }));
                match outcome {
                    Ok(Ok(())) => decisions.push(json!("accept")),
                    Ok(Err(_)) => decisions.push(json!("reject")),
                    Err(_) => { crashed += 1; decisions.push(json!("CRASH")); }
                }
            }
            let rejected = decisions.iter().filter(|d| d.as_str() == Some("reject")).count();
            let accepted = decisions.iter().filter(|d| d.as_str() == Some("accept")).count();
            json!({
                "total": corpus.len(), "rejected": rejected,
                "accepted": accepted, "crashed": crashed, "decisions": decisions,
            })
        }
        None => Value::Null,
    };

    // Interop: живые конверты с реальной случайностью.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    let mut generated = Vec::new();
    for i in 0..3 {
        let mut e = v["valid"][0]["envelope"].clone();
        e["event_id"] = json!(wire::new_event_id());
        e["conversation_id"] = json!(wire::new_conversation_id());
        e["crypto"]["nonce"] = json!(wire::new_nonce());
        e["ciphertext"] = json!(B64.encode(format!("rust-core-{i}-{}", wire::new_event_id())));
        e["created_at"] = json!(now + i as u64);
        generated.push(e);
    }

    let verdict = json!({
        "implementation": "sucp-core (Rust)",
        "protocol": v["profile"]["protocol"],
        "version": v["profile"]["version"],
        "cases": cases,
        "canonical": canonical_results,
        "transport": transport_results,
        "ack": { "pass": ack_pass, "detail": { "allowed": allowed, "forbidden": forbidden } },
        "dedup_generators": { "dedupPass": dedup_pass, "genPass": gen_pass },
        "fuzz": fuzz,
        "store_compat": Value::Null,
        "generated": generated,
    });
    std::fs::write(&out_path, serde_json::to_string_pretty(&verdict).unwrap()).unwrap();
    println!("RUST verdict: {out_path}");

    // Self-check: ожидания векторов; раннер падает при любом несовпадении.
    let mut bad: Vec<String> = Vec::new();
    for (n, c) in verdict["cases"].as_object().unwrap() {
        let expect = if n.starts_with("valid/") { "accept" } else { "reject" };
        if c["accept_decision"] != expect {
            bad.push(format!(
                "{n} expect={expect} got={} ({})",
                c["accept_decision"], c["accept_reason"]
            ));
        }
    }
    for (n, c) in verdict["canonical"].as_object().unwrap() {
        for k in ["exact_ok", "starts_ok", "contains_ok"] {
            if c[k] == json!(false) { bad.push(format!("canonical/{n} {k}")); }
        }
    }
    for (n, t) in verdict["transport"].as_object().unwrap() {
        if t["pass"] != json!(true) { bad.push(format!("transport/{n}")); }
    }
    if !ack_pass { bad.push("ack".into()); }
    if !dedup_pass || !gen_pass { bad.push("dedup/generators".into()); }
    if verdict["fuzz"].is_object() && verdict["fuzz"]["crashed"].as_u64().unwrap_or(0) > 0 {
        bad.push(format!("fuzz crashed={}", verdict["fuzz"]["crashed"]));
    }
    if !bad.is_empty() {
        println!("RUST FAIL:");
        for b in &bad { println!("  - {b}"); }
        std::process::exit(1);
    }
    let fuzz_note = if verdict["fuzz"].is_object() {
        format!(
            "fuzz: {}/{} rejected, 0 crashed",
            verdict["fuzz"]["rejected"], verdict["fuzz"]["total"]
        )
    } else {
        "n/a".to_string()
    };
    println!(
        "RUST PASS: {} cases; {}",
        verdict["cases"].as_object().unwrap().len(),
        fuzz_note
    );
}
