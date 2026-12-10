//! Minimal native Rust peer used by the real LINK mixed-runtime integration test.
//! It joins the existing LINK WebSocket relay, publishes a JS-compatible identity,
//! completes SUCP-SESSION-1 with a pinned JS peer and exchanges encrypted records.
use base64::{engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD}, Engine};
use rand_core::{OsRng, RngCore};
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use std::error::Error;
use std::io::{self, Write};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sha2::{Digest, Sha256};
use sucp_core::link::LinkSession;
use sucp_core::durable::DurableLinkSession;
use sucp_core::store::DeliveryStore;
use sucp_core::session::{create_identity_key_package, TrustedIdentity};
use sucp_core::TransportKind;
use sucp_core::webrtc_transport::{WebRtcDataChannel, WebRtcEvent};
use webrtc::{ice_transport::ice_candidate::RTCIceCandidateInit, peer_connection::sdp::{sdp_type::RTCSdpType, session_description::RTCSessionDescription}};
use tungstenite::{connect, Message};

fn emit(value: Value) {
    println!("{}", value);
    let _ = io::stdout().flush();
}
fn send(socket: &mut tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>, value: Value)
    -> Result<(), Box<dyn Error>> {
    socket.send(Message::Text(value.to_string()))?;
    Ok(())
}

