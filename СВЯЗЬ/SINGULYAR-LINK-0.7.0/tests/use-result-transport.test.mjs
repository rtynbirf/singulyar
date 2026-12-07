import test from "node:test";
import assert from "node:assert/strict";
import {
  fetchUSECapability,
  postUSETranslationResult,
  sendUSETranslationResult,
} from "../public/use-result-transport.js";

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

test("fetches a one-use capability from the authenticated host session", async () => {
  let called;
  const issued = await fetchUSECapability(
    { request_id: "req-1", source_evidence_id: "ev-1", ttl_seconds: 60 },
    {
      endpoint: "https://host.example.test/v1/capabilities",
      fetchImpl: async (url, options) => {
        called = { url, options };
        return response(201, {
          status: "issued",
          capability: "opaque-short-lived-capability",
          request_id: "req-1",
          source_evidence_id: "ev-1",
          ttl_seconds: 60,
          expires_at: 1_800_000_120,
          one_use: true,
        });
      },
    },
  );
  assert.equal(called.options.method, "POST");
  assert.equal(called.options.credentials, "include");
  assert.equal(called.options.redirect, "error");
  assert.equal(called.options.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(called.options.body), {
    request_id: "req-1",
    source_evidence_id: "ev-1",
    ttl_seconds: 60,
  });
  assert.equal(issued.capability, "opaque-short-lived-capability");
  assert.equal(issued.one_use, true);
  assert.equal(issued.expires_at, 1_800_000_120);
});

test("capability fetch rejects insecure non-loopback endpoints before fetch", async () => {
  await assert.rejects(
    fetchUSECapability(
      { request_id: "req-1", source_evidence_id: "ev-1" },
      {
        endpoint: "http://host.example.test/v1/capabilities",
        fetchImpl: async () => { throw new Error("must not fetch"); },
      },
    ),
    /HTTPS/,
  );
});

test("capability fetch requires request and source identifiers", async () => {
  await assert.rejects(
    fetchUSECapability({ source_evidence_id: "ev-1" }, {
      endpoint: "https://host.example.test/v1/capabilities",
      fetchImpl: async () => response(201, {}),
    }),
    /request_id is required/,
  );
  await assert.rejects(
    fetchUSECapability({ request_id: "req-1" }, {
      endpoint: "https://host.example.test/v1/capabilities",
      fetchImpl: async () => response(201, {}),
    }),
    /source_evidence_id is required/,
  );
});

test("capability fetch validates ttl_seconds before fetch", async () => {
  for (const ttl_seconds of [0, -5, 1.5, "60"]) {
    await assert.rejects(
      fetchUSECapability({ request_id: "req-1", source_evidence_id: "ev-1", ttl_seconds }, {
        endpoint: "https://host.example.test/v1/capabilities",
        fetchImpl: async () => { throw new Error("must not fetch"); },
      }),
      /ttl_seconds/,
    );
  }
});

test("capability fetch reports session rejection as non-retryable", async () => {
  await assert.rejects(
    fetchUSECapability({ request_id: "req-1", source_evidence_id: "ev-1" }, {
      endpoint: "https://host.example.test/v1/capabilities",
      fetchImpl: async () => response(401, { error: { code: "SESSION_EXPIRED", message: "host session has expired" } }),
    }),
    error => error.status === 401 && error.retryable === false && error.code === "SESSION_EXPIRED",
  );
});

test("capability fetch reports rate limiting as retryable", async () => {
  await assert.rejects(
    fetchUSECapability({ request_id: "req-1", source_evidence_id: "ev-1" }, {
      endpoint: "https://host.example.test/v1/capabilities",
      fetchImpl: async () => response(429, { error: { code: "RATE_LIMITED", message: "retry later" } }),
    }),
    error => error.status === 429 && error.retryable === true && error.code === "RATE_LIMITED",
  );
});

test("capability fetch rejects responses without a capability", async () => {
  await assert.rejects(
    fetchUSECapability({ request_id: "req-1", source_evidence_id: "ev-1" }, {
      endpoint: "https://host.example.test/v1/capabilities",
      fetchImpl: async () => response(200, { status: "issued" }),
    }),
    /returned no capability/,
  );
});

test("sendUSETranslationResult chains capability fetch and result post", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (String(url).endsWith("/v1/capabilities")) {
      return response(201, { status: "issued", capability: "chained-capability", one_use: true });
    }
    return response(202, { status: "accepted", request_id: "req-1" });
  };
  const result = await sendUSETranslationResult(envelope, {
    capabilityEndpoint: "https://host.example.test/v1/capabilities",
    resultEndpoint: "https://use.example.test/v1/translation-results",
    fetchImpl,
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.credentials, "include");
  assert.equal(calls[1].options.credentials, "omit");
  assert.equal(calls[1].options.headers.Authorization, "Bearer chained-capability");
  assert.equal(result.status, 202);
});
