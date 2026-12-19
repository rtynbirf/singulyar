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
use sucp_core::session::{create_identity_key_package, create_identity_commitment_proof, TrustedIdentity};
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
        tungstenite::stream::MaybeTlsStream::Rustls(stream) => {
            stream.get_ref().set_read_timeout(Some(Duration::from_millis(40)))?;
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
        // Match the browser's deterministic device-id arbitration exactly:
        // the lexicographically smaller device sends HELLO. This is essential
        // for restarted peers too; a fixed responder role deadlocks whenever
        // the native device sorts before the browser device.
        let session=if own_device_id < peer.as_str() {
            let mut session=LinkSession::initiator(*seed,trusted,context);
            let hello=session.start_link_message(&route)?;
            send(socket,hello)?;
            emit(json!({"type":"hello_sent","to":route}));
            session
        } else {
            LinkSession::responder(*seed,trusted)
        };
        *link=Some(DurableLinkSession::new_with_journal_key(
            session,
            DeliveryStore::open(db_path)?,
            *journal_key
        )?);
        seen.insert(event_id);
        emit(json!({"type":"peer_pinned","device":peer,"fingerprint":expected_fingerprint}));
        return Ok(());
    }
    if envelope["event_type"] != "message" || envelope["protocol"] != "sucp-session" { return Ok(()); }
    let session=link.as_mut().ok_or("encrypted record arrived before session")?;
    // Relay sync can replay ciphertext while a fresh post-restart handshake is
    // still in progress. Never feed application records into a New/handshaking
    // LinkSession: decrypt_once correctly returns Session(State) until active.
    // Leave the relay event unconsumed; the active-handshake path requests a
    // fresh sync so this envelope is retried under the negotiated session.
    if !session.active() {
        emit(json!({"type":"encrypted_record_deferred","event_id":event_id,
            "reason":"session_handshake_incomplete"}));
        return Ok(());
    }
    let Some(plaintext)=session.decrypt_once(envelope)? else {
        emit(json!({"type":"duplicate_suppressed","event_id":event_id}));
        return Ok(());
    };
    let text=String::from_utf8(plaintext)?;
    emit(json!({"type":"received","event_id":event_id,"text":text}));
    if !*sync_requested {
        *sync_requested=true;
        send(socket,json!({"type":"sucp:sync","conversation_id":conversation,"after":0,"limit":100}))?;
    }
    let _ = (own_link_id, sent_record);
    Ok(())
}


