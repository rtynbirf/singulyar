import { createHash } from 'node:crypto';

const FIELDS = Object.freeze([
  'predicate', 'participants', 'relations', 'polarity',
  'modality', 'quantity', 'time'
]);

function bytes(value, label) {
  if (!(value instanceof Uint8Array)) throw new TypeError(label + ' must be Uint8Array bytes');
  return new Uint8Array(value);
}
function decode(value, label) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(value); }
  catch { throw new TypeError(label + ' must be valid UTF-8; preserve original bytes separately'); }
}
function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}
function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}
function validSpan(span, text, label) {
  if (!span || !Number.isInteger(span.start) || !Number.isInteger(span.end) ||
      span.start < 0 || span.end < span.start || span.end > text.length) {
    throw new TypeError(label + ' must be a valid half-open character span');
  }
  return { ...span, coordinateSystem:'UTF16_CODE_UNIT', quote: text.slice(span.start, span.end) };
}

/**
 * Deterministic evidence comparator, not an NLP extractor or truth oracle.
 * Claims must be supplied by processors/humans with explicit source/target spans.
 * Missing fields remain UNKNOWN; they are never treated as equal.
 */
export function auditSemanticPreservation({
  sourceBytes, outputBytes, sourceClaims = [], outputClaims = [],
  runId, sourceRef, processorRef
}) {
  if (!runId || !sourceRef || !processorRef) {
    throw new TypeError('runId, sourceRef and processorRef are required provenance identifiers');
  }
  const srcBytes = bytes(sourceBytes, 'sourceBytes');
  const outBytes = bytes(outputBytes, 'outputBytes');
  const sourceText = decode(srcBytes, 'sourceBytes');
  const outputText = decode(outBytes, 'outputBytes');
  if (!Array.isArray(sourceClaims) || !Array.isArray(outputClaims)) {\n    throw new TypeError('sourceClaims and outputClaims must be arrays');\n  }\n  const byId = list => {\n    if (!Array.isArray(list)) throw new TypeError('claims must be arrays');
    const map = new Map();
    for (const claim of list) {
      if (!claim?.id || map.has(claim.id)) throw new TypeError('claim ids must be unique and non-empty');
      map.set(claim.id, claim);
    }
    return map;
  };
  const src = byId(sourceClaims), out = byId(outputClaims);
  const ids = [...new Set([...src.keys(), ...out.keys()])].sort();
  const findings = [];
  for (const id of ids) {
    const a = src.get(id), b = out.get(id);
    if (!a) { findings.push({ claimId:id, kind:'ADDITION', status:'CONTRADICTION', outputSpan:validSpan(b.span, outputText, 'output span') }); continue; }
    if (!b) { findings.push({ claimId:id, kind:'OMISSION', status:'CONTRADICTION', sourceSpan:validSpan(a.span, sourceText, 'source span') }); continue; }
    const sourceSpan = validSpan(a.span, sourceText, 'source span');
    const outputSpan = validSpan(b.span, outputText, 'output span');
    for (const field of FIELDS) {
      const av = a[field], bv = b[field];
      if (av === undefined || bv === undefined) {
        findings.push({ claimId:id, field, kind:'INSUFFICIENT_EVIDENCE', status:'UNKNOWN',
          sourceValue: av ?? null, outputValue: bv ?? null, sourceSpan, outputSpan });
      } else if (stable(av) !== stable(bv)) {
        findings.push({ claimId:id, field, kind:'SEMANTIC_MISMATCH', status:'CONTRADICTION',
          sourceValue:av, outputValue:bv, sourceSpan, outputSpan });
      } else {
        findings.push({ claimId:id, field, kind:'MATCH', status:'SUPPORTED_COMPARISON', sourceSpan, outputSpan });
      }
    }
  }
  const counts = findings.reduce((acc, item) => {
    acc[item.status] = (acc[item.status] || 0) + 1; return acc;
  }, {});
  return Object.freeze({
    schemaVersion:'semantic-preservation-audit/0.1',
    runId, sourceRef, processorRef,
    source:{ sha256:hash(srcBytes), byteLength:srcBytes.byteLength, encoding:'UTF-8' },
    output:{ sha256:hash(outBytes), byteLength:outBytes.byteLength, encoding:'UTF-8' },
    policy:{ fields:FIELDS, missingField:'UNKNOWN', scoreIsNotVerdict:true },
    findings, counts,
    verdict: findings.some(x => x.status === 'CONTRADICTION') ? 'HUMAN_REVIEW_REQUIRED'
      : findings.some(x => x.status === 'UNKNOWN') ? 'UNKNOWN' : 'NO_STRUCTURAL_MISMATCH_FOUND',
    limitations:[
      'This comparator checks supplied annotations; it does not extract or prove meaning.',
      'A field match is not proof of semantic equivalence or truth.',
      'COMET/MetricX scores are external measurements and are not accepted as semantic verdicts.'
    ]
  });
}
