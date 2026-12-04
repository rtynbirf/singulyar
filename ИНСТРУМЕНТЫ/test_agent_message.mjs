import test from 'node:test';
import assert from 'node:assert/strict';
import protocol from '../js/agent-message.js';

function valid(overrides = {}) {
  return {
    schema_version: 'agent-message/0.1',
    task_id: 'task-001',
    parent_task_id: null,
    intent: 'Собрать и проверить отчёт',
    context_refs: ['https://github.com/rtynbirf/singulyar/issues/99'],
    constraints: { network: 'no-unapproved-network', write: 'pull-request-only' },
    requested_output: 'artifact bundle',
    capability_id: 'github.issue-triage',
    agent_id: 'triage-agent',
    permissions: ['issues:read', 'issues:comment'],
    risk_class: 'low',
    consent_ref: null,
    status: 'PARTIAL',
    draft_artifacts: [{ ref: 'artifact://plan.md', kind: 'plan' }],
    critique_refs: [],
    verdict: { status: 'PENDING' },
    evidence_refs: ['run://47359192085'],
    unknowns: ['No end-to-end integration verified yet'],
    limitations: ['Issue triage does not itself execute repository changes'],
    created_at: '2026-12-04T15:00:00Z',
    updated_at: '2026-12-04T15:00:00Z',
    trace_id: 'trace-001',
    ...overrides
  };
}

test('accepts a well-formed partial result with evidence and explicit unknowns', () => {
  assert.equal(protocol.validate(valid()).ok, true);
});

test('rejects unknown schema versions', () => {
  assert.equal(protocol.validate(valid({ schema_version: 'agent-message/9.9' })).ok, false);
});

test('rejects missing fields required by the canonical JSON Schema', () => {
  const x = valid();
  delete x.parent_task_id;
  delete x.consent_ref;
  assert.ok(protocol.validate(x).errors.some(e => e.includes('missing required field parent_task_id')));
  assert.ok(protocol.validate(x).errors.some(e => e.includes('missing required field consent_ref')));
});

test('rejects unknown lifecycle states instead of guessing', () => {
  assert.ok(protocol.validate(valid({ status: 'DONE_MAYBE' })).errors.some(x => x.includes('status')));
});

test('SUCCESS requires artifact, evidence and independent PASS', () => {
  const x = valid({ status: 'SUCCESS', verdict: { status: 'PASS', auditor_id: 'audit-agent', audit_ref: 'audit://1' } });
  assert.equal(protocol.validate(x).ok, true);
  assert.equal(protocol.validate({ ...x, evidence_refs: [] }).ok, false);
  assert.equal(protocol.validate({ ...x, draft_artifacts: [] }).ok, false);
  assert.equal(protocol.validate({ ...x, verdict: { status: 'PENDING' } }).ok, false);
});

test('executor cannot self-approve', () => {
  const x = valid({
    status: 'SUCCESS',
    verdict: { status: 'PASS', auditor_id: 'triage-agent', audit_ref: 'audit://self' }
  });
  assert.ok(protocol.validate(x).errors.some(e => e.includes('cannot audit its own')));
});

test('NOT_FOUND needs evidence of a bounded search', () => {
  assert.equal(protocol.validate(valid({ status: 'NOT_FOUND', evidence_refs: [] })).ok, false);
});

test('permissions must be explicit and wildcard-free', () => {
  assert.equal(protocol.validate(valid({ permissions: ['issues:read'] })).ok, true);
  assert.equal(protocol.validate(valid({ permissions: ['*'] })).ok, false);
  assert.equal(protocol.validate(valid({ permissions: ['issues:*'] })).ok, false);
  assert.equal(protocol.validate(valid({ permissions: [null] })).ok, false);
});

test('medium, high and critical risk require an existing consent reference', () => {
  for (const risk of ['medium', 'high', 'critical']) {
    assert.equal(protocol.validate(valid({ risk_class: risk, consent_ref: null })).ok, false);
    assert.equal(protocol.validate(valid({ risk_class: risk, consent_ref: 'consent://approved/123' })).ok, true);
  }
  assert.equal(protocol.validate(valid({ risk_class: 'low', consent_ref: null })).ok, true);
});

test('rejects malformed artifact references', () => {
  assert.equal(protocol.validate(valid({ draft_artifacts: [{ kind: 'report' }] })).ok, false);
});

test('keeps UNKNOWN and limitations visible', () => {
  const x = valid({ status: 'UNKNOWN', draft_artifacts: [], unknowns: ['Capability mapping is not verified'] });
  assert.equal(protocol.validate(x).ok, true);
});

test('validator is deterministic and has no mutation side effects', () => {
  const x = valid();
  const before = JSON.stringify(x);
  assert.deepEqual(protocol.validate(x), protocol.validate(x));
  assert.equal(JSON.stringify(x), before);
});
