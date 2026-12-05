import test from "node:test";
import assert from "node:assert/strict";
import { postUSETranslationResult } from "../public/use-result-transport.js";

const envelope = {
  schema: "use.translation.result/1",
  request_id: "req-1",
  source_evidence_id: "ev-1",
  processor_id: "singulyar.browser-translator",
  processor_version: "0.7.0",
  status: "translated",
  source_language: "en",
  target_language: "es",
  translated_text: "hola",
  media_type: "text/plain",
  alignment: [],
  warnings: [],
  quality: {},
};

function response(status, payload, replayed = false) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => name.toLowerCase() === "x-use-replayed" && replayed ? "true" : null },
    json: async () => payload,
  };
}

test("posts browser result with scoped bearer capability and correlation", async () => {
  let called;
  const result = await postUSETranslationResult(envelope, {
    endpoint: "https://use.example.test/v1/translation-results",
    capability: "opaque-short-lived-capability",
    fetchImpl: async (url, options) => {
      called = { url, options };
      return response(202, { status: "accepted", request_id: "req-1" });
    },
  });
  assert.equal(called.options.method, "POST");
  assert.equal(called.options.credentials, "omit");
  assert.equal(called.options.redirect, "error");
  assert.equal(called.options.headers.Authorization, "Bearer opaque-short-lived-capability");
  assert.equal(called.options.headers["Idempotency-Key"], "req-1");
  assert.equal(JSON.parse(called.options.body).source_evidence_id, "ev-1");
  assert.equal(result.status, 202);
});

test("rejects insecure non-loopback endpoints before fetch", async () => {
  await assert.rejects(
    postUSETranslationResult(envelope, {
      endpoint: "http://use.example.test/v1/translation-results",
      capability: "cap",
      fetchImpl: async () => { throw new Error("must not fetch"); },
    }),
    /HTTPS/,
  );
});

test("requires a host-issued capability", async () => {
  await assert.rejects(
    postUSETranslationResult(envelope, {
      endpoint: "https://use.example.test/v1/translation-results",
      fetchImpl: async () => response(202, {}),
    }),
    /capability is required/,
  );
});

test("reports retryable downstream failure", async () => {
  await assert.rejects(
    postUSETranslationResult(envelope, {
      endpoint: "https://use.example.test/v1/translation-results",
      capability: "cap",
      fetchImpl: async () => response(503, { error: { code: "DOWNSTREAM_UNAVAILABLE", message: "retry" } }),
    }),
    error => error.status === 503 && error.retryable === true && error.code === "DOWNSTREAM_UNAVAILABLE",
  );
});

test("reports durable idempotent replay", async () => {
  const result = await postUSETranslationResult(envelope, {
    endpoint: "https://use.example.test/v1/translation-results",
    capability: "cap",
    fetchImpl: async () => response(200, { status: "accepted" }, true),
  });
  assert.equal(result.replayed, true);
});
