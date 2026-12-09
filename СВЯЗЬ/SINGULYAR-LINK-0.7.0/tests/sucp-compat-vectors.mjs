import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { canonicalize } from "../public/sucp-crypto.js";

const fixtureUrl = new URL("./fixtures/sucp-js-v1.json", import.meta.url);
const fixture = JSON.parse(await readFile(fixtureUrl, "utf8"));
assert.equal(fixture.profile, "SUCP-JS-COMPAT-1");
for (const vector of fixture.canonical_json) {
  assert.equal(canonicalize(vector.value), vector.canonical, vector.name);
}
console.log(`SUCP JS compatibility vectors: ${fixture.canonical_json.length} passed`);
