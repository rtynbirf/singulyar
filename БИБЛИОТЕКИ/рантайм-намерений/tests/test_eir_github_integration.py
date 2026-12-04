import sys
import tempfile
import unittest
from pathlib import Path

TEST_DIR = Path(__file__).resolve().parent
ROOT = Path(__file__).resolve().parents[3]
ACTION_DIR = ROOT / ".github" / "actions" / "eir-agent-message-dispatch"
sys.path.insert(0, str(TEST_DIR))
sys.path.insert(0, str(ACTION_DIR))

from test_github_issue_adapter import MemoryGitHubIssueAdapter
from test_dispatch_eir import receipt
from dispatch_eir import build_dispatch_message
from agent_message_bridge import dispatch
from singulyar_runtime import Capability, Policy, Runtime
from sqlite_ledger import SQLiteEvidenceLedger


def integration_receipt():
    value = receipt()
    value["task_id"] = "issue:rtynbirf/polymat-hive#7:triage"
    value["constraints"]["source_issue_number"] = 7
    value["context_refs"] = ["https://github.com/rtynbirf/polymat-hive/issues/7"]
    value["evidence_refs"] = [
        "https://github.com/rtynbirf/polymat-hive/issues/7",
        "https://github.com/rtynbirf/polymat-hive/actions/runs/456",
    ]
    return value


def make_runtime(adapter, ledger_path):
    cap = Capability(
        capability_id="github.issue.triage",
        operation="github.issue.triage",
        adapter_id=adapter.adapter_id,
        risk_ceiling="low",
        offline=False,
        idempotent=True,
        local_only=False,
        priority=1,
    )
    ledger = SQLiteEvidenceLedger(ledger_path)
    runtime = Runtime([cap], [adapter], Policy(permissions={"github.issue.triage"}), ledger=ledger)
    return runtime, ledger


class EIRGitHubIntegrationTests(unittest.TestCase):
    def test_real_bridge_contract_verifies_issue_effect_and_cross_run_replay(self):
        adapter = MemoryGitHubIssueAdapter()
        with tempfile.TemporaryDirectory() as tmp:
            first, ledger1 = make_runtime(adapter, Path(tmp) / "first.sqlite")
            message = build_dispatch_message(integration_receipt())
            result1 = dispatch(first, message)
            self.assertEqual((result1.status, result1.runtime_state), ("PARTIAL", "CONFIRMED"))
            self.assertTrue(result1.evidence_ref)
            self.assertTrue(ledger1.verify())
            ledger1.close()

            second, ledger2 = make_runtime(adapter, Path(tmp) / "second.sqlite")
            result2 = dispatch(second, message)
            self.assertEqual((result2.status, result2.runtime_state), ("PARTIAL", "CONFIRMED"))
            self.assertEqual(len(adapter.comments), 1)
            self.assertTrue(ledger2.verify())
            ledger2.close()

    def test_changed_result_under_same_task_fails_closed_without_second_comment(self):
        adapter = MemoryGitHubIssueAdapter()
        with tempfile.TemporaryDirectory() as tmp:
            first, ledger1 = make_runtime(adapter, Path(tmp) / "first.sqlite")
            dispatch(first, build_dispatch_message(integration_receipt()))
            ledger1.close()

            changed_receipt = integration_receipt()
            changed_receipt["constraints"]["triage_summary"] = "A changed triage result."
            second, ledger2 = make_runtime(adapter, Path(tmp) / "second.sqlite")
            result = dispatch(second, build_dispatch_message(changed_receipt))
            self.assertEqual(result.status, "FAILED")
            self.assertEqual(len(adapter.comments), 1)
            self.assertTrue(ledger2.verify())
            ledger2.close()

    def test_lost_comment_response_recovers_by_remote_readback(self):
        adapter = MemoryGitHubIssueAdapter()
        adapter.timeout_after_comment = True
        with tempfile.TemporaryDirectory() as tmp:
            runtime, ledger = make_runtime(adapter, Path(tmp) / "recovery.sqlite")
            result = dispatch(runtime, build_dispatch_message(integration_receipt()))
            self.assertEqual((result.status, result.runtime_state), ("PARTIAL", "CONFIRMED"))
            self.assertTrue(result.evidence_ref)
            self.assertEqual(len(adapter.comments), 1)
            self.assertTrue(ledger.verify())
            ledger.close()


if __name__ == "__main__":
    unittest.main()
