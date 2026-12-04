"""Run a real GitHub Issues effect through the existing EIR bridge."""
from __future__ import annotations

import hashlib
import json
import os
import sys
from dataclasses import asdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
EIR_SRC = ROOT / "БИБЛИОТЕКИ" / "рантайм-намерений" / "src"
sys.path.insert(0, str(EIR_SRC))

from agent_message_bridge import dispatch
from github_issue_adapter import GitHubIssueAdapter
from singulyar_runtime import Capability, Policy, Runtime
from sqlite_ledger import SQLiteEvidenceLedger


def build_dispatch_message(receipt):
    if receipt.get("schema_version") != "agent-message/0.1":
        raise ValueError("unsupported receipt schema")
    if receipt.get("status") != "PARTIAL" or receipt.get("verdict", {}).get("status") != "PENDING":
        raise ValueError("publisher accepts only PARTIAL/PENDING receipts")

    constraints = receipt.get("constraints") or {}
    repository = constraints.get("source_repository")
    issue_number = constraints.get("source_issue_number")
    labels = constraints.get("applied_labels")
    summary = constraints.get("triage_summary")
    plan = constraints.get("triage_plan")
    if not isinstance(repository, str) or repository.count("/") != 1:
        raise ValueError("receipt source_repository must be owner/name")
    if isinstance(issue_number, bool) or not isinstance(issue_number, int) or issue_number < 1:
        raise ValueError("receipt source_issue_number must be a positive integer")
    if not isinstance(labels, list) or not labels:
        raise ValueError("receipt applied_labels must be non-empty")
    if not isinstance(summary, str) or not summary.strip():
        raise ValueError("receipt triage_summary is missing")
    if not isinstance(plan, list) or not plan:
        raise ValueError("receipt triage_plan is missing")

    stable_result = json.dumps(
        {"labels": sorted(set(labels)), "summary": summary, "plan": plan},
        ensure_ascii=False, sort_keys=True, separators=(",", ":"),
    )
    fingerprint = hashlib.sha256(stable_result.encode("utf-8")).hexdigest()
    task_id = "publish:" + receipt["task_id"]
    marker = f"<!-- singulyar-agent-message:{task_id}:fp:{fingerprint} -->"
    plan_text = "\n".join(f"{i + 1}. {item}" for i, item in enumerate(plan))
    receipt_json = json.dumps(receipt, ensure_ascii=False, indent=2)
    fence = chr(96) * 3
    comment_body = (
        "🧠 **Триаж-агент** на связи.\n\n"
        f"> {summary}\n\n"
        f"**План экипажа:**\n{plan_text}\n\n"
        f"_Метки выданы автоматически: {', '.join(sorted(set(labels)))}._\n\n"
        "<details><summary>Agent Message v0.1 · PARTIAL</summary>\n\n"
        f"{fence}json\n" + receipt_json + f"\n{fence}\n</details>\n\n" + marker
    )
    context_refs = list(dict.fromkeys(
        list(receipt.get("context_refs", [])) + list(receipt.get("evidence_refs", []))
    ))
    timestamp = receipt.get("updated_at") or receipt["created_at"]
    return {
        "schema_version": "agent-message/0.1",
        "task_id": task_id,
        "parent_task_id": receipt["task_id"],
        "intent": "Publish a validated triage receipt to the source GitHub issue",
        "context_refs": context_refs,
        "constraints": {
            "payload": {
                "repository": repository,
                "issue_number": issue_number,
                "labels": sorted(set(labels)),
                "comment_marker": marker,
                "comment_body": comment_body,
            },
            "expected": {
                "comment_marker": marker,
                "labels": sorted(set(labels)),
            },
        },
        "requested_output": "the approved labels and exactly one issue comment with the task marker",
        "capability_id": "github.issue.triage",
        "agent_id": "singulyar.eir-publisher",
        "permissions": ["github.issue.triage"],
        "risk_class": "low",
        "consent_ref": None,
        "status": "ASSIGNED",
        "draft_artifacts": [],
        "critique_refs": [],
        "verdict": {"status": "PENDING"},
        "evidence_refs": [],
        "unknowns": [],
        "limitations": [],
        "created_at": receipt["created_at"],
        "updated_at": timestamp,
        "trace_id": receipt["trace_id"] + ":eir",
    }


