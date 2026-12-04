import unittest
from _helpers import *
from agent_message_bridge import dispatch, validate_message, AgentMessageError

def message(**overrides):
    value = {
        "schema_version": "agent-message/0.1", "task_id": "agent-task-01",
        "intent": "Store the requested value", "context_refs": ["context://request/1"],
        "constraints": {"payload": {"value": "ok"}, "expected": {"value": "ok"}},
        "requested_output": "verified stored value", "capability_id": "remote-v1",
        "agent_id": "executor-a", "permissions": ["send"], "risk_class": "low",
        "consent_ref": None, "status": "ASSIGNED", "trace_id": "trace-01",
        "parent_task_id": None, "draft_artifacts": [], "critique_refs": [],
        "verdict": {"status": "PENDING"}, "evidence_refs": [], "unknowns": [],
        "limitations": [], "created_at": "2026-12-04T10:00:00Z",
        "updated_at": "2026-12-04T10:00:00Z"
    }
    value.update(overrides)
    return value

class AgentMessageBridgeTests(unittest.TestCase):
    def test_exact_capability_executes_through_existing_runtime_and_remains_partial(self):
        rt, remote, local = make_runtime()
        result = dispatch(rt, message())
        self.assertEqual(result.status, "PARTIAL")
        self.assertEqual(result.runtime_state, "CONFIRMED")
        self.assertEqual(remote.effect_count(), 1)
        self.assertEqual(local.effect_count(), 0)
        self.assertTrue(result.evidence_ref)
        self.assertIn("Independent auditor", result.unknowns[0])
        kinds = [e["type"] for e in rt.ledger.events]
        self.assertIn("AGENT_MESSAGE_ACCEPTED", kinds)
        self.assertIn("AGENT_MESSAGE_RESULT", kinds)

    def test_duplicate_delivery_does_not_repeat_side_effect(self):
        rt, remote, local = make_runtime()
        first = dispatch(rt, message())
        second = dispatch(rt, message())
        self.assertEqual(first.runtime_state, "CONFIRMED")
        self.assertEqual(second.status, "PARTIAL")
        self.assertEqual(remote.effect_count(), 1)
        self.assertEqual(local.effect_count(), 0)
        self.assertIn("duplicate task_id", second.unknowns[0])

    def test_duplicate_task_id_with_changed_payload_is_rejected(self):
        rt, remote, local = make_runtime()
        dispatch(rt, message())
        with self.assertRaises(AgentMessageError):
            dispatch(rt, message(constraints={"payload": {"value": "tampered"},
                                              "expected": {"value": "tampered"}}))
        self.assertEqual(remote.effect_count(), 1)

    def test_duplicate_task_id_with_changed_permission_claims_is_rejected(self):
        rt, remote, local = make_runtime()
        dispatch(rt, message())
        with self.assertRaises(AgentMessageError):
            dispatch(rt, message(permissions=["send", "save"]))
        self.assertEqual(remote.effect_count(), 1)

    def test_task_id_collision_with_non_bridge_runtime_intent_is_rejected(self):
        rt, remote, local = make_runtime()
        rt.run(Intent("agent-task-01", "unrelated core intent", "send",
                      {"value": "other"}, {"value": "other"}))
        with self.assertRaises(AgentMessageError):
            dispatch(rt, message())
        self.assertEqual(remote.effect_count(), 1)

    def test_unknown_capability_is_not_found_only_in_this_registry(self):
        rt, remote, local = make_runtime()
        result = dispatch(rt, message(capability_id="missing"))
        self.assertEqual(result.status, "NOT_FOUND")
        self.assertEqual(remote.effect_count() + local.effect_count(), 0)
        self.assertIn("does not prove global absence", result.limitations[0])

    def test_named_capability_is_scoped_no_silent_fallback(self):
        rt, remote, local = make_runtime()
        result = dispatch(rt, message(capability_id="local-v1",
            constraints={"payload":{"value":"ok"},"expected":{"value":"ok"},"local_only":True}))
        self.assertEqual(result.runtime_state, "CONFIRMED")
        self.assertEqual(remote.effect_count(), 0)
        self.assertEqual(local.effect_count(), 1)

    def test_message_permission_claim_must_name_operation_but_is_not_a_grant(self):
        rt, remote, local = make_runtime()
        result = dispatch(rt, message(permissions=["save"]))
        self.assertEqual(result.status, "BLOCKED")
        self.assertEqual(remote.effect_count() + local.effect_count(), 0)

    def test_medium_requires_live_policy_consent_not_just_reference(self):
        rt, remote, local = make_runtime()
        result = dispatch(rt, message(risk_class="medium", consent_ref="consent://existing/1"))
        self.assertEqual(result.status, "BLOCKED")
        self.assertEqual(result.runtime_state, "WAITING_FOR_HUMAN")
        self.assertEqual(remote.effect_count() + local.effect_count(), 0)

    def test_critical_is_blocked_without_inventing_a_gate(self):
        rt, remote, local = make_runtime()
        result = dispatch(rt, message(risk_class="critical", consent_ref="consent://critical/1"))
        self.assertEqual(result.status, "BLOCKED")
        self.assertEqual(remote.effect_count() + local.effect_count(), 0)

    def test_wildcard_permission_is_rejected(self):
        self.assertTrue(any("wildcard" in e for e in validate_message(message(permissions=["*"]))))
        with self.assertRaises(AgentMessageError):
            dispatch(make_runtime()[0], message(permissions=["send:*"]))

    def test_message_status_must_be_assignable(self):
        self.assertTrue(any("only ASSIGNED" in e for e in validate_message(message(status="SUCCESS"))))

    def test_python_bridge_requires_the_complete_protocol_envelope(self):
        incomplete = message()
        del incomplete["consent_ref"]
        del incomplete["verdict"]
        errors = validate_message(incomplete)
        self.assertTrue(any("missing consent_ref" in e for e in errors))
        self.assertTrue(any("missing verdict" in e for e in errors))

    def test_unknown_outcome_is_not_retried_or_relabelled(self):
        rt, remote, _ = make_runtime()
        remote.query_available = False
        remote.timeout_after_effect_n = 1
        result = dispatch(rt, message())
        self.assertEqual(result.status, "UNKNOWN")
        self.assertEqual(remote.effect_count(), 1)

    def test_transport_timeout_after_effect_is_recovered_by_readback(self):
        rt, remote, _ = make_runtime()
        remote.timeout_after_effect_n = 1
        result = dispatch(rt, message())
        self.assertEqual(result.status, "PARTIAL")
        self.assertEqual(result.runtime_state, "CONFIRMED")
        self.assertEqual(remote.effect_count(), 1)
        self.assertTrue(result.evidence_ref)
        self.assertIn("Independent auditor", result.unknowns[0])

if __name__ == "__main__":
    unittest.main()
