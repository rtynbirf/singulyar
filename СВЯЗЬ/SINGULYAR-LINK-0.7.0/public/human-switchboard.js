// Human Switchboard core: one human-authored message, explicit delivery paths,
// recipient-owned presentation. This layer never silently downgrades transport.
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CHANNELS = new Set(["sucp", "room", "sms", "phone", "email", "external"]);

export function createHumanMessage(input) {
  if (!input || typeof input !== "object") throw new TypeError("message input is required");
  const { id, conversationId, sender, body, createdAt = Date.now(), contentType = "text/plain" } = input;
  if (typeof id !== "string" || !ID.test(id)) throw new TypeError("invalid logical message id");
  if (typeof conversationId !== "string" || !ID.test(conversationId)) throw new TypeError("invalid conversation id");
  if (!sender || typeof sender.id !== "string" || !ID.test(sender.id)) throw new TypeError("invalid sender identity");
  if (typeof body !== "string" || !body.trim()) throw new TypeError("message body must be non-empty text");
  if (!Number.isSafeInteger(createdAt) || createdAt < 0) throw new TypeError("invalid creation time");
  if (typeof contentType !== "string" || !contentType || contentType.length > 128) throw new TypeError("invalid content type");
  return Object.freeze({
    schema: "human-message/1",
    id, conversationId,
    sender: Object.freeze({ id: sender.id, displayName: String(sender.displayName || "") }),
    body, contentType, createdAt
  });
}

export function createHumanSwitchboard({ adapters = [], journal = async () => {}, clock = () => Date.now() } = {}) {
  const registry = new Map();
  for (const adapter of adapters) register(adapter);

  function register(adapter) {
    if (!adapter || !CHANNELS.has(adapter.channel) || typeof adapter.send !== "function") {
      throw new TypeError("adapter requires a supported channel and send(message, recipient, context)");
    }
    if (registry.has(adapter.channel)) throw new Error("duplicate channel adapter: " + adapter.channel);
    registry.set(adapter.channel, adapter);
    return () => registry.delete(adapter.channel);
  }

  async function deliver(message, recipient, routes, context = {}) {
    if (!message || message.schema !== "human-message/1") throw new TypeError("canonical HumanMessage required");
    if (!recipient || typeof recipient.id !== "string") throw new TypeError("recipient identity required");
    if (!Array.isArray(routes) || routes.length === 0) throw new TypeError("at least one explicit route is required");
    const uniqueRoutes = [...new Set(routes)];
    for (const route of uniqueRoutes) {
      if (!CHANNELS.has(route)) throw new TypeError("unsupported route: " + route);
      if (!registry.has(route)) throw new Error("no adapter registered for route: " + route);
    }
    const startedAt = clock();
    await journal({ type: "message.created", messageId: message.id, conversationId: message.conversationId, at: startedAt });
    const results = [];
    for (const route of uniqueRoutes) {
      const adapter = registry.get(route);
      const result = await adapter.send(message, recipient, context);
      const status = result?.status;
      if (!["accepted", "queued", "unavailable", "rejected"].includes(status)) {
        throw new Error("adapter " + route + " returned an invalid delivery status");
      }
      const record = Object.freeze({
        messageId: message.id, recipientId: recipient.id, channel: route,
        status, reason: result.reason ?? null, externalId: result.externalId ?? null,
        acceptedAt: status === "accepted" || status === "queued" ? clock() : null
      });
      results.push(record);
      await journal({ type: "delivery.result", ...record });
      if (status === "rejected") break;
    }
    return Object.freeze({ messageId: message.id, recipientId: recipient.id, results: Object.freeze(results) });
  }

  return Object.freeze({ register, deliver, channels: () => Object.freeze([...registry.keys()]) });
}
