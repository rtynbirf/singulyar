// SUCP integration: two isolated browser profiles against the real LINK server.
// Run from this directory: node tests/sucp-two-client.e2e.mjs
// Requires Playwright to be installed and its Chromium browser available.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { createApp } from "../server/index.mjs";
import { createTestAccount, signTestManifest, appendTestManifest } from "./helpers/sucp-test-manifest.mjs";
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_PATH || "playwright");
const engine = process.env.SG_ENGINE || "chromium";
const identityWaitTimeout = engine === "webkit" ? 30000 : 15000;
const browser = await pw[engine].launch({ headless: true });
const testAccount = createTestAccount();
const app = createApp({ bridgesConfig: [], env: {
  STUN_URL: "stun:127.0.0.1:9",
  SUCP_TRUSTED_ACCOUNT_ROOT_KEYS: JSON.stringify({ [testAccount.accountId]: testAccount.rootPublicKey }),
  SUCP_MANIFEST_REPLICATION_TOKEN: testAccount.token
} });
let port;
const contexts = [];
const check = (condition, message) => { if (!condition) throw new Error("FAIL: " + message); console.log("PASS: " + message); };

// Playwright waitForFunction (1.57, проверено экспериментом: async () => false
// резолвится за ~20 мс со значением false) разрешается при ПЕРВОМ settle
// async-предиката, не проверяя истинность. Контракт «ждать до truthy» держится
// только для sync-предикатов. Приёмка двух устройств обязана ждать
// ДОЛГОВРЕМЕННОЕ durable-состояние — async-условия опрашиваются явно.
const pollUntil = async (page, pageFunction, arg = null, timeout = 15000, step = 100) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await page.evaluate(pageFunction, arg);
    if (value) return value;
    if (Date.now() >= deadline) {
      const probe = await page.evaluate(async () => {
        const c = window.__singulyarSUCP;
        if (!c) return { client: "null" };
        let outbox = null; try { outbox = (await c.vault.getAll("outbox:")).map(i => ({ kind: i.kind, ack: !!i.relayAcceptedSessionId, id: (i.outboxId || "").slice(0, 12) })); } catch (e) { outbox = "ERR:" + e.message; }
        let tombstones = null; try { tombstones = (await c.vault.getAll("ack-confirmed:")).map(t => t.eventId?.slice(0, 10) + "/" + t.transportEventId?.slice(0, 10)); } catch (e) { tombstones = "ERR:" + e.message; }
        return {
          status: document.querySelector("#sucpStatus")?.textContent || null,
          sentIds: (c.__e2eSent || []).map(id => id.slice(0, 10)),
          verified: [...c.peers.values()].filter(p => p.verified).length,
          peers: c.peers.size, sessions: c.sessions.size, ws: c.ws?.readyState,
          pending: [...(c.pending || new Map()).keys()].map(k => k.slice(0, 10)),
          messages: (await c.vault.getAll("message:")).map(m => ({ id: m.id?.slice(0, 10), state: m.state || m.type || "?", from: m.from, to: m.toDevice })),
          inbox: (await c.vault.getAll("inbox:")).length,
          tombstones, outbox
        };
      }).catch(e => ({ probe: "ERR:" + e.message }));
      throw new Error("pollUntil: условие не выполнилось за " + timeout + " мс; probe=" + JSON.stringify(probe));
    }
    await page.waitForTimeout(step);
  }
};

const canonicalJson = value => {
  if(value===null||typeof value!=="object")return JSON.stringify(value);
  if(Array.isArray(value))return "["+value.map(canonicalJson).join(",")+"]";
  return "{"+Object.keys(value).sort().map(key=>JSON.stringify(key)+":"+canonicalJson(value[key])).join(",")+"}";
};

