import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";

const relayProgram = `
  import { createApp } from "./server/index.mjs";
  const app = createApp({ env: process.env });
  const port = await app.listen(Number(process.env.PORT), "127.0.0.1");
  process.stdout.write(JSON.stringify({ type: "ready", port }) + "\\n");
`;
const clientProgram = `
  import readline from "node:readline";
  import WebSocket from "ws";
  const ws = new WebSocket(process.env.RELAY_URL);
  const emit = value => process.stdout.write(JSON.stringify(value) + "\\n");
  const rl = readline.createInterface({ input: process.stdin });
  ws.on("error", err => emit({ type: "ws-error", message: String(err && err.message || err) }));
  ws.on("open", () => ws.send(JSON.stringify({ type: "join", room: "RECOVER01", name: process.env.CLIENT_NAME })));
  ws.on("message", raw => {
    let value; try { value = JSON.parse(raw.toString()); } catch { return; }
    if (value.type === "joined") emit({ type: "joined", id: value.id, history: value.history, messageAcks: value.messageAcks });
    else if (value.type === "chat") emit({ type: "chat", msg: value.msg });
    else if (value.type === "message:relay-stored" || value.type === "message:human-ack-recorded" || value.type === "message:ack-rejected") emit(value);
  });
  rl.on("line", line => {
    let command; try { command = JSON.parse(line); } catch { return; }
    if (command.type === "send") ws.send(JSON.stringify({ type: "chat", logicalMessageId: command.id, text: command.text }));
    else if (command.type === "ack" || command.type === "understood") ws.send(JSON.stringify({
      type: "message:human-ack", logicalMessageId: command.id,
      stage: command.type === "ack" ? "acknowledged" : "understood"
    }));
  });
  ws.on("close", () => process.exit(0));
`;

function waitFor(child, predicate, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error("child output timeout; buffer=" + JSON.stringify(buffer.slice(0, 300)) + " stderr=" + (child._stderr || "(empty)"))); }, timeoutMs);
    let buffer = "";
    const onData = chunk => {
      buffer += chunk.toString();
      for (;;) {
        const index = buffer.indexOf("\n");
        if (index < 0) break;
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        let value; try { value = JSON.parse(line); } catch { continue; }
        if (predicate(value)) { cleanup(); resolve(value); return; }
      }
    };
    const onExit = (code, signal) => { cleanup(); reject(new Error("child exited before expected event: " + code + "/" + signal)); };
    function cleanup() { clearTimeout(timer); child.stdout.off("data", onData); child.off("exit", onExit); }
    child.stdout.on("data", onData); child.on("exit", onExit);
  });
}
function startChild(args, env) {
  const child = spawn(process.execPath, args, { cwd: process.cwd(), env, stdio: ["pipe", "pipe", "pipe"] });
  child.stderr.on("data", chunk => { child._stderr = (child._stderr || "") + chunk.toString(); });
  return child;
}
function command(child, value) { child.stdin.write(JSON.stringify(value) + "\n"); }
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function stop(child, signal = "SIGKILL") {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill(signal);
  await new Promise(resolve => child.once("exit", resolve));
}

test("two client processes and Relay can all die; journal restores message and human evidence", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "communicator-process-recovery-"));
  const journal = path.join(directory, "room-evidence.jsonl");
  const port = await freePort();
  const baseEnv = { ...process.env, NODE_ENV: "test", PORT: String(port), ROOM_EVIDENCE_LEDGER_PATH: journal };
  let relay, alice, bob;
  t.after(async () => {
    await Promise.all([alice, bob, relay].filter(Boolean).map(child => stop(child, "SIGTERM")));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const startRelay = async () => {
    relay = startChild(["--input-type=module", "-e", relayProgram], baseEnv);
    const ready = await waitFor(relay, value => value.type === "ready");
    assert.equal(ready.port, port);
    return "ws://127.0.0.1:" + port + "/ws";
  };
  const startClient = async (url, name) => {
    const child = startChild(["--input-type=module", "-e", clientProgram], { ...baseEnv, RELAY_URL: url, CLIENT_NAME: name });
    child.on("error", e => console.error("DBG client spawn error:", name, e.message));
    child.stderr.on("data", c => console.error("DBG client stderr:", name, c.toString().trim().slice(0, 200)));
    child.stdout.on("data", c => console.error("DBG client stdout:", name, c.toString().trim().slice(0, 120)));
    const joined = await waitFor(child, value => value.type === "joined");
    return { child, joined };
  };

  let url = await startRelay();
  let a = await startClient(url, "Alice"); alice = a.child;
  let b = await startClient(url, "Bob"); bob = b.child;
  const messageId = "process-recovery-message-0001";
  const storedPromise = waitFor(alice, value => value.type === "message:relay-stored" && value.logicalMessageId === messageId);
  const receivedPromise = waitFor(bob, value => value.type === "chat" && value.msg.id === messageId);
  command(alice, { type: "send", id: messageId, text: "Свидетельство переживает завершение процессов" });
  const [stored, received] = await Promise.all([storedPromise, receivedPromise]);
  assert.equal(stored.durable, true);
  assert.equal(received.msg.text, "Свидетельство переживает завершение процессов");

  const ackPromise = waitFor(bob, value => value.type === "message:human-ack-recorded" && value.stage === "acknowledged");
  command(bob, { type: "ack", id: messageId });
  assert.equal((await ackPromise).logicalMessageId, messageId);
  const understoodPromise = waitFor(bob, value => value.type === "message:human-ack-recorded" && value.stage === "understood");
  command(bob, { type: "understood", id: messageId });
  assert.equal((await understoodPromise).stage, "understood");

  await Promise.all([stop(alice), stop(bob), stop(relay)]);
  alice = bob = relay = null;
  url = await startRelay();
  a = await startClient(url, "Alice восстановилась"); alice = a.child;
  b = await startClient(url, "Bob восстановился"); bob = b.child;

  for (const joined of [a.joined, b.joined]) {
    assert.equal(joined.history.length, 1);
    assert.equal(joined.history[0].id, messageId);
    assert.equal(joined.history[0].text, "Свидетельство переживает завершение процессов");
    assert.deepEqual(joined.messageAcks.map(item => item.stage), ["acknowledged", "understood"]);
  }
  const journalLines = fs.readFileSync(journal, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(journalLines.map(event => event.type), ["chat", "message-ack", "message-ack"]);
  assert.equal(new Set(journalLines.map(event => event.eventId)).size, 3);
});
