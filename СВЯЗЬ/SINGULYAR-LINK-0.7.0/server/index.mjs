import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { loadBridges } from "./bridges/index.mjs";
import { listPlatforms, buildInvitesFromCatalog, catalogMeta } from "./catalog/index.mjs";
import { createSUCPStore } from "./sucp/store.mjs";
import { createRoomEvidenceLedger } from "./evidence-ledger.mjs";
import { createWebRTCCallLifecycle } from "./webrtc-call-lifecycle.mjs";
import { createDeviceManifestRegistry, createDeviceManifestReplicator, manifestDigest } from "./sucp/device-manifest.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOM_RE = /^[A-Z0-9_-]{6,32}$/;
/* 0.5.3: сигналы для не-читающих (пиктограммы AAC-практики) — water/hurt/here/danger
   прошли через ту же арену: чистка, лимиты, история. */
const NUDGES = new Set(["wait", "ok", "love", "call", "urgent", "water", "hurt", "here", "danger"]);
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml"
};

function acquireSUCPMailboxLock(storePath) {
  const directory = path.dirname(storePath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lockPath = `${storePath}.lock`;
  const token = crypto.randomUUID();
  let fd;
  try {
    fd = fs.openSync(lockPath, "wx", 0o600);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    let owner = "owner metadata unavailable";
    try {
      const metadata = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      owner = `pid=${metadata.pid || "?"}, host=${metadata.hostname || "?"}, since=${metadata.startedAt || "?"}`;
      // Reclaim only a lock whose owner is provably on this host and no longer
      // exists. Unknown/remote owners fail closed: PID values are host-local.
      const lockStat = fs.statSync(lockPath);
      const sameHost = metadata.hostname === os.hostname();
      const validPid = Number.isSafeInteger(metadata.pid) && metadata.pid > 0;
      let ownerAlive = true;
      if (sameHost && validPid) {
        try { process.kill(metadata.pid, 0); }
        catch (probeError) {
          if (probeError.code === "ESRCH") ownerAlive = false;
          else if (probeError.code === "EPERM") ownerAlive = true;
          else throw probeError;
        }
      }
      if (sameHost && validPid && !ownerAlive) {
        // Recheck the inode before unlinking so a concurrent replacement lock
        // is never removed by a process that observed the previous stale file.
        const current = fs.statSync(lockPath);
        if (current.dev === lockStat.dev && current.ino === lockStat.ino) {
          fs.unlinkSync(lockPath);
          const dirFd = fs.openSync(directory, "r");
          try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
          fd = fs.openSync(lockPath, "wx", 0o600);
        }
      }
    } catch (recoveryError) {
      if (recoveryError.code !== "ENOENT") throw recoveryError;
    }
    if (fd === undefined) {
      throw new Error(`SUCP mailbox already has a live or unverifiable writer lock (${owner}). Refusing unsafe lock reclamation at ${lockPath}`);
    }
  }
  try {
    fs.writeFileSync(fd, JSON.stringify({
      pid: process.pid,
      hostname: os.hostname(),
      startedAt: new Date().toISOString(),
      token
    }));
    fs.fsyncSync(fd);
    const dirFd = fs.openSync(directory, "r");
    try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
  } catch (error) {
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(lockPath); } catch {}
    throw error;
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      const metadata = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      if (metadata.token === token) {
        fs.unlinkSync(lockPath);
        const dirFd = fs.openSync(directory, "r");
        try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    } finally {
      try { fs.closeSync(fd); } catch {}
    }
  };
}