/// Process a browser-compatible DataChannel frame. Inbox/replay is committed
/// before ACK; duplicate envelopes are ACKed again so a lost ACK is recoverable.
fn handle_native_data(
    bytes: &[u8],
    link: &mut Option<DurableLinkSession>,
    channel: &WebRtcDataChannel,
    runtime: &tokio::runtime::Runtime,
) -> Result<(), Box<dyn Error>> {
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
            let transport_event_id = DurableLinkSession::transport_event_id(envelope)?;
            let plaintext = session.decrypt_once(envelope)?;
            if let Some(plaintext) = plaintext {
                emit(json!({"type":"received_p2p","event_id":event_id,"transport_event_id":transport_event_id,"bytes":plaintext.len()}));
            } else {
                emit(json!({"type":"duplicate_suppressed_p2p","event_id":event_id,"transport_event_id":transport_event_id}));
            }
            // decrypt_once commits the authenticated inbox + replay identity in
            // SQLite before returning. ACKs are idempotent and may be repeated.
            let ack = json!({"kind":"ack","session_id":session.session_id(),
                "event_id":event_id,"transport_event_id":transport_event_id});
            runtime.block_on(channel.send(serde_json::to_string(&ack)?.as_bytes()))?;
            // Record the successful ACK write only after the DataChannel confirms it.
            // A crash between send and this update causes a safe duplicate ACK on replay.
            let ack_journaled = session.mark_transport_ack_sent(&transport_event_id)?;
            emit(json!({"type":"transport_ack_sent","event_id":event_id,
                "transport_event_id":transport_event_id,"journaled":ack_journaled}));
        }
        Some("ack-confirm") => {
            let session = link.as_mut().ok_or("P2P ACK confirmation arrived before SUCP session")?;
            if frame["session_id"].as_str() != session.session_id() {
                return Err("P2P ACK confirmation belongs to a different SUCP session".into());
            }
            let event_id = frame["event_id"].as_str().ok_or("P2P ACK confirmation event_id missing")?;
            let transport_event_id = frame["transport_event_id"].as_str()
                .ok_or("P2P ACK confirmation transport_event_id missing")?;
            let confirmed = session.confirm_transport_ack(transport_event_id,event_id)?;
            emit(json!({"type":"transport_ack_confirmed","event_id":event_id,
                "transport_event_id":transport_event_id,"confirmed":confirmed}));
        }
        Some("ack") => {
            let session = link.as_mut().ok_or("P2P ACK arrived before SUCP session")?;
            if frame["session_id"].as_str() != session.session_id() {
                return Err("P2P ACK belongs to a different SUCP session".into());
            }
            let event_id = frame["event_id"].as_str().ok_or("P2P ACK event_id missing")?;
            let transport_event_id = frame["transport_event_id"].as_str()
                .ok_or("P2P ACK transport_event_id missing")?;
            let matched_attempt_id = session.acknowledge_transport(event_id, transport_event_id)?
                .ok_or("P2P ACK does not match a persisted ciphertext attempt")?;
            // The outbox retirement above is committed before this response.
            // If this confirmation is lost, the receiver replays its ACK and
            // this branch idempotently confirms it again.
            let confirmation = json!({"kind":"ack-confirm","session_id":session.session_id(),
                "event_id":event_id,"transport_event_id":transport_event_id});
            runtime.block_on(channel.send(serde_json::to_string(&confirmation)?.as_bytes()))?;
            emit(json!({"type":"outbox_acknowledged_p2p","event_id":event_id,
                "transport_event_id":transport_event_id,"attempt_id":matched_attempt_id,
                "peer_confirmation_sent":true}));
        }
        _ => return Err("unsupported P2P DataChannel frame".into()),
    }
    Ok(())
}

/// Replay every SQLite-persisted ACK after the authenticated DataChannel
/// becomes available. The outer session_id authenticates this channel; the
/// transport_event_id continues to identify the original received attempt.
fn flush_pending_transport_acks(
    link: &mut Option<DurableLinkSession>,
    channel: &WebRtcDataChannel,
    runtime: &tokio::runtime::Runtime,
) -> Result<usize, Box<dyn Error>> {
    if !channel.is_open() { return Ok(0); }
    let Some(session) = link.as_mut().filter(|session| session.active()) else {
        return Ok(0);
    };
    let session_id = session.session_id().ok_or("active session id missing")?.to_owned();
    let pending = session.pending_transport_acks()?;
    let mut sent = 0;
    for (transport_event_id, event_id) in pending {
        let frame = json!({
            "kind":"ack",
            "session_id":session_id,
            "event_id":event_id,
            "transport_event_id":transport_event_id
        });
        runtime.block_on(channel.send(serde_json::to_string(&frame)?.as_bytes()))?;
        let journaled = session.mark_transport_ack_sent(&transport_event_id)?;
        emit(json!({"type":"transport_ack_replayed","event_id":event_id,
            "transport_event_id":transport_event_id,"journaled":journaled}));
        sent += 1;
    }
    Ok(sent)
}

