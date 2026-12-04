/* SINGULYAR · agent-message/0.1
 * Pure protocol validator. No network, storage, clock, randomness or side effects.
 * Existing six external-action states remain untouched; this is a task lifecycle.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.__АГЕНТ_СООБЩЕНИЕ = api;
}(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';
  var VERSION = 'agent-message/0.1';
  var STATUSES = ['NOT_FOUND', 'UNVERIFIED', 'BLOCKED', 'PARTIAL', 'FAILED', 'SUCCESS', 'UNKNOWN', 'ASSIGNED', 'RUNNING'];
  var VERDICTS = ['PENDING', 'PASS', 'REJECT', 'COUNTEREXAMPLE', 'UNKNOWN'];
  var ELEVATED_RISK = ['medium', 'high', 'critical'];
  function isObject(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  function nonEmpty(x) { return typeof x === 'string' && x.trim().length > 0; }
  function stringArray(x) { return Array.isArray(x) && x.every(nonEmpty); }
  function explicitPermissions(x) {
    return Array.isArray(x) && x.every(function (permission) {
      return nonEmpty(permission) && permission.indexOf('*') === -1;
    });
  }
  function validate(message) {
    var errors = [];
    if (!isObject(message)) return { ok: false, errors: ['message must be an object'] };
    var required = ['schema_version', 'task_id', 'parent_task_id', 'intent', 'context_refs', 'constraints',
      'requested_output', 'capability_id', 'agent_id', 'permissions', 'risk_class', 'consent_ref', 'status',
      'draft_artifacts', 'critique_refs', 'verdict', 'evidence_refs', 'unknowns', 'limitations',
      'created_at', 'updated_at', 'trace_id'];
    required.forEach(function (key) {
      if (!Object.prototype.hasOwnProperty.call(message, key)) errors.push('missing required field ' + key);
    });
    if (message.schema_version !== VERSION) errors.push('schema_version must equal ' + VERSION);
    ['task_id', 'intent', 'agent_id', 'capability_id', 'trace_id'].forEach(function (k) {
      if (!nonEmpty(message[k])) errors.push(k + ' must be a non-empty string');
    });
    if (message.parent_task_id !== null && message.parent_task_id !== undefined && !nonEmpty(message.parent_task_id)) errors.push('parent_task_id must be null or a non-empty string');
    if (!stringArray(message.context_refs)) errors.push('context_refs must be an array of non-empty strings');
    if (!isObject(message.constraints)) errors.push('constraints must be an object');
    if (!nonEmpty(message.requested_output)) errors.push('requested_output must be a non-empty string');
    if (!explicitPermissions(message.permissions)) errors.push('permissions must be explicit non-empty strings; wildcard permissions are forbidden');
    if (['low', 'medium', 'high', 'critical'].indexOf(message.risk_class) < 0) errors.push('risk_class is not recognized');
    if (message.consent_ref !== null && message.consent_ref !== undefined && !nonEmpty(message.consent_ref)) errors.push('consent_ref must be null or a non-empty string');
    if (ELEVATED_RISK.indexOf(message.risk_class) >= 0 && !nonEmpty(message.consent_ref)) errors.push('medium/high/critical risk requires an existing consent_ref');
    if (STATUSES.indexOf(message.status) < 0) errors.push('status is not recognized');
    if (!Array.isArray(message.draft_artifacts) || !message.draft_artifacts.every(function (a) { return isObject(a) && nonEmpty(a.ref) && nonEmpty(a.kind); })) errors.push('draft_artifacts must contain objects with ref and kind');
    if (!stringArray(message.critique_refs)) errors.push('critique_refs must be an array of non-empty strings');
    if (!isObject(message.verdict) || VERDICTS.indexOf(message.verdict.status) < 0) errors.push('verdict.status is not recognized');
    if (message.verdict && message.verdict.status === 'PASS') {
      if (!nonEmpty(message.verdict.auditor_id)) errors.push('PASS requires auditor_id');
      if (message.verdict.auditor_id === message.agent_id) errors.push('executor cannot audit its own result');
      if (!nonEmpty(message.verdict.audit_ref)) errors.push('PASS requires audit_ref');
    }
    if (!stringArray(message.evidence_refs)) errors.push('evidence_refs must be an array of non-empty strings');
    if (!stringArray(message.unknowns)) errors.push('unknowns must be an array of non-empty strings');
    if (!stringArray(message.limitations)) errors.push('limitations must be an array of non-empty strings');
    if (!nonEmpty(message.created_at) || !nonEmpty(message.updated_at)) errors.push('created_at and updated_at are required ISO-8601 strings');
    if (message.status === 'SUCCESS') {
      if (!message.draft_artifacts || !message.draft_artifacts.length) errors.push('SUCCESS requires at least one artifact');
      if (!message.evidence_refs || !message.evidence_refs.length) errors.push('SUCCESS requires evidence');
      if (!message.verdict || message.verdict.status !== 'PASS') errors.push('SUCCESS requires an independent PASS verdict');
    }
    if (message.status === 'NOT_FOUND' && message.evidence_refs && message.evidence_refs.length === 0) errors.push('NOT_FOUND requires evidence of the bounded search performed');
    return { ok: errors.length === 0, errors: errors, version: VERSION };
  }
  return { version: VERSION, statuses: STATUSES.slice(), verdicts: VERDICTS.slice(), validate: validate };
}));
