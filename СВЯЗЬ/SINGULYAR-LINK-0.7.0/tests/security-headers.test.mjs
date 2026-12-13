import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createApp } from "../server/index.mjs";

test("strict CSP hash-allows every static inline script without unsafe-inline", async () => {
  const htmlPath = fileURLToPath(new URL("../public/index.html", import.meta.url));
  const html = readFileSync(htmlPath, "utf8");
  const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(([, attributes]) => !/\bsrc\s*=/.test(attributes))
    .map(([, , body]) => "'sha256-" + createHash("sha256").update(body, "utf8").digest("base64") + "'");
  assert.ok(inlineScripts.length > 0, "fixture must contain inline scripts");

  const app = createApp({ bridgesConfig: [] });
  const port = await app.listen(0, "127.0.0.1");
  try {
    const response = await fetch(\`http://127.0.0.1:\${port}/\`);
    assert.equal(response.status, 200);
    const policy = response.headers.get("content-security-policy") || "";
    const scriptDirective = policy.split(";").map(value => value.trim()).find(value => value.startsWith("script-src "));
    assert.ok(scriptDirective, "CSP must define an explicit script-src directive");
    assert.ok(!scriptDirective.includes("'unsafe-inline'"), "inline execution must remain hash-pinned");
    for (const hash of inlineScripts) assert.ok(scriptDirective.includes(hash), \`missing CSP hash \${hash}\`);
  } finally {
    await app.close();
  }
});
