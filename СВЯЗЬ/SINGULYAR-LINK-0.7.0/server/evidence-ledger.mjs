import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/**
 * Append-only room evidence journal.
 * Each line is a self-identifying event; a torn final line is ignored on replay,
 * while any malformed complete line fails startup closed.
 */
export function createRoomEvidenceLedger({ filePath = null } = {}) {
  const events = new Map();
  const byRoom = new Map();
  let fd = null;
  if (filePath) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, "utf8");
      const lines = raw.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;
        let event;
        try { event = JSON.parse(line); }
        catch (error) {
          if (i === lines.length - 1 && !raw.endsWith("\n")) {
            fs.truncateSync(filePath, Buffer.byteLength(raw.slice(0, raw.lastIndexOf("\n") + 1)));
            break;
          }
          throw new Error(`Room evidence journal corruption at line ${i + 1}: ${error.message}`);
        }
        if (!event || typeof event.eventId !== "string" || typeof event.roomId !== "string" || !event.payload) {
          throw new Error(`Room evidence journal invalid record at line ${i + 1}`);
        }
        events.set(event.eventId, event);
        if (!byRoom.has(event.roomId)) byRoom.set(event.roomId, []);
        byRoom.get(event.roomId).push(event);
      }
      if (raw && !raw.endsWith("\n")) {
        const tail = raw.slice(raw.lastIndexOf("\n") + 1);
        try { JSON.parse(tail); fs.appendFileSync(filePath, "\n"); } catch {}
      }
    }
    fd = fs.openSync(filePath, "a", 0o600);
  }
  function append(roomId, type, payload) {
    const canonical = JSON.stringify({ roomId, type, payload });
    const eventId = crypto.createHash("sha256").update(canonical).digest("hex");
    if (events.has(eventId)) return events.get(eventId);
    const event = { eventId, roomId, type, payload, recordedAt: Date.now() };
    if (fd !== null) {
      fs.writeSync(fd, JSON.stringify(event) + "\n");
      fs.fsyncSync(fd);
    }
    events.set(eventId, event);
    if (!byRoom.has(roomId)) byRoom.set(roomId, []);
    byRoom.get(roomId).push(event);
    return event;
  }
  return {
    append,
    replay(roomId) {
      return (byRoom.get(roomId) || []).map(event => ({ type: event.type, payload: event.payload, eventId: event.eventId }));
    },
    replayAll() {
      return [...byRoom.values()].flat().map(event => ({ roomId: event.roomId, type: event.type, payload: event.payload, eventId: event.eventId }));
    },
    close() { if (fd !== null) { fs.fsyncSync(fd); fs.closeSync(fd); fd = null; } }
  };
}