def validate_caller_event(receipt, event, workflow_repo=None):
    source_repo = receipt["constraints"]["source_repository"]
    source_issue = receipt["constraints"]["source_issue_number"]
    if workflow_repo and source_repo != workflow_repo:
        raise ValueError("receipt repository does not match the caller workflow repository")
    event_repo = event.get("repository", {}).get("full_name")
    event_issue = event.get("issue", {}).get("number")
    event_issue_url = event.get("issue", {}).get("html_url")
    if event_repo != source_repo or event_issue != source_issue:
        raise ValueError("receipt target does not match the triggering issue event")
    if event_issue_url and event_issue_url not in receipt.get("context_refs", []):
        raise ValueError("receipt context does not include the triggering issue URL")


def main():
    message_path = Path(os.environ["MESSAGE_FILE"]).resolve()
    receipt = json.loads(message_path.read_text(encoding="utf-8"))
    dispatch_message = build_dispatch_message(receipt)
    event_path = os.environ.get("GITHUB_EVENT_PATH")
    if event_path:
        event = json.loads(Path(event_path).read_text(encoding="utf-8"))
        validate_caller_event(receipt, event, os.environ.get("GITHUB_REPOSITORY"))
    token = os.environ.get("GITHUB_TOKEN", "")
    api_url = os.environ.get("GITHUB_API_URL", "https://api.github.com")
    ledger_path = Path(os.environ.get("EIR_LEDGER_PATH", "eir-evidence.sqlite")).resolve()
    jsonl_path = Path(os.environ.get("EIR_JSONL_PATH", "eir-evidence.jsonl")).resolve()
    summary_path = Path(os.environ.get("EIR_SUMMARY_PATH", "eir-evidence.json")).resolve()

    ledger = SQLiteEvidenceLedger(ledger_path)
    adapter = GitHubIssueAdapter(token, api_url)
    capability = Capability(
        capability_id="github.issue.triage",
        operation="github.issue.triage",
        adapter_id=adapter.adapter_id,
        risk_ceiling="low",
        offline=False,
        idempotent=True,
        local_only=False,
        priority=1,
    )
    runtime = Runtime(
        [capability],
        [adapter],
        Policy(permissions={"github.issue.triage"}),
        ledger=ledger,
    )

    result = None
    summary = {}
    exit_code = 1
    try:
        result = dispatch(runtime, dispatch_message)
        ledger_valid = ledger.verify()
        checkpoint = ledger.checkpoint()
        ledger.export_jsonl(jsonl_path)
        summary = {
            "dispatch_result": asdict(result),
            "ledger_valid": ledger_valid,
            "ledger_checkpoint": checkpoint,
            "comment_url": adapter.comment_url,
        }
        exit_code = 0 if ledger_valid and result.status == "PARTIAL" and result.runtime_state == "CONFIRMED" else 1
    except Exception as exc:
        try:
            ledger.export_jsonl(jsonl_path)
            ledger_valid = ledger.verify()
            checkpoint = ledger.checkpoint()
        except Exception:
            ledger_valid, checkpoint = False, None
        summary = {
            "error_type": type(exc).__name__,
            "ledger_valid": ledger_valid,
            "ledger_checkpoint": checkpoint,
            "comment_url": adapter.comment_url,
        }
    finally:
        summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        ledger.close()

    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
            status = result.status if result else "ERROR"
            state = result.runtime_state if result else "UNKNOWN"
            evidence_ref = result.evidence_ref if result else ""
            output.write(f"dispatch_status={status}\nruntime_state={state}\nevidence_ref={evidence_ref}\n")
    print("EIR GitHub issue dispatch:", summary.get("dispatch_result", {}).get("runtime_state", summary.get("error_type", "UNKNOWN")))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
