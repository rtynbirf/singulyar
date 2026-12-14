import test from "node:test";
import assert from "node:assert/strict";
import { createHumanMessage, createHumanSwitchboard } from "../public/human-switchboard.js";

const message = () => createHumanMessage({
  id: "msg-0001", conversationId: "room-0001",
  sender: { id: "device-0001", displayName: "Алиса" },
  body: "Я здесь"
});

test("one canonical human message keeps its logical identity across explicit channels", async () => {
  const seen = [];
  const board = createHumanSwitchboard({
    adapters: [
      { channel: "sucp", send: async m => { seen.push(m.id); return { status: "accepted", externalId: "attempt-1" }; } },
      { channel: "sms", send: async m => { seen.push(m.id); return { status: "queued" }; } }
    ]
  });
  const result = await board.deliver(message(), { id: "person-0002" }, ["sucp", "sms"]);
  assert.deepEqual(seen, ["msg-0001", "msg-0001"]);
  assert.deepEqual(result.results.map(x => x.status), ["accepted", "queued"]);
  assert.equal(new Set(result.results.map(x => x.messageId)).size, 1);
});

test("delivery journal records each channel result without conflating statuses", async () => {
  const journal = [];
  const board = createHumanSwitchboard({
    journal: async event => journal.push(event),
    adapters: [{ channel: "room", send: async () => ({ status: "queued" }) }]
  });
  await board.deliver(message(), { id: "person-0002" }, ["room"]);
  assert.deepEqual(journal.map(x => x.type), ["message.created", "delivery.result"]);
  assert.equal(journal[1].status, "queued");
});

test("missing secure adapter fails closed instead of silently falling back", async () => {
  const board = createHumanSwitchboard({
    adapters: [{ channel: "room", send: async () => ({ status: "accepted" }) }]
  });
  await assert.rejects(
    board.deliver(message(), { id: "person-0002" }, ["sucp"]),
    /no adapter registered/
  );
});

test("canonical message rejects empty content and invalid identities", () => {
  assert.throws(() => createHumanMessage({ id: "x", conversationId: "room", sender: { id: "device" }, body: " " }));
  assert.throws(() => createHumanMessage({ id: "x", conversationId: "room", sender: { id: "" }, body: "hello" }));
});

test("unavailable secure route preserves the reason and does not change the selected route", async () => {
  const board = createHumanSwitchboard({
    adapters: [
      { channel: "room", send: async () => ({ status: "queued" }) },
      { channel: "sucp", send: async () => ({ status: "unavailable", reason: "Нет проверенного устройства" }) }
    ]
  });
  const result = await board.deliver(message(), { id: "person-0002" }, ["room", "sucp"]);
  assert.deepEqual(result.results.map(x => x.status), ["queued", "unavailable"]);
  assert.equal(result.results[1].reason, "Нет проверенного устройства");
});

test("canonical room message id is transport-independent and can be replayed unchanged", async () => {
  const seen = [];
  const board = createHumanSwitchboard({
    adapters: [
      { channel: "room", send: async m => { seen.push(["room", m.id]); return { status: "queued" }; } },
      { channel: "sms", send: async m => { seen.push(["sms", m.id]); return { status: "accepted", externalId: "provider-accepted" }; } }
    ]
  });
  const canonical = message();
  await board.deliver(canonical, { id: "person-0002" }, ["room", "sms"]);
  assert.deepEqual(seen, [["room", canonical.id], ["sms", canonical.id]]);
});
