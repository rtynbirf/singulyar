'use strict';
const fs = require('node:fs');
const path = require('node:path');
const protocol = require('../../../js/agent-message.js');

const ALLOWED_LABELS = new Set(['bug', 'enhancement', 'question', 'documentation', 'good first issue', 'help wanted']);

function nonEmpty(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(field + ' must be a non-empty string');
  return value.trim();
}

function safeDisplayText(value, field, limit) {
  const escaped = nonEmpty(String(value || ''), field)
    .replace(/@/g, '＠')
    .replace(/</g, '＜')
    .replace(/>/g, '＞')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([\\`*_{}\[\]()#+!|<>])/g, '\\$1');
  const bounded = escaped.slice(0, limit);
  return bounded.endsWith('\\') ? bounded.slice(0, -1) : bounded;
}

function buildMessage({ result, repository, issueNumber, issueUrl, runUrl, runId, runAttempt, now }) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('triage result must be an object');
  repository = nonEmpty(repository, 'repository');
  issueNumber = nonEmpty(String(issueNumber), 'issueNumber');
  const issueNumberValue = Number(issueNumber);
  if (!Number.isSafeInteger(issueNumberValue) || issueNumberValue < 1) throw new Error('issueNumber must be a positive safe integer');
  issueUrl = nonEmpty(issueUrl, 'issueUrl');
  runUrl = nonEmpty(runUrl, 'runUrl');

  const rawLabels = Array.isArray(result.labels) ? result.labels : String(result.labels || '').split(',');
  const normalizedLabels = rawLabels.map(x => String(x).trim().toLowerCase()).filter(Boolean);
  const rejectedLabels = normalizedLabels.filter(x => !ALLOWED_LABELS.has(x));
  const labels = normalizedLabels.filter(x => ALLOWED_LABELS.has(x)).slice(0, 3);
  if (!labels.length) labels.push('question');
  const rawPlan = Array.isArray(result.plan) ? result.plan : String(result.plan || '').split(/\r?\n/);
  const plan = rawPlan
    .map(x => String(x).replace(/^\s*\d+[.)]\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 5)
    .map((x, i) => safeDisplayText(x, 'plan item ' + (i + 1), 300));
  if (!plan.length) plan.push('Уточнить детали у автора.');
  const summary = safeDisplayText(result.summary, 'summary', 500);
  const rejectedLabelSummary = rejectedLabels.slice(0, 5)
    .map((x, i) => safeDisplayText(x, 'rejected label ' + (i + 1), 80));
  const timestamp = (now || new Date()).toISOString();
  const taskId = 'issue:' + repository + '#' + issueNumber + ':triage';
  const message = {
    schema_version: 'agent-message/0.1',
    task_id: taskId,
    parent_task_id: null,
    intent: 'Triage the opened GitHub issue and return a bounded proposal',
    context_refs: [issueUrl],
    constraints: {
      source_repository: repository,
      source_issue_number: issueNumberValue,
      side_effect_boundary: 'issue-labels-and-comment-only',
      model_output_is_untrusted: true,
      applied_labels: labels,
      triage_summary: summary,
      triage_plan: plan
    },
    requested_output: 'approved labels, concise summary, and an actionable triage plan',
    capability_id: 'github.issue-triage',
    agent_id: 'polymat-hive.triage-agent',
    permissions: ['issues:labels', 'issues:comment'],
    risk_class: 'low',
    consent_ref: null,
    status: 'PARTIAL',
    draft_artifacts: [],
    critique_refs: [],
    verdict: { status: 'PENDING' },
    evidence_refs: [issueUrl, runUrl],
    unknowns: ['Independent auditor verdict is pending', ...(rejectedLabels.length ? ['Unapproved model labels were discarded: ' + rejectedLabelSummary.join(', ')] : [])],
    limitations: ['This receipt validates structure and provenance, not semantic correctness or the truth of model-generated claims', 'Only allowlisted labels are retained; an empty valid label set falls back to question', 'Display text is length-bounded and mention-neutralized before publication'],
    created_at: timestamp,
    updated_at: timestamp,
    trace_id: String(runId || 'local') + ':' + String(runAttempt || '1')
  };
  const checked = protocol.validate(message);
  if (!checked.ok) throw new Error('Agent Message validation failed: ' + checked.errors.join('; '));
  return message;
}

function main() {
  const resultPath = path.resolve(nonEmpty(process.env.RESULT_FILE, 'RESULT_FILE'));
  const outputPath = path.resolve(nonEmpty(process.env.OUTPUT_FILE || 'agent-message.json', 'OUTPUT_FILE'));
  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  const message = buildMessage({
    result,
    repository: process.env.REPOSITORY,
    issueNumber: process.env.ISSUE_NUMBER,
    issueUrl: process.env.ISSUE_URL,
    runUrl: process.env.RUN_URL,
    runId: process.env.GITHUB_RUN_ID,
    runAttempt: process.env.GITHUB_RUN_ATTEMPT
  });
  fs.writeFileSync(outputPath, JSON.stringify(message, null, 2) + '\n', { encoding: 'utf8', flag: 'w' });
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, 'message_file=' + outputPath + '\nstatus=' + message.status + '\n');
  }
  process.stdout.write('Validated ' + message.schema_version + ' receipt for ' + message.task_id + '\n');
}

if (require.main === module) main();
module.exports = { buildMessage };
