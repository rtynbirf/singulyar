# USE browser translation bridge

The bridge is a thin adapter over the existing `public/translate.js` core. It does not duplicate language detection, availability checks, translation queues, model caching or browser API calls.

## Create

```js
import { createUSETranslationBridge } from "../public/use-translation-bridge.js";

const bridge = createUSETranslationBridge();
```

The default implementation uses the browser's `Translator` and `LanguageDetector` APIs. Tests inject deterministic fakes. The bridge is browser-side; it is not a server-side Python translation engine.

## Request

```json
{
  "request_id": "request-123",
  "source_evidence_id": "evidence-456",
  "text": "source text",
  "source_language": "en",
  "target_language": "es",
  "user_activation": false
}
```

- `request_id` and `source_evidence_id` correlate the derived output with USE evidence.
- `source_language` is optional. When supplied without an install gesture, the bridge checks it against the browser detector.
- `target_language` must be one of the upstream 39 registered codes. No silent fallback is performed.
- Set `user_activation: true` only from a real user gesture. The bridge also checks `navigator.userActivation.isActive` before using the install path.

## Result

Schema: `use.translation.result/1`.

The result preserves request/evidence IDs, processor ID/version, source/target language, status, translated text when available, warnings and cache/quality metadata.

Statuses from the upstream core remain explicit: `translated`, `same`, `no-api`, `no-source`, `downloadable`, `downloading`, `unavailable`, `need-action`, `error`. The bridge adds `invalid-request`, `unsupported-target`, `unsupported-source` and `source-mismatch` for invalid contract conditions.

Only `translated` and `same` carry output text. A non-success status never fabricates a translation. `quality.semantic_quality` is `not_independently_assessed`; browser API completion is not proof of semantic equivalence.

## Privacy and capability boundary

The browser Translator API performs model-backed work on the device when available. Model availability and installation depend on the browser/runtime. Installation can require a user gesture. The bridge reports unavailable/no-api/need-action states rather than silently switching to a remote service.

The bridge does not add a backend transport. A host application must carry the request to the browser and submit the result to its USE runtime, preserving the request/evidence identifiers.
