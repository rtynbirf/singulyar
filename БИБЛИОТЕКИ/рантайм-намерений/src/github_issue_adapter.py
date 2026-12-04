"""Idempotent GitHub Issues adapter for the EIR runtime.

The remote marker is the cross-run idempotency witness. A retry never creates
a second triage comment while the marker is visible; readback, not HTTP 200,
determines whether the intended effect exists.
"""
from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request

from singulyar_runtime import Adapter, Observation, PRESENT, ABSENT, UNAVAILABLE


ALLOWED_LABELS = {
    "bug", "enhancement", "question", "documentation",
    "good first issue", "help wanted",
}


class GitHubAPIError(RuntimeError):
    def __init__(self, status_code: int, message: str = ""):
        self.status_code = status_code
        super().__init__(f"GitHub API HTTP {status_code}" + (f": {message}" if message else ""))


class GitHubIssueAdapter(Adapter):
    adapter_id = "github-issues"
    PAGE_SIZE = 100
    MAX_COMMENT_PAGES = 20

    def __init__(self, token: str, api_url: str = "https://api.github.com", opener=None):
        if not isinstance(token, str) or not token.strip():
            raise ValueError("GITHUB_TOKEN is required")
        self.token = token.strip()
        self.api_url = api_url.rstrip("/")
        self.opener = opener or urllib.request.urlopen
        self.comment_url = ""

    def _request(self, method: str, path: str, payload=None):
        url = self.api_url + path
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        request = urllib.request.Request(
            url,
            data=data,
            method=method,
            headers={
                "Authorization": "Bearer " + self.token,
                "Accept": "application/vnd.github+json",
                "Content-Type": "application/json",
                "User-Agent": "singulyar-eir-github-issue-adapter",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        try:
            with self.opener(request, timeout=30) as response:
                raw = response.read()
                if not raw:
                    return {}
                return json.loads(raw.decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raise GitHubAPIError(exc.code) from None

    @staticmethod
    def _target(payload):
        repository = payload.get("repository")
        if not isinstance(repository, str) or repository.count("/") != 1:
            raise ValueError("repository must be owner/name")
        owner, repo = repository.split("/", 1)
        if not owner or not repo:
            raise ValueError("repository must be owner/name")
        if isinstance(payload.get("issue_number"), bool):
            raise ValueError("issue_number must be a positive integer")
        try:
            issue_number = int(payload.get("issue_number"))
        except (TypeError, ValueError):
            raise ValueError("issue_number must be a positive integer") from None
        if issue_number < 1:
            raise ValueError("issue_number must be a positive integer")
        labels = payload.get("labels")
        if not isinstance(labels, list) or not labels or any(x not in ALLOWED_LABELS for x in labels):
            raise ValueError("labels must be a non-empty allowlisted array")
        marker = payload.get("comment_marker")
        body = payload.get("comment_body")
        if not isinstance(marker, str) or not marker.startswith("<!-- singulyar-agent-message:") or not marker.endswith("-->"):
            raise ValueError("comment_marker is invalid")
        if not isinstance(body, str) or not body.strip():
            raise ValueError("comment_body must be non-empty")
        if marker not in body:
            raise ValueError("comment_body must contain the idempotency marker")
        base = f"/repos/{urllib.parse.quote(owner, safe='')}/{urllib.parse.quote(repo, safe='')}"
        return base, issue_number, sorted(set(labels)), marker, body

    def _comments(self, base: str, issue_number: int):
        result = []
        for page in range(1, self.MAX_COMMENT_PAGES + 1):
            path = f"{base}/issues/{issue_number}/comments?per_page={self.PAGE_SIZE}&page={page}"
            batch = self._request("GET", path)
            if not isinstance(batch, list):
                raise GitHubAPIError(502, "comments response was not an array")
            result.extend(batch)
            if len(batch) < self.PAGE_SIZE:
                return result
        raise GitHubAPIError(502, "comment search exceeded the bounded 2000-comment window")

    def _ensure_labels(self, base: str, issue_number: int, required_labels):
        issue = self._request("GET", f"{base}/issues/{issue_number}")
        existing = {item.get("name") for item in issue.get("labels", []) if isinstance(item, dict)}
        missing = [label for label in required_labels if label not in existing]
        for label in missing:
            try:
                self._request("POST", f"{base}/labels", {"name": label, "color": "0E8A16"})
            except GitHubAPIError as exc:
                if exc.status_code != 422:
                    raise
        if missing:
            self._request("POST", f"{base}/issues/{issue_number}/labels", {"labels": missing})

    def execute(self, intent, idempotency_key: str):
        base, issue_number, labels, marker, body = self._target(intent.payload)
        marker_prefix = f"<!-- singulyar-agent-message:{idempotency_key}:fp:"
        fingerprint = marker[len(marker_prefix):-4] if marker.startswith(marker_prefix) and marker.endswith(" -->") else ""
        if len(fingerprint) != 64 or any(ch not in "0123456789abcdef" for ch in fingerprint):
            raise ValueError("comment marker must bind the EIR task ID to a full SHA-256 result fingerprint")
        # Check for a task-ID collision before any write. A changed result must
        # fail closed without even applying labels from the conflicting payload.
        comments = self._comments(base, issue_number)
        prefix = f"<!-- singulyar-agent-message:{idempotency_key}:fp:"
        existing = [
            comment for comment in comments
            if isinstance(comment, dict) and prefix in str(comment.get("body", ""))
        ]
        if existing and (len(existing) != 1 or marker not in str(existing[0].get("body", ""))):
            raise ValueError("task_id already has a different or duplicate receipt fingerprint")

        self._ensure_labels(base, issue_number, labels)
        if existing:
            self.comment_url = str(existing[0].get("html_url", ""))
        else:
            created = self._request("POST", f"{base}/issues/{issue_number}/comments", {"body": body})
            self.comment_url = str(created.get("html_url", "")) if isinstance(created, dict) else ""
        return {"accepted": True, "idempotency_key": idempotency_key}

    def read_state(self, intent, idempotency_key: str) -> Observation:
        try:
            base, issue_number, labels, marker, _ = self._target(intent.payload)
            marker_prefix = f"<!-- singulyar-agent-message:{idempotency_key}:fp:"
            fingerprint = marker[len(marker_prefix):-4] if marker.startswith(marker_prefix) and marker.endswith(" -->") else ""
            if len(fingerprint) != 64 or any(ch not in "0123456789abcdef" for ch in fingerprint):
                return Observation(UNAVAILABLE)
            issue = self._request("GET", f"{base}/issues/{issue_number}")
            comments = self._comments(base, issue_number)
        except Exception:
            return Observation(UNAVAILABLE)
        current_labels = {
            item.get("name") for item in issue.get("labels", []) if isinstance(item, dict)
        }
        prefix = f"<!-- singulyar-agent-message:{idempotency_key}:fp:"
        matches = [
            comment for comment in comments
            if isinstance(comment, dict) and prefix in str(comment.get("body", ""))
        ]
        if not matches:
            return Observation(ABSENT, None, 0)
        exact = len(matches) == 1 and marker in str(matches[0].get("body", ""))
        if not exact:
            return Observation(PRESENT, {"comment_marker": "CONFLICT", "labels": labels}, len(matches))
        self.comment_url = str(matches[0].get("html_url", ""))
        if not set(labels).issubset(current_labels):
            return Observation(ABSENT, None, 0)
        return Observation(PRESENT, {"comment_marker": marker, "labels": labels}, 1)