fn set_read_timeout(
    socket: &mut tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>,
) -> Result<(), Box<dyn Error>> {
    match socket.get_mut() {
        tungstenite::stream::MaybeTlsStream::Plain(stream) => {
            stream.set_read_timeout(Some(Duration::from_millis(40)))?;
        }
        _ => {}
    }
    Ok(())
}
fn random_url(bytes: usize) -> String {
    let mut raw = vec![0u8; bytes];
    OsRng.fill_bytes(&mut raw);
    URL_SAFE_NO_PAD.encode(raw)
}
fn key_from_env(name: &str) -> Result<Option<[u8;32]>, Box<dyn Error>> {
    let Some(value)=std::env::var_os(name) else { return Ok(None); };
    let value=value.into_string().map_err(|_| format!("{name} must be UTF-8 hex"))?;
    if value.len()!=64 { return Err(format!("{name} must contain exactly 64 hex characters").into()); }
    let mut key=[0u8;32];
    for i in 0..32 { key[i]=u8::from_str_radix(&value[i*2..i*2+2],16)?; }
    Ok(Some(key))
}
fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}
fn account_from_seed(seed: &[u8;32]) -> String {
    format!("acct_{}",URL_SAFE_NO_PAD.encode(&Sha256::digest(seed)[..15]))
}
fn message_metadata(conversation: &str, account: &str, device: &str, now: u64) -> Value {
    json!({
        "conversation_id":conversation,
        "event_id":format!("evt_{}",random_url(20)),
        "sender_account":account,
        "sender_device":device,
        "scope":{"kind":"group","group_id":conversation,"epoch":0},
        "event_type":"message","content_type":"text/plain; charset=utf-8",
        "created_at":now
    })
}
fn receipt_metadata(conversation: &str, account: &str, device: &str, now: u64) -> Value {
    json!({
        "conversation_id":conversation,
        "event_id":format!("evt_{}",random_url(20)),
        "sender_account":account,
        "sender_device":device,
        "scope":{"kind":"group","group_id":conversation,"epoch":0},
        "event_type":"receipt","content_type":"application/json",
        "created_at":now
    })
}
/// P2P потерян: сессия мгновенно продолжает работу через Relay (suspend→resume с теми
/// же ключами и sequence), после чего запускается автовосстановление P2P новой офертой.
fn transition_p2p_to_relay(
    link: &mut Option<DurableLinkSession>,
    socket: &mut tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>,
    send_on_close_text: Option<&String>,
    conversation: &str, seed: &[u8;32], device: &str,
) -> Result<(), Box<dyn Error>> {
    if let Some(session)=link.as_mut() {
        let sid=session.session_id().unwrap_or("").to_owned();
        session.transport_lost()?;
        session.reconnect(TransportKind::Relay)?;
        emit(json!({"type":"transport_switched","to":"relay","session_id":sid}));
        if let Some(text)=send_on_close_text {
            let record=session.queue_for_send(
                message_metadata(conversation,&account_from_seed(seed),device,now_ms()),
                text.as_bytes(),
            )?;
            let event_id=record["event_id"].clone();
            let sid_out=record["session_id"].clone();
            send(socket,json!({"type":"sucp:publish","envelope":record}))?;
            emit(json!({"type":"sent_relay_only","event_id":event_id,"session_id":sid_out}));
        }
    }
    Ok(())
}
fn decode_package(envelope: &Value) -> Result<(Value, Value), Box<dyn Error>> {
    let raw = STANDARD.decode(envelope["ciphertext"].as_str().ok_or("missing key package ciphertext")?)?;
    let package: Value = serde_json::from_slice(&raw)?;
    Ok((package["payload"].clone(), package["proof"].clone()))
}
fn publish_key_package(
    socket: &mut tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>,
    conversation: &str, account: &str, device: &str, link_id: &str,
    seed: &[u8;32], name: &str
) -> Result<String, Box<dyn Error>> {
    let (payload, proof) = create_identity_key_package(seed,account,device,name,link_id,now_ms())?;
    let fingerprint = payload["fingerprint"].as_str().ok_or("identity fingerprint missing")?.to_owned();
    let mut random = [0u8;20]; OsRng.fill_bytes(&mut random);
    let event_id = format!("evt_{}",URL_SAFE_NO_PAD.encode(random));
    let envelope = json!({
        "protocol":"sucp","version":1,"conversation_id":conversation,"event_id":event_id,
        "sender_account":account,"sender_device":device,
        "scope":{"kind":"group","group_id":conversation,"epoch":0},
        "event_type":"key-package","content_type":"application/octet-stream",
        "crypto":{"suite":"public-key-package-v1","nonce":"key-package-nonce"},
        "ciphertext":STANDARD.encode(serde_json::to_vec(&json!({"payload":payload,"proof":proof}))?)
    });
    send(socket,json!({"type":"sucp:publish","envelope":envelope}))?;
    send(socket,json!({"type":"sucp:sync","conversation_id":conversation,"after":0,"limit":100}))?;
    Ok(fingerprint)
}
fn handle_envelope(
    envelope: &Value, own_device: &str, expected_peer_device: &str, expected_fingerprint: &str,
    seed: &[u8;32], conversation: &str, own_link_id: &str, own_device_id: &str,
    db_path: &std::path::Path, journal_key: &[u8;32], peer_link_id: &mut Option<String>, link: &mut Option<DurableLinkSession>, seen: &mut HashSet<String>,
    socket: &mut tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>,
    sent_record: &mut bool, sync_requested: &mut bool
) -> Result<(), Box<dyn Error>> {
    if envelope["sender_device"] == own_device { return Ok(()); }
    let event_id = envelope["event_id"].as_str().unwrap_or("").to_owned();
    if envelope["event_type"] == "key-package" {
        if link.is_some() { return Ok(()); }
        let (payload,proof)=decode_package(envelope)?;
        if payload["device"] != expected_peer_device { return Ok(()); }
        let trusted=TrustedIdentity::from_signed_key_package(payload.clone(),proof,expected_fingerprint)?;
        let peer=payload["device"].as_str().ok_or("peer device missing")?.to_owned();
        let route=payload["linkId"].as_str().ok_or("peer LINK id missing")?.to_owned();
        *peer_link_id=Some(route.clone());
        let context=json!({"conversationId":conversation,"initiatorDevice":own_device_id,"responderDevice":peer});
        if own_device_id < peer.as_str() {
            let mut session=LinkSession::initiator(*seed,trusted,context);
            let hello=session.start_link_message(&route)?;
            send(socket,hello)?;
            emit(json!({"type":"hello_sent","to":route}));
            *link=Some(DurableLinkSession::new_with_journal_key(session,DeliveryStore::open(db_path)?,*journal_key)?);
        } else {
            *link=Some(DurableLinkSession::new_with_journal_key(LinkSession::responder(*seed,trusted),DeliveryStore::open(db_path)?,*journal_key)?);
        }
        seen.insert(event_id);
        emit(json!({"type":"peer_pinned","device":peer,"fingerprint":expected_fingerprint}));
        return Ok(());
    }
    if envelope["event_type"] == "receipt" {
        // Квитанция device_delivered по релею: конец E2E-цепочки «запись → durable inbox → подтверждение».
        if envelope["protocol"] != "sucp-session" { return Ok(()); }
        let session=link.as_mut().ok_or("receipt arrived before session")?;
        let Some(plaintext)=session.decrypt_once(envelope)? else { return Ok(()); };
        let ack: Value=serde_json::from_slice(&plaintext)?;
        if ack["ack_stage"] == "device_delivered" {
            if let Some(acked)=ack["acked_event_id"].as_str() {
                let newly_acked=session.acknowledge(acked)?;
                emit(json!({"type":"relay_delivered","acked_event_id":acked,"newly_acked":newly_acked}));
            }
        }
        return Ok(());
    }
    if envelope["event_type"] != "message" || envelope["protocol"] != "sucp-session" { return Ok(()); }
    let session=link.as_mut().ok_or("encrypted record arrived before session")?;
    let Some(plaintext)=session.decrypt_once(envelope)? else {
        emit(json!({"type":"duplicate_suppressed","event_id":event_id}));
        // Потерянный ACK восстанавливается: повторная доставка получает повторную
        // (идемпотентную) квитанцию device_delivered — тот же контракт, что у
        // P2P-ACK для дубликатов («duplicates are ACKed again»).
        let duplicate_receipt=session.encrypt_for_send(
            receipt_metadata(conversation,&account_from_seed(seed),own_device,now_ms()),
            serde_json::to_vec(&json!({"ack_stage":"device_delivered","acked_event_id":event_id}))?.as_slice(),
        )?;
        send(socket,json!({"type":"sucp:publish","envelope":duplicate_receipt}))?;
        emit(json!({"type":"relay_receipt_sent","acked_event_id":event_id,"duplicate":true}));
        return Ok(());
    };
    let text=String::from_utf8(plaintext)?;
    emit(json!({"type":"received","event_id":event_id,"text":text}));
    // E2E-квитанция по релею: relay-ACK сервера подтверждает только приём релеем,
    // device_delivered подтверждает фиксацию записи у собеседника.
    let receipt=session.encrypt_for_send(
        receipt_metadata(conversation,&account_from_seed(seed),own_device,now_ms()),
        serde_json::to_vec(&json!({"ack_stage":"device_delivered","acked_event_id":event_id}))?.as_slice(),
    )?;
    send(socket,json!({"type":"sucp:publish","envelope":receipt}))?;
    emit(json!({"type":"relay_receipt_sent","acked_event_id":event_id}));
    if !*sync_requested {
        *sync_requested=true;
        send(socket,json!({"type":"sucp:sync","conversation_id":conversation,"after":0,"limit":100}))?;
    }
    let _ = (own_link_id, sent_record);
    Ok(())
}


/// Process a browser-compatible DataChannel frame. Inbox/replay is committed
/// before ACK; duplicate envelopes are ACKed again so a lost ACK is recoverable.
/// Returns Ok(true) when the recovery record has been acknowledged (rebuild proven).
// Self-inflicted SIGKILL: the crash points below must be indistinguishable
// from an external kill (no cleanup handlers run, no graceful shutdown).
fn sigkill_self() -> ! {
    unsafe {
        libc::kill(libc::getpid(), libc::SIGKILL);
    }
    unreachable!("SIGKILL does not return");
}

