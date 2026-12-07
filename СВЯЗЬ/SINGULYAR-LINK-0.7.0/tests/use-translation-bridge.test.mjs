import assert from "node:assert/strict";
import test from "node:test";

import { LANGS } from "../public/translate.js";
import {
  createUSETranslationBridge,
  USE_TRANSLATION_RESULT_SCHEMA,
} from "../public/use-translation-bridge.js";


function request(overrides = {}) {
  return {
    request_id: "req-1",
    source_evidence_id: "evidence-1",
    text: "hello world",
    target_language: "es",
    ...overrides,
  };
}

function fakeDetector(language = "en", confidence = 0.99) {
  return {
    create: async () => ({
      detect: async () => [{ detectedLanguage: language, confidence }],
      destroy() {},
    }),
  };
}

function fakeTranslator({ availability = "available", output = "hola mundo" } = {}) {
  const calls = { availability: [], create: [], translate: [] };
  return {
    calls,
    availability: async pair => {
      calls.availability.push(pair);
      return availability;
    },
    create: async pair => {
      calls.create.push(pair);
      return {
        translate: async text => {
          calls.translate.push(text);
          return output;
        },
        destroy() {},
      };
    },
  };
}

test("USE bridge wraps the existing Singulyar translation core", async () => {
  const Translator = fakeTranslator();
  const bridge = createUSETranslationBridge({
    Translator,
    LanguageDetector: fakeDetector(),
  });
  const result = await bridge.handle(request());
  assert.equal(result.schema, USE_TRANSLATION_RESULT_SCHEMA);
  assert.equal(result.status, "translated");
  assert.equal(result.source_evidence_id, "evidence-1");
  assert.equal(result.source_language, "en");
  assert.equal(result.target_language, "es");
  assert.equal(result.translated_text, "hola mundo");
  assert.equal(result.processor_id, "singulyar.browser-translator");
  assert.equal(result.quality.on_device, true);
  assert.deepEqual(Translator.calls.translate, ["hello world"]);
  bridge.destroy();
});

test("missing browser API is an explicit no-api result", async () => {
  const bridge = createUSETranslationBridge({ Translator: null, LanguageDetector: null });
  const result = await bridge.handle(request());
  assert.equal(result.status, "no-api");
  assert.equal(result.translated_text, null);
});

test("missing browser API remains no-api even on install path", async () => {
  const bridge = createUSETranslationBridge({
    Translator: null,
    LanguageDetector: fakeDetector(),
    isUserActivationActive: () => true,
  });
  const result = await bridge.handle(request({ user_activation: true }));
  assert.equal(result.status, "no-api");
});

test("low-confidence language detection remains no-source", async () => {
  const bridge = createUSETranslationBridge({
    Translator: fakeTranslator(),
    LanguageDetector: fakeDetector("en", 0.1),
  });
  const result = await bridge.handle(request());
  assert.equal(result.status, "no-source");
  assert.equal(result.translated_text, null);
});

test("same source and target returns same without inventing a translation", async () => {
  const Translator = fakeTranslator();
  const bridge = createUSETranslationBridge({
    Translator,
    LanguageDetector: fakeDetector("es"),
  });
  const result = await bridge.handle(request({ target_language: "es", text: "hola" }));
  assert.equal(result.status, "same");
  assert.equal(result.translated_text, "hola");
  assert.equal(Translator.calls.create.length, 0);
});

test("model installation requires a real user activation", async () => {
  const Translator = fakeTranslator({ availability: "downloadable" });
  const bridge = createUSETranslationBridge({
    Translator,
    LanguageDetector: fakeDetector(),
    isUserActivationActive: () => false,
  });
  const result = await bridge.handle(request({ user_activation: true }));
  assert.equal(result.status, "need-action");
  assert.equal(Translator.calls.create.length, 0);
});

test("user-activated install path delegates to upstream translateWithInstall", async () => {
  const Translator = fakeTranslator({ availability: "downloadable" });
  const bridge = createUSETranslationBridge({
    Translator,
    LanguageDetector: fakeDetector(),
    isUserActivationActive: () => true,
  });
  const result = await bridge.handle(request({ user_activation: true }));
  assert.equal(result.status, "translated");
  assert.equal(result.translated_text, "hola mundo");
  assert.equal(Translator.calls.create.length, 1);
});

test("unsupported target language is not silently substituted", async () => {
  const bridge = createUSETranslationBridge({
    Translator: fakeTranslator(),
    LanguageDetector: fakeDetector(),
  });
  const result = await bridge.handle(request({ target_language: "xx" }));
  assert.equal(result.status, "unsupported-target");
  assert.equal(result.translated_text, null);
});

test("explicit source mismatch is returned instead of hidden", async () => {
  const Translator = fakeTranslator();
  const bridge = createUSETranslationBridge({
    Translator,
    LanguageDetector: fakeDetector("en"),
  });
  const result = await bridge.handle(request({ source_language: "fr" }));
  assert.equal(result.status, "source-mismatch");
  assert.equal(result.source_language, "en");
  assert.equal(Translator.calls.create.length, 0);
});

test("request target codes come from the upstream 39-language registry", () => {
  assert.equal(LANGS.length, 39);
  assert.ok(LANGS.some(language => language.code === "en"));
  assert.ok(LANGS.some(language => language.code === "es"));
});
