import sys
import unittest
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SRC))

from github_issue_adapter import GitHubIssueAdapter
from singulyar_runtime import Intent, PRESENT, ABSENT, UNAVAILABLE


class MemoryGitHubIssueAdapter(GitHubIssueAdapter):
    def __init__(self):
        super().__init__("test-token")
        self.labels = set()
        self.comments = []
        self.fail_reads = False
        self.timeout_after_comment = False

    def _request(self, method, path, payload=None):
        if self.fail_reads and method == "GET":
            raise RuntimeError("simulated network failure")
        if method == "GET" and "/issues/7/comments?" in path:
            return list(self.comments)
        if method == "GET" and path.endswith("/issues/7"):
            return {"labels": [{"name": x} for x in sorted(self.labels)]}
        if method == "POST" and path.endswith("/labels") and "/issues/" not in path:
            self.labels.add(payload["name"])
            return {"name": payload["name"]}
        if method == "POST" and path.endswith("/issues/7/labels"):
            self.labels.update(payload["labels"])
            return [{"name": x} for x in payload["labels"]]
        if method == "POST" and path.endswith("/issues/7/comments"):
            self.comments.append({"id": len(self.comments) + 1, "body": payload["body"], "html_url": f"https://github.com/rtynbirf/polymat-hive/issues/7#issuecomment-{len(self.comments) + 1}"})
            if self.timeout_after_comment:
                self.timeout_after_comment = False
                raise TimeoutError("simulated lost response after comment creation")
            return self.comments[-1]
        raise AssertionError((method, path, payload))


def make_intent(labels=None):
    task_id = "publish:issue:rtynbirf/polymat-hive#7:triage"
    marker = f"<!-- singulyar-agent-message:{task_id}:fp:{'0123456789abcdef' * 4} -->"
    labels = labels or ["question", "documentation"]
    body = "Validated triage result\n\n" + marker
    return Intent(
        intent_id=task_id,
        description="Publish a validated triage result",
        operation="github.issue.triage",
        payload={
            "repository": "rtynbirf/polymat-hive",
            "issue_number": 7,
            "labels": labels,
            "comment_marker": marker,
            "comment_body": body,
        },
        expected={"comment_marker": marker, "labels": sorted(labels)},
        risk="low",
        requires_consent=False,
        constraints={},
    )


class GitHubIssueAdapterTests(unittest.TestCase):
    def test_execute_applies_labels_and_comment_then_readback_confirms(self):
        adapter = MemoryGitHubIssueAdapter()
        intent = make_intent()
        adapter.execute(intent, intent.intent_id)
        obs = adapter.read_state(intent, intent.intent_id)
        self.assertEqual(obs.status, PRESENT)
        self.assertEqual(obs.count, 1)
        self.assertEqual(len(adapter.comments), 1)
        self.assertEqual(adapter.labels, {"question", "documentation"})

    def test_replay_does_not_duplicate_comment(self):
        adapter = MemoryGitHubIssueAdapter()
        intent = make_intent()
        adapter.execute(intent, intent.intent_id)
        adapter.execute(intent, intent.intent_id)
        self.assertEqual(len(adapter.comments), 1)

    def test_existing_comment_with_missing_label_is_repaired_without_duplicate(self):
        adapter = MemoryGitHubIssueAdapter()
        intent = make_intent()
        adapter.comments.append({"body": intent.payload["comment_body"]})
        self.assertEqual(adapter.read_state(intent, intent.intent_id).status, ABSENT)
        adapter.execute(intent, intent.intent_id)
        self.assertEqual(len(adapter.comments), 1)
        self.assertEqual(adapter.read_state(intent, intent.intent_id).status, PRESENT)

    def test_duplicate_markers_fail_cardinality_check(self):
        adapter = MemoryGitHubIssueAdapter()
        intent = make_intent()
        adapter.execute(intent, intent.intent_id)
        adapter.comments.append({"body": intent.payload["comment_body"]})
        obs = adapter.read_state(intent, intent.intent_id)
        self.assertEqual(obs.status, PRESENT)
        self.assertEqual(obs.count, 2)

    def test_unavailable_readback_is_not_absence(self):
        adapter = MemoryGitHubIssueAdapter()
        adapter.fail_reads = True
        intent = make_intent()
        self.assertEqual(adapter.read_state(intent, intent.intent_id).status, UNAVAILABLE)

    def test_same_task_with_changed_result_fingerprint_is_rejected(self):
        adapter = MemoryGitHubIssueAdapter()
        original = make_intent()
        adapter.execute(original, original.intent_id)
        changed = make_intent(labels=["enhancement"])
        changed.payload["comment_marker"] = changed.payload["comment_marker"].replace("0123456789abcdef" * 4, "fedcba9876543210" * 4)
        changed.payload["comment_body"] = changed.payload["comment_body"].replace("0123456789abcdef" * 4, "fedcba9876543210" * 4)
        with self.assertRaises(ValueError):
            adapter.execute(changed, changed.intent_id)
        self.assertEqual(len(adapter.comments), 1)
        self.assertNotIn("enhancement", adapter.labels)

    def test_timeout_after_comment_is_recoverable_without_duplicate(self):
        adapter = MemoryGitHubIssueAdapter()
        adapter.timeout_after_comment = True
        intent = make_intent()
        with self.assertRaises(TimeoutError):
            adapter.execute(intent, intent.intent_id)
        self.assertEqual(adapter.read_state(intent, intent.intent_id).status, PRESENT)
        adapter.execute(intent, intent.intent_id)
        self.assertEqual(len(adapter.comments), 1)

    def test_rejects_marker_not_bound_to_idempotency_key(self):
        adapter = MemoryGitHubIssueAdapter()
        intent = make_intent()
        with self.assertRaises(ValueError):
            adapter.execute(intent, "different-task-id")


if __name__ == "__main__":
    unittest.main()