fn handle_native_data(
    bytes: &[u8],
    link: &mut Option<DurableLinkSession>,
    channel: &WebRtcDataChannel,
    runtime: &tokio::runtime::Runtime,
    recovery_record_event_id: Option<&str>,
) -> Result<bool, Box<dyn Error>> {
    let frame: Value = serde_json::from_slice(bytes)?;
    match frame["kind"].as_str() {
        Some("envelope") => {
            let envelope = &frame["envelope"];
            let session = link.as_mut().ok_or("P2P record arrived before SUCP session")?;
            if envelope["protocol"].as_str() != Some("sucp-session")
                || envelope["session_id"].as_str() != Some(session.session_id().unwrap_or("")) {
                return Err("P2P record belongs to a different or invalid SUCP session".into());
            }
            let event_id = envelope["event_id"].as_str().ok_or("P2P record event_id missing")?.to_owned();
            let plaintext = session.decrypt_once(envelope)?;
            if let Some(plaintext) = plaintext {
                emit(json!({"type":"received_p2p","event_id":event_id,"bytes":plaintext.len()}));
            } else {
                emit(json!({"type":"duplicate_suppressed_p2p","event_id":event_id}));
            }
            // decrypt_once commits the authenticated inbox + replay identity in
            // SQLite before returning. ACKs are idempotent and may be repeated.
            if std::env::var("SUCP_CRASH_AFTER_INBOX_COMMIT").as_deref()==Ok("1") {
                // Точка отказа (в): приём durable-закоммичен, ACK ещё не ушёл.
                // Рестарт обязан показать то же событие применённым ровно один раз.
                emit(json!({"type":"crash_after_inbox_commit","event_id":event_id}));
                sigkill_self();
            }
            let ack = json!({"kind":"ack","session_id":session.session_id(),"event_id":event_id});
            runtime.block_on(channel.send(serde_json::to_string(&ack)?.as_bytes()))?;
            Ok(false)
        }
        Some("ack") => {
            let session = link.as_mut().ok_or("P2P ACK arrived before SUCP session")?;
            if frame["session_id"].as_str() != session.session_id() {
                return Err("P2P ACK belongs to a different SUCP session".into());
            }
            let event_id = frame["event_id"].as_str().ok_or("P2P ACK event_id missing")?;
            let newly_acked = session.acknowledge(event_id)?;
            emit(json!({"type":"outbox_acknowledged_p2p","event_id":event_id,"newly_acked":newly_acked}));
            if recovery_record_event_id == Some(event_id) {
                // Запись, отправленная по пересобранному P2P, подтверждена durable inbox
                // собеседника — восстановление канала доказано без смены event_id.
                return Ok(true);
            }
            Ok(false)
        }
        Some("ping") => {
            if std::env::var("SUCP_DEBUG_ICE").as_deref()==Ok("1") {
                let buffered=runtime.block_on(channel.buffered_amount());
                emit(json!({"type":"debug_ping_received","buffered":buffered}));
            }
            Ok(false)
        } // liveness-кадр браузера: будит SCTP-очередь, применения не требует
        _ => return Err("unsupported P2P DataChannel frame".into()),
    }
}

