/**
 * WP01 (issue #185): усиление векторов Gate 1.
 * 1. Каждому valid-кейсу добавляется expected_canonical — эталонные канонические
 *    байты (строка) из sucp.mjs canonicalJSON, чтобы три реализации (JS/PY/Rust)
 *    сверялись с одним закоммиченным байтовым замком.
 * 2. Новый invalid-кейс ack_stage_wrong_type: number в delivery.ack_stage —
 *    ECMAScript-семантика (REJECT_TYPE), фиксирует error mapping между
 *    sucp.mjs (typeof-проверка) и sucp.py (после выравнивания).
 * Идемпотентно: повторный запуск не меняет файл.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { canonicalJSON } from "./sucp.mjs";

const path = new URL("./test-vectors.json", import.meta.url);
const V = JSON.parse(readFileSync(path, "utf8"));

let added = 0;
for (const c of V.valid) {
  const expected = canonicalJSON(c.envelope);
  if (c.expected_canonical === undefined) { c.expected_canonical = expected; added += 1; }
  if (c.expected_canonical !== expected) {
    throw new Error(`expected_canonical расходится с эталоном: ${c.name}`);
  }
}

if (!V.invalid.some((c) => c.name === "ack_stage_wrong_type")) {
  const base = JSON.parse(JSON.stringify(V.valid[0].envelope));
  base.delivery = { ack_stage: 123 };
  V.invalid.push({
    name: "ack_stage_wrong_type",
    store_compat: false,
    reason: "REJECT_TYPE",
    envelope: base,
  });
  added += 1;
}

writeFileSync(path, JSON.stringify(V, null, 2) + "\n", "utf8");
console.log("vectors updated, changes:", added, "valid:", V.valid.length, "invalid:", V.invalid.length);
