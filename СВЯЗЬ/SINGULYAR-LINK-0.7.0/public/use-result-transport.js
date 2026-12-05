/**
 * Browser-to-USE result transport.
 *
 * The capability must be obtained from the authenticated host application.
 * This module never stores credentials and never contains a server HMAC secret.
 */

/**
 * Fetch a short-lived, one-use capability from the host application's
 * capability endpoint (POST /v1/capabilities on the USE host).
 *
 * Issuance is bound to the authenticated host session, so the session cookie
 * must travel with the request (`credentials: "include"`); the host endpoint
 * answers only allowlisted origins with credentialed CORS headers. The token
 * is opaque, expires quickly and is consumed by exactly one result POST.
 */
export async function fetchUSECapability(
  request,
  { endpoint, fetchImpl = globalThis.fetch, signal } = {},
) {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new TypeError("capability request must be an object");
  }
  if (typeof request.request_id !== "string" || !request.request_id) {
    throw new TypeError("request_id is required");
  }
  if (typeof request.source_evidence_id !== "string" || !request.source_evidence_id) {
    throw new TypeError("source_evidence_id is required");
  }
  if (typeof endpoint !== "string" || !endpoint) {
    throw new TypeError("endpoint is required");
  }
  if (typeof fetchImpl !== "function") {
    throw new TypeError("fetch implementation is unavailable");
  }

  const url = new URL(endpoint);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
    throw new TypeError("USE capability endpoint must use HTTPS (HTTP is allowed only on loopback)");
  }

  const body = {
    request_id: request.request_id,
    source_evidence_id: request.source_evidence_id,
  };
  if (request.ttl_seconds !== undefined) {
    if (!Number.isInteger(request.ttl_seconds) || request.ttl_seconds < 1) {
      throw new TypeError("ttl_seconds must be a positive integer");
    }
    body.ttl_seconds = request.ttl_seconds;
  }

  const response = await fetchImpl(url.href, {
    method: "POST",
    mode: "cors",
    credentials: "include",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal,
  });

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`USE capability endpoint returned non-JSON response (HTTP ${response.status})`);
  }
  if (!response.ok) {
    const error = new Error(payload?.error?.message || `USE capability endpoint rejected issuance (HTTP ${response.status})`);
    error.status = response.status;
    error.code = payload?.error?.code || "USE_CAPABILITY_REJECTED";
    error.retryable = response.status === 429 || response.status === 503;
    throw error;
  }
  if (typeof payload?.capability !== "string" || !payload.capability) {
    throw new Error("USE capability endpoint returned no capability");
  }
  return {
    capability: payload.capability,
    request_id: payload.request_id ?? request.request_id,
    source_evidence_id: payload.source_evidence_id ?? request.source_evidence_id,
    ttl_seconds: payload.ttl_seconds,
    expires_at: payload.expires_at,
    one_use: payload.one_use === true,
  };
}

export async function postUSETranslationResult(
  envelope,
  { endpoint, capability, fetchImpl = globalThis.fetch, signal } = {},
) {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    throw new TypeError("translation result envelope must be an object");
  }
  if (envelope.schema !== "use.translation.result/1") {
    throw new TypeError("unsupported USE translation result schema");
  }
  if (typeof envelope.request_id !== "string" || !envelope.request_id) {
    throw new TypeError("request_id is required");
  }
  if (typeof envelope.source_evidence_id !== "string" || !envelope.source_evidence_id) {
    throw new TypeError("source_evidence_id is required");
  }
  if (typeof endpoint !== "string" || !endpoint) {
    throw new TypeError("endpoint is required");
  }
  if (typeof capability !== "string" || !capability) {
    throw new TypeError("short-lived host-issued capability is required");
  }
  if (typeof fetchImpl !== "function") {
    throw new TypeError("fetch implementation is unavailable");
  }

  const url = new URL(endpoint);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
    throw new TypeError("USE result endpoint must use HTTPS (HTTP is allowed only on loopback)");
  }

  const response = await fetchImpl(url.href, {
    method: "POST",
    mode: "cors",
    credentials: "omit",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${capability}`,
      "Idempotency-Key": envelope.request_id,
    },
    body: JSON.stringify(envelope),
    signal,
  });

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`USE ingress returned non-JSON response (HTTP ${response.status})`);
  }
  if (!response.ok) {
    const error = new Error(payload?.error?.message || `USE ingress rejected result (HTTP ${response.status})`);
    error.status = response.status;
    error.code = payload?.error?.code || "USE_INGRESS_REJECTED";
    error.retryable = response.status === 503 || response.status === 429;
    throw error;
  }
  return {
    status: response.status,
    replayed: response.headers?.get?.("x-use-replayed") === "true",
    receipt: payload,
  };
}

/**
 * One-call browser path: fetch a one-use capability from the authenticated
 * host session, then post the translation result with it. The two edges stay
 * individually visible in the returned receipt and any thrown error.
 */
export async function sendUSETranslationResult(
  envelope,
  { capabilityEndpoint, resultEndpoint, fetchImpl = globalThis.fetch, signal } = {},
) {
  const issued = await fetchUSECapability(
    { request_id: envelope.request_id, source_evidence_id: envelope.source_evidence_id },
    { endpoint: capabilityEndpoint, fetchImpl, signal },
  );
  return postUSETranslationResult(envelope, {
    endpoint: resultEndpoint,
    capability: issued.capability,
    fetchImpl,
    signal,
  });
}
