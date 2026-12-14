import crypto from "node:crypto";

/**
 * Logical lifecycle for a peer-to-peer WebRTC call (no SIP dependency).
 * The ledger is the source of durable history; hub.broadcast is only live delivery.
 */
export function createWebRTCCallLifecycle({ ledger, hub }) {
  if (!ledger?.append || !ledger?.replay) throw new TypeError("durable room evidence ledger required");
  if (!hub?.broadcast) throw new TypeError("room event broadcaster required");
  const calls = new Map();

  // Rebuild non-terminal calls from the durable journal. A process restart
  // must not erase the active logical call or allow a second CALL_STARTED.
  for (const event of ledger.replayAll().filter(item => item.type === "call-evidence")) {
    const evidence = event.payload;
    if (!evidence?.logicalCallId || !evidence?.sessionId || !evidence?.participants) continue;
    if (evidence.status === "CALL_ENDED" || evidence.status === "CALL_FAILED") {
      calls.delete(evidence.logicalCallId);
      continue;
    }
    const current = calls.get(evidence.logicalCallId) || {
      roomId: event.roomId,
      logicalCallId: evidence.logicalCallId,
      sessionId: evidence.sessionId,
      participants: [...evidence.participants],
      state: "RINGING",
      terminal: false
    };
    if (evidence.status === "MEDIA_CONNECTED") current.state = "CONNECTED";
    calls.set(evidence.logicalCallId, current);
  }

  function emit(call, status, detail = {}) {
    const payload = {
      messageId: call.logicalCallId,
      logicalCallId: call.logicalCallId,
      channel: "webrtc",
      sessionId: call.sessionId,
      status,
      participants: [...call.participants],
      observedAt: Date.now(),
      ...detail
    };
    const event = ledger.append(call.roomId, "call-evidence", payload);
    hub.broadcast(call.roomId, { type: "call-evidence", evidence: { ...payload, eventId: event.eventId } });
    return payload;
  }

  function start({ roomId, initiatorId, recipientId, logicalCallId = crypto.randomUUID(), sessionId = crypto.randomUUID() }) {
    if (!roomId || !initiatorId || !recipientId || initiatorId === recipientId) throw new TypeError("roomId and two distinct participants are required");
    const existing = calls.get(logicalCallId);
    if (existing) return { ...existing, duplicate: true };
    const call = { roomId, logicalCallId, sessionId, participants: [initiatorId, recipientId], state: "RINGING", terminal: false };
    calls.set(logicalCallId, call);
    emit(call, "CALL_STARTED");
    return { ...call };
  }

  function connected(logicalCallId, participantId) {
    const call = calls.get(logicalCallId);
    if (!call || call.terminal || !call.participants.includes(participantId)) return false;
    if (call.state === "CONNECTED") return false;
    call.state = "CONNECTED";
    emit(call, "MEDIA_CONNECTED", { participantId });
    return true;
  }

  function end(logicalCallId, participantId, reason = "peer-closed") {
    const call = calls.get(logicalCallId);
    if (!call || call.terminal || !call.participants.includes(participantId)) return false;
    call.terminal = true;
    call.state = "ENDED";
    emit(call, "CALL_ENDED", { participantId, reason });
    calls.delete(logicalCallId);
    return true;
  }

  function signal(logicalCallId, participantId, kind, data) {
    const call = calls.get(logicalCallId);
    if (!call || call.terminal || !call.participants.includes(participantId)) return false;
    if (!["OFFER", "ANSWER", "ICE_CANDIDATE"].includes(kind)) return false;
    const serialized = JSON.stringify(data ?? {});
    if (serialized.length > 32_000) return false;
    emit(call, `SIGNAL_${kind}`, { participantId, data });
    return true;
  }

  function replay(roomId) {
    return ledger.replay(roomId).filter(event => event.type === "call-evidence").map(event => ({ ...event.payload }));
  }

  return { start, connected, signal, end, replay, active: roomId => [...calls.values()].filter(c => c.roomId === roomId).map(c => ({ ...c })) };
}
