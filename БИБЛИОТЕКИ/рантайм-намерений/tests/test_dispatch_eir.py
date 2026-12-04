import sys
import unittest
from pathlib import Path

ACTION_DIR = Path(__file__).resolve().parents[3] / ".github" / "actions" / "eir-agent-message-dispatch"
sys.path.insert(0, str(ACTION_DIR))
from dispatch_eir import build_dispatch_message, validate_caller_event


def receipt():
    return {
        "schema_version": "agent-message/0.1",
        "task_id": "issue:rtynbirf/polymat-hive#123:triage",
        "parent_task_id": None,
        "intent": "Triage issue",
        "context_refs": ["https://github.com/rtynbirf/polymat-hive/issues/123"],
        "constraints": {
            "source_repository": "rtynbirf/polymat-hive",
            "source_issue_number": 123,
            "applied_labels": ["question", "documentation"],
            "triage_summary": "Issue needs clarification.",
            "triage_plan": ["Ask for reproduction.", "Check existing behavior."],
        },
        "requested_output": "triage proposal",
        "capability_id": "github.issue-triage",
        "agent_id": "polymat-hive.triage-agent",
        "permissions": ["issues:labels", "issues:comment"],
        "risk_class": "low",
        "consent_ref": None,
        "status": "PARTIAL",
        "draft_artifacts": [],
        "critique_refs": [],
        "verdict": {"status": "PENDING"},
        "evidence_refs": [
            "https://github.com/rtynbirf/polymat-hive/issues/123",
            "https://github.com/rtynbirf/polymat-hive/actions/runs/456",
        ],
        "unknowns": ["Independent auditor verdict is pending"],
        "limitations": ["Semantic correctness is not audited"],
        "created_at": "2026-12-04T10:00:00Z",
        "updated_at": "2026-12-04T10:00:00Z",
        "trace_id": "456:1",
    }


class EIRDispatchMessageTests(unittest.TestCase):
    def test_builds_low_risk_assigned_message_with_bounded_capability(self):
        message = build_dispatch_message(receipt())
        self.assertEqual(message["status"], "ASSIGNED")
        self.assertEqual(message["risk_class"], "low")
        self.assertEqual(message["permissions"], ["github.issue.triage"])
        self.assertEqual(message["capability_id"], "github.issue.triage")
        self.assertEqual(message["parent_task_id"], receipt()["task_id"])
        self.assertIn("<!-- singulyar-agent-message:", message["constraints"]["payload"]["comment_marker"])

    def test_same_semantic_result_has_stable_idempotency_marker_across_runs(self):
        a = build_dispatch_message(receipt())
        b = receipt()
        b["updated_at"] = "2026-12-04T11:00:00Z"
        b["trace_id"] = "999:1"
        b = build_dispatch_message(b)
        self.assertEqual(a["constraints"]["payload"]["comment_marker"], b["constraints"]["payload"]["comment_marker"])

    def test_changed_triage_result_changes_marker_for_conflict_detection(self):
        a = build_dispatch_message(receipt())
        b = receipt()
        b["constraints"]["triage_summary"] = "A different result."
        b = build_dispatch_message(b)
        self.assertNotEqual(a["constraints"]["payload"]["comment_marker"], b["constraints"]["payload"]["comment_marker"])

    def test_caller_event_must_match_repository_issue_and_context(self):
        message = receipt()
        event = {
            "repository": {"full_name": "rtynbirf/polymat-hive"},
            "issue": {
                "number": 123,
                "html_url": "https://github.com/rtynbirf/polymat-hive/issues/123",
            },
        }
        validate_caller_event(message, event, "rtynbirf/polymat-hive")
        event["issue"]["number"] = 124
        with self.assertRaises(ValueError):
            validate_caller_event(message, event, "rtynbirf/polymat-hive")

    def test_rejects_non_partial_or_non_pending_receipt(self):
        bad = receipt()
        bad["status"] = "SUCCESS"
        with self.assertRaises(ValueError):
            build_dispatch_message(bad)


if __name__ == "__main__":
    unittest.main()