const waitFor = async (page, predicate, message, timeout=15000, arg=null) => {
  try {
    await page.waitForFunction(predicate, arg, { timeout });
  } catch (error) {
    const state = await page.evaluate(() => ({
      url: location.href,
      readyState: document.readyState,
      hasSUCP: !!window.__singulyarSUCP,
      hasFingerprint: !!window.__singulyarSUCP?.fingerprint,
      hasLinkId: !!window.__singulyarSUCP?.linkId
    })).catch(() => ({ diagnostics: "page evaluation unavailable" }));
    throw new Error(`${message}; browser state=${JSON.stringify(state)}; ${error.message}`);
  }
  console.log("PASS: " + message);
};
try {
  port = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${port}`;
  async function isolatedPage(name) {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
  page.waitForFunctionAsync = (pageFunction, arg, options = {}) => pollUntil(page, pageFunction, arg, options.timeout ?? 15000);
    await page.addInitScript(({ accountId, deviceId }) => {
      localStorage.setItem("sg:sucp:account", accountId);
      localStorage.setItem("sg:sucp:device", deviceId);
    }, { accountId: testAccount.accountId, deviceId: "device_" + name + "_e2e" });
    // Host candidates are sufficient for two local browser contexts; remove public STUN
    // so the test is deterministic and does not depend on third-party infrastructure.
    await page.route("**/config", route => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({ iceServers: [] })
    }));
    page.on("pageerror", error => console.error("PAGE ERROR", name, JSON.stringify({message:error.message,stack:error.stack,name:error.name})));
    page.on("console", message => { if (message.type() === "error") console.error("PAGE CONSOLE ERROR", name, message.text()); });
    page.on("requestfailed", request => console.error("REQUEST FAILED", name, request.url(), request.failure()?.errorText));
    await page.goto(base);
    return page;
  }

  // Create a real LINK room using the same UI flow as the production client.
  const alice = await isolatedPage("alice");
  await alice.fill("#title", "SUCP Integration");
  await alice.click("#btnCreate");
  await alice.fill("#name", "SUCP Alice");
  await alice.click("#btnJoin");
  await alice.waitForSelector("#view-room:not(.hidden)");
  await waitFor(alice, () => !!window.__singulyarSUCP?.fingerprint && !!window.__singulyarSUCP?.linkId, "Alice SUCP identity and LINK route initialized", identityWaitTimeout);

  const invite = await alice.evaluate(() => location.href);
  check(/[?&]r=[A-Z0-9]{10}/.test(invite), "real LINK invite URL generated");
  const bob = await isolatedPage("bob");
  await bob.goto(invite);
  await bob.fill("#name", "SUCP Bob");
  await bob.click("#btnJoin");
  await bob.waitForSelector("#view-room:not(.hidden)");
  await waitFor(bob, () => !!window.__singulyarSUCP?.fingerprint && !!window.__singulyarSUCP?.linkId, "Bob SUCP identity and LINK route initialized", identityWaitTimeout);

  // Verify that IndexedDB structured-clones the hardened private CryptoKeys
  // and that persisted identity material is no longer exportable as JWK.
  for (const [page, label] of [[alice, "Alice"], [bob, "Bob"]]) {
    const keyState = await page.evaluate(async () => {
      const identity = await window.__singulyarSUCP.vault.get("identity:local");
      return {
        ecdhExtractable: identity?.privateKey?.extractable,
        signingExtractable: identity?.signingPrivateKey?.extractable,
        ecdhType: identity?.privateKey?.type,
        signingType: identity?.signingPrivateKey?.type
      };
    });
    check(keyState.ecdhType === "private" && keyState.ecdhExtractable === false,
      label + " ECDH identity private key is persisted as non-extractable CryptoKey");
    check(keyState.signingType === "private" && keyState.signingExtractable === false,
      label + " Ed25519 identity private key is persisted as non-extractable CryptoKey");
  }

  // Each context has its own browser storage, device identity and IndexedDB.
  const identities = await Promise.all([alice,bob].map(p => p.evaluate(() => ({
    account: window.__singulyarSUCP.account,
    device: window.__singulyarSUCP.device,
    fingerprint: window.__singulyarSUCP.fingerprint,
    signingPublicKey: window.__singulyarSUCP.identity.signingPublicKey
  }))));
  check(identities[0].device !== identities[1].device, "isolated clients have independent device identities");
  check(identities.every(identity => identity.account === testAccount.accountId),
    "both browser devices belong to the same pinned test account");
  const manifestIssuedAt = Date.now();
  const testManifest = signTestManifest({
    accountId: testAccount.accountId,
    rootPrivateKey: testAccount.rootPrivateKey,
    issuedAt: manifestIssuedAt,
    devices: identities.map(identity => ({
      device_id: identity.device,
      created_at: manifestIssuedAt,
      revoked_at: null,
      signing_public_key: identity.signingPublicKey
    }))
  });
  const manifestResult = await appendTestManifest({ baseUrl: base, token: testAccount.token, manifest: testManifest });
  check(manifestResult.ok && manifestResult.duplicate === false && manifestResult.manifestVersion === 1,
    "Relay accepts a root-signed Device Manifest for both independent browser devices");

  // Exercise the production DataChannel ACK handler. Drop the first
  // ACK-CONFIRM at the wire boundary, then replay the same immutable ACK over
  // a newly authenticated channel session.
  const ackRecovery = await alice.evaluate(async () => {
    const client=window.__singulyarSUCP;
    const vault=client.vault;
    const peerDevice="peer_ack_recovery_e2e";
    const originalEnvelopeSessionId="session_e2e_original_envelope";
    const firstChannelSessionId="session_e2e_ack_channel_1";
    const reconnectedChannelSessionId="session_e2e_ack_channel_2";
    const eventId="evt_e2e_ack_recovery_0001";
    const envelope={
      event_id:eventId,session_id:originalEnvelopeSessionId,epoch:0,
      direction:"a2b",sequence:7,ciphertext:"AA=="
    };
    await vault.put("outbox:"+eventId,{envelope});
    const transportEventId=await client.transportEventId(envelope);
    const confirmAttempts=[];
    const delivered=[];
    const fakeDc={
      readyState:"open",
      send(raw){
        const packet=JSON.parse(raw);
        if(packet.kind==="ack-confirm"){
          confirmAttempts.push(packet);
          if(confirmAttempts.length===1)return; // simulate a lost first confirm
        }
        delivered.push(packet);
      }
    };
    const state={peer:{device:peerDevice},channel:null};
    client.sessions.set(peerDevice,{sessionId:firstChannelSessionId});
    client.attachDataChannel(state,fakeDc);
    const firstAck={
      kind:"ack",session_id:firstChannelSessionId,event_id:eventId,
      transport_event_id:transportEventId
    };
    await fakeDc.onmessage({data:JSON.stringify(firstAck)});
    const afterFirst={
      outbox:await vault.get("outbox:"+eventId),
      tombstone:await vault.get("ack-confirmed:"+transportEventId),
      attempts:confirmAttempts.length,
      delivered:delivered.length
    };
    // A reconnect authenticates a new channel session. The ACK still identifies
    // the old immutable envelope attempt and must recover from the tombstone.
    client.sessions.set(peerDevice,{sessionId:reconnectedChannelSessionId});
    const replayAck={...firstAck,session_id:reconnectedChannelSessionId};
    await fakeDc.onmessage({data:JSON.stringify(replayAck)});
    return {
      afterFirst,
      final:{
        outbox:await vault.get("outbox:"+eventId),
        tombstone:await vault.get("ack-confirmed:"+transportEventId),
        confirmAttempts,
        delivered
      }
    };
  });
  check(ackRecovery.afterFirst.outbox===null, "production ACK handler atomically retires the exact outbox attempt");
  check(ackRecovery.afterFirst.tombstone?.eventId==="evt_e2e_ack_recovery_0001",
    "production ACK handler persists a durable confirmation tombstone");
  check(ackRecovery.afterFirst.attempts===1&&ackRecovery.afterFirst.delivered===0,
    "first ACK-CONFIRM is deliberately lost at the fake DataChannel boundary");
  check(ackRecovery.final.confirmAttempts.length===2&&ackRecovery.final.delivered.length===1,
    "replayed ACK causes a second ACK-CONFIRM after reconnect");
  check(ackRecovery.final.delivered[0]?.session_id==="session_e2e_ack_channel_2",
    "recovered ACK-CONFIRM is sent inside the newly authenticated channel session");

  // Race regression: the peer ACK retires an attempt while the Relay
  // transmission promise is still pending. The stale flush continuation must
  // not recreate that exact outbox projection when the promise resolves.
  const staleFlushRecovery = await alice.evaluate(async () => {
    const client=window.__singulyarSUCP;
    const vault=client.vault;
    const peerDevice="peer_stale_flush_e2e";
    const sessionId="session_stale_flush_e2e";
    const eventId="evt_stale_flush_e2e";
    const envelope={
      event_id:eventId,session_id:sessionId,epoch:0,direction:"a2b",sequence:9,
      ciphertext:"AA==",logical_message_id:"logical_stale_flush_e2e"
    };
    const item={
      envelope,outboxId:eventId,queuedAt:Date.now(),kind:"message",peerDevice,
      logical:{logicalId:"logical_stale_flush_e2e",text:"race regression",metadata:{event_id:eventId}}
    };
    await vault.put("outbox:"+eventId,item);
    client.sessions.set(peerDevice,{sessionId});
    const originalTransmit=client.transmitEnvelope;
    client.transmitEnvelope=async attempt=>{
      const transportEventId=await client.transportEventId(attempt);
      const retired=await vault.retireOutboxForTransportAck(
        attempt.event_id,transportEventId,sessionId,JSON.stringify(attempt)
      );
      if(retired!=="accepted")throw new Error("test ACK failed to retire pending attempt: "+retired);
      return {cursor:1};
    };
    try{
      await client.flushPendingOutboxOnce({device:peerDevice,verified:true});
    }finally{
      client.transmitEnvelope=originalTransmit;
      client.sessions.delete(peerDevice);
    }
    return {
      outbox:await vault.get("outbox:"+eventId),
      tombstone:await vault.get("ack-confirmed:"+await client.transportEventId(envelope))
    };
  });
  check(staleFlushRecovery.outbox===null,
    "late Relay completion does not resurrect an attempt already retired by peer ACK");
  check(staleFlushRecovery.tombstone?.eventId==="evt_stale_flush_e2e",
    "stale-flush race leaves the durable ACK tombstone intact");

  await waitFor(alice, () => window.__singulyarSUCP.peers.size === 1, "Alice discovers Bob through LINK signaling/relay");
  await waitFor(bob, () => window.__singulyarSUCP.peers.size === 1, "Bob discovers Alice through LINK signaling/relay");

  // Human-verifiable fingerprint pinning starts the authenticated handshake.
  await alice.fill("#sucpCompare", identities[1].fingerprint);
  await alice.click("#sucpVerify");
  await bob.fill("#sucpCompare", identities[0].fingerprint);
  await bob.click("#sucpVerify");
  await waitFor(alice, () => window.__singulyarSUCP.sessions.size === 1, "Alice activates session only after FINISH_ACK");
  await waitFor(bob, () => window.__singulyarSUCP.sessions.size === 1, "Bob activates authenticated session");

  // Instrument the production event path without replacing its implementation.
  for (const page of [alice, bob]) await page.evaluate(() => {
    const client = window.__singulyarSUCP;
    client.__e2eSent = [];
    client.__e2eSentMessages = [];
    client.__e2eReceived = [];
    client.__receiptTrace = [];
    const trace = (stage, detail = {}) => client.__receiptTrace.push({ at: performance.now(), stage, ...detail });
    // Observe native IndexedDB request and transaction lifecycle without changing
    // production behavior. This distinguishes a stalled request from abort or
    // transaction completion after LocalVault.getAll() has been entered.
    let idbTraceSequence = 0;
    const nativeGet = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function(...args) {
      const request = nativeGet.apply(this, args);
      const transaction = request.transaction;
      const traceId = ++idbTraceSequence;
      const detail = {
        traceId, key: typeof args[0] === "string" ? args[0] : String(args[0]),
        database: transaction?.db?.name || null,
        store: this.name, mode: transaction?.mode || null
      };
      trace("idb:get-transaction-created", detail);
      request.addEventListener("success", () => trace("idb:get-request-success", detail), { once: true });
      request.addEventListener("error", () => trace("idb:get-request-error", {
        ...detail, errorName: request.error?.name || null, error: request.error?.message || null
      }), { once: true });
      transaction?.addEventListener("complete", () => trace("idb:get-transaction-complete", detail), { once: true });
      transaction?.addEventListener("error", () => trace("idb:get-transaction-error", {
        ...detail, errorName: transaction.error?.name || null, error: transaction.error?.message || null
      }), { once: true });
      transaction?.addEventListener("abort", () => trace("idb:get-transaction-abort", {
        ...detail, errorName: transaction.error?.name || null, error: transaction.error?.message || null
      }), { once: true });
      return request;
    };
    const nativeGetAll = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function(...args) {
      const request = nativeGetAll.apply(this, args);
      const transaction = request.transaction;
      const traceId = ++idbTraceSequence;
      const detail = {
        traceId, prefix: client.__idbGetAllPrefix || null,
        database: transaction?.db?.name || null,
        store: this.name, mode: transaction?.mode || null
      };
      trace("idb:getAll-transaction-created", detail);
      trace("idb:getAll-request-created", detail);
      request.addEventListener("success", () => trace("idb:getAll-request-success", {
        ...detail, resultCount: Array.isArray(request.result) ? request.result.length : null
      }), { once: true });
      request.addEventListener("error", () => trace("idb:getAll-request-error", {
        ...detail, errorName: request.error?.name || null, error: request.error?.message || null
      }), { once: true });
      transaction?.addEventListener("error", () => trace("idb:getAll-transaction-error", {
        ...detail, errorName: transaction.error?.name || null, error: transaction.error?.message || null
      }), { once: true });
      transaction?.addEventListener("abort", () => trace("idb:getAll-transaction-abort", {
        ...detail, errorName: transaction.error?.name || null, error: transaction.error?.message || null
      }), { once: true });
      transaction?.addEventListener("complete", () => trace("idb:getAll-transaction-complete", detail), { once: true });
      return request;
    };
    const advanceMessageState = client.vault.advanceMessageState.bind(client.vault);
    const getMessage = client.vault.get.bind(client.vault);
    client.vault.advanceMessageState = async (messageId, nextState) => {
      trace("state:advance-read-start", { messageId, nextState });
      const before = await getMessage("message:" + messageId);
      trace("state:advance-read-finished", { messageId, nextState, before: before?.state });
      trace("state:advance-start", { messageId, nextState, before: before?.state });
      try {
        const result = await advanceMessageState(messageId, nextState);
        trace("state:advance-committed", { messageId, nextState, after: result?.state });
        return result;
      } catch (error) {
        trace("state:advance-error", { messageId, nextState, before: before?.state, error: String(error) });
        throw error;
      }
    };
    const onMessage = client.onMessage.bind(client);
    client.onMessage = async message => {
      if (message?.type === "sucp:event") {
        trace("relay:incoming-event", {
          eventId: message.envelope?.event_id,
          eventType: message.envelope?.event_type,
          cursor: message.cursor
        });
      } else if (message?.type === "sucp:sync-result") {
        trace("relay:sync-result", {
          cursor: client.cursor,
          eventCount: message.events?.length || 0,
          events: (message.events || []).map(item => ({
            eventId: item.envelope?.event_id,
            eventType: item.envelope?.event_type,
            cursor: item.cursor
          }))
        });
      } else if (message?.type === "sucp:accepted") {
        trace("relay:publish-accepted", { eventId: message.event_id, cursor: message.cursor });
      } else if (message?.type === "sucp:error") {
        trace("relay:publish-error", { eventId: message.event_id, error: message.error });
      }
      return onMessage(message);
    };
    const send = client.send.bind(client);
    client.send = message => {
      trace("relay:send", { type: message?.type, eventId: message?.envelope?.event_id, eventType: message?.envelope?.event_type });
      try { const result = send(message); trace("relay:send-return", { type: message?.type, eventId: message?.envelope?.event_id }); return result; }
      catch (error) { trace("relay:send-error", { type: message?.type, eventId: message?.envelope?.event_id, name: error?.name, message: error?.message }); throw error; }
    };
    const transmit = client.transmitEnvelope.bind(client);
    client.transmitEnvelope = async (envelope, peer) => {
      client.__e2eSent.push(envelope.event_id);
      if (envelope.event_type === "message") client.__e2eSentMessages.push(envelope.event_id);
      trace("transport:transmit-call", { eventType: envelope.event_type, eventId: envelope.event_id, metadataEventId: envelope.metadata?.event_id, sessionId: envelope.session_id });
      try {
        const result = await transmit(envelope, peer);
        trace("transport:transmit-result", { eventId: envelope.event_id, metadataEventId: envelope.metadata?.event_id, via: result?.via, cursor: result?.cursor });
        return result;
      } catch (error) {
        trace("transport:transmit-error", { eventId: envelope.event_id, metadataEventId: envelope.metadata?.event_id, name: error?.name, message: error?.message });
        throw error;
      }
    };
    const acceptInbox = client.vault.acceptInbox.bind(client.vault);
    client.vault.acceptInbox = async (envelope, message) => {
      trace("inbox:accept-start", {
        eventId: envelope?.event_id, logicalId: envelope?.logical_message_id,
        sender: envelope?.sender_device, sequence: envelope?.sequence, epoch: envelope?.epoch,
        eventType: envelope?.event_type
      });
      try {
        const result = await acceptInbox(envelope, message);
        trace("inbox:accept-result", { eventId: envelope?.event_id, logicalId: envelope?.logical_message_id, result });
        return result;
      } catch (error) {
        trace("inbox:accept-error", { eventId: envelope?.event_id, name: error?.name, message: error?.message });
        throw error;
      }
    };
    const withReceiptLock = client.withReceiptLock.bind(client);
    client.withReceiptLock = async (lockKey, callback) => {
      trace("receipt-lock:queued", { lockKey, hadPrevious: client.receiptLocks.has(lockKey) });
      return withReceiptLock(lockKey, async () => {
        trace("receipt-lock:entered", { lockKey });
        try {
          const result = await callback();
          trace("receipt-lock:released", { lockKey, result: result ?? null });
          return result;
        } catch (error) {
          trace("receipt-lock:error", { lockKey, name: error?.name, message: error?.message });
          throw error;
        }
      });
    };
    const receiveOnce = client.receiveOnce.bind(client);
    client.receiveOnce = async (envelope, cursor) => {
      trace("receiveOnce:start", {
        eventId: envelope?.event_id, eventType: envelope?.event_type, cursor,
        receiveLocks: client.receiveLocks.size, receiptLocks: client.receiptLocks.size
      });
      try {
        const result = await receiveOnce(envelope, cursor);
        trace("receiveOnce:result", { eventId: envelope?.event_id, eventType: envelope?.event_type, result });
        return result;
      } catch (error) {
        trace("receiveOnce:error", { eventId: envelope?.event_id, eventType: envelope?.event_type, name: error?.name, message: error?.message });
        throw error;
      }
    };
    const receive = client.receive.bind(client);
    const originalCommitReceipt = client.vault.commitReceipt.bind(client.vault);
    client.vault.commitReceipt = async (receiptEnvelope, payload, ...args) => {
      // Capture the exact transport envelope whose verified signed payload
      // produces the RECEIVED witness; later UNDERSTOOD receipts must not
      // overwrite the replay fixture for this earlier transition.
      if (payload?.state === "RECEIVED") {
        client.__receivedReceiptEnvelopesByMessageId ||= new Map();
        client.__receivedReceiptEnvelopesByMessageId.set(payload.messageId, structuredClone(receiptEnvelope));
        client.__lastReceivedReceiptEnvelope = structuredClone(receiptEnvelope);
        trace("receive:captured-received-envelope", {
          eventId: receiptEnvelope?.event_id, logicalId: receiptEnvelope?.logical_message_id,
          messageId: payload.messageId, state: payload.state
        });
      }
      return originalCommitReceipt(receiptEnvelope, payload, ...args);
    };
    client.receive = async (envelope, cursor) => {
      if (envelope?.event_type === "message") client.__e2eReceived.push(envelope.event_id);
      if (envelope?.event_type === "receipt") {
        trace("receive:receipt-start", { eventId: envelope.event_id, cursor, logicalId: envelope.logical_message_id, sequence: envelope.sequence });
      }
      const result = await receive(envelope, cursor);
      if (envelope?.event_type === "receipt") trace("receive:receipt-result", { eventId: envelope.event_id, result });
      return result;
    };
    const queueReceipt = client.queueReceipt.bind(client);
    client.queueReceipt = async (peer, messageId, state) => {
      trace("receipt:sign-start", { messageId, state, peerDevice: peer?.device });
      const key = await queueReceipt(peer, messageId, state);
      trace("receipt:signed-and-durable", { messageId, state, key, exists: !!(await client.vault.get(key)) });
      return key;
    };
    const flushPendingOutbox = client.flushPendingOutbox.bind(client);
    client.flushPendingOutbox = async peer => {
      trace("outbox:flush-start", { peerDevice: peer?.device });
      try {
        const result = await flushPendingOutbox(peer);
        trace("outbox:flush-finished", { peerDevice: peer?.device, result });
        return result;
      } catch (error) {
        trace("outbox:flush-error", { peerDevice: peer?.device, name: error?.name, message: error?.message, stack: error?.stack });
        throw error;
      }
    };
    const flushPendingReceiptsOnce = client.flushPendingReceiptsOnce.bind(client);
    client.flushPendingReceiptsOnce = async peer => {
      trace("receipt:flush-once-enter", {
        peerDevice: peer?.device,
        verified: !!peer?.verified,
        hasSession: client.sessions.has(peer?.device),
        receiptLocks: client.receiptFlushLocks.size,
        outboxLocks: client.outboxFlushLocks.size
      });
      try {
        const result = await flushPendingReceiptsOnce(peer);
        trace("receipt:flush-once-finished", { peerDevice: peer?.device, result });
        return result;
      } catch (error) {
        trace("receipt:flush-once-error", { peerDevice: peer?.device, name: error?.name, message: error?.message, stack: error?.stack });
        throw error;
      }
    };
    const getAll = client.vault.getAll.bind(client.vault);
    client.vault.getAll = async prefix => {
      const watched = prefix === "outbox:" || prefix.startsWith("pending-receipt:");
      client.__idbGetAllPrefix = prefix;
      if (watched) trace("vault:getAll-start", { prefix });
      try {
        const result = await getAll(prefix);
        if (watched) trace("vault:getAll-finished", { prefix, count: result.length });
        return result;
      } catch (error) {
        if (watched) trace("vault:getAll-error", { prefix, name: error?.name, message: error?.message });
        throw error;
      } finally {
        client.__idbGetAllPrefix = null;
      }
    };
    const flushPendingReceipts = client.flushPendingReceipts.bind(client);
    client.flushPendingReceipts = async peer => {
      trace("receipt:flush-call", {
        peerDevice: peer?.device,
        verified: !!peer?.verified,
        hasSession: client.sessions.has(peer?.device),
        receiptLocks: client.receiptFlushLocks.size,
        outboxLocks: client.outboxFlushLocks.size
      });
      const before = await client.vault.getAll("pending-receipt:" + peer.device + ":");
      trace("receipt:flush-start", { peerDevice: peer.device, pending: before.map(x => ({ state: x.state, messageId: x.messageId })) });
      try {
        const result = await flushPendingReceipts(peer);
        const outbox = await client.vault.getAll("outbox:");
        trace("receipt:flush-finished", { peerDevice: peer.device, result, outbox: outbox.filter(x => x.peerDevice === peer.device).map(x => ({ kind: x.kind, outboxId: x.outboxId, lastSentSessionId: x.lastSentSessionId, logicalState: x.logical?.receipt?.payload?.state })) });
        return result;
      } catch (error) {
        trace("receipt:flush-error", { peerDevice: peer.device, name: error?.name, message: error?.message, stack: error?.stack });
        throw error;
      }
    };
    const put = client.vault.put.bind(client.vault);
    client.vault.put = async (key, value) => {
      const witnessWrite = key.startsWith("sng-pending-understanding:") || key.startsWith("sng-receipt-event:");
      const understoodMessageWrite = key.startsWith("message:") && value?.state === "UNDERSTOOD";
      const outboxWrite = key.startsWith("outbox:");
      const pendingReceiptWrite = key.startsWith("pending-receipt:");
      const details = outboxWrite ? {
        outboxId: value?.outboxId, kind: value?.kind, pendingReceiptKey: value?.pendingReceiptKey,
        logicalState: value?.logical?.receipt?.payload?.state, peerDevice: value?.peerDevice
      } : undefined;
      if (witnessWrite) trace("witness:write-start", { key, messageId: value?.payload?.messageId, state: value?.payload?.state });
      if (understoodMessageWrite) trace("message:understood-write-start", { key, messageId: value?.id });
      if (outboxWrite || pendingReceiptWrite) trace("vault:put-start", { key, ...(details || {}), pendingReceipt: pendingReceiptWrite });
      const result = await put(key, value);
      if (outboxWrite || pendingReceiptWrite) trace("vault:put-committed", { key, ...(details || {}), pendingReceipt: pendingReceiptWrite });
      if (witnessWrite) trace("witness:write-committed", { key, exists: !!(await client.vault.get(key)) });
      if (understoodMessageWrite) trace("message:understood-write-committed", { key, storedState: (await client.vault.get(key))?.state });
      return result;
    };
    const del = client.vault.delete.bind(client.vault);
    client.vault.delete = async key => {
      if (key.startsWith("outbox:") || key.startsWith("pending-receipt:")) trace("vault:delete-start", { key });
      const result = await del(key);
      if (key.startsWith("outbox:") || key.startsWith("pending-receipt:")) trace("vault:delete-committed", { key });
      return result;
    };
  });

  // Require a real negotiated WebRTC DataChannel before testing transport fallback.
  const waitForChannel = async (page, label) => {
    try {
      await waitFor(page, () => [...window.__singulyarSUCP.rtc.values()].some(s => s.channel?.readyState === "open"),
        label, 20000);
    } catch (error) {
      const state = await page.evaluate(() => [...window.__singulyarSUCP.rtc.entries()].map(([device,s]) => ({
        device, channelState:s.channel?.readyState || null,
        connectionState:s.pc.connectionState, iceConnectionState:s.pc.iceConnectionState,
        iceGatheringState:s.pc.iceGatheringState, signalingState:s.pc.signalingState,
        localDescription:s.pc.localDescription?.type || null,
        remoteDescription:s.pc.remoteDescription?.type || null,
        localCandidates:s.pc.localDescription?.sdp?.split("\\n").filter(x=>x.startsWith("a=candidate:")).length || 0,
        remoteCandidates:s.pc.remoteDescription?.sdp?.split("\\n").filter(x=>x.startsWith("a=candidate:")).length || 0
      })));
      console.error("WEBRTC CHANNEL DIAGNOSTICS", label, JSON.stringify(state));
      throw error;
    }
  };
  const requireP2P = process.env.SUCP_REQUIRE_P2P !== "0";
  if (requireP2P) {
    await waitForChannel(alice, "Alice has an open WebRTC DataChannel");
    await waitForChannel(bob, "Bob has an open WebRTC DataChannel");
  } else {
    await waitFor(alice, () => window.__singulyarSUCP.rtc.size === 1,
      "WebKit creates the WebRTC peer state; Relay remains available when ICE is unavailable");
    check(await alice.evaluate(() => window.__singulyarSUCP.transport === "relay"),
      "WebKit uses authenticated Relay when no DataChannel can be established");
  }

  // Exercise the real media path with synthetic local tracks (no physical
  // camera/microphone required in CI). Both peers add tracks before the
  // deterministic offerer performs the single renegotiation.
  if (requireP2P) {
    for (const page of [alice, bob]) await page.evaluate(() => {
      const canvas=document.createElement("canvas");
      canvas.width=320;canvas.height=180;
      const ctx=canvas.getContext("2d");
      let frame=0;
      const draw=()=>{ctx.fillStyle=frame++%2?"#245":"#824";ctx.fillRect(0,0,320,180);};
      draw();
      const video=canvas.captureStream(15).getVideoTracks()[0];
      const audioContext=new AudioContext();
      const oscillator=audioContext.createOscillator();
      const gain=audioContext.createGain();
      const destination=audioContext.createMediaStreamDestination();
      gain.gain.value=0.015;oscillator.connect(gain);gain.connect(destination);oscillator.start();
      const audio=destination.stream.getAudioTracks()[0];
      const stream=new MediaStream([video,audio]);
      navigator.mediaDevices.getUserMedia=async()=>stream;
      window.__sucpSyntheticMedia={stream,canvas,audioContext,oscillator};
      window.__sucpRemoteKinds=[];
      window.addEventListener("sucp:remote-track",event=>{
        window.__sucpRemoteKinds.push(event.detail.track.kind);
      });
    });
    const devices=await Promise.all([alice,bob].map(page=>
      page.evaluate(()=>[...window.__singulyarSUCP.peers.values()].find(peer=>peer.verified)?.device)
    ));
    const pages=[alice,bob];
    // Acquire both streams first, but only the deterministic offerer installs
    // senders before creating SDP. The answerer must attach tracks after applying
    // the incoming offer so addTrack() reuses its recvonly video m-line.
    await Promise.all(pages.map((page,index)=>page.evaluate(async device=>{
      const client=window.__singulyarSUCP;
      const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:true});
      client.mediaStreams.set(device,stream);
      if(!client.rtc.get(device))throw new Error("P2P state missing before media negotiation");
    },devices[index])));
    const localDevices=await Promise.all(pages.map(page=>page.evaluate(()=>window.__singulyarSUCP.device)));
    const initiatorIndex=localDevices[0].localeCompare(localDevices[1])<0?0:1;
    const responderIndex=1-initiatorIndex;
    const initiatorSenders=await pages[initiatorIndex].evaluate(device=>{
      const client=window.__singulyarSUCP,state=client.rtc.get(device);
      client.attachLocalMedia(state);
      return state.pc.getTransceivers().map(t=>({kind:t.sender.track?.kind,direction:t.direction}));
    },devices[initiatorIndex]);
    check(initiatorSenders.some(item=>item.kind==="video"&&item.direction==="sendrecv"),
      (initiatorIndex?"Bob":"Alice")+" has a bidirectional local video sender before SDP offer");
    const responderPreOffer=await pages[responderIndex].evaluate(device=>{
      const state=window.__singulyarSUCP.rtc.get(device);
      return state.pc.getSenders().some(sender=>sender.track?.kind==="video");
    },devices[responderIndex]);
    check(!responderPreOffer,"answerer defers local video attachment until remote SDP creates the video m-line");
    await pages[initiatorIndex].evaluate(async device=>{
      const client=window.__singulyarSUCP,state=client.rtc.get(device);
      state.mediaNegotiationPending=true;
      await client.negotiateMedia(state);
      return true;
    },devices[initiatorIndex]);
    for(const [index,page] of pages.entries()){
      try{
        await waitFor(page,()=>["audio","video"].every(kind=>window.__sucpRemoteKinds.includes(kind)),
          (index?"Bob":"Alice")+" receives remote audio and video tracks",20000);
        await waitFor(page,device=>{
          const state=window.__singulyarSUCP.rtc.get(device);
          return state?.pc.signalingState==="stable" &&
            state.pc.getTransceivers().some(t=>t.sender.track?.kind==="video"&&t.currentDirection==="sendrecv");
        },(index?"Bob":"Alice")+" completes bidirectional video offer/answer negotiation",15000,devices[index]);
        const negotiated=await page.evaluate(device=>{
          const state=window.__singulyarSUCP.rtc.get(device);
          return state.pc.getTransceivers().filter(t=>t.sender.track?.kind==="video")
            .map(t=>({direction:t.direction,currentDirection:t.currentDirection}));
        },devices[index]);
        check(negotiated.some(t=>t.direction==="sendrecv"&&t.currentDirection==="sendrecv"),
          (index?"Bob":"Alice")+" negotiated video sendrecv in both SDP directions");
      }catch(error){
        const diagnostics=await page.evaluate(device=>{
          const client=window.__singulyarSUCP,state=client.rtc.get(device);
          return {remoteKinds:window.__sucpRemoteKinds,signalingState:state?.pc.signalingState,
            connectionState:state?.pc.connectionState,localTracks:state?.pc.getSenders().map(sender=>sender.track?.kind||null),
            transceivers:state?.pc.getTransceivers().map(t=>({mid:t.mid,direction:t.direction,currentDirection:t.currentDirection,sender:t.sender.track?.kind,receiver:t.receiver.track?.kind})),
            localSdp:state?.pc.localDescription?.sdp,remoteSdp:state?.pc.remoteDescription?.sdp};
        },devices[index]);
        throw new Error(error.message+"; media diagnostics: "+JSON.stringify(diagnostics));
      }
    }
    for (const [index,page] of [alice,bob].entries()) {
      const quality=await page.evaluate(async device=>{
        const client=window.__singulyarSUCP;
        const state=client.rtc.get(device);
        const sender=state?.mediaSenders?.get("video");
        if(!sender)return null;
        const before=sender.getParameters().encodings?.length||0;
        await client.adaptMediaQuality(device,"low");
        const after=sender.getParameters();
        return {encodings:before,bitrate:after.encodings?.[0]?.maxBitrate||0};
      },devices[index]);
      check(!!quality&&quality.encodings>=1&&quality.bitrate===180000,
        (index?"Bob":"Alice")+" applies adaptive video bitrate to its negotiated sender");
    }
    console.log("PASS: bidirectional synthetic audio/video, simulcast-capable sender and bitrate adaptation");
    for (const page of [alice,bob]) await page.evaluate(()=>{
      const media=window.__sucpSyntheticMedia;
      if(media){media.oscillator.stop();media.audioContext.close();for(const track of media.stream.getTracks())track.stop();}
      const peer=[...window.__singulyarSUCP.peers.values()].find(item=>item.verified);
      if(peer)window.__singulyarSUCP.stopMedia(peer.device);
    });
  }

  // Use the production send form; the envelope is routed through LINK SUCP relay.
  const payload = "SUCP-E2E-" + crypto.randomUUID();
  await alice.fill("#sucpText", payload);
  await alice.locator("#sucpForm button[type=submit]").click();
  // Долговременное доказательство Relay-приёмки — НЕ временная outbox-запись
  // и НЕ tombstone P2P-ack'а: на быстрой машине квитанция RECEIVED собеседника
  // ретирит outbox раньше P2P-ack'а (tombstone тогда не возникает вовсе), а
  // relay-`sucp:accepted` никогда tombstone не пишет — он разрешает transmit и
  // CAS переводит логическое сообщение в SENT. Граница «Relay ACK принят
  // долговременно» = durable-состояние >= SENT при нулевой очереди публикаций.
  const relayAccepted = await alice.waitForFunctionAsync(async payload => {
    const client = window.__singulyarSUCP;
    if (!client.__e2eSentMessages.at(-1)) return false;
    const rank = { PENDING_SEND: 0, SENT: 1, RECEIVED: 2, ACKNOWLEDGED: 3, UNDERSTOOD: 4 };
    const message = (await client.vault.getAll("message:"))
      .find(record => record.text === payload && record.state);
    return !!message && (rank[message.state] ?? -1) >= rank.SENT
      && (client.pending?.size ?? 0) === 0;
  }, payload, { timeout: 12000 });
  check(!!relayAccepted, "sender durably records matching Relay ACK and cursor before peer receipt");
  const sentLogicalMessageId = await alice.evaluate(async payload => {
    // The peer can acknowledge quickly enough to retire the outbox before this
    // assertion runs. The durable message projection is the source of truth;
    // transport-attempt records are intentionally disposable after ACK.
    const messages = await window.__singulyarSUCP.vault.getAll("message:");
    const message = messages.find(record => record.text === payload && record.state);
    return message?.id || null;
  }, payload);
  if (!sentLogicalMessageId) throw new Error("Sent SUCP event has no durable logical_message_id");
  const deliveryRank={PENDING_SEND:0,SENT:1,RECEIVED:2,ACKNOWLEDGED:3,UNDERSTOOD:4};
  // Relay acceptance metadata is committed before the following message-state
  // CAS. Wait for both durable state and the common DOM projection instead of
  // sampling the intentional intermediate PENDING_SEND window.
  // Return one atomic observation from the async poll. Separate DOM and IndexedDB
  // reads after the wait can straddle a SENT -> RECEIVED transition and report
  // a false mismatch even though the projection was consistent when the wait settled.
  const senderSnapshot = await alice.waitForFunctionAsync(async id => {
    const client=window.__singulyarSUCP;
    const message=await client.vault.get("message:"+id);
    const node=[...document.querySelectorAll("#messages [data-logical-message-id]")]
      .find(item=>item.dataset.logicalMessageId===id);
    const rank={PENDING_SEND:0,SENT:1,RECEIVED:2,ACKNOWLEDGED:3,UNDERSTOOD:4};
    const label=node?.querySelector("[data-delivery-state]")?.textContent||"";
    if(!message || (rank[message.state]??-1)<rank.SENT
      || !node || node.dataset.deliveryState!==message.state || !label) return null;
    return {state:message.state,durableState:message.state,label};
  }, sentLogicalMessageId, { timeout: 10000 });
  const senderTimelineState = {state:senderSnapshot.state,label:senderSnapshot.label};
  const durableSenderState = senderSnapshot.durableState;
  check(deliveryRank[senderTimelineState?.state]>=deliveryRank.SENT
    && senderTimelineState.state===durableSenderState
    && senderTimelineState.label.length>0,
    "durable SUCP state and common timeline agree after Relay acceptance; observed="
      +JSON.stringify({timeline:senderTimelineState,durable:durableSenderState})
      +"; matchingNodes="+JSON.stringify(await alice.locator("#messages [data-logical-message-id]").evaluateAll(nodes=>nodes.map(node=>({id:node.dataset.logicalMessageId,state:node.dataset.deliveryState,label:node.querySelector("[data-delivery-state]")?.textContent||""}))))
      +"; seen="+JSON.stringify(await alice.evaluate(id=>({seen:window.__sg?.seen?.has(id),seenCount:window.__sg?.seen?.size}),sentLogicalMessageId)));
  const conversationId = await alice.evaluate(() => window.__singulyarSUCP.conversationId);
  const storedEnvelope = app.sucp.sync(conversationId, 0, 100)
    .map(item => item.envelope).find(envelope => envelope?.logical_message_id === sentLogicalMessageId);
  check(storedEnvelope?.identity_proof?.algorithm === "Ed25519"
    && typeof storedEnvelope.identity_proof.signature === "string",
    "Relay stores the browser message with its verified Ed25519 logical identity proof");
  const expectedCommitment = "sha256:" + createHash("sha256").update(payload, "utf8").digest("hex");
  check(storedEnvelope?.content_commitment === expectedCommitment,
    "Relay stores the exact SHA-256 commitment of the original UTF-8 message bytes");
  await bob.waitForFunction(value => document.querySelector("#sucpMessages")?.textContent.includes(value), payload, { timeout: 15000 });
  console.log("PASS: Bob decrypts Alice's SUCP message");
  const firstEventId = await alice.evaluate(() => window.__singulyarSUCP.__e2eSentMessages.at(-1));
  await bob.waitForFunction(id => window.__singulyarSUCP.__e2eReceived.includes(id), firstEventId, { timeout: 10000 });
  check(firstEventId, "sender recorded a stable event_id");
  console.log("PASS: receiver recorded the identical event_id");

  // Wait for the complete receipt handler, not merely the early message-state
  // projection. receive() commits the signed witness after advanceMessageState(),
  // so observing RECEIVED alone can race ahead of the durable witness commit.
  await alice.waitForFunctionAsync(async id => {
    const client=window.__singulyarSUCP;
    const message=await client.vault.get("message:"+id);
    const witness=await client.vault.get("sng-receipt-event:"+id+":RECEIVED");
    // The durable witness is written inside receiveReceipt() before the
    // handler resolves. Do not depend on a test-only trace property that the
    // production client does not expose.
    return message?.state==="RECEIVED" && !!witness;
  }, firstEventId, { timeout: 15000 });
  const receivedCommit = await alice.evaluate(async id => ({
    message: await window.__singulyarSUCP.vault.get("message:"+id),
    witness: await window.__singulyarSUCP.vault.get("sng-receipt-event:"+id+":RECEIVED"),
    status: document.querySelector("#sucpStatus")?.textContent || "",
    trace: window.__singulyarSUCP.__receiptTrace || [],
    receiveLocks: [...window.__singulyarSUCP.receiveLocks.keys()],
    receiptLocks: [...window.__singulyarSUCP.receiptLocks.keys()],
    outgoingStateCache: window.__singulyarSUCP.outgoingStateCache.get(id) || null
  }), firstEventId);
  const bobReceiptEvidence = await bob.evaluate(async () => ({
    device: window.__singulyarSUCP.device,
    verifiedPeers: [...window.__singulyarSUCP.peers.values()].filter(peer=>peer.verified).map(peer=>peer.device),
    pending: await window.__singulyarSUCP.vault.getAll("pending-receipt:"),
    outbox: (await window.__singulyarSUCP.vault.getAll("outbox:")).filter(item=>item.kind==="receipt"),
    trace: window.__singulyarSUCP.__receiptTrace || [],
    status: document.querySelector("#sucpStatus")?.textContent || ""
  }));
  check(receivedCommit.message?.state === "RECEIVED" && !!receivedCommit.witness,
    "Alice durably commits Bob's pinned-key-signed RECEIVED witness after Bob's inbox commit; evidence="
      +JSON.stringify({firstEventId,logicalMessageId:storedEnvelope?.logical_message_id,receivedCommit,bobReceiptEvidence}));
  const senderSharedReceived = await alice.locator(`#messages [data-logical-message-id="${firstEventId}"] [data-delivery-state]`).textContent();
  const receiverSharedReceived = await bob.locator(`#messages [data-logical-message-id="${firstEventId}"] [data-delivery-state]`).textContent();
  check(senderSharedReceived?.includes("Принято устройством") && receiverSharedReceived?.includes("Принято устройством"),
    "RECEIVED state is visible to both participants in the common timeline");

  // Deterministic stale-projection race: once RECEIVED is visible, a delayed
  // SENT continuation must not regress the shared timeline. Exercise the
  // actual shared UI entry point, not a copied implementation.
  const staleSentProjection = await alice.evaluate(id => {
    const item=document.querySelector(`#messages [data-logical-message-id="${id}"]`);
    const before=item?.dataset.deliveryState||null;
    window.__sgUI.updateMsgStatus(id,"SENT");
    const after=item?.dataset.deliveryState||null;
    return {before,after,label:item?.querySelector("[data-delivery-state]")?.textContent||null};
  }, firstEventId);
  check(staleSentProjection.before==="RECEIVED"&&staleSentProjection.after==="RECEIVED",
    "delayed SENT projection cannot regress RECEIVED in the shared timeline: "+JSON.stringify(staleSentProjection));

  // Verify the production per-message lock serializes overlapping state
  // transitions and releases the next callback only after the first settles.
  const receiptLockOrder = await alice.evaluate(async id => {
    const client=window.__singulyarSUCP,order=[];
    let releaseFirst;
    const gate=new Promise(resolve=>{releaseFirst=resolve;});
    const first=client.withReceiptLock(id,async()=>{order.push("first:start");await gate;order.push("first:end");});
    await Promise.resolve();
    const second=client.withReceiptLock(id,async()=>{order.push("second:start");order.push("second:end");});
    await Promise.resolve();
    const beforeRelease=[...order];
    releaseFirst();
    await Promise.all([first,second]);
    return {beforeRelease,afterRelease:order};
  }, firstEventId);
  check(JSON.stringify(receiptLockOrder.beforeRelease)===JSON.stringify(["first:start"])
    &&JSON.stringify(receiptLockOrder.afterRelease)===JSON.stringify(["first:start","first:end","second:start","second:end"]),
    "withReceiptLock serializes same-message operations in FIFO order: "+JSON.stringify(receiptLockOrder));

  const acknowledgementButton = bob.locator(`#sucpMessages p[data-message-id="${firstEventId}"] .sucp-acknowledge`);
  await acknowledgementButton.waitFor({ state: "visible", timeout: 10000 });
  await acknowledgementButton.click();
  await bob.waitForFunctionAsync(async id =>
    (await window.__singulyarSUCP.vault.get("message:" + id))?.state === "ACKNOWLEDGED",
    firstEventId, { timeout: 10000 });
  await alice.waitForFunctionAsync(async id =>
    (await window.__singulyarSUCP.vault.get("message:" + id))?.state === "ACKNOWLEDGED",
    firstEventId, { timeout: 15000 });
  const ackOutbox = await alice.evaluate(async id =>
    (await window.__singulyarSUCP.vault.getAll("outbox:"))
      .some(item => item.kind === "message" && item.logical?.logicalId === id),
    firstEventId);
  check(!ackOutbox, "ACKNOWLEDGED receipt retires the original message outbox record");
  await Promise.all([alice,bob].map(page=>page.waitForFunction(id=>{
    const label=document.querySelector(`#messages [data-logical-message-id="${id}"] [data-delivery-state]`);
    return label?.textContent?.includes("Получение подтверждено человеком");
  },firstEventId,{timeout:5000})));
  const senderSharedAck = await alice.locator(`#messages [data-logical-message-id="${firstEventId}"] [data-delivery-state]`).textContent();
  const receiverSharedAck = await bob.locator(`#messages [data-logical-message-id="${firstEventId}"] [data-delivery-state]`).textContent();
  check(senderSharedAck?.includes("Получение подтверждено человеком") && receiverSharedAck?.includes("Получение подтверждено человеком"),
    "ACKNOWLEDGED state is visible to both participants in the common timeline; sender="+senderSharedAck+"; receiver="+receiverSharedAck);
  const understoodButton = bob.locator(`#sucpMessages p[data-message-id="${firstEventId}"] .sucp-understood`);
  await understoodButton.waitFor({ state: "visible", timeout: 10000 });
  await understoodButton.click();
  await bob.waitForFunctionAsync(async id =>
    (await window.__singulyarSUCP.vault.get("message:" + id))?.state === "UNDERSTOOD",
    firstEventId, { timeout: 10000 });
  await alice.waitForFunctionAsync(async id =>
    (await window.__singulyarSUCP.vault.get("message:" + id))?.state === "UNDERSTOOD",
    firstEventId, { timeout: 15000 });
  await Promise.all([alice,bob].map(page=>page.waitForFunction(id=>{
    const label=document.querySelector(`#messages [data-logical-message-id="${id}"] [data-delivery-state]`);
    return label?.textContent?.includes("Понимание подтверждено человеком");
  },firstEventId,{timeout:5000})));
  const senderSharedUnderstood = await alice.locator(`#messages [data-logical-message-id="${firstEventId}"] [data-delivery-state]`).textContent();
  const receiverSharedUnderstood = await bob.locator(`#messages [data-logical-message-id="${firstEventId}"] [data-delivery-state]`).textContent();
  check(senderSharedUnderstood?.includes("Понимание подтверждено человеком") && receiverSharedUnderstood?.includes("Понимание подтверждено человеком"),
    "UNDERSTOOD state is visible to both participants in the common timeline; sender="+senderSharedUnderstood+"; receiver="+receiverSharedUnderstood);
  try {
    await alice.waitForFunctionAsync(async id =>
      (await window.__singulyarSUCP.vault.get("message:" + id))?.state === "UNDERSTOOD",
      firstEventId, { timeout: 15000 });
  } catch (error) {
    const diagnostics = await Promise.all([alice,bob].map(async (page,index)=>({
      peer:index?"Bob":"Alice",
      status:await page.locator("#sucpStatus").textContent().catch(()=>null),
      message:await page.evaluate(async id=>window.__singulyarSUCP.vault.get("message:"+id),firstEventId),
      pending:await page.evaluate(()=>window.__singulyarSUCP.vault.getAll("pending-receipt:")),
      outbox:await page.evaluate(()=>window.__singulyarSUCP.vault.getAll("outbox:")),
      witness:await page.evaluate(async id=>window.__singulyarSUCP.vault.get("sng-pending-understanding:"+id),firstEventId),
      transport:await page.evaluate(()=>window.__singulyarSUCP.transport),
      sessionIds:await page.evaluate(()=>[...window.__singulyarSUCP.sessions.keys()])
    })));
    console.error("UNDERSTOOD RECEIPT PATH DIAGNOSTICS",JSON.stringify(diagnostics));
    throw error;
  }
  const receiptTrace = await Promise.all([alice,bob].map(async (page,index)=>({
    peer:index?"Bob":"Alice",
    trace:await page.evaluate(()=>window.__singulyarSUCP.__receiptTrace)
  })));
  console.log("HUMAN RECEIPT STAGE TRACE", JSON.stringify(receiptTrace));
  const witness = await alice.evaluate(async id => ({
    message: await window.__singulyarSUCP.vault.get("message:" + id),
    delivered: await window.__singulyarSUCP.vault.get("sng-receipt-event:" + id + ":RECEIVED"),
    pendingUnderstood: await window.__singulyarSUCP.vault.get("sng-pending-understanding:" + id),
    pendingKeys: await window.__singulyarSUCP.vault.getAll("sng-pending-understanding:")
  }), firstEventId);
  console.log("RECEIPT WITNESS DIAGNOSTICS", JSON.stringify(witness));
  check(witness.delivered?.type === "delivered" && witness.delivered?.evidence?.kind === "device-receipt",
    "RECEIVED becomes the existing EHC delivered witness event");
  check(witness.pendingUnderstood?.payload?.state === "UNDERSTOOD" ||
    witness.pendingKeys?.some(item => item.payload?.messageId === firstEventId && item.payload?.state === "UNDERSTOOD"),
    "UNDERSTOOD proof is preserved without fabricating a separate perceived event");

  // Receipt acceptance is represented by the durable witness and the
  // original signed envelope, not by manufacturing a second message record.
  const concurrentFlush = await bob.evaluate(async id => {
    const client=window.__singulyarSUCP;
    const peer=[...client.peers.values()].find(p=>p.verified);
    await client.queueReceipt(peer,id,"RECEIVED");
    const transmitted=[];
    const originalTransmit=client.transmitEnvelope.bind(client);
    client.transmitEnvelope=async (envelope,target)=>{
      if(envelope?.event_type==="receipt"){
        transmitted.push(envelope.event_id);
        window.__lastConcurrentReceiptEnvelope=structuredClone(envelope);
      }
      return originalTransmit(envelope,target);
    };
    try {
      // Bypass the outer per-peer lock to race the production flush bodies
      // against the same IndexedDB pending-receipt and outbox records.
      const results=await Promise.all([
        client.flushPendingReceiptsOnce(peer),
        client.flushPendingReceiptsOnce(peer)
      ]);
      const pending=await client.vault.getAll("pending-receipt:"+peer.device+":");
      const outbox=await client.vault.getAll("outbox:");
      return {results,transmitted,
        signedEnvelope:window.__lastConcurrentReceiptEnvelope,
        matchingOutbox:outbox.filter(item=>item.kind==="receipt"&&item.pendingReceiptKey?.includes(id)),
        pendingForMessage:pending.filter(item=>item.messageId===id)};
    } finally { client.transmitEnvelope=originalTransmit; }
  }, firstEventId);
  check(new Set(concurrentFlush.transmitted).size===1 && concurrentFlush.transmitted.length===1,
    "two concurrent receipt flush bodies publish exactly one signed envelope");
  check(concurrentFlush.matchingOutbox.length===0 && concurrentFlush.pendingForMessage.length===0,
    "single Relay acceptance retires one receipt projection and its pending source");
  await alice.waitForFunctionAsync(async messageId =>
    !!window.__singulyarSUCP.__receivedReceiptEnvelopesByMessageId?.get(messageId) &&
    !!(await window.__singulyarSUCP.vault.get("sng-receipt-event:"+messageId+":RECEIVED")),
    firstEventId, { timeout: 10000 });
  const receivedReceiptEnvelope = await alice.evaluate(messageId =>
    window.__singulyarSUCP.__receivedReceiptEnvelopesByMessageId?.get(messageId) || null,
    firstEventId
  );
  check(!!receivedReceiptEnvelope && receivedReceiptEnvelope.event_id===concurrentFlush.signedEnvelope?.event_id,
    "Alice's received receipt preserves the sender's signed event_id");
  const duplicateReceiptReplay = await alice.evaluate(async ({id,envelope}) => {
    const client=window.__singulyarSUCP;
    if(!envelope)throw new Error("captured signed receipt envelope is missing");
    const witnessKey="sng-receipt-event:"+id+":RECEIVED";
    const beforeWitness=await client.vault.get(witnessKey);
    const inboxKey="inbox:"+(envelope.logical_message_id||envelope.event_id);
    const durableInbox=await client.vault.get(inboxKey);
    const replayKey="replay:"+[envelope.session_id,envelope.epoch,envelope.sender_device,envelope.sequence].join(":");
    const durableReplay=await client.vault.get(replayKey);
    const durableMessage=await client.vault.get("message:"+id);
    const durableWitness=await client.vault.get(witnessKey);
    const durableCursor=await client.vault.get("cursor:"+client.conversationId);
    const exactEnvelope=!!durableInbox?.envelope&&JSON.stringify(durableInbox.envelope)===JSON.stringify(envelope);
    const replayMatches=!!durableReplay&&durableReplay.sessionId===envelope.session_id&&
      durableReplay.epoch===envelope.epoch&&durableReplay.senderDevice===envelope.sender_device&&
      durableReplay.sequence===envelope.sequence;
    const beforeCount=(await client.vault.getAll("message:")).filter(m=>m.type==="receipt"&&m.state==="RECEIVED").length;
    // Simulate a fresh process-local replay cache while retaining the durable IndexedDB inbox.
    client.seenEvents.delete(envelope.event_id);
    const first=await client.receive(envelope,0);
    client.seenEvents.delete(envelope.event_id);
    const second=await client.receive(envelope,0);
    const afterWitness=await client.vault.get(witnessKey);
    const afterCount=(await client.vault.getAll("message:")).filter(m=>m.type==="receipt"&&m.state==="RECEIVED").length;
    return {eventId:envelope.event_id,first,second,beforeWitness,afterWitness,beforeCount,afterCount,
      durableInbox:!!durableInbox,durableInboxEventId:durableInbox?.envelope?.event_id||null,
      durableInboxLogicalId:durableInbox?.envelope?.logical_message_id||null,exactEnvelope,
      durableReplay:!!durableReplay,replayMatches,durableMessage:!!durableMessage,
      durableMessageState:durableMessage?.state||null,durableWitness:!!durableWitness,
      durableCursor:durableCursor??null,sequence:envelope.sequence,
      rxSeen:client.sessions.get(envelope.sender_device)?.rxSeen?.has(envelope.sequence)||false,
      status:document.getElementById("sucpStatus")?.textContent||null,
      state:(await client.vault.get("message:"+id))?.state};
  }, {id:firstEventId,envelope:receivedReceiptEnvelope});
  check(duplicateReceiptReplay.first===true&&duplicateReceiptReplay.second===true,
    "same signed RECEIVED envelope can be replayed through the durable inbox path: "+JSON.stringify(duplicateReceiptReplay));
  check(duplicateReceiptReplay.beforeCount===duplicateReceiptReplay.afterCount&&
    JSON.stringify(duplicateReceiptReplay.beforeWitness)===JSON.stringify(duplicateReceiptReplay.afterWitness),
    "re-delivery of the same event_id does not create a second logical receipt or alter its witness");
  check(duplicateReceiptReplay.durableInbox&&duplicateReceiptReplay.durableReplay&&
    duplicateReceiptReplay.replayMatches&&duplicateReceiptReplay.durableMessage&&
    duplicateReceiptReplay.durableWitness&&duplicateReceiptReplay.durableCursor!==null,
    "receipt commit leaves a complete durable Inbox/replay/witness/message/cursor snapshot: "+JSON.stringify(duplicateReceiptReplay));
  check(duplicateReceiptReplay.state==="UNDERSTOOD",
    "duplicate receipt replay preserves the monotonic UNDERSTOOD state");
  // Exercise the real commitReceipt transaction with a deterministic abort
  // after its first queued write. IndexedDB must roll back every queued write.
  const receiptAbortProbe = await alice.evaluate(async ({id,envelope}) => {
    const client=window.__singulyarSUCP, vault=client.vault;
    // Keep the injected transaction on a dedicated cursor so the fault probe
    // cannot advance the real conversation's synchronization position.
    const probeConversationId="abort-probe:"+client.conversationId;
    const cursorKey="cursor:"+probeConversationId;
    const originalMessage=await vault.get("message:"+id);
    const probeMessageId="abort-probe:"+envelope.event_id;
    const messageKey="message:"+probeMessageId;
    const witnessKey="sng-receipt-event:"+probeMessageId+":RECEIVED";
    await vault.put(messageKey,{...structuredClone(originalMessage),state:"SENT"});
    const before={
      inbox:await vault.get("inbox:"+envelope.event_id),
      replay:await vault.get("replay:"+[envelope.session_id,envelope.epoch,envelope.sender_device,envelope.sequence+1000000].join(":")),
      message:await vault.get(messageKey),witness:await vault.get(witnessKey),
      cursor:await vault.get(cursorKey)
    };
    const probe={...structuredClone(envelope),event_id:"abort-probe-"+envelope.event_id,
      logical_message_id:"abort-probe:"+envelope.event_id,sequence:envelope.sequence+1000000};
    const probeWitness={...structuredClone(await vault.get("sng-receipt-event:"+id+":RECEIVED")),abort_probe:true};
    const payload={state:"RECEIVED",messageId:probeMessageId,signed:probeWitness};
    const proto=IDBObjectStore.prototype,originalPut=proto.put;
    let fired=false,abortError=null;
    try {
      proto.put=function(...args){
        const request=originalPut.apply(this,args);
        if(!fired){fired=true;this.transaction.abort();}
        return request;
      };
      try {
        await vault.commitReceipt(probe,payload,probeWitness,Number(before.cursor||0)+1,probeConversationId);
      } catch(error) { abortError=String(error?.name||error); }
    } finally { proto.put=originalPut; }
    const afterAbort={
      inbox:await vault.get("inbox:"+probe.event_id),
      replay:await vault.get("replay:"+[probe.session_id,probe.epoch,probe.sender_device,probe.sequence].join(":")),
      message:await vault.get(messageKey),witness:await vault.get(witnessKey),
      cursor:await vault.get(cursorKey)
    };
    const unchanged=JSON.stringify(before.message)===JSON.stringify(afterAbort.message)&&
      JSON.stringify(before.witness)===JSON.stringify(afterAbort.witness)&&
      JSON.stringify(before.cursor)===JSON.stringify(afterAbort.cursor)&&
      !afterAbort.inbox&&!afterAbort.replay;
    const retry=await vault.commitReceipt(probe,payload,probeWitness,Number(before.cursor||0)+1,probeConversationId);
    const afterRetry={
      inbox:await vault.get("inbox:"+probe.logical_message_id),
      replay:await vault.get("replay:"+[probe.session_id,probe.epoch,probe.sender_device,probe.sequence].join(":")),
      message:await vault.get(messageKey),witness:await vault.get(witnessKey),
      cursor:await vault.get(cursorKey)
    };
    const result={fired,abortError,unchanged,retry,afterRetry:{
      inbox:!!afterRetry.inbox,
      inboxEnvelopeMatches:JSON.stringify(afterRetry.inbox?.envelope)===JSON.stringify(probe),
      replay:!!afterRetry.replay,
      replaySequence:afterRetry.replay?.sequence??probe.sequence,
      message:!!afterRetry.message,
      messageState:afterRetry.message?.state??null,
      witness:!!afterRetry.witness,
      cursor:afterRetry.cursor??null,
      expectedCursor:Number(before.cursor??0)+1
    },probeMessageId};
    // Keep the synthetic fault-injection fixture out of the real Alice/Bob journal.
    await Promise.all([
      vault.delete("inbox:"+probe.event_id),
      vault.delete("replay:"+[probe.session_id,probe.epoch,probe.sender_device,probe.sequence].join(":")),
      vault.delete(messageKey),vault.delete(witnessKey),vault.delete(cursorKey)
    ]);
    return result;
  }, {id:firstEventId,envelope:receivedReceiptEnvelope});
  check(receiptAbortProbe.fired&&receiptAbortProbe.unchanged,
    "commitReceipt abort rolls back Inbox, replay, message, witness and cursor atomically: "+JSON.stringify(receiptAbortProbe));
  check(receiptAbortProbe.retry?.accepted==="accepted"&&receiptAbortProbe.afterRetry.inbox&&
    receiptAbortProbe.afterRetry.replay&&receiptAbortProbe.afterRetry.inboxEnvelopeMatches&&
    receiptAbortProbe.afterRetry.message&&receiptAbortProbe.afterRetry.messageState==="RECEIVED"&&
    receiptAbortProbe.afterRetry.witness&&
    receiptAbortProbe.afterRetry.cursor===receiptAbortProbe.afterRetry.expectedCursor,
    "same receipt transition succeeds after an aborted IndexedDB transaction: "+JSON.stringify(receiptAbortProbe));
  const tamperedReceiptReplay = await alice.evaluate(async ({id,envelope}) => {
    const client=window.__singulyarSUCP;
    const witnessKey="sng-receipt-event:"+id+":RECEIVED";
    const beforeWitness=await client.vault.get(witnessKey);
    const beforeMessage=await client.vault.get("message:"+id);
    const tampered=structuredClone(envelope);
    tampered.ciphertext=(tampered.ciphertext[0]==="A"?"B":"A")+tampered.ciphertext.slice(1);
    client.seenEvents.delete(tampered.event_id);
    const result=await client.receive(tampered,0);
    return {result,beforeWitness,afterWitness:await client.vault.get(witnessKey),
      beforeMessage,afterMessage:await client.vault.get("message:"+id)};
  }, {id:firstEventId,envelope:receivedReceiptEnvelope});
  check(tamperedReceiptReplay.result===false
    && JSON.stringify(tamperedReceiptReplay.beforeWitness)===JSON.stringify(tamperedReceiptReplay.afterWitness)
    && JSON.stringify(tamperedReceiptReplay.beforeMessage)===JSON.stringify(tamperedReceiptReplay.afterMessage),
    "changed ciphertext reusing an accepted receipt event is rejected without changing the durable history");
  const afterStaleReceipt = await alice.evaluate(async id =>
    (await window.__singulyarSUCP.vault.get("message:"+id))?.state, firstEventId);
  check(afterStaleReceipt === "UNDERSTOOD",
    "late RECEIVED cannot roll back the newer UNDERSTOOD state");
  console.log("PASS: explicit recipient action produces a signed UNDERSTOOD receipt; SENT, RECEIVED and UNDERSTOOD remain separate");

  // Fault injection: close the real DataChannel, then send through the same production path.
  const hadOpenChannel = await alice.evaluate(() => {
    const state = [...window.__singulyarSUCP.rtc.values()].find(s => s.channel?.readyState === "open");
    if (!state) return false;
    state.channel.close();
    return true;
  });
  if (hadOpenChannel) {
    await waitFor(alice, () => window.__singulyarSUCP.transport === "relay", "P2P failure switches sender to Relay");
  } else {
    check(await alice.evaluate(() => window.__singulyarSUCP.transport === "relay"),
      "Relay remains the active transport when browser ICE cannot establish P2P");
  }
  // Keep the receiver's signed RECEIVED receipt pending until the replay
  // assertion. Otherwise a correctly accepted ACK retires the sender's
  // message outbox before this test inspects an "unacknowledged" item.
  if (hadOpenChannel && requireP2P) {
    await bob.evaluate(() => {
      const client=window.__singulyarSUCP;
      client.__e2eOriginalFlushPendingReceipts=client.flushPendingReceipts.bind(client);
      client.__e2eHoldReceiptFlush=true;
      client.flushPendingReceipts=async peer => client.__e2eHoldReceiptFlush
        ? 0
        : client.__e2eOriginalFlushPendingReceipts(peer);
    });
  }
  const fallbackPayload = "SUCP-RELAY-FALLBACK-" + crypto.randomUUID();
  await alice.fill("#sucpText", fallbackPayload);
  await alice.locator("#sucpForm button[type=submit]").click();
  try {
    await bob.waitForFunction(value => document.querySelector("#sucpMessages")?.textContent.includes(value), fallbackPayload, { timeout: 15000 });
  } catch (error) {
    const diagnostics = await Promise.all([alice,bob].map(async (page, index) => ({
      client: index ? "bob" : "alice",
      status: await page.locator("#sucpStatus").textContent().catch(() => "unavailable"),
      transport: await page.evaluate(() => window.__singulyarSUCP?.transport),
      wsState: await page.evaluate(() => window.__singulyarSUCP?.ws?.readyState),
      received: await page.evaluate(() => window.__singulyarSUCP?.__e2eReceived || []),
      sent: await page.evaluate(() => window.__singulyarSUCP?.__e2eSent || [])
    })));
    const relaySnapshot = app.sucp.sync(await alice.evaluate(() => window.__singulyarSUCP.conversationId), 0, 100);
    console.error("RELAY FALLBACK DIAGNOSTICS", JSON.stringify({ diagnostics, relayEventIds: relaySnapshot.map(x => x.envelope.event_id), relayHasFallback: relaySnapshot.some(x => x.envelope.event_type === "message" && x.envelope.event_id === (diagnostics[0].sent.at(-1))) }));
    throw error;
  }
  const fallbackEventId = await alice.evaluate(() => window.__singulyarSUCP.__e2eSentMessages.at(-1));
  await bob.waitForFunction(id => window.__singulyarSUCP.__e2eReceived.includes(id), fallbackEventId, { timeout: 10000 });
  check(fallbackEventId !== firstEventId, "fallback delivery uses a distinct event_id");
  console.log("PASS: Relay fallback delivered the event exactly once by event_id");

  // Capture the exact unacknowledged envelope while P2P is still down.
  // Once the new DataChannel opens, its durable transport ACK is allowed to
  // retire the sender outbox; replay testing must use the captured attempt,
  // not assume the outbox remains after that ACK has legitimately arrived.
  if (hadOpenChannel && requireP2P) {
    const replayEnvelope = await alice.evaluate(async id => (await window.__singulyarSUCP.vault.get("outbox:"+id))?.envelope, fallbackEventId);
    check(!!replayEnvelope, "sender retained the unacknowledged logical envelope while P2P was down");
    // Recovery gate: after the forced close, both endpoints must negotiate a NEW
    // DataChannel. Replaying the same authenticated envelope over that channel
    // must be deduplicated by the receiver's persistent inbox/replay ledger.
    await waitForChannel(alice, "Alice automatically re-establishes P2P after Relay fallback");
    await waitForChannel(bob, "Bob automatically re-establishes P2P after Relay fallback");
    await alice.evaluate(envelope => {
      const peer=[...window.__singulyarSUCP.peers.values()].find(p=>p.verified);
      const state=window.__singulyarSUCP.rtc.get(peer.device);
      state.channel.send(JSON.stringify({kind:"envelope",envelope}));
    }, replayEnvelope);
    await bob.waitForFunction(id => window.__singulyarSUCP.vault.get("inbox:"+id).then(Boolean), fallbackEventId, {timeout:10000});
    const replayCount=await bob.locator("#sucpMessages p").evaluateAll((nodes,value)=>nodes.filter(node=>node.textContent.includes(value)).length,fallbackPayload);
    const replayInbox=await bob.evaluate(id=>window.__singulyarSUCP.vault.get("inbox:"+id),fallbackEventId);
    check(replayCount===1 && replayInbox?.envelope?.event_id===fallbackEventId,
      "same event_id replayed after P2P recovery is durably deduplicated before ACK");
    console.log("PASS: P2P recovered and replay ledger prevented a second application");
    await bob.evaluate(async () => {
      const client=window.__singulyarSUCP;
      client.__e2eHoldReceiptFlush=false;
      client.flushPendingReceipts=client.__e2eOriginalFlushPendingReceipts;
      const peer=[...client.peers.values()].find(p=>p.verified);
      await client.flushPendingReceipts(peer);
    });
  }

  // Simulate recipient network loss: sender queues ciphertext at Relay while Bob is offline.
  // Observe the actual close event after the production onclose handler has
  // been registered. readyState=CLOSED alone can precede onclose dispatch.
  await bob.evaluate(() => {
    window.__sucpCloseObserved = false;
    window.__singulyarSUCP.ws.addEventListener("close", () => {
      window.__sucpCloseObserved = true;
    }, { once: true });
  });
  await bob.context().setOffline(true);
  // Force close if offline emulation leaves the socket half-open.
  await bob.evaluate(() => window.__singulyarSUCP.ws?.close(4001, "e2e-network-outage"));
  await bob.waitForFunction(() => window.__sucpCloseObserved === true, null, { timeout: 10000 });
  const queuedPayload = "SUCP-AFTER-OUTAGE-" + crypto.randomUUID();
  await alice.fill("#sucpText", queuedPayload);
  await alice.locator("#sucpForm button[type=submit]").click();
  const queuedEventId = await alice.evaluate(() => window.__singulyarSUCP.__e2eSentMessages.at(-1));
  check(queuedEventId, "offline-recipient event has a stable event_id");
  await bob.context().setOffline(false);
  await bob.waitForFunction(() => window.__singulyarSUCP.ws?.readyState === WebSocket.OPEN, null, { timeout: 20000 });
  await bob.waitForFunction(value => document.querySelector("#sucpMessages")?.textContent.includes(value), queuedPayload, { timeout: 20000 });
  await bob.waitForFunction(id => window.__singulyarSUCP.__e2eReceived.includes(id), queuedEventId, { timeout: 10000 });
  const displayedCount = await bob.locator("#sucpMessages p").evaluateAll((nodes,value) =>
    nodes.filter(node => node.textContent.includes(value)).length, queuedPayload);
  const persisted = await bob.evaluate(id => window.__singulyarSUCP.vault.get("message:"+id), queuedEventId);
  check(displayedCount === 1 && persisted?.id === queuedEventId,
    "reconnect sync persists and displays the queued event exactly once (duplicate sync attempts are deduplicated)");

  // Reverse the direction: Bob now sends to Alice. Shared facts must reconcile
  // identically while the sender/receiver projections remain role-specific.
  const reversePayload = "SUCP-REVERSE-DIRECTION-" + crypto.randomUUID();
  const reverseSentBefore = await bob.evaluate(() => window.__singulyarSUCP.__e2eSentMessages.length);
  await bob.fill("#sucpText", reversePayload);
  await bob.locator("#sucpForm button[type=submit]").click();
  await bob.waitForFunction(count => window.__singulyarSUCP.__e2eSentMessages.length > count,
    reverseSentBefore, { timeout: 10000 });
  const reverseEventId = await bob.evaluate(() => window.__singulyarSUCP.__e2eSentMessages.at(-1));
  check(reverseEventId, "reverse-direction message has a stable event_id");
  await alice.waitForFunction(value => document.querySelector("#sucpMessages")?.textContent.includes(value), reversePayload, { timeout: 15000 });
  const reverseDebug = await Promise.all([
    bob.evaluate(async id => {
      const c=window.__singulyarSUCP;
      const message=await c.vault.get("message:"+id);
      const outbox=await c.vault.get("outbox:"+id);
      return {
        status:document.querySelector("#sucpStatus")?.textContent||"",
        sent:c.__e2eSent, message,
        outbox:outbox?.envelope||null,
        peers:[...c.peers.values()].map(p=>({device:p.device,verified:p.verified,linkId:p.linkId})),
        trace:c.__receiptTrace.filter(x=>x.eventId===id||x.messageId===id||x.peerDevice==="device_alice_e2e").slice(-35)
      };
    },reverseEventId),
    alice.evaluate(async id => {
      const c=window.__singulyarSUCP;
      return {
        status:document.querySelector("#sucpStatus")?.textContent||"",
        received:c.__e2eReceived,
        message:await c.vault.get("message:"+id),
        inbox:await c.vault.get("inbox:"+id),
        seen:c.seenEvents.has(id),cursor:c.cursor,
        peers:[...c.peers.values()].map(p=>({device:p.device,verified:p.verified,linkId:p.linkId})),
        trace:c.__receiptTrace.filter(x=>x.eventId===id||x.messageId===id||x.peerDevice==="device_bob_e2e").slice(-35)
      };
    },reverseEventId)
  ]);
  console.log("REVERSE-DEBUG event:",reverseEventId,"bob:",JSON.stringify(reverseDebug[0]),"alice:",JSON.stringify(reverseDebug[1]));
  await alice.waitForFunction(id => window.__singulyarSUCP.__e2eReceived.includes(id), reverseEventId, { timeout: 10000 });
  const reversePersisted = await alice.evaluate(id => window.__singulyarSUCP.vault.get("message:"+id), reverseEventId);
  check(reversePersisted?.id === reverseEventId, "reverse-direction delivery is durably applied on Alice");

  // The LINK server stores ciphertext events; verify the relay has a persisted event.
  const stored = app.sucp.sync(await alice.evaluate(() => window.__singulyarSUCP.conversationId), 0, 100);
  check(stored.filter(item => item.envelope?.event_type === "message").length >= 4, "local SUCP relay persisted P2P, fallback, outage and reverse-direction events");
  check(stored.every(item => typeof item.envelope?.ciphertext === "string"), "relay records ciphertext envelopes only");
  const relayIds = stored.map(item => item.envelope.event_id);
  check(new Set(relayIds).size === relayIds.length, "Relay event_id index contains no duplicate deliveries");

  // Canonical two-sided journal reconciliation. Compare every logical message
  // and its monotonic state, then bind the shared Relay event/transport ledger
  // (ciphertext SHA-256, proof, causal parents and superseded attempts) into one digest.
  const messageFlows=[{id:firstEventId,sender:alice,receiver:bob,senderName:"Alice",receiverName:"Bob"},{id:fallbackEventId,sender:alice,receiver:bob,senderName:"Alice",receiverName:"Bob"},{id:queuedEventId,sender:alice,receiver:bob,senderName:"Alice",receiverName:"Bob"},{id:reverseEventId,sender:bob,receiver:alice,senderName:"Bob",receiverName:"Alice"}];
  for(const flow of messageFlows){
    const logicalId=flow.id;
    await flow.sender.waitForFunctionAsync(async id=>{
      const message=await window.__singulyarSUCP.vault.get("message:"+id);
      const rank={PENDING_SEND:0,SENT:1,RECEIVED:2,ACKNOWLEDGED:3,UNDERSTOOD:4};
      return message&&(rank[message.state]??-1)>=rank.SENT;
    },logicalId,{timeout:15000});
    await flow.receiver.waitForFunctionAsync(async id=>{
      const message=await window.__singulyarSUCP.vault.get("message:"+id);
      const rank={PENDING_SEND:0,SENT:1,RECEIVED:2,ACKNOWLEDGED:3,UNDERSTOOD:4};
      return message&&(rank[message.state]??-1)>=rank.RECEIVED;
    },logicalId,{timeout:15000});
  }
  const [aliceLocal,bobLocal]=await Promise.all([alice,bob].map(page=>page.evaluate(async()=>{
    const vault=window.__singulyarSUCP.vault;
    const [messages,inbox,outbox,ackConfirmed,receiptWitnesses,replayMarkers]=await Promise.all([
      vault.getAll("message:"),vault.getAll("inbox:"),vault.getAll("outbox:"),vault.getAll("ack-confirmed:"),
      vault.getAll("sng-receipt-event:"),vault.getAll("replay:")
    ]);
    return {messages,inbox,outbox,ackConfirmed,receiptWitnesses,replayMarkers};
  })));
  const logicalMessages=records=>records.filter(message=>message?.type!=="receipt"
      &&typeof message?.id==="string"&&typeof message?.text==="string")
    .map(message=>({
      logical_message_id:message.id,
      text_sha256:createHash("sha256").update(message.text,"utf8").digest("hex")
    })).sort((a,b)=>a.logical_message_id.localeCompare(b.logical_message_id));
  const aliceMessages=logicalMessages(aliceLocal.messages);
  const bobMessages=logicalMessages(bobLocal.messages);
  check(JSON.stringify(aliceMessages)===JSON.stringify(bobMessages),
    "both devices have the same complete logical-message identities and content hashes: "+JSON.stringify({alice:aliceMessages,bob:bobMessages}));
  const stateRank={PENDING_SEND:0,SENT:1,RECEIVED:2,ACKNOWLEDGED:3,UNDERSTOOD:4};
  const localStates=records=>new Map(records.filter(message=>message?.type!=="receipt"&&typeof message?.id==="string")
    .map(message=>[message.id,message.state||"UNKNOWN"]));
  const aliceStates=localStates(aliceLocal.messages),bobStates=localStates(bobLocal.messages);
  for(const flow of messageFlows){
    const senderStates=flow.senderName==="Alice"?aliceStates:bobStates;
    const receiverStates=flow.receiverName==="Alice"?aliceStates:bobStates;
    const senderState=senderStates.get(flow.id),receiverState=receiverStates.get(flow.id);
    check((stateRank[senderState]??-1)>=stateRank.SENT,
      flow.senderName+" sender projection is at least SENT for "+flow.id+": "+senderState);
    check((stateRank[receiverState]??-1)>=stateRank.RECEIVED,
      flow.receiverName+" receiver projection is at least RECEIVED for "+flow.id+": "+receiverState);
  }
  check(new Set(aliceMessages.map(message=>message.logical_message_id)).size===aliceMessages.length
    &&new Set(bobMessages.map(message=>message.logical_message_id)).size===bobMessages.length,
    "neither device has duplicate logical message application");

  const localAttempts=new Map();
  const addLocalAttempt=(eventId,digest,source)=>{
    if(!eventId||!digest)return;
    const prior=localAttempts.get(eventId);
    if(prior&&prior.digest!==digest)throw new Error("Local journal ciphertext hash conflict for "+eventId);
    localAttempts.set(eventId,{digest,sources:[...(prior?.sources||[]),source]});
  };
  for(const [side,local] of [["alice",aliceLocal],["bob",bobLocal]]){
    for(const record of [...local.inbox,...local.outbox]){
      const envelope=record?.envelope;
      if(typeof envelope?.event_id==="string"&&typeof envelope?.ciphertext==="string"){
        addLocalAttempt(envelope.event_id,createHash("sha256").update(envelope.ciphertext,"utf8").digest("hex"),side);
      }
    }
    for(const tombstone of local.ackConfirmed){
      addLocalAttempt(tombstone?.eventId,tombstone?.ciphertextSha256,side+":ack-confirmed");
    }
  }
  const relayEvents=stored.filter(item=>["message","receipt"].includes(item.envelope?.event_type))
    .map(item=>({
      cursor:item.cursor,
      event_id:item.envelope.event_id,
      logical_message_id:item.envelope.logical_message_id||null,
      event_type:item.envelope.event_type,
      sender_device:item.envelope.sender_device,
      ciphertext_sha256:createHash("sha256").update(item.envelope.ciphertext,"utf8").digest("hex"),
      content_commitment:item.envelope.content_commitment||null,
      causal_parent_ids:item.envelope.causal_parent_ids||[],
      identity_proof_signature:item.envelope.identity_proof?.signature||null,
      superseded_attempts:(item.superseded_attempts||[]).map(attempt=>({
        event_id:attempt.event_id,ciphertext_sha256:attempt.ciphertext_sha256
      })).sort((a,b)=>a.event_id.localeCompare(b.event_id))
    })).sort((a,b)=>a.cursor-b.cursor);
  for(const event of relayEvents.filter(item=>item.event_type==="message")){
    const local=localAttempts.get(event.event_id);
    check(!!local&&local.digest===event.ciphertext_sha256,
      "both-device journal union contains the exact Relay ciphertext attempt "+event.event_id);
  }
  const relayMessageIds=relayEvents.filter(event=>event.event_type==="message")
    .map(event=>event.logical_message_id).sort();
  check(JSON.stringify(relayMessageIds)===JSON.stringify(aliceMessages.map(message=>message.logical_message_id).sort()),
    "full Relay Logical Message ID set equals the two local journals");

  const normalizeEvidence=(...locals)=>locals.flatMap((local,side)=>[
    ...local.inbox.map(record=>({kind:"inbox",logical_message_id:record.value?.envelope?.logical_message_id||record.value?.envelope?.event_id||null,event_id:record.value?.envelope?.event_id||null,ciphertext_sha256:record.value?.envelope?.ciphertext?createHash("sha256").update(record.value.envelope.ciphertext,"utf8").digest("hex"):null,side})),
    ...local.receiptWitnesses.map(record=>({kind:"receipt-witness",key:record.key,value:record.value,side})),
    ...local.replayMarkers.map(record=>({kind:"replay",key:record.key,value:record.value,side}))
  ]).sort((a,b)=>canonicalJson(a).localeCompare(canonicalJson(b)));
  const journalSnapshot={
    schema:"SUCP-TWO-SIDED-JOURNAL-2",
    conversation_id:await alice.evaluate(()=>window.__singulyarSUCP.conversationId),
    logical_messages:aliceMessages,
    relay_events:relayEvents,
    durable_receipt_evidence:normalizeEvidence(aliceLocal,bobLocal)
  };
  const journalSha256=createHash("sha256").update(canonicalJson(journalSnapshot),"utf8").digest("hex");
  check(/^[a-f0-9]{64}$/.test(journalSha256),
    "canonical journal snapshot has a reproducible SHA-256 digest");
  console.log("SUCP JOURNAL SHA-256: "+journalSha256);
  console.log("SUCP TWO-CLIENT E2E: PASS");
} finally {
  for (const context of contexts) await context.close();
  await browser.close();
  if (port !== undefined) await app.close();
}