export function createApp({ publicDir = path.join(HERE, "../public"), env = process.env, bridgesConfig, sucpStorePath = env.SUCP_STORE_PATH || null } = {}) {
  const MAX_ROOM = Number(env.MAX_ROOM_SIZE || 12);
  if (env.NODE_ENV === "production" && !sucpStorePath) {
    throw new Error("SUCP_STORE_PATH is required in production; refusing a memory-only SUCP mailbox");
  }
  if (env.NODE_ENV === "production" && !env.SUCP_STORE_KEY) {
    throw new Error("SUCP_STORE_KEY is required in production; refusing an unencrypted SUCP mailbox snapshot");
  }
  const releaseSUCPMailboxLock = env.NODE_ENV === "production"
    ? acquireSUCPMailboxLock(sucpStorePath)
    : () => {};
  const HISTORY = 60;
  const evidenceLedger = createRoomEvidenceLedger({
    filePath: env.ROOM_EVIDENCE_LEDGER_PATH || (env.NODE_ENV === "production" && sucpStorePath ? `${sucpStorePath}.room-evidence.jsonl` : null)
  });
  const rooms = new Map();   // id -> { id, members:Map<id,ws>, history:[], touched }
  const clients = new Map(); // ws -> client
  let sucp;
  let manifestReplicator = null;
  let deviceRegistry = null;
  try {
    const trustedAccountRootKeys = env.SUCP_TRUSTED_ACCOUNT_ROOT_KEYS ? JSON.parse(env.SUCP_TRUSTED_ACCOUNT_ROOT_KEYS) : {};
    const deviceManifests = env.SUCP_ACCOUNT_DEVICE_MANIFESTS ? JSON.parse(env.SUCP_ACCOUNT_DEVICE_MANIFESTS) : [];
    deviceRegistry = createDeviceManifestRegistry({ trustedAccountRootKeys, manifests: deviceManifests, historyFilePath: env.SUCP_DEVICE_MANIFEST_HISTORY_PATH || (env.NODE_ENV === "production" && sucpStorePath ? `${sucpStorePath}.device-manifests` : null), encryptionKey: env.SUCP_STORE_KEY || null, crashAt: env.SUCP_MANIFEST_CRASH_AT || null });
    const replicationPeers = env.SUCP_MANIFEST_REPLICATION_PEERS ? JSON.parse(env.SUCP_MANIFEST_REPLICATION_PEERS) : [];
    if (!Array.isArray(replicationPeers) || replicationPeers.some(peer => typeof peer !== "string")) {
      throw new Error("SUCP_MANIFEST_REPLICATION_PEERS must be a JSON array of URLs");
    }
    manifestReplicator = replicationPeers.length
      ? createDeviceManifestReplicator({ registry: deviceRegistry, peers: replicationPeers, token: env.SUCP_MANIFEST_REPLICATION_TOKEN || "" })
      : null;
    sucp = createSUCPStore({
      maxPerConversation: Number(env.SUCP_MAX_EVENTS || 500),
      maxConversations: Number(env.SUCP_MAX_CONVERSATIONS || 10_000),
      maxTotalEvents: Number(env.SUCP_MAX_TOTAL_EVENTS || 10_000),
      maxTotalCiphertextBytes: Number(env.SUCP_MAX_CIPHERTEXT_BYTES || 536_870_912),
      retentionMs: Number(env.SUCP_RETENTION_MS || 2_592_000_000),
      encryptionKey: env.SUCP_STORE_KEY || null,
      filePath: sucpStorePath,
      resolveTrustedDevice: deviceRegistry.resolveTrustedDevice
    });
  } catch (error) {
    releaseSUCPMailboxLock();
    throw error;
  }
  const sucpRooms = new Map(); // conversation_id -> joined LINK room (routing scope only)

  const iceServers = [{ urls: env.STUN_URL || "stun:stun.l.google.com:19302" }];
  if (env.TURN_URL) iceServers.push({ urls: env.TURN_URL.split(","), username: env.TURN_USER, credential: env.TURN_PASS });

  const getRoom = id => {
    let r = rooms.get(id);
    if (!r) {
      r = { id, members: new Map(), history: [], evidence: [], messageAcks: [], touched: Date.now() };
      for (const event of evidenceLedger.replay(id)) {
        if (event.type === "chat") r.history.push(event.payload);
        else if (event.type === "channel-evidence" || event.type === "call-evidence") r.evidence.push(event.payload);
        else if (event.type === "message-ack") r.messageAcks.push({ ...event.payload, eventId: event.eventId });
      }
      r.history = r.history.slice(-HISTORY);
      rooms.set(id, r);
    }
    r.touched = Date.now();
    return r;
  };
  const send = (ws, v) => { if (ws.readyState === 1) ws.send(JSON.stringify(v)); };
  const broadcast = (room, v, except = null) => { for (const [id, ws] of room.members) if (id !== except) send(ws, v); };
  const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
  const peerInfo = c => ({ id: c.id, name: c.name, needs: c.needs });
  const normNeeds = n => ({ captions: !!n?.captions, speak: !!n?.speak, large: !!n?.large });

  let bridges = [];
  const hub = {
    members: roomId => [...(rooms.get(roomId)?.members.keys() || [])],
    evidence: roomId => getRoom(roomId).evidence.map(item => ({ ...item })),
    sendTo(roomId, memberId, v) { const ws = rooms.get(roomId)?.members.get(memberId); if (ws) send(ws, v); },
    broadcast(roomId, v) {
      const r = getRoom(roomId);
      if (v?.type === "channel-evidence" && v.evidence) {
        const event = evidenceLedger.append(roomId, "channel-evidence", v.evidence);
        if (!r.evidence.some(item => item.eventId === event.eventId)) r.evidence.push({ ...v.evidence, eventId: event.eventId });
      }
      broadcast(r, v);
    },
    // Сообщение в комнату (из браузера или из моста)
    post(roomId, { id = null, from = null, name, text, kind = "text", via = null, externalId = null, senderDevice = null, senderPublicKey = null, senderSignature = null, suppressBridgeFanout = false }) {
      const room = getRoom(roomId);
      const logicalId = id || crypto.randomUUID();
      const normalizedText = clean(text, 2000);
      // A logical message ID is an idempotency key. Identical retries return the
      // original durable record; reusing the key for different content fails closed.
      const byLogicalId = evidenceLedger.replay(roomId)
        .find(event => event.type === "chat" && event.payload?.id === logicalId)?.payload
        || room.history.find(item => item.id === logicalId);
      if (byLogicalId) {
        const sameSender = senderDevice
          ? byLogicalId.senderDevice === senderDevice
          : byLogicalId.from === from;
        const sameContent = byLogicalId.text === normalizedText && byLogicalId.kind === kind &&
          byLogicalId.via === via && sameSender;
        return sameContent ? byLogicalId : null;
      }
      if (externalId && via) {
        const existing = room.history.find(item => item.via === via && item.externalId === String(externalId));
        if (existing) return existing;
      }
      const msg = { id: logicalId, from, senderDevice, senderPublicKey, senderSignature, name: clean(name, 48) || "Гость", text: normalizedText, kind, via, externalId: externalId == null ? null : String(externalId), at: Date.now() };
      if (!msg.text) return null;
      evidenceLedger.append(roomId, "chat", msg);
      room.history.push(msg);
      if (room.history.length > HISTORY) room.history.shift();
      broadcast(room, { type: "chat", msg });
      if (!suppressBridgeFanout) for (const b of bridges) { try { b.onRoomMessage?.(roomId, msg); } catch {} }
      return msg;
    }
  };

  const webRTCCalls = createWebRTCCallLifecycle({ ledger: evidenceLedger, hub });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), vibrate=(self)");
    const wsConnectSources = env.NODE_ENV === "production" ? "'self' wss:" : "'self' ws: wss:";
    // Hash-pin the three reviewed inline scripts in index.html. WebKit enforces
    // default-src for inline scripts when script-src is absent; the explicit
    // allowlist keeps strict CSP while allowing those exact static scripts.
    const inlineScriptHashes = ["'sha256-g4gJcvmd5SyTPt1xejFAfddHjAZq1WrNJ/P0ihhA7+8='","'sha256-om1Ihh+A24tFhCpj1AkT3xsM/so/iUnjTsLMMKajdgA='","'sha256-YUGqsZyZiFzZ64zgw9kNn9eBCL6DWb++nbpxm/2GN3g='"];
    res.setHeader("Content-Security-Policy",
      `default-src 'self'; script-src 'self' ${inlineScriptHashes.join(" ")}; img-src 'self' data:; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; connect-src ${wsConnectSources}; frame-ancestors 'none'`);
    if (env.NODE_ENV === "production") res.setHeader("Strict-Transport-Security", "max-age=31536000");

    if (url.pathname === "/internal/sucp/manifest-conflicts" && (req.method === "GET" || req.method === "POST")) {
      const expectedToken = env.SUCP_MANIFEST_REPLICATION_TOKEN || "";
      const suppliedToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      const aa = Buffer.from(expectedToken), bb = Buffer.from(suppliedToken);
      if (!aa.length || aa.length !== bb.length || !crypto.timingSafeEqual(aa, bb)) { res.writeHead(expectedToken ? 401 : 503); return res.end(JSON.stringify({ error: "replication authentication required" })); }
    }
    if (url.pathname === "/internal/sucp/manifest-conflicts" && req.method === "GET") {
      const accountId = url.searchParams.get("account_id") || "";
      if (!accountId || accountId.length > 128) { res.writeHead(400); return res.end(JSON.stringify({ error: "account_id is required" })); }
      res.writeHead(200, { "content-type": MIME[".json"], "cache-control": "no-store" });
      return res.end(JSON.stringify({ account_id: accountId, conflicts: deviceRegistry.getConflicts(accountId) }));
    }
    if (url.pathname === "/internal/sucp/manifest-conflicts" && req.method === "POST") {
      let body = "";
      req.on("data", chunk => { body += chunk.toString("utf8"); if (Buffer.byteLength(body, "utf8") > 1_000_000) { res.writeHead(413); res.end(); req.destroy(); } });
      req.on("end", () => {
        if (res.writableEnded) return;
        try { const result = deviceRegistry.importConflict(JSON.parse(body)); res.writeHead(200, { "content-type": MIME[".json"] }); res.end(JSON.stringify({ ok: true, id: result.id, duplicate: result.duplicate })); }
        catch (error) { res.writeHead(403, { "content-type": MIME[".json"] }); res.end(JSON.stringify({ error: error.message })); }
      });
      return;
    }
    if (url.pathname === "/internal/sucp/device-manifests" && (req.method === "GET" || req.method === "POST")) {
      const expectedToken = env.SUCP_MANIFEST_REPLICATION_TOKEN || "";
      const suppliedToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      const expectedBytes = Buffer.from(expectedToken);
      const suppliedBytes = Buffer.from(suppliedToken);
      const authorized = expectedBytes.length > 0 && expectedBytes.length === suppliedBytes.length &&
        crypto.timingSafeEqual(expectedBytes, suppliedBytes);
      if (!authorized) {
        res.writeHead(expectedToken ? 401 : 503, { "content-type": MIME[".json"], "cache-control": "no-store" });
        return res.end(JSON.stringify({ error: expectedToken ? "relay replication authentication required" : "relay replication is not configured" }));
      }
    }
    if (url.pathname === "/internal/sucp/device-manifests" && req.method === "GET") {
      const accountId = url.searchParams.get("account_id") || "";
      if (!accountId || accountId.length > 128) {
        res.writeHead(400, { "content-type": MIME[".json"], "cache-control": "no-store" });
        return res.end(JSON.stringify({ error: "account_id is required" }));
      }
      const history = deviceRegistry.getHistory(accountId);
      res.writeHead(200, { "content-type": MIME[".json"], "cache-control": "no-store" });
      return res.end(JSON.stringify({ account_id: accountId, manifests: history,
        latest_version: history.length ? history[history.length - 1].manifest_version : null,
        latest_hash: history.length ? manifestDigest(history[history.length - 1]) : null }));
    }
    if (url.pathname === "/internal/sucp/device-manifests" && req.method === "POST") {
      let body = "";
      req.on("data", chunk => {
        body += chunk.toString("utf8");
        if (Buffer.byteLength(body, "utf8") > 65_536) {
          res.writeHead(413, { "content-type": MIME[".json"] });
          res.end(JSON.stringify({ error: "manifest update too large" }));
          req.destroy();
        }
      });
      req.on("end", () => {
        if (res.writableEnded) return;
        try {
          const manifest = JSON.parse(body);
          const result = deviceRegistry.appendManifest(manifest);
          res.writeHead(200, { "content-type": MIME[".json"], "cache-control": "no-store" });
          res.end(JSON.stringify(result));
        } catch (error) {
          res.writeHead(403, { "content-type": MIME[".json"], "cache-control": "no-store" });
          res.end(JSON.stringify({ error: error.message }));
        }
      });
      return;
    }
    if (url.pathname === "/health") {
      res.writeHead(200, { "content-type": MIME[".json"] });
      return res.end(JSON.stringify({ status: "ok", rooms: rooms.size, clients: clients.size }));
    }
    if (url.pathname === "/config") {
      res.writeHead(200, { "content-type": MIME[".json"], "cache-control": "no-store" });
      return res.end(JSON.stringify({ iceServers, bridges: bridges.map(b => b.type) }));
    }
    if (url.pathname === "/api/platforms") {
      res.writeHead(200, { "content-type": MIME[".json"], "cache-control": "no-store" });
      const tier = url.searchParams.get("tier");
      return res.end(JSON.stringify({ meta: catalogMeta(), platforms: listPlatforms(tier ? { tier } : {}) }));
    }
    if (url.pathname === "/api/invites") {
      const room = (url.searchParams.get("room") || "").toUpperCase();
      const name = url.searchParams.get("name") || "семья";
      const base = `${url.protocol}//${url.host}`;
      const joinUrl = `${base}/?room=${encodeURIComponent(room)}`;
      res.writeHead(200, { "content-type": MIME[".json"], "cache-control": "no-store" });
      return res.end(JSON.stringify({ room, joinUrl, invites: buildInvitesFromCatalog({ room, joinUrl, familyName: name }) }));
    }

    for (const b of bridges) { if (b.http?.(req, res, url)) return; }

    let p = decodeURIComponent(url.pathname);
    if (p === "/") p = "/index.html";
    const file = path.join(publicDir, path.normalize(p));
    if (!file.startsWith(publicDir + path.sep)) { res.writeHead(403); return res.end("Forbidden"); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); return res.end("Not found"); }
      res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": "no-cache" });
      res.end(data);
    });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });
  server.on("upgrade", (req, socket, head) => {
    if (new URL(req.url, "http://x").pathname !== "/ws") return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws));
  });

  const membersChanged = roomId => { const ids = hub.members(roomId); for (const b of bridges) { try { b.onMembers?.(roomId, ids); } catch {} } };

  function leave(ws) {
    const c = clients.get(ws);
    if (!c) return;
    for (const call of webRTCCalls.active(c.room)) {
      if (call.participants.includes(c.id)) webRTCCalls.end(call.logicalCallId, c.id, "signaling-disconnected");
    }
    clients.delete(ws);
    const room = c.room && rooms.get(c.room);
    if (room) {
      room.members.delete(c.id);
      room.touched = Date.now();
      broadcast(room, { type: "peer-left", id: c.id, name: c.name });
      membersChanged(c.room);
    }
  }

  wss.on("connection", ws => {
    const c = {
      id: crypto.randomUUID(), room: null, name: "Гость", needs: normNeeds(),
      t0: Date.now(), n: 0, chatT0: Date.now(), chatN: 0, alive: true,
      sucpPublishT0: Date.now(), sucpPublishN: 0, sucpSyncT0: Date.now(), sucpSyncN: 0
    };
    clients.set(ws, c);
    send(ws, { type: "welcome", id: c.id });
    ws.on("pong", () => { c.alive = true; });

    ws.on("message", raw => {
      const now = Date.now();
      if (now - c.t0 > 10_000) { c.t0 = now; c.n = 0; }
      if (++c.n > 400) return ws.close(1008, "rate");
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return send(ws, { type: "error", message: "bad json" }); }
      const room = c.room && rooms.get(c.room);

      switch (m.type) {
        case "sucp:publish": {
          if (now - c.sucpPublishT0 >= 10_000) { c.sucpPublishT0 = now; c.sucpPublishN = 0; }
          if (++c.sucpPublishN > 20) return send(ws, { type: "sucp:error", event_id: m.envelope?.event_id, error: "publish rate limit" });
          if (!room) return send(ws, { type: "sucp:error", event_id: m.envelope?.event_id, error: "client has not joined a relay room" });
          const conversationId = String(m.envelope?.conversation_id || "");
          const persistentBinding = sucp.getRoom(conversationId);
          const ephemeralBinding = sucpRooms.get(conversationId);
          const boundRoom = persistentBinding || ephemeralBinding;
          if (boundRoom && boundRoom !== c.room) return send(ws, { type: "sucp:error", event_id: m.envelope?.event_id, error: "conversation room mismatch" });
          if (sucp.validateEnvelope(m.envelope)) return send(ws, { type: "sucp:error", event_id: m.envelope?.event_id, error: sucp.validateEnvelope(m.envelope) });
          const createdBinding = !persistentBinding;
          if (!sucp.bindRoom(conversationId, c.room)) return send(ws, { type: "sucp:error", event_id: m.envelope?.event_id, error: "conversation room binding failed" });
          const result = sucp.publish(m.envelope);
          if (!result.ok) {
            if (createdBinding) sucp.unbindRoom(conversationId, c.room);
            return send(ws, { type: "sucp:error", event_id: m.envelope?.event_id, error: result.error });
          }
          sucpRooms.set(conversationId, c.room);
          // Relay opaque ciphertext only; never decode or append it to legacy plaintext history.
          if (!result.duplicate) broadcast(room, { type: "sucp:event", cursor: result.cursor, envelope: m.envelope }, c.id);
          return send(ws, { type: "sucp:accepted", event_id: m.envelope.event_id, cursor: result.cursor, duplicate: result.duplicate });
        }
        case "sucp:sync": {
          if (now - c.sucpSyncT0 >= 10_000) { c.sucpSyncT0 = now; c.sucpSyncN = 0; }
          if (++c.sucpSyncN > 20) return send(ws, { type: "sucp:error", error: "sync rate limit" });
          if (!room) return;
          const conversationId = String(m.conversation_id || "");
          const boundRoom = sucp.getRoom(conversationId) || sucpRooms.get(conversationId);
          if (boundRoom !== c.room) return send(ws, { type: "sucp:error", error: "conversation not available in this room" });
          const events = sucp.sync(conversationId, m.after || 0, m.limit || 100);
          return send(ws, { type: "sucp:sync-result", conversation_id: conversationId, events });
        }
        case "join": {
          if (c.room) return send(ws, { type: "error", message: "already joined" });
          const id = clean(m.room, 40).toUpperCase();
          if (!ROOM_RE.test(id)) return send(ws, { type: "error", message: "Неверный код пространства" });
          const r = getRoom(id);
          if (r.members.size >= MAX_ROOM) return send(ws, { type: "error", message: "Пространство заполнено" });
          c.room = id; c.name = clean(m.name, 48) || "Гость"; c.needs = normNeeds(m.needs);
          const peers = [...r.members.keys()].map(pid => peerInfo([...clients.values()].find(x => x.id === pid)));
          r.members.set(c.id, ws);
          send(ws, { type: "joined", room: id, id: c.id, peers, history: r.history, evidence: r.evidence, messageAcks: r.messageAcks, bridges: bridges.map(b => b.type), calls: [...webRTCCalls.active(id), ...bridges.flatMap(b => b.activeCalls?.() || [])] });
          broadcast(r, { type: "peer-joined", peer: peerInfo(c) }, c.id);
          membersChanged(id);
          return;
        }
        case "profile":
          if (!room) return;
          c.needs = normNeeds(m.needs);
          if (m.name) c.name = clean(m.name, 48) || c.name;
          return broadcast(room, { type: "peer-updated", peer: peerInfo(c) });
        case "webrtc:call": {
          if (!room) return;
          const to = String(m.to || "");
          if (!room.members.has(to) || to === c.id) return send(ws, { type: "webrtc:error", error: "recipient is not in this room" });
          const call = webRTCCalls.start({ roomId: c.room, initiatorId: c.id, recipientId: to });
          send(ws, { type: "webrtc:call-started", call });
          hub.sendTo(c.room, to, { type: "webrtc:incoming", call });
          return;
        }
        case "webrtc:offer":
        case "webrtc:answer":
        case "webrtc:ice": {
          if (!room) return;
          const id = String(m.logicalCallId || "");
          const call = webRTCCalls.active(c.room).find(item => item.logicalCallId === id);
          if (!call || !call.participants.includes(c.id)) return send(ws, { type: "webrtc:error", error: "unknown call or participant" });
          const kind = m.type === "webrtc:offer" ? "OFFER" : m.type === "webrtc:answer" ? "ANSWER" : "ICE_CANDIDATE";
          const target = call.participants.find(id => id !== c.id);
          if (!webRTCCalls.signal(id, c.id, kind, m.data)) return send(ws, { type: "webrtc:error", error: "invalid or oversized signaling payload" });
          hub.sendTo(c.room, target, { type: m.type, logicalCallId: id, from: c.id, data: m.data });
          return;
        }
        case "webrtc:connected": {
          if (!room) return;
          if (!webRTCCalls.connected(String(m.logicalCallId || ""), c.id)) return send(ws, { type: "webrtc:error", error: "call cannot transition to connected" });
          return;
        }
        case "webrtc:end": {
          if (!room) return;
          const ended = webRTCCalls.end(String(m.logicalCallId || ""), c.id, clean(m.reason || "user-ended", 80));
          return send(ws, { type: "webrtc:end-result", ended });
        }
        case "signal": {
          if (!room) return;
          const to = String(m.to || "");
          if (to.startsWith("bridge:")) { for (const b of bridges) { try { b.onSignal?.(c.room, c.id, to, m.payload || {}); } catch {} } return; }
          const t = room.members.get(to);
          if (t && t !== ws) send(t, { type: "signal", from: c.id, payload: m.payload });
          return;
        }
        case "chat": {
          if (!room) return;
          if (now - c.chatT0 > 10_000) { c.chatT0 = now; c.chatN = 0; }
          if (++c.chatN > 20) return send(ws, { type: "error", message: "Слишком часто" });
          const hasLogicalMessageId = typeof m.logicalMessageId === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(m.logicalMessageId);
          const signedDeviceMessagesRequired = env.NODE_ENV === "production" || env.REQUIRE_DEVICE_SIGNATURES === "true";
          // Signed device messages must carry the client's logical id so the
          // idempotency arbiter sees it. Legacy room clients (including the
          // speech path of the built-in UI) may omit it: synthesize a stable
          // server-side logical id instead of dropping the message.
          if (signedDeviceMessagesRequired && !hasLogicalMessageId) {
            return send(ws, { type: "message:rejected", reason: "invalid-logical-message-id" });
          }
          const logicalMessageId = hasLogicalMessageId ? m.logicalMessageId : "srv_" + crypto.randomUUID();
          if (signedDeviceMessagesRequired && m.deviceMessage?.protocol !== "SINGULYAR-DEVICE-MESSAGE-1") {
            return send(ws, { type: "message:rejected", logicalMessageId, reason: "device-signature-required" });
          }
          let deviceProof = null;
          if (m.deviceMessage?.protocol === "SINGULYAR-DEVICE-MESSAGE-1") {
            const proof = m.deviceMessage;
            try {
              if (proof.logicalMessageId !== logicalMessageId || proof.text !== m.text || proof.text !== clean(proof.text, 2000) ||
                  proof.kind !== (m.kind === "speech" ? "speech" : "text") ||
                  typeof proof.deviceId !== "string" || typeof proof.publicKey !== "string" ||
                  typeof proof.signature !== "string") throw new Error("device proof fields mismatch");
              const publicKeyBytes = Buffer.from(proof.publicKey, "base64url");
              const deviceId = "dev_" + crypto.createHash("sha256").update(publicKeyBytes).digest("base64url");
              if (deviceId !== proof.deviceId) throw new Error("device key fingerprint mismatch");
              const key = crypto.createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: proof.publicKey }, format: "jwk" });
              const unsigned = { protocol: proof.protocol, logicalMessageId: proof.logicalMessageId, deviceId: proof.deviceId, publicKey: proof.publicKey, text: proof.text, kind: proof.kind };
              const valid = crypto.verify(null, Buffer.from(JSON.stringify(unsigned)), key, Buffer.from(proof.signature, "base64url"));
              if (!valid) throw new Error("device message signature invalid");
              if (env.NODE_ENV === "production") {
                const registered = deviceRegistry.getAccountIds().some(accountId => {
                  const trusted = deviceRegistry.resolveTrustedDevice(accountId, deviceId);
                  return trusted?.status === "active" && trusted.signingPublicKey?.x === proof.publicKey;
                });
                if (!registered) throw new Error("device is not registered or has been revoked");
              }
              deviceProof = { senderDevice: deviceId, senderPublicKey: proof.publicKey, senderSignature: proof.signature };
            } catch (error) {
              return send(ws, { type: "message:rejected", logicalMessageId, reason: "invalid-device-signature", detail: error.message });
            }
          }
          const payload = { id: logicalMessageId, from: c.id, name: c.name, text: m.text, kind: m.kind === "speech" ? "speech" : "text", ...(deviceProof || {}) };
          const prior = room.history.find(item => item.id === logicalMessageId);
          const msg = hub.post(c.room, payload);
          if (!msg) return send(ws, { type: "message:rejected", logicalMessageId, reason: prior ? "logical-id-content-conflict" : "empty-message" });
          // append() completed synchronously before hub.post returns: this receipt
          // acknowledges durable Relay journal acceptance, never human delivery.
          send(ws, { type: "message:relay-stored", logicalMessageId, durable: true, duplicate: !!prior, storedAt: msg.at });
          return;
        }
        case "message:human-ack": {
          if (!room) return;
          const logicalMessageId = typeof m.logicalMessageId === "string" ? m.logicalMessageId : "";
          const stage = m.stage;
          const proof = m.deviceAcknowledgement;
          const signedAcksRequired = env.NODE_ENV === "production" || env.REQUIRE_SIGNED_HUMAN_ACKS === "true";
          if (!logicalMessageId || !["acknowledged", "understood"].includes(stage) || (signedAcksRequired && !proof)) {
            return send(ws, { type: "message:ack-rejected", logicalMessageId, reason: "signed-acknowledgement-required" });
          }
          if (proof) {
            if (proof.protocol !== "SINGULYAR-HUMAN-ACK-1" || proof.logicalMessageId !== logicalMessageId ||
                proof.stage !== stage || typeof proof.eventId !== "string" || typeof proof.deviceId !== "string" ||
                typeof proof.publicKey !== "string" || typeof proof.signature !== "string" ||
                !Number.isSafeInteger(proof.createdAt) || proof.createdAt > Date.now() + 5 * 60_000) {
              return send(ws, { type: "message:ack-rejected", logicalMessageId, reason: "invalid-signed-acknowledgement" });
            }
            try {
              const publicKeyBytes = Buffer.from(proof.publicKey, "base64url");
              const deviceId = "dev_" + crypto.createHash("sha256").update(publicKeyBytes).digest("base64url");
              if (deviceId !== proof.deviceId) throw new Error("device key fingerprint mismatch");
              const key = crypto.createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: proof.publicKey }, format: "jwk" });
              const unsigned = { protocol: proof.protocol, eventId: proof.eventId, logicalMessageId: proof.logicalMessageId, stage: proof.stage, deviceId: proof.deviceId, publicKey: proof.publicKey, createdAt: proof.createdAt };
              if (!crypto.verify(null, Buffer.from(JSON.stringify(unsigned)), key, Buffer.from(proof.signature, "base64url"))) throw new Error("ack signature invalid");
              if (env.NODE_ENV === "production") {
                const registered = deviceRegistry.getAccountIds().some(accountId => {
                  const trusted = deviceRegistry.resolveTrustedDevice(accountId, deviceId);
                  return trusted?.status === "active" && trusted.signingPublicKey?.x === proof.publicKey;
                });
                if (!registered) throw new Error("acknowledging device is not registered or has been revoked");
              }
            } catch {
              return send(ws, { type: "message:ack-rejected", logicalMessageId, reason: "invalid-acknowledgement-signature" });
            }
          }
          const target = room.history.find(item => item.id === logicalMessageId);
          if (!target || target.from === c.id) {
            return send(ws, { type: "message:ack-rejected", logicalMessageId, reason: "message-not-acknowledgeable" });
          }
          // Signed device identity survives reconnects and Relay restarts; a
          // transient WebSocket session ID does not. Bind UNDERSTOOD to the
          // same verified device when a signed proof is present.
          const sameAcknowledgingActor = item => proof?.deviceId
            ? item.actorDevice === proof.deviceId
            : item.actorSessionId === c.id;
          if (stage === "understood" && !room.messageAcks.some(item =>
            item.logicalMessageId === logicalMessageId && sameAcknowledgingActor(item) && item.stage === "acknowledged")) {
            return send(ws, { type: "message:ack-rejected", logicalMessageId, reason: "acknowledgement-required-first" });
          }
          const prior = room.messageAcks.find(item =>
            item.logicalMessageId === logicalMessageId && item.actorDevice === (proof?.deviceId || c.id) && item.stage === stage);
          if (prior) return send(ws, { type: "message:human-ack-recorded", ...prior, deviceEventId: proof?.eventId || prior.deviceEventId, duplicate: true });
          const payload = { logicalMessageId, stage, actorSessionId: c.id, actorName: c.name, ...(proof ? { actorDevice: proof.deviceId, devicePublicKey: proof.publicKey, deviceSignature: proof.signature, deviceEventId: proof.eventId } : {}) };
          const event = evidenceLedger.append(c.room, "message-ack", payload);
          const recorded = { ...payload, eventId: event.eventId };
          room.messageAcks.push(recorded);
          broadcast(room, { type: "message:human-ack-recorded", ...recorded, duplicate: false });
          return;
        }
        case "caption":
          if (!room) return;
          return broadcast(room, { type: "caption", from: c.id, name: c.name, text: clean(m.text, 300), final: !!m.final }, c.id);
        case "call-out": {   // 0.5.5: позвонить на обычный телефон (мост sip-phone)
          if (!room) return;
          if (now - c.chatT0 > 10_000) { c.chatT0 = now; c.chatN = 0; }
          if (++c.chatN > 20) return send(ws, { type: "error", message: "Слишком часто" });
          const number = clean(m.number, 24);
          if (!/^[\d*#+,]{2,24}$/.test(number)) return send(ws, { type: "error", message: "Номер не понял: только цифры, +, #, *" });
          for (const b of bridges) { try { b.onCallOut?.(c.room, c.id, { number }); } catch {} }
          return;
        }
        case "nudge": {
          if (!room || !NUDGES.has(m.kind)) return;
          broadcast(room, { type: "nudge", from: c.id, name: c.name, kind: m.kind }, c.id);
          for (const b of bridges) { try { b.onNudge?.(c.room, c.name, m.kind); } catch {} }
          return;
        }
        default:
          return send(ws, { type: "error", message: "unknown type" });
      }
    });
    ws.on("close", () => leave(ws));
    ws.on("error", () => leave(ws));
  });

  const timers = [
    ...(manifestReplicator ? [setInterval(() => {
      manifestReplicator.syncOnce().catch(error => console.error("SUCP manifest replication stopped safely:", error.message));
    }, Number(env.SUCP_MANIFEST_REPLICATION_INTERVAL_MS || 5000))] : []),
    setInterval(() => {
      for (const ws of wss.clients) {
        const c = clients.get(ws);
        if (c && !c.alive) { ws.terminate(); continue; }
        if (c) c.alive = false;
        try { ws.ping(); } catch {}
      }
    }, 25_000),
    setInterval(() => {
      const bound = new Set(bridges.flatMap(b => b.rooms || []));
      for (const [id, r] of rooms) if (!r.members.size && !bound.has(id) && Date.now() - r.touched > 6 * 3600_000) rooms.delete(id);
    }, 600_000)
  ];
  timers.forEach(t => t.unref());

  return {
    server, rooms, hub, sucp, webRTCCalls,
    async listen(port = Number(env.PORT || 8787), host = env.HOST || "0.0.0.0") {
      try {
        bridges = await loadBridges({ env, hub, config: bridgesConfig });
        for (const b of bridges) b.start?.();
        await new Promise((resolve, reject) => {
          const onError = error => { server.off("listening", onListening); reject(error); };
          const onListening = () => { server.off("error", onError); resolve(); };
          server.once("error", onError);
          server.listen(port, host, onListening);
        });
        return server.address().port;
      } catch (error) {
        for (const b of bridges) {
          try { b.stop?.(); } catch {}
        }
        evidenceLedger.close();
        releaseSUCPMailboxLock();
        throw error;
      }
    },
    async close() {
      timers.forEach(clearInterval);
      for (const b of bridges) {
        try { b.stop?.(); } catch {}
      }
      for (const ws of wss.clients) ws.terminate();
      try {
        if (server.listening) await new Promise(r => server.close(r));
      } finally {
        evidenceLedger.close();
        releaseSUCPMailboxLock();
      }
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = createApp();
  let shuttingDown = false;
  const shutdown = async signal => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await app.close();
      console.log(`SUCP mailbox lock released after ${signal}`);
      process.exit(0);
    } catch (error) {
      console.error(`Graceful shutdown failed after ${signal}: ${error.message}`);
      process.exit(1);
    }
  };
  process.once("SIGINT", () => { void shutdown("SIGINT"); });
  process.once("SIGTERM", () => { void shutdown("SIGTERM"); });
  const port = await app.listen();
  console.log(`СИНГУЛЯР · ЕДИНОЕ ОКНО → http://localhost:${port}`);
  console.log(`Для семьи нужен публичный HTTPS-адрес: ./start-public.sh`);
}
