// WP03: live WSS signaling gate against the real LINK server and the real
// native Rust peer.
//
// Acceptance (issue #187):
// - a live WSS handshake passes ONLY with a valid, trusted, host-matching
//   certificate;
// - three negative TLS tests block the connection (self-signed/untrusted,
//   expired, wrong-host) on BOTH the Node ws client and the native peer;
// - the private-CA extension (SUCP_TLS_CA) extends the trust anchor set
//   without ever weakening chain/hostname validation.
//
// Certificates are committed fixtures (tests/fixtures/wp03-tls/) so the test
// is deterministic on any runner and needs no openssl at runtime. They are
// test-only, non-secret localhost/other.host identities.
// Run: node tests/sucp-wss-tls.e2e.mjs
import { spawn } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../server/index.mjs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const WebSocket = require("ws");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, "fixtures", "wp03-tls");
const RUST_BIN = process.env.SUCP_RUST_BIN
  || fileURLToPath(new URL("../../../rust/target/debug/sucp-link-peer", import.meta.url));

const read = name => readFileSync(path.join(FIXTURES, name), "utf8");
const CA = read("ca-cert.pem");

const check = (condition, message) => {
  if (!condition) throw new Error("FAIL: " + message);
  console.log("PASS: " + message);
};

const servers = [];

async function startTlsServer(certName, keyName) {
  const app = createApp({
    tls: { cert: read(certName), key: read(keyName) },
    bridgesConfig: [],
    env: { STUN_URL: "stun:127.0.0.1:9" },
  });
  const port = await app.listen(0, "127.0.0.1");
  const server = { app, port };
  servers.push(server);
  return server;
}

/**
 * Attempt a live WSS handshake with the Node ws client (the same client the
 * browser-side LINK stack depends on). Resolves {opened, error} and always
 * terminates the socket — never hangs on a refusal.
 */
function wsHandshake(url, caPem) {
  return new Promise(resolve => {
    const options = caPem ? { ca: [caPem] } : {};
    const ws = new WebSocket(url, options);
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      try { ws.terminate(); } catch {}
      resolve(result);
    };
    const guard = setTimeout(() => finish({ opened: false, error: "handshake timeout (5s)" }), 5000);
    ws.on("open", () => { clearTimeout(guard); finish({ opened: true, error: null }); });
    ws.on("error", error => { clearTimeout(guard); finish({ opened: false, error: `${error.code || ""} ${error.message}`.trim() }); });
    ws.on("close", () => { clearTimeout(guard); finish({ opened: false, error: "closed before open" }); });
  });
}

/**
 * Run the native Rust peer against a live WSS endpoint. Resolves after the
 * peer either emits its signed identity (handshake + join + key package
 * published over WSS) or exits.
 */
