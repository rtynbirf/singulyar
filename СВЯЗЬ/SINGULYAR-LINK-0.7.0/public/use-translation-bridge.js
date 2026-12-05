import { createTranslatorCore, LANGS } from "./translate.js";

const SUPPORTED = new Set(LANGS.map(language => language.code));
const RESULT_SCHEMA = "use.translation.result/1";

function resultEnvelope(request, fields = {}) {
  return {
    schema: RESULT_SCHEMA,
    request_id: request?.request_id ?? null,
    source_evidence_id: request?.source_evidence_id ?? null,
    processor_id: "singulyar.browser-translator",
    processor_version: "0.7.0",
    status: "error",
    source_language: null,
    target_language: request?.target_language ?? null,
    translated_text: null,
    media_type: "text/plain",
    alignment: [],
    warnings: [],
    quality: {
      engine: "Browser Translator API",
      on_device: true,
      semantic_quality: "not_independently_assessed",
    },
    ...fields,
  };
}

/**
 * Thin USE bridge over the existing SINGULYAR-LINK translation core.
 *
 * The translation implementation remains in translate.js. This bridge only
 * validates USE request fields and normalizes the core's explicit statuses.
 * Call handle() from the browser host; model installation may require a real
 * user gesture, verified through navigator.userActivation.
 */
export function createUSETranslationBridge({
  Translator = globalThis.Translator,
  LanguageDetector = globalThis.LanguageDetector,
  isUserActivationActive = () => Boolean(globalThis.navigator?.userActivation?.isActive),
} = {}) {
  const core = createTranslatorCore({ Translator, LanguageDetector });

  async function handle(request, { onProgress } = {}) {
    if (!request || typeof request !== "object") {
      return resultEnvelope(request, { status: "invalid-request", warnings: ["request must be an object"] });
    }
    if (typeof request.request_id !== "string" || !request.request_id) {
      return resultEnvelope(request, { status: "invalid-request", warnings: ["request_id is required"] });
    }
    if (typeof request.source_evidence_id !== "string" || !request.source_evidence_id) {
      return resultEnvelope(request, { status: "invalid-request", warnings: ["source_evidence_id is required"] });
    }
    if (typeof request.text !== "string" || !request.text.trim()) {
      return resultEnvelope(request, { status: "invalid-request", warnings: ["text must be non-empty"] });
    }
    if (!core.hasApi() || !Translator || typeof Translator.availability !== "function") {
      return resultEnvelope(request, { status: "no-api" });
    }
    const target = request.target_language;
    if (typeof target !== "string" || !SUPPORTED.has(target)) {
      return resultEnvelope(request, {
        status: "unsupported-target",
        warnings: ["target_language is not in the upstream Singulyar language registry"],
      });
    }

    let result;
    if (request.user_activation === true) {
      if (!isUserActivationActive()) {
        return resultEnvelope(request, {
          status: "need-action",
          warnings: ["Call the translation bridge from an active user gesture to install a language model."],
        });
      }
      const source = request.source_language || await core.detect(request.text);
      if (!source) {
        return resultEnvelope(request, { status: "no-source" });
      }
      if (!SUPPORTED.has(source)) {
        return resultEnvelope(request, {
          status: "unsupported-source",
          source_language: source,
          warnings: ["detected/source language is not in the upstream Singulyar language registry"],
        });
      }
      result = await core.translateWithInstall(request.text, source, target, onProgress);
    } else {
      if (request.source_language) {
        const detected = await core.detect(request.text);
        if (!detected) {
          return resultEnvelope(request, { status: "no-source" });
        }
        if (request.source_language !== detected) {
          return resultEnvelope(request, {
            status: "source-mismatch",
            source_language: detected,
            warnings: ["detected source language differs from the requested source_language"],
          });
        }
      }
      result = await core.translate(request.text, { tgt: target });
    }

    const translated = result.status === "translated";
    const same = result.status === "same";
    const warnings = result.message ? [result.message] : [];
    return resultEnvelope(request, {
      status: result.status,
      source_language: result.src ?? null,
      target_language: target,
      translated_text: translated ? result.text : (same ? request.text : null),
      warnings,
      quality: {
        engine: "Browser Translator API",
        on_device: true,
        semantic_quality: "not_independently_assessed",
        ...core.stats(),
      },
    });
  }

  return {
    handle,
    detect: core.detect,
    availability: core.availability,
    stats: core.stats,
    hasApi: core.hasApi,
    destroy: core.destroy,
  };
}

export { RESULT_SCHEMA as USE_TRANSLATION_RESULT_SCHEMA };