fn validate_link_url(url: &str, require_wss: bool) -> Result<(), &'static str> {
    let (scheme, authority) = if let Some(rest) = url.strip_prefix("wss://") {
        ("wss", rest.split('/').next().unwrap_or(""))
    } else if let Some(rest) = url.strip_prefix("ws://") {
        ("ws", rest.split('/').next().unwrap_or(""))
    } else {
        return Err("LINK URL must use ws:// or wss://");
    };
    if authority.is_empty() || authority.contains(char::is_whitespace) {
        return Err("LINK URL must include a valid host");
    }
    if require_wss && scheme != "wss" {
        return Err("SUCP_REQUIRE_WSS is enabled; LINK URL must use wss://");
    }
    Ok(())
}

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<String> = std::env::args().collect();
    if args.len()!=8 {
        return Err("usage: sucp-link-peer <ws-url> <room> <conversation-id> <peer-device> <peer-fingerprint> <own-device> <name>".into());
    }
    let (url,room,conversation,peer_device,peer_fingerprint,device,name)=
        (&args[1],&args[2],&args[3],&args[4],&args[5],&args[6],&args[7]);
    let require_wss = std::env::var("SUCP_REQUIRE_WSS")
        .map(|value| matches!(value.as_str(), "1" | "true" | "TRUE"))
        .unwrap_or(false);
    validate_link_url(url, require_wss)?;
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
    // WebRTC ICE/DTLS/SCTP timers and callbacks must continue progressing
    // while the synchronous LINK socket loop is waiting for its next frame.
    // A current-thread runtime would stop polling those background tasks between
    // block_on calls and can strand an otherwise valid relay candidate pair.
    let async_runtime=tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?;
    let mut native_webrtc: Option<WebRtcDataChannel>=None;
    let mut webrtc_offer_sent=false;
    let mut pending_ice: VecDeque<RTCIceCandidateInit> = VecDeque::new();
    // Trickle ICE may arrive before the remote SDP answer. Do not feed candidates
    // to webrtc-rs until set_remote_description has completed.
    let mut remote_description_ready = false;
    send(&mut socket,json!({"type":"join","room":room,"name":name,"needs":{}}))?;
    let mut own_link_id=String::new();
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
    // A short socket timeout lets the single owner of DurableLinkSession service
    // both LINK and WebRTC events without sharing SQLite across callback threads.
    set_read_timeout(&mut socket)?;
    loop {
        if let Some(channel)=native_webrtc.as_mut() {
            loop {
                match channel.try_next_event() {
                    Ok(WebRtcEvent::Data(bytes)) => handle_native_data(&bytes,&mut link,channel,&async_runtime)?,
                    Ok(WebRtcEvent::DataChannelOpen) => emit(json!({"type":"webrtc_datachannel_open"})),
                    Ok(WebRtcEvent::DataChannelClosed) => emit(json!({"type":"webrtc_datachannel_closed"})),
                    Ok(WebRtcEvent::IceConnectionState(state)) => emit(json!({"type":"webrtc_ice_state","state":state})),
                    Ok(WebRtcEvent::PeerConnectionState(state)) => emit(json!({"type":"webrtc_peer_state","state":state})),
                    Ok(WebRtcEvent::IceGatheringState(state)) => emit(json!({"type":"webrtc_gathering_state","state":state})),
                    Ok(WebRtcEvent::IceCandidate(candidate)) => {
                        let candidate_text=candidate.candidate.clone();
                        emit(json!({"type":"webrtc_local_candidate","candidate":candidate_text}));
                        if let Some(route)=peer_link_id.as_ref() {
                            send(&mut socket,json!({"type":"signal","to":route,"payload":{"sucpRtc":{"kind":"ice","candidate":candidate}}}))?;
                        }
                    }
                    Err(tokio::sync::mpsc::error::TryRecvError::Empty) => break,
                    Err(tokio::sync::mpsc::error::TryRecvError::Disconnected) => break,
                }
            }
        }
        if let Some(channel)=native_webrtc.as_ref() {
            flush_pending_transport_acks(&mut link, channel, &async_runtime)?;
        }
        // Queue only after the authenticated SUCP session is active. This
        // lives in the main pump (not the handshake-message handler): ICE/SCTP
        // opens asynchronously after the final handshake signal, and no further
        // LINK signal is guaranteed to arrive to wake that handler.
        if !sent_record && link.as_ref().is_some_and(|session| session.active()) {
            let crash_before_send = std::env::var("SUCP_CRASH_BEFORE_SEND").as_deref()==Ok("1");
            let crash_after_queue = std::env::var("SUCP_CRASH_AFTER_QUEUE").as_deref()==Ok("1");
            if crash_before_send || !crash_after_queue || native_webrtc.as_ref().is_some_and(|channel| channel.is_open()) {
                let session=link.as_mut().ok_or("active SUCP session missing")?;
                let plaintext=b"Rust client over real LINK";
                // The logical identity is created once and persisted with the
                // durable outbox metadata. Every later ciphertext attempt reuses
                // this ID, commitment and Ed25519 proof.
                let logical_message_id=format!("evt_{}",random_url(20));
                let content_commitment=format!("sha256:{:x}",Sha256::digest(plaintext));
                let identity_proof=create_identity_commitment_proof(
                    &seed,&logical_message_id,conversation,&account,device,"message",&content_commitment,&[]
                )?;
                let metadata=json!({
                    "conversation_id":conversation,
                    "event_id":logical_message_id,
                    "logical_message_id":logical_message_id,
                    "sender_account":account,
                    "sender_device":device,
                    "scope":{"kind":"group","group_id":conversation,"epoch":0},
                    "event_type":"message","content_type":"text/plain; charset=utf-8",
                    "content_commitment":content_commitment,
                    "causal_parent_ids":[],
                    "identity_proof":identity_proof,
                    "created_at":now_ms()
                });
                let record=session.queue_for_send(metadata,plaintext)?;
                let event_id=record["event_id"].clone();
                if crash_before_send {
                    emit(json!({"type":"logical_queued","event_id":event_id,
                        "ciphertext":record["ciphertext"],"nonce":record["nonce"],"session_id":record["session_id"]}));
                    // The parent test process SIGKILLs this process at the
                    // durable-queue / pre-network-send boundary.
                    sent_record=true;
                } else if crash_after_queue {
                    emit(json!({"type":"logical_queued","event_id":event_id,
                        "ciphertext":record["ciphertext"],"nonce":record["nonce"],"session_id":record["session_id"]}));
                    let channel=native_webrtc.as_ref().filter(|channel| channel.is_open())
                        .ok_or("crash-recovery fault injection requires an open P2P DataChannel")?;
                    async_runtime.block_on(channel.send_sucp_record(&record))?;
                    emit(json!({"type":"logical_p2p_sent","event_id":event_id}));
                    sent_record=true;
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
                    let own_fingerprint=publish_key_package(&mut socket,conversation,&account,device,&own_link_id,&seed,name)?;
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
                            if !webrtc_offer_sent {
                                if native_webrtc.is_none() {
                                    native_webrtc=Some(async_runtime.block_on(WebRtcDataChannel::new())?);
                                }
                                let offer=async_runtime.block_on(native_webrtc.as_ref().unwrap().create_offer_channel())?;
                                send(&mut socket,json!({"type":"signal","to":route,"payload":{"sucpRtc":{"kind":"offer","description":offer}}}))?;
                                webrtc_offer_sent=true;
                                emit(json!({"type":"webrtc_offer_sent","to":route}));
                            }
                            // A sync response may have arrived before the new handshake
                            // became active. Re-request after activation so deferred
                            // old-session Relay records are retried against this session
                            // (and durable inbox deduplication can suppress committed IDs).
                            if !sync_requested {
                                send(&mut socket,json!({"type":"sucp:sync","conversation_id":conversation,"after":0,"limit":100}))?;
                                sync_requested=true;
                                emit(json!({"type":"recovery_sync_requested","session_id":active_session}));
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
                if value["duplicate"]==true && sent_record && !reconnecting {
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


#[cfg(test)]
mod link_url_tests {
    use super::validate_link_url;

    #[test]
    fn accepts_secure_websocket_url_when_wss_is_required() {
        assert!(validate_link_url("wss://relay.example.test/link", true).is_ok());
    }

    #[test]
    fn rejects_plain_websocket_url_when_wss_is_required() {
        assert_eq!(
            validate_link_url("ws://127.0.0.1:8787/link", true),
            Err("SUCP_REQUIRE_WSS is enabled; LINK URL must use wss://")
        );
    }

    #[test]
    fn permits_plain_websocket_for_local_development_when_not_required() {
        assert!(validate_link_url("ws://127.0.0.1:8787/link", false).is_ok());
    }

    #[test]
    fn rejects_unknown_schemes_and_missing_hosts() {
        assert!(validate_link_url("https://relay.example.test/link", false).is_err());
        assert!(validate_link_url("wss:///link", false).is_err());
    }
}
