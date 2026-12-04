import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { buildMessage } = require('../.github/actions/agent-message-validate/build-agent-message.cjs');

const base = {
  result: { labels: 'question,documentation', summary: 'Issue needs clarification.', plan: '1. Ask for reproduction.\n2. Check existing behavior.' },
  repository: 'rtynbirf/polymat-hive',
  issueNumber: 123,
  issueUrl: 'https://github.com/rtynbirf/polymat-hive/issues/123',
  runUrl: 'https://github.com/rtynbirf/polymat-hive/actions/runs/456',
  runId: 456,
  runAttempt: 1,
  now: new Date('2026-12-04T10:00:00.000Z')
};

test('builds a provenance-bound PARTIAL receipt accepted by protocol validator', () => {
  const m = buildMessage(base);
  assert.equal(m.schema_version, 'agent-message/0.1');
  assert.equal(m.status, 'PARTIAL');
  assert.equal(m.verdict.status, 'PENDING');
  assert.equal(m.task_id, 'issue:rtynbirf/polymat-hive#123:triage');
  assert.deepEqual(m.evidence_refs, [base.issueUrl, base.runUrl]);
  assert.deepEqual(m.permissions, ['issues:labels', 'issues:comment']);
  assert.equal(m.constraints.model_output_is_untrusted, true);
  assert.deepEqual(m.constraints.applied_labels, ['question', 'documentation']);
  assert.equal(m.constraints.triage_summary, 'Issue needs clarification.');
  assert.deepEqual(m.constraints.triage_plan, ['Ask for reproduction.', 'Check existing behavior.']);
  assert.deepEqual(m.draft_artifacts, []);
});

test('discards unapproved labels and uses the workflow fallback', () => {
  const m = buildMessage({ ...base, result: { ...base.result, labels: 'admin' } });
  assert.deepEqual(m.constraints.applied_labels, ['question']);
  assert.ok(m.unknowns.some(x => x.includes('Unapproved model labels were discarded')));
  const hostile = buildMessage({ ...base, result: { ...base.result, labels: '<script>@bad</script>' } });
  assert.equal(hostile.unknowns.join(' ').includes('<'), false);
  assert.equal(hostile.unknowns.join(' ').includes('@'), false);
  assert.deepEqual(m.permissions, ['issues:labels', 'issues:comment']);
});

test('bounds and neutralizes untrusted display text', () => {
  const m = buildMessage({ ...base, result: { ...base.result, summary: 'Ping @someone\\n' + 'x'.repeat(800), plan: ['Tell @someone to act'] } });
  assert.equal(m.constraints.triage_summary.includes('@'), false);
  assert.equal(m.constraints.triage_summary.length, 500);
  assert.equal(m.constraints.triage_plan[0].includes('@'), false);
  const markdown = buildMessage({ ...base, result: { ...base.result, summary: '**bold** [link](https://example.com)' } });
  assert.equal(markdown.constraints.triage_summary.includes('**'), false);
  assert.equal(markdown.constraints.triage_summary.includes('[link]'), false);
  const html = buildMessage({ ...base, result: { ...base.result, summary: '<img src=x onerror=alert(1)>' } });
  assert.equal(html.constraints.triage_summary.includes('<'), false);
  assert.equal(html.constraints.triage_summary.includes('＜'), true);
});

test('rejects missing provenance and summary rather than fabricating them', () => {
  assert.throws(() => buildMessage({ ...base, runUrl: '' }), /runUrl/);
  assert.throws(() => buildMessage({ ...base, result: { ...base.result, summary: '' } }), /summary/);
});