function rustPeerHandshake(url, { caPath = null, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const stateDir = mkdtempSync(path.join(tmpdir(), "wp03-peer-"));
    const child = spawn(RUST_BIN, [url, "WP03TLSTEST01", "conv-wp03-tls", "browser-device", "fp-not-pinned-here", "rust-wp03-device", "WP03 Native"], {
      env: {
        ...process.env,
        SUCP_IDENTITY_SEED: "11".repeat(32),
        SUCP_JOURNAL_KEY: "22".repeat(32),
        SUCP_DELIVERY_DB: path.join(stateDir, "peer.sqlite"),
        ...(caPath ? { SUCP_TLS_CA: caPath } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", chunk => stdout.push(String(chunk)));
    child.stderr.on("data", chunk => stderr.push(String(chunk)));
    let exitInfo = null;
    const finish = result => {
      if (result.identityFound) {
        try { child.kill("SIGKILL"); } catch {}
        resolve(result);
        return;
      }
      if (exitInfo) { resolve(result); return; }
      // wait for exit or the timeout
    };
    const guard = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      resolve({ identityFound: false, exited: exitInfo !== null, exitInfo, stdout: stdout.join(""), stderr: stderr.join("") });
    }, timeoutMs);
    child.on("exit", (code, signal) => {
      exitInfo = { code, signal };
      clearTimeout(guard);
      resolve({
        identityFound: stdout.join("").includes('"type":"identity"'),
        exited: true,
        exitInfo,
        stdout: stdout.join(""),
        stderr: stderr.join(""),
      });
    });
    child.on("error", error => {
      clearTimeout(guard);
      reject(new Error(`rust peer spawn failed: ${error.message}`));
    });
    // Watch for identity in stream output before exit (peer may stay alive).
    const watcher = setInterval(() => {
      if (stdout.join("").includes('"type":"identity"')) {
        clearInterval(watcher);
        clearTimeout(guard);
        try { child.kill("SIGKILL"); } catch {}
        resolve({
          identityFound: true,
          exited: false,
          exitInfo: null,
          stdout: stdout.join(""),
          stderr: stderr.join(""),
        });
      }
    }, 100);
  });
}

try {
  // ---- Positive: valid CA-signed certificate for the connected host ----
  const valid = await startTlsServer("valid-cert.pem", "valid-key.pem");
  const good = await wsHandshake(`wss://localhost:${valid.port}/ws`, CA);
  check(good.opened, `live WSS handshake passes with a valid certificate (${good.error || "open"})`);
  // Round-trip through the real LINK protocol over TLS: join -> joined.
  const joined = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://localhost:${valid.port}/ws`, { ca: [CA] });
    const guard = setTimeout(() => { try { ws.terminate(); } catch {} reject(new Error("join round-trip timeout")); }, 5000);
    ws.on("open", () => ws.send(JSON.stringify({ type: "join", room: "WP03TLSTEST01", name: "node", needs: {} })));
    ws.on("message", raw => {
      const value = JSON.parse(String(raw));
      if (value.type === "joined") { clearTimeout(guard); ws.close(); resolve(value); }
      if (value.type === "error") { clearTimeout(guard); ws.close(); reject(new Error("join refused: " + value.message)); }
    });
    ws.on("error", error => { clearTimeout(guard); reject(error); });
  });
  check(!!joined.id, "LINK signaling completes over live WSS (join -> joined with member id)");

  // ---- Negative 1: self-signed certificate, no private CA trusted ----
  const selfSigned = await startTlsServer("self-signed-cert.pem", "self-signed-key.pem");
  const refusedSelfSigned = await wsHandshake(`wss://localhost:${selfSigned.port}/ws`, null);
  check(!refusedSelfSigned.opened,
    `negative TLS #1: self-signed certificate is refused (${refusedSelfSigned.error})`);

  // ---- Negative 2: expired certificate, even with the issuing CA trusted ----
  const expired = await startTlsServer("expired-cert.pem", "expired-key.pem");
  const refusedExpired = await wsHandshake(`wss://localhost:${expired.port}/ws`, CA);
  check(!refusedExpired.opened,
    `negative TLS #2: expired certificate is refused (${refusedExpired.error})`);

  // ---- Negative 3: valid chain but wrong-host certificate ----
  const wrongHost = await startTlsServer("wrong-host-cert.pem", "wrong-host-key.pem");
  const refusedWrongHost = await wsHandshake(`wss://localhost:${wrongHost.port}/ws`, CA);
  check(!refusedWrongHost.opened,
    `negative TLS #3: wrong-host certificate is refused (${refusedWrongHost.error})`);

  // ---- Native Rust peer: positive live WSS handshake ----
  const peerGood = await rustPeerHandshake(`wss://localhost:${valid.port}/ws`, {
    caPath: path.join(FIXTURES, "ca-cert.pem"),
  });
  check(peerGood.identityFound,
    "native Rust peer completes the live WSS handshake and publishes identity");

  // ---- Native Rust peer: the three negatives block the connection ----
  const peerSelfSigned = await rustPeerHandshake(`wss://localhost:${selfSigned.port}/ws`, {});
  check(!peerSelfSigned.identityFound && peerSelfSigned.exited && (peerSelfSigned.exitInfo.code !== 0),
    `native peer blocked by self-signed certificate (exit=${peerSelfSigned.exitInfo?.code}, ${peerSelfSigned.stderr.split("\n").at(-2) || "no stderr tail"})`);

  const peerExpired = await rustPeerHandshake(`wss://localhost:${expired.port}/ws`, {
    caPath: path.join(FIXTURES, "ca-cert.pem"),
  });
  check(!peerExpired.identityFound && peerExpired.exited && (peerExpired.exitInfo.code !== 0),
    `native peer blocked by expired certificate (exit=${peerExpired.exitInfo?.code})`);

  const peerWrongHost = await rustPeerHandshake(`wss://localhost:${wrongHost.port}/ws`, {
    caPath: path.join(FIXTURES, "ca-cert.pem"),
  });
  check(!peerWrongHost.identityFound && peerWrongHost.exited && (peerWrongHost.exitInfo.code !== 0),
    `native peer blocked by wrong-host certificate (exit=${peerWrongHost.exitInfo?.code})`);

  // ---- require_wss posture: the peer still refuses ws:// out of the box ----
  const plainRefusal = await new Promise(resolve => {
    const child = spawn(RUST_BIN, [`ws://localhost:${valid.port}/ws`, "WP03TLSTEST01", "conv-wp03-tls", "browser-device", "fp", "rust-wp03-device", "WP03 Native"], {
      env: { ...process.env, SUCP_REQUIRE_WSS: "1", SUCP_IDENTITY_SEED: "11".repeat(32), SUCP_JOURNAL_KEY: "22".repeat(32) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stderr = [];
    child.stderr.on("data", chunk => stderr.push(String(chunk)));
    child.on("exit", code => resolve({ code, stderr: stderr.join("") }));
    child.on("error", error => resolve({ code: -1, stderr: error.message }));
  });
  check(plainRefusal.code !== 0 && plainRefusal.stderr.includes("wss://"),
    "SUCP_REQUIRE_WSS=1 still refuses ws:// before any socket is opened");

  console.log("SUCP WSS-TLS E2E: PASS");
} finally {
  for (const server of servers.splice(0)) {
    try { await server.app.close(); } catch {}
  }
}
