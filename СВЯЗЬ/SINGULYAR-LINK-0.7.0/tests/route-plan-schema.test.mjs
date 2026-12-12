import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const commSchema = JSON.parse(fs.readFileSync(path.resolve(here, "../../../schemas/sng-comm-plan-0.1.schema.json"), "utf8"));

function resolvePointer(root, pointer) {
  return pointer.slice(2).split("/").map(part => part.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce((value, key) => value[key], root);
}

// Deliberately fail closed on unknown validation keywords: this keeps this focused
// schema test honest if the canonical route-plan schema grows new constraints.
function validate(schema, value, root = commSchema, at = "$") {
  const errors = [];
  const supported = new Set(["$ref", "type", "const", "enum", "required", "properties", "additionalProperties", "items", "minLength", "minItems", "minimum", "maximum", "pattern", "oneOf", "$schema", "$id", "title", "description", "$defs"]);
  for (const key of Object.keys(schema)) {
    if (!supported.has(key)) errors.push(`${at}: unsupported schema keyword ${key}`);
  }
  if (schema.$ref) return validate(resolvePointer(root, schema.$ref), value, root, at);
  if (schema.oneOf) {
    const matches = schema.oneOf.filter(branch => validate(branch, value, root, at).length === 0).length;
    if (matches !== 1) errors.push(`${at}: expected exactly one oneOf branch, matched ${matches}`);
  }
  if (schema.const !== undefined && value !== schema.const) errors.push(`${at}: expected const ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${at}: value is not in enum`);
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const valid = types.some(type => type === "null" ? value === null :
      type === "array" ? Array.isArray(value) :
      type === "object" ? value !== null && typeof value === "object" && !Array.isArray(value) :
      type === "integer" ? Number.isInteger(value) :
      type === "number" ? typeof value === "number" && Number.isFinite(value) :
      typeof value === type);
    if (!valid) return [...errors, `${at}: expected type ${types.join("|")}`];
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && [...value].length < schema.minLength) errors.push(`${at}: shorter than minLength`);
    if (schema.pattern && !(new RegExp(schema.pattern).test(value))) errors.push(`${at}: does not match pattern`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: below minimum`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: above maximum`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: fewer than minItems`);
    if (schema.items) value.forEach((item, index) => errors.push(...validate(schema.items, item, root, `${at}[${index}]`)));
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const key of schema.required || []) if (!Object.hasOwn(value, key)) errors.push(`${at}: missing required property ${key}`);
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) if (!Object.hasOwn(schema.properties || {}, key)) errors.push(`${at}: unexpected property ${key}`);
    }
    for (const [key, childSchema] of Object.entries(schema.properties || {})) {
      if (Object.hasOwn(value, key)) errors.push(...validate(childSchema, value[key], root, `${at}.${key}`));
    }
  }
  return errors;
}

const validRoutePlan = () => ({
  protocol: "SNG-COMM-PLAN/0.1",
  source: "alice",
  target: "bob",
  purpose: "communication",
  messageRef: { protocol: "SNG-MSG/1", id: "message:schema-test" },
  routes: [],
  diagnostics: [],
  truncated: false,
  constraints: { maxHops: 1, maxRoutes: 1 },
  fidelityPolicy: "UNKNOWN_UNTIL_VERIFIED"
});

test("EHC-160 routePlan fixture conforms to the canonical SNG-COMM-PLAN/0.1 JSON Schema", () => {
  assert.deepEqual(validate(commSchema, validRoutePlan()), []);
});

test("EHC-160 routePlan schema test rejects missing, extra and invalid nested fields", () => {
  const missing = validRoutePlan();
  delete missing.constraints;
  assert.ok(validate(commSchema, missing).some(error => error.includes("missing required property constraints")));

  const extra = { ...validRoutePlan(), invented: true };
  assert.ok(validate(commSchema, extra).some(error => error.includes("unexpected property invented")));

  const badRef = { ...validRoutePlan(), messageRef: { protocol: "SNG-MSG/2", id: "x" } };
  assert.ok(validate(commSchema, badRef).length > 0);

  const badPolicy = { ...validRoutePlan(), fidelityPolicy: "UNVERIFIED" };
  assert.ok(validate(commSchema, badPolicy).length > 0);
});