fn main() -> Result<(), Box<dyn Error>> {
    if std::env::var("SUCP_DEBUG_ICE").as_deref()==Ok("1") {
        let _=env_logger::try_init();
    }
    let args: Vec<String> = std::env::args().collect();
    if args.len()!=8 {
        return Err("usage: sucp-link-peer <ws-url> <room> <conversation-id> <peer-device> <peer-fingerprint> <own-device> <name>".into());
    }
    let (url,room,conversation,peer_device,peer_fingerprint,device,name)=
        (&args[1],&args[2],&args[3],&args[4],&args[5],&args[6],&args[7]);
    let configured_identity_seed=key_from_env("SUCP_IDENTITY_SEED")?;
    let seed: [u8;32] = configured_identity_seed.unwrap_or_else(|| {
        let mut b=[0u8;32]; OsRng.fill_bytes(&mut b); b
    });
    let account=format!("acct_{}",URL_SAFE_NO_PAD.encode(&Sha256::digest(seed)[..15]));
    let configured_journal_key=key_from_env("SUCP_JOURNAL_KEY")?;
    let journal_key=configured_journal_key.unwrap_or_else(|| Sha256::digest(seed).into());
    if configured_identity_seed.is_none() || configured_journal_key.is_none() {
        eprintln!("process-restart recovery requires stable SUCP_IDENTITY_SEED and SUCP_JOURNAL_KEY; ephemeral defaults are active");
    }
    let (mut socket,_)=connect(url.as_str())?;
    // Многопоточный рантайм: задачи webrtc-rs (SCTP write_loop, T3-rtx, DTLS, ICE)
    // опрашиваются непрерывно на воркерах, а не только внутри block_on. На
    // current_thread рантайме синхронное чтение LINK морило их голодом: send()
    // возвращался Ok, но DATA-чанки оставались в очереди (bufferedAmount не таял),
    // и связь Chromium↔native умирала после DCEP. Владелец SQLite по-прежнему один —
    // основной цикл.
    let async_runtime=tokio::runtime::Builder::new_multi_thread().enable_all().build()?;
    let mut native_webrtc: Option<WebRtcDataChannel>=None;
    let mut webrtc_offer_sent=false;
    let mut pending_ice: VecDeque<RTCIceCandidateInit> = VecDeque::new();
    // Trickle ICE may arrive before the remote SDP answer. Do not feed candidates
    // to webrtc-rs until set_remote_description has completed.
    let mut remote_description_ready = false;
    send(&mut socket,json!({"type":"join","room":room,"name":name,"needs":{}}))?;
    let mut own_link_id=String::new();
    let mut own_fingerprint=String::new();
    let db_path=std::env::var_os("SUCP_DELIVERY_DB").map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir().join(format!("sucp-link-peer-{device}.sqlite")));
    let mut link: Option<DurableLinkSession>=None;
    let mut journal_replayed_session: Option<String>=None;
    let mut peer_link_id: Option<String>=None;
    let mut seen=HashSet::new();
    let mut sent_record=std::env::var("SUCP_REPLAY_ONLY").as_deref()==Ok("1");
    let replay_only=sent_record;
    let mut replayed_event_ids=HashSet::new();
    let mut sync_requested=false;
    let mut reconnecting=false;
    let mut reconnect_sync_count=0usize;
    // P2P↔Relay жизненный цикл: канал закрывается → сессия мгновенно продолжает
    // работу через Relay (suspend→resume, те же ключи/sequence/event_id), затем
    // автоматическая новая оферта возвращает P2P без перерукопожатия.
    let mut p2p_active=false;
    let mut last_retransmit=std::time::Instant::now();
    let mut last_ping=std::time::Instant::now();
    let mut recovery_due=false;
    let mut recovery_attempts=0usize;
    let mut recovery_in_progress=false;
    let mut recovery_record_event_id:Option<String>=None;
    let mut p2p_probe_event_id:Option<String>=None;
    let p2p_probe_text=std::env::var("SUCP_P2P_PROBE_TEXT").ok();
    let send_on_close_text=std::env::var("SUCP_SEND_ON_CLOSE_TEXT").ok();
    let send_after_recovery_text=std::env::var("SUCP_SEND_AFTER_RECOVERY_TEXT").ok();
    // Сценарий restart-теста (duplicate → reconnect → sync → exit) не нужен, когда
    // прогоняется сценарий восстановления P2P: тот процесс должен остаться в цикле.
    let recovery_test=send_after_recovery_text.is_some();
    // A short socket timeout lets the single owner of DurableLinkSession service
    // both LINK and WebRTC events without sharing SQLite across callback threads.
    match socket.get_mut() {
        tungstenite::stream::MaybeTlsStream::Plain(stream) => {
            stream.set_read_timeout(Some(Duration::from_millis(40)))?;
        }
        // TLS variants are feature-gated by tungstenite; plain ws:// is the
        // native integration transport in this crate's current build.
        _ => {}
    }
    loop {
        if let Some(channel)=native_webrtc.as_mut() {
            loop {
                match channel.try_next_event() {
                    Ok(WebRtcEvent::Data(bytes)) => {
                        let finished=handle_native_data(&bytes,&mut link,channel,&async_runtime,recovery_record_event_id.as_deref())?;
                        if finished {
                            if let Some(session)=link.as_ref() {
                                emit(json!({"type":"recovery_complete","session_id":session.session_id()}));
                            }
                            return Ok(());
                        }
                    }
                    Ok(WebRtcEvent::DataChannelOpen) => {
                        emit(json!({"type":"webrtc_datachannel_open"}));
                        p2p_active=true;
                        if let Some(session)=link.as_mut() {
                            session.switch_transport(TransportKind::PeerToPeer)?;
                            let sid=session.session_id().unwrap_or("").to_owned();
                            if recovery_in_progress {
                                // P2P пересобран новой офертой: та же SUCP-сессия, тот же event_id.
                                recovery_in_progress=false;
                                recovery_due=false;
                                emit(json!({"type":"p2p_recovered","session_id":sid.clone(),"attempt":recovery_attempts}));
                                if let Some(text)=send_after_recovery_text.as_ref() {
                                    let record=session.queue_for_send(
                                        message_metadata(conversation,&account_from_seed(&seed),device,now_ms()),
                                        text.as_bytes(),
                                    )?;
                                    recovery_record_event_id=record["event_id"].as_str().map(str::to_owned);
                                    let event_id=record["event_id"].clone();
                                    let sid_out=record["session_id"].clone();
                                    async_runtime.block_on(channel.send_sucp_record(&record))?;
                                    emit(json!({"type":"sent_p2p","event_id":event_id,"session_id":sid_out,"recovered":true}));
                                }
                            } else if let (Some(text),None)=(&p2p_probe_text,&p2p_probe_event_id) {
                                // Первый открытый канал: одноразовый P2P-probe (только P2P, без релея).
                                if std::env::var("SUCP_CRASH_BEFORE_SEND").as_deref()==Ok("1") {
                                    // Точка отказа (а): пир убит ДО постановки записи в
                                    // очередь — ни один байт не ушёл, примениться ничего не
                                    // должно; рестарт отправляет заново как новую запись.
                                    emit(json!({"type":"crash_before_send","session_id":sid.clone()}));
                                    sigkill_self();
                                }
                                let record=session.queue_for_send(
                                    message_metadata(conversation,&account_from_seed(&seed),device,now_ms()),
                                    text.as_bytes(),
                                )?;
                                p2p_probe_event_id=record["event_id"].as_str().map(str::to_owned);
                                let event_id=record["event_id"].clone();
                                let sid_out=record["session_id"].clone();
                                async_runtime.block_on(channel.send_sucp_record(&record))?;
                                emit(json!({"type":"p2p_probe_sent","event_id":event_id,"session_id":sid_out}));
                                if std::env::var("SUCP_CRASH_AFTER_SEND").as_deref()==Ok("1") {
                                    // Точка отказа (б) — «после отправки»: запись должна
                                    // ФАКТИЧЕСКИ уйти в сеть. Ждём выталкивания SCTP-очереди
                                    // (buffered_amount → 0), иначе убитый пир эквивалентен
                                    // «запись застряла в очереди», а не «улетела без ACK».
                                    for _ in 0..100 {
                                        let buffered=async_runtime.block_on(channel.buffered_amount());
                                        if buffered==0 { break; }
                                        std::thread::sleep(Duration::from_millis(30));
                                    }
                                    // Рестарт обязан отреплеить ту же запись с тем же event_id,
                                    // получатель — применить один раз.
                                    emit(json!({"type":"crash_after_send","event_id":p2p_probe_event_id.clone()}));
                                    sigkill_self();
                                }
                            }
                            emit(json!({"type":"transport_switched","to":"p2p","session_id":sid}));
                        }
                        if std::env::var("SUCP_DEBUG_ICE").as_deref()==Ok("1") {
                            // Диагностика SCTP: крошечный и большой сырые фреймы сразу после открытия.
                            let _=async_runtime.block_on(channel.send(br#"{"kind":"debug_tiny"}"#));
                            let mut big=String::from("{\"kind\":\"debug_big\",\"pad\":\"");
                            big.push_str(&"x".repeat(2000));
                            big.push_str("\"}");
                            let _=async_runtime.block_on(channel.send(big.as_bytes()));
                        }
                    }
                    Ok(WebRtcEvent::DataChannelClosed) => {
                        emit(json!({"type":"webrtc_datachannel_closed"}));
                        p2p_active=false;
                        recovery_due=true;
                        transition_p2p_to_relay(&mut link,&mut socket,send_on_close_text.as_ref(),conversation,&seed,device)?;
                    }
                    Ok(WebRtcEvent::IceConnectionState(state)) => emit(json!({"type":"webrtc_ice_state","state":state})),
                    Ok(WebRtcEvent::PeerConnectionState(state)) => emit(json!({"type":"webrtc_peer_state","state":state})),
                    Ok(WebRtcEvent::IceGatheringState(state)) => emit(json!({"type":"webrtc_gathering_state","state":state})),
                    Ok(WebRtcEvent::IceCandidate(candidate)) => {
                        let candidate_text=candidate.candidate.clone();
                        emit(json!({"type":"webrtc_local_candidate","candidate":candidate_text}));
                        if std::env::var("SUCP_DEBUG_ICE").as_deref()==Ok("1") {
                            emit(json!({"type":"debug_ice_local","candidate":candidate_text}));
                        }
                        if let Some(route)=peer_link_id.as_ref() {
                            send(&mut socket,json!({"type":"signal","to":route,"payload":{"sucpRtc":{"kind":"ice","candidate":candidate}}}))?;
                        }
                    }
                    Err(tokio::sync::mpsc::error::TryRecvError::Empty) => break,
                    Err(tokio::sync::mpsc::error::TryRecvError::Disconnected) => break,
                }
            }
        }
        // Нативный heartbeat — тот же liveness-кадр, что и у JS-пира ({"kind":"ping"}).
        // Без входящего трафика SCTP-очередь webrtc-rs не всплывает: кадры залипают.
        if p2p_active && last_ping.elapsed()>=std::time::Duration::from_millis(350) {
            if let Some(channel)=native_webrtc.as_ref() {
                if channel.is_open() {
                    last_ping=std::time::Instant::now();
                    let _=async_runtime.block_on(channel.send_heartbeat());
                }
            }
        }
        // Разрыв P2P без события onclose (failed/disconnected) — та же реакция перехода на Relay.
        if p2p_active {
            if let Some(channel)=native_webrtc.as_ref() {
                use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState;
                if matches!(channel.connection_state(),RTCPeerConnectionState::Failed|RTCPeerConnectionState::Closed|RTCPeerConnectionState::Disconnected) {
                    p2p_active=false;
                    recovery_due=true;
                    transition_p2p_to_relay(&mut link,&mut socket,send_on_close_text.as_ref(),conversation,&seed,device)?;
                }
            }
        }
        // Ретрансмиссия неподтверждённых P2P-попыток: at-least-once поверх durable
        // dedup по event_id даёт эффект ровно-однажды; потеря кадра или ACK не
        // теряет сообщение. Потолок очереди — честный предел простого драйвера.
        if p2p_active && last_retransmit.elapsed()>=Duration::from_millis(1500) {
            last_retransmit=std::time::Instant::now();
            if let (Some(channel),Some(session))=(native_webrtc.as_ref().filter(|c| c.is_open()),link.as_mut()) {
                if let Ok(pending)=session.pending_outbox() {
                    if pending.len()<=8 {
                        for (_,payload) in pending {
                            if let Ok(record)=serde_json::from_str::<Value>(&payload) {
                                let _=async_runtime.block_on(channel.send_sucp_record(&record));
                            }
                        }
                    }
                }
            }
        }
        // Loop-level autosend: блок в arm "signal_processed" недостижим, когда handshake
        // завершён и новых ws-сообщений не приходит (continue на read-таймауте минует
        // конец итерации). Отправка durable записи обязана случиться на первой же
        // итерации после открытия канала — поэтому проверка стоит ДО read.
        if let Some(session)=link.as_mut() {
            if session.active() && !sent_record
                && std::env::var("SUCP_TEST_AUTOSEND").as_deref()!=Ok("0") {
                let crash_after_queue = std::env::var("SUCP_CRASH_AFTER_QUEUE").as_deref()==Ok("1");
                let channel_open = native_webrtc.as_ref().is_some_and(|channel| channel.is_open());
                // В crash-сценарии ждём фактического открытия канала, но НЕ останавливаем
                // главный цикл: continue здесь голодал ICE-обработку (answer не применялся).
                if !crash_after_queue || channel_open {
                    let metadata=json!({
                        "conversation_id":conversation,
                        "event_id":format!("evt_{}",random_url(20)),
                        "sender_account":account,
                        "sender_device":device,
                        "scope":{"kind":"group","group_id":conversation,"epoch":0},
                        "event_type":"message","content_type":"text/plain; charset=utf-8",
                        "created_at":now_ms()
                    });
                    let record=session.queue_for_send(metadata,b"Rust client over real LINK")?;
                    let event_id=record["event_id"].clone();
                    if crash_after_queue {
                        // Crash-flow: durable запись уходит ТОЛЬКО по P2P, процесс ждёт
                        // SIGKILL харнесса после durable-коммита браузера (как в arm-версии).
                        if let Some(channel)=native_webrtc.as_ref().filter(|channel| channel.is_open()) {
                            emit(json!({"type":"logical_queued","event_id":event_id,
                                "ciphertext":record["ciphertext"],"nonce":record["nonce"],"session_id":record["session_id"]}));
                            async_runtime.block_on(channel.send_sucp_record(&record))?;
                            emit(json!({"type":"logical_p2p_sent","event_id":event_id}));
                            // Дождаться фактического выталкивания первой записи SCTP-очереди:
                            // без входящего трафика вторая (probe) может остаться застрявшей.
                            for _ in 0..100 {
                                if async_runtime.block_on(channel.buffered_amount())==0 { break; }
                                std::thread::sleep(Duration::from_millis(30));
                            }
                            let probe_meta=json!({
                                "conversation_id":conversation,"event_id":format!("evt_{}",random_url(20)),
                                "sender_account":account,"sender_device":device,
                                "scope":{"kind":"group","group_id":conversation,"epoch":0},
                                "event_type":"message","content_type":"text/plain; charset=utf-8","created_at":now_ms()
                            });
                            let probe=session.queue_for_send(probe_meta,b"Rust P2P probe")?;
                            let probe_id=probe["event_id"].clone();
                            async_runtime.block_on(channel.send_sucp_record(&probe))?;
                            emit(json!({"type":"p2p_probe_sent","event_id":probe_id}));
                            sent_record=true;
                        } else {
                            return Err("crash-recovery fault injection requires an open P2P DataChannel".into());
                        }
                    } else {
                        if let Some(channel)=native_webrtc.as_ref().filter(|channel| channel.is_open()) {
                            async_runtime.block_on(channel.send_sucp_record(&record))?;
                            emit(json!({"type":"sent_p2p","event_id":event_id}));
                        }
                        send(&mut socket,json!({"type":"sucp:publish","envelope":record}))?;
                        send(&mut socket,json!({"type":"sucp:publish","envelope":record}))?;
                        sent_record=true;
                        emit(json!({"type":"session_active","session_id":session.session_id(),"event_id":event_id}));
                    }
                }
            }
        }
        // Автовосстановление P2P: новая оферта через LINK signaling, СУЩЕСТВУЮЩАЯ SUCP-сессия.
        if recovery_due && link.as_ref().is_some_and(|s| s.active()) && recovery_attempts<3 {
            recovery_attempts+=1;
            recovery_due=false;
            recovery_in_progress=true;
            if let Some(old)=native_webrtc.take() {
                let _=async_runtime.block_on(old.close());
            }
            native_webrtc=Some(async_runtime.block_on(WebRtcDataChannel::new())?);
            let offer=async_runtime.block_on(native_webrtc.as_ref().unwrap().create_offer_channel())?;
            if let Some(route)=peer_link_id.as_ref() {
                send(&mut socket,json!({"type":"signal","to":route,"payload":{"sucpRtc":{"kind":"offer","description":offer}}}))?;
            }
            webrtc_offer_sent=true;
            emit(json!({"type":"p2p_recovery_offer_sent","attempt":recovery_attempts}));
        }
        let message=match socket.read() {
            Ok(message)=>message,
            Err(tungstenite::Error::Io(error)) if matches!(error.kind(),std::io::ErrorKind::WouldBlock|std::io::ErrorKind::TimedOut)=>continue,
            Err(error)=>return Err(error.into()),
        };
        let text=match message { Message::Text(s)=>s, Message::Close(_)=>return Err("LINK socket closed".into()), _=>continue };
        let value: Value=serde_json::from_str(&text)?;
        match value["type"].as_str().unwrap_or("") {
            "welcome" => {},
            "joined" => {
                own_link_id=value["id"].as_str().ok_or("LINK id missing")?.to_owned();
                if reconnecting {
                    if let Some(session)=link.as_mut() { session.reconnect(TransportKind::Relay)?; }
                    send(&mut socket,json!({"type":"sucp:sync","conversation_id":conversation,"after":0,"limit":100}))?;
                    emit(json!({"type":"reconnected","link_id":own_link_id}));
                } else {
                    own_fingerprint=publish_key_package(&mut socket,conversation,&account,device,&own_link_id,&seed,name)?;
                    emit(json!({"type":"identity","device":device,"fingerprint":own_fingerprint,"link_id":own_link_id}));
                }
            },
            "sucp:event" => {
                if let Some(envelope)=value.get("envelope") {
                    handle_envelope(envelope,device,peer_device,peer_fingerprint,&seed,conversation,&own_link_id,device,
                        &db_path,&journal_key,&mut peer_link_id,&mut link,&mut seen,&mut socket,&mut sent_record,&mut sync_requested)?;
                }
            },
            "sucp:sync-result" => {
                if let Some(events)=value["events"].as_array() {
                    for item in events {
                        if let Some(envelope)=item.get("envelope") {
                            handle_envelope(envelope,device,peer_device,peer_fingerprint,&seed,conversation,&own_link_id,device,
                                &db_path,&journal_key,&mut peer_link_id,&mut link,&mut seen,&mut socket,&mut sent_record,&mut sync_requested)?;
                        }
                    }
                }
                if reconnecting {
                    reconnect_sync_count+=1;
                    if reconnect_sync_count==1 && !sync_requested {
                        sync_requested=true;
                        send(&mut socket,json!({"type":"sucp:sync","conversation_id":conversation,"after":0,"limit":100}))?;
                    }
                    if reconnect_sync_count>=2 {
                        emit(json!({"type":"sync_complete"}));
                        return Ok(());
                    }
                }
            },
            "signal" => {
                // Browser SUCP sends all WebRTC messages under payload.sucpRtc.
                // Queue trickled ICE that arrives before the offer/PeerConnection.
                if let Some(rtc_signal)=value["payload"].get("sucpRtc") {
                    let route=value["from"].as_str().ok_or("LINK WebRTC sender missing")?.to_owned();
                    if peer_link_id.as_deref()!=Some(route.as_str()) || !link.as_ref().is_some_and(|session| session.active()) {
                        emit(json!({"type":"webrtc_signal_rejected","from":route,"reason":"untrusted_or_inactive_peer"}));
                        continue;
                    }
                    match rtc_signal["kind"].as_str().unwrap_or("") {
                        "ice" => {
                            let candidate: RTCIceCandidateInit=serde_json::from_value(rtc_signal["candidate"].clone())?;
                            let candidate_text=candidate.candidate.clone();
                            if remote_description_ready {
                                if let Some(pc)=native_webrtc.as_ref() {
                                    if std::env::var("SUCP_DEBUG_ICE").as_deref()==Ok("1") {
                                        emit(json!({"type":"debug_ice_remote","candidate":candidate_text,"pc_state":pc.connection_state().to_string()}));
                                    }
                                    match async_runtime.block_on(pc.add_ice_candidate(candidate)) {
                                        Ok(()) => emit(json!({"type":"webrtc_remote_candidate_applied","candidate":candidate_text})),
                                        Err(error) => emit(json!({"type":"webrtc_remote_candidate_rejected","candidate":candidate_text,"error":error.to_string()})),
                                    }
                                }
                            } else if pending_ice.len()<256 {
                                pending_ice.push_back(candidate);
                                emit(json!({"type":"webrtc_remote_candidate_queued","queue_len":pending_ice.len()}));
                            } else {
                                emit(json!({"type":"webrtc_remote_candidate_dropped","reason":"candidate_queue_full"}));
                            }
                        }
                        "offer" => {
                            let description: RTCSessionDescription=serde_json::from_value(rtc_signal["description"].clone())?;
                            if description.sdp_type != RTCSdpType::Offer { return Err("sucpRtc offer carried a non-offer SDP".into()); }
                            if native_webrtc.is_none() {
                                native_webrtc=Some(async_runtime.block_on(WebRtcDataChannel::new())?);
                            }
                            let pc=native_webrtc.as_ref().unwrap();
                            let answer=async_runtime.block_on(pc.accept_offer(description))?;
                            remote_description_ready = true;
                            while let Some(candidate)=pending_ice.pop_front() {
                                let candidate_text=candidate.candidate.clone();
                                match async_runtime.block_on(pc.add_ice_candidate(candidate)) {
                                    Ok(()) => emit(json!({"type":"webrtc_remote_candidate_applied","candidate":candidate_text})),
                                    Err(error) => emit(json!({"type":"webrtc_remote_candidate_rejected","candidate":candidate_text,"error":error.to_string()})),
                                }
                            }
                            send(&mut socket,json!({"type":"signal","to":route,"payload":{"sucpRtc":{"kind":"answer","description":answer}}}))?;
                            emit(json!({"type":"webrtc_answer_sent","to":route}));
                        }
                        "answer" => {
                            let description: RTCSessionDescription=serde_json::from_value(rtc_signal["description"].clone())?;
                            if description.sdp_type != RTCSdpType::Answer { return Err("sucpRtc answer carried a non-answer SDP".into()); }
                            let pc=native_webrtc.as_ref().ok_or("sucpRtc answer arrived before native offer")?;
                            async_runtime.block_on(pc.accept_answer(description))?;
                            remote_description_ready = true;
                            while let Some(candidate)=pending_ice.pop_front() {
                                async_runtime.block_on(pc.add_ice_candidate(candidate))?;
                            }
                            emit(json!({"type":"webrtc_answer_applied","from":route}));
                        }
                        other => emit(json!({"type":"webrtc_signal_ignored","kind":other})),
                    }
                    continue;
                }
                if value["payload"].get("sucpHandshake").is_none() { continue; }
                if let (Some(session),Some(route))=(link.as_mut(),peer_link_id.as_ref()) {
                    let from_matches=value["from"].as_str()==Some(route.as_str());
                    let received_kind=value["payload"]["sucpHandshake"]["kind"].as_str().unwrap_or("unknown");
                    emit(json!({"type":"signal_received","from":value["from"],"route":route,
                        "route_match":from_matches,"kind":received_kind}));
                    if from_matches {
                        if let Some(next)=session.receive_link_message(route,&value["payload"])? {
                            let next_kind=next["payload"]["sucpHandshake"]["kind"].as_str().unwrap_or("unknown");
                            emit(json!({"type":"signal_sent","kind":next_kind}));
                            send(&mut socket,next)?;
                        }
                        emit(json!({"type":"signal_processed","kind":received_kind,"active":session.active()}));
                        if session.active() {
                            let active_session=session.session_id().ok_or("active session id missing")?.to_owned();
                            // Native device is the deterministic P2P offerer for this mixed
                            // runtime. SUCP is active first; browser SDP/ICE then uses LINK's
                            // dedicated sucpRtc envelope, not the generic media peer path.
                            // SUCP_DETERMINISTIC_OFFERER=1 extends the rule to native↔native:
                            // the lexicographically lower device offers (mirrors the browser
                            // rule), otherwise two natives glare and webrtc-rs rejects the
                            // second offer with HaveLocalOffer→Offer.
                            let deterministic_offerer=std::env::var("SUCP_DETERMINISTIC_OFFERER").as_deref()==Ok("1");
                            if !webrtc_offer_sent && (!deterministic_offerer || device.as_str()<peer_device.as_str()) {
                                if native_webrtc.is_none() {
                                    native_webrtc=Some(async_runtime.block_on(WebRtcDataChannel::new())?);
                                }
                                let offer=async_runtime.block_on(native_webrtc.as_ref().unwrap().create_offer_channel())?;
                                send(&mut socket,json!({"type":"signal","to":route,"payload":{"sucpRtc":{"kind":"offer","description":offer}}}))?;
                                webrtc_offer_sent=true;
                                emit(json!({"type":"webrtc_offer_sent","to":route}));
                            }
                            if journal_replayed_session.as_deref()!=Some(active_session.as_str()) {
                                for pending in session.replay_pending_logical()? {
                                    let event_id=pending["event_id"].as_str().ok_or("replayed event_id missing")?.to_owned();
                                    let replay_ciphertext=pending["ciphertext"].as_str().ok_or("replayed ciphertext missing")?.to_owned();
                                    let replay_session=pending["session_id"].as_str().unwrap_or("").to_owned();
                                    send(&mut socket,json!({"type":"sucp:publish","envelope":pending.clone()}))?;
                                    if std::env::var("SUCP_TEST_DUPLICATE_REPLAY").as_deref()==Ok("1") {
                                        send(&mut socket,json!({"type":"sucp:publish","envelope":pending.clone()}))?;
                                    }
                                    replayed_event_ids.insert(event_id.clone());
                                    emit(json!({"type":"logical_outbox_replayed","event_id":event_id,
                                        "ciphertext":replay_ciphertext,"nonce":pending["nonce"],"session_id":replay_session}));
                                }
                                journal_replayed_session=Some(active_session.clone());
                            }
                            if replay_only {
                                emit(json!({"type":"session_active","session_id":active_session,"recovered":true}));
                            }
                        }
                        if session.active() && !sent_record
                            && std::env::var("SUCP_TEST_AUTOSEND").as_deref()!=Ok("0") {
                            // The crash-recovery E2E must kill the sender only after
                            // the durable logical event has actually crossed P2P.
                            // Do not queue-and-mark-sent while ICE/SCTP is still opening:
                            // that creates a race where the harness waits forever for a
                            // P2P send that the process has already skipped.
                            let crash_after_queue = std::env::var("SUCP_CRASH_AFTER_QUEUE").as_deref()==Ok("1");
                            if crash_after_queue && !native_webrtc.as_ref().is_some_and(|channel| channel.is_open()) {
                                continue;
                            }
                            let metadata=json!({
                                "conversation_id":conversation,
                                "event_id":format!("evt_{}",random_url(20)),
                                "sender_account":account,
                                "sender_device":device,
                                "scope":{"kind":"group","group_id":conversation,"epoch":0},
                                "event_type":"message","content_type":"text/plain; charset=utf-8",
                                "created_at":now_ms()
                            });
                            let record=session.queue_for_send(metadata,b"Rust client over real LINK")?;
                            let event_id=record["event_id"].clone();
                            if std::env::var("SUCP_CRASH_AFTER_QUEUE").as_deref()==Ok("1") {
                                emit(json!({"type":"logical_queued","event_id":event_id,
                                    "ciphertext":record["ciphertext"],"nonce":record["nonce"],"session_id":record["session_id"]}));
                                if let Some(channel)=native_webrtc.as_ref().filter(|channel| channel.is_open()) {
                                    // Fault-injection path: send the actual durable logical event
                                    // over P2P, then keep the process alive while the E2E harness
                                    // withholds its ACK. The harness SIGKILLs this process only
                                    // after the browser has committed the event to IndexedDB.
                                    async_runtime.block_on(channel.send_sucp_record(&record))?;
                                    emit(json!({"type":"logical_p2p_sent","event_id":event_id}));
                                    let probe_meta=json!({
                                        "conversation_id":conversation,"event_id":format!("evt_{}",random_url(20)),
                                        "sender_account":account,"sender_device":device,
                                        "scope":{"kind":"group","group_id":conversation,"epoch":0},
                                        "event_type":"message","content_type":"text/plain; charset=utf-8","created_at":now_ms()
                                    });
                                    let probe=session.queue_for_send(probe_meta,b"Rust P2P probe")?;
                                    let probe_id=probe["event_id"].clone();
                                    async_runtime.block_on(channel.send_sucp_record(&probe))?;
                                    emit(json!({"type":"p2p_probe_sent","event_id":probe_id}));
                                } else {
                                    return Err("crash-recovery fault injection requires an open P2P DataChannel".into());
                                }
                                sent_record=true;
                                continue;
                            }
                            // Multipath send: when the incoming browser DataChannel is open,
                            // send the exact encrypted record over P2P and retain Relay delivery
                            // as the durable fallback. Receiver inbox deduplicates by event_id.
                            if let Some(channel)=native_webrtc.as_ref().filter(|channel| channel.is_open()) {
                                async_runtime.block_on(channel.send_sucp_record(&record))?;
                                emit(json!({"type":"sent_p2p","event_id":event_id}));
                            }
                            send(&mut socket,json!({"type":"sucp:publish","envelope":record}))?;
                            // Re-publish identical ciphertext/event_id. LINK must ACK as duplicate
                            // without broadcasting a second copy to the JS peer.
                            send(&mut socket,json!({"type":"sucp:publish","envelope":record}))?;
                            sent_record=true;
                            emit(json!({"type":"session_active","session_id":session.session_id(),"event_id":event_id}));
                        }
                    }
                }
            },
            "sucp:accepted" => {
                if let Some(event_id)=value["event_id"].as_str() {
                    if let Some(session)=link.as_mut() {
                        let newly_acked=session.acknowledge(event_id)?;
                        emit(json!({"type":"outbox_acknowledged","event_id":event_id,"newly_acked":newly_acked}));
                        emit(json!({"type":"journal_audit","pending_logical":session.pending_logical_count()?,
                            "pending_ciphertexts":session.pending_outbox()?.len(),"inbox_count":session.inbox_count()?}));
                    }
                }
                if value["duplicate"]==true {
                    emit(json!({"type":"duplicate_accepted","event_id":value["event_id"]}));
                    if replay_only && value["event_id"].as_str().is_some_and(|id| replayed_event_ids.contains(id))
                        && link.as_ref().is_some_and(|session| session.pending_logical_count().ok()==Some(0)) {
                        let session=link.as_ref().ok_or("recovered session missing")?;
                        emit(json!({"type":"restart_recovery_complete","event_id":value["event_id"],
                            "journal":{"pending_logical":session.pending_logical_count()?,
                                "pending_ciphertexts":session.pending_outbox()?.len(),"inbox_count":session.inbox_count()?}}));
                        return Ok(());
                    }
                }
                // Танец реконнекта принадлежит crash-flow смешанного e2e. В probe-режиме
                // (P2P-probe/recovery-испытания) дубликат чека не должен рвать socket:
                // ICE-answer теряется, канал не собирается. В crash-режиме (SUCP_CRASH_AFTER_QUEUE)
                // танец тоже запрещён: харнесс сам решает, когда убить процесс.
                if value["duplicate"]==true && sent_record && !reconnecting && !recovery_test
                    && p2p_probe_text.is_none()
                    && std::env::var("SUCP_CRASH_AFTER_QUEUE").as_deref()!=Ok("1")
                    && std::env::var("SUCP_TEST_AUTOSEND").as_deref()!=Ok("0") {
                    reconnecting=true;
                    if let Some(session)=link.as_mut() { session.transport_lost()?; }
                    socket.close(None)?;
                    emit(json!({"type":"disconnected"}));
                    // Give the JS peer time to publish while this Rust socket is offline.
                    std::thread::sleep(Duration::from_millis(1500));
                    let (new_socket,_)=connect(url.as_str())?;
                    socket=new_socket;
                    set_read_timeout(&mut socket)?;
                    send(&mut socket,json!({"type":"join","room":room,"name":name,"needs":{}}))?;
                }
            },
            "sucp:error" | "error" => {
                emit(json!({"type":"link_error","message":value["error"].as_str().or(value["message"].as_str()).unwrap_or("unknown")}));
            },
            _ => {}
        }
    }
}
