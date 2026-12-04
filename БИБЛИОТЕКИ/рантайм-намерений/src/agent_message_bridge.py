"""Agent-message/0.1 bridge into the existing Emergent Intent Runtime.

No second orchestrator, capability registry, policy engine, verifier, or ledger is created.
The exact declared capability is scoped to one invocation. A runtime-confirmed effect
remains PARTIAL until a separate audit is attached.
"""
from __future__ import annotations
from dataclasses import dataclass
from typing import Any, Dict, List
from singulyar_runtime import Intent, Runtime, State

VERSION = "agent-message/0.1"
STATUSES = {"ASSIGNED", "RUNNING", "NOT_FOUND", "UNVERIFIED", "BLOCKED", "PARTIAL", "FAILED", "SUCCESS", "UNKNOWN"}
RISKS = {"low", "medium", "high", "critical"}

class AgentMessageError(ValueError):
    pass

@dataclass
class DispatchResult:
    status: str
    runtime_state: str
    task_id: str
    capability_id: str
    agent_id: str
    evidence_ref: str
    unknowns: List[str]
    limitations: List[str]

def validate_message(message: Dict[str, Any]) -> List[str]:
    errors: List[str] = []
    if not isinstance(message, dict):
        return ["message must be an object"]
    required = ("schema_version", "task_id", "intent", "context_refs", "constraints", "requested_output",
                "capability_id", "agent_id", "permissions", "risk_class", "status", "trace_id")
    for key in required:
        if key not in message:
            errors.append(f"missing {key}")
    if message.get("schema_version") != VERSION:
        errors.append("unsupported schema_version")
    for key in ("task_id", "intent", "requested_output", "capability_id", "agent_id", "trace_id"):
        if not isinstance(message.get(key), str) or not message[key].strip():
            errors.append(f"{key} must be a non-empty string")
    if not isinstance(message.get("context_refs"), list) or not all(isinstance(x, str) and x.strip() for x in message.get("context_refs", [])):
        errors.append("context_refs must be an array of non-empty strings")
    if not isinstance(message.get("constraints"), dict):
        errors.append("constraints must be an object")
    permissions = message.get("permissions")
    if not isinstance(permissions, list) or not all(isinstance(x, str) and x.strip() and "*" not in x for x in (permissions or [])):
        errors.append("permissions must be explicit; wildcard permissions are forbidden")
    if message.get("risk_class") not in RISKS:
        errors.append("risk_class is not recognized")
    if message.get("status") not in STATUSES:
        errors.append("status is not recognized")
    if message.get("status") not in {"ASSIGNED", "RUNNING"}:
        errors.append("dispatch accepts only ASSIGNED or RUNNING input messages")
    if message.get("risk_class") in {"medium", "high", "critical"} and not (isinstance(message.get("consent_ref"), str) and message["consent_ref"].strip()):
        errors.append("elevated risk requires a reference to an existing consent decision")
    constraints = message.get("constraints", {})
    if isinstance(constraints, dict):
        if not isinstance(constraints.get("payload"), dict):
            errors.append("constraints.payload must be an object")
        if not isinstance(constraints.get("expected"), dict):
            errors.append("constraints.expected must be an object")
        for key in ("local_only", "offline"):
            if key in constraints and not isinstance(constraints[key], bool):
                errors.append(f"constraints.{key} must be boolean")
    return errors

def dispatch(runtime: Runtime, message: Dict[str, Any]) -> DispatchResult:
    errors = validate_message(message)
    if errors:
        raise AgentMessageError("; ".join(errors))
    task_id, capability_id = message["task_id"], message["capability_id"]
    cap = runtime.cap_by_id.get(capability_id)
    if cap is None:
        runtime.ledger.append("AGENT_MESSAGE_BLOCKED", {"task_id": task_id, "capability_id": capability_id, "reason": "capability is not registered"})
        return DispatchResult("NOT_FOUND", "NOT_FOUND", task_id, capability_id, message["agent_id"], "",
                              ["capability not registered"], ["NOT_FOUND is limited to this runtime registry; it does not prove global absence"])
    if cap.operation not in message["permissions"]:
        runtime.ledger.append("AGENT_MESSAGE_BLOCKED", {"task_id": task_id, "capability_id": capability_id, "reason": "message does not declare the capability operation"})
        return DispatchResult("BLOCKED", "WAITING_FOR_HUMAN", task_id, capability_id, message["agent_id"], "",
                              ["declared permissions do not include the requested operation"], ["Message permissions are claims, not grants; EIR Policy remains authoritative"])
    adapter = runtime.adapters.get(cap.adapter_id)
    if adapter is None:
        runtime.ledger.append("AGENT_MESSAGE_BLOCKED", {"task_id": task_id, "capability_id": capability_id, "reason": "registered adapter is unavailable"})
        return DispatchResult("UNVERIFIED", "UNAVAILABLE", task_id, capability_id, message["agent_id"], "",
                              ["registered adapter unavailable"], ["No fallback is attempted outside the explicitly selected capability"])
    if message["risk_class"] == "critical":
        runtime.ledger.append("AGENT_MESSAGE_BLOCKED", {"task_id": task_id, "capability_id": capability_id, "reason": "critical risk is outside the current runtime risk schema"})
        return DispatchResult("BLOCKED", "WAITING_FOR_HUMAN", task_id, capability_id, message["agent_id"], "",
                              ["critical action requires a dedicated existing critical-risk gate"], ["This bridge does not invent a critical consent mechanism"])
    c = message["constraints"]
    intent = Intent(
        intent_id=task_id, description=message["intent"], operation=cap.operation,
        payload=c["payload"], expected=c["expected"], risk=message["risk_class"],
        requires_consent=message["risk_class"] in {"medium", "high"},
        constraints={k: c[k] for k in ("local_only", "offline") if k in c},
    )
    # One exact capability/adapter per invocation; all policy and audit machinery is reused.
    scoped = Runtime([cap], [adapter], runtime.policy, verifier=runtime.verifier, ledger=runtime.ledger,
                     redaction_key=runtime.key, fault_hook=runtime.fault_hook, max_attempts=runtime.max_attempts)
    if task_id in scoped.states:
        # A repeated ID is a replay only when it is the same accepted intent and
        # the same bridge identity. Never silently alias a different task to old evidence.
        try:
            scoped._check_fp(intent)
        except Exception as exc:
            raise AgentMessageError("duplicate task_id does not match the original intent fingerprint") from exc
        accepted = next((e["payload"] for e in reversed(scoped.ledger.events)
                         if e["type"] == "AGENT_MESSAGE_ACCEPTED" and e["payload"].get("task_id") == task_id), None)
        if accepted is None:
            raise AgentMessageError("task_id already belongs to a non-Agent-Message EIR intent")
        if (accepted.get("capability_id") != capability_id
                or accepted.get("agent_id") != message["agent_id"]
                or accepted.get("risk_class") != message["risk_class"]):
            raise AgentMessageError("duplicate task_id conflicts with its original capability, agent, or risk")
        scoped.ledger.append("AGENT_MESSAGE_DUPLICATE_IGNORED", {"task_id": task_id, "runtime_state": scoped.states[task_id].value})
        previous = scoped.states[task_id]
        mapped = "UNKNOWN" if previous == State.UNKNOWN else ("BLOCKED" if previous == State.WAITING_FOR_HUMAN else "PARTIAL")
        return DispatchResult(mapped, previous.value, task_id, capability_id, message["agent_id"], "",
                              ["duplicate task_id was not re-executed"], ["Replay is safely suppressed; retrieve the original trace/evidence for its result"])
    scoped.ledger.append("AGENT_MESSAGE_ACCEPTED", {
        "task_id": task_id, "capability_id": capability_id, "agent_id": message["agent_id"],
        "trace_id": message["trace_id"], "context_refs": message["context_refs"],
        "permission_claims": message["permissions"], "risk_class": message["risk_class"],
    })
    state = scoped.run(intent)
    evidence_ref = ""
    if state == State.CONFIRMED:
        evidence_ref = next((str(e["seq"]) for e in reversed(scoped.ledger.events)
                             if e["type"] == "VERIFICATION" and e["payload"].get("intent_id") == task_id), "")
        status, unknowns, limitations = "PARTIAL", ["Independent auditor verdict is pending"], ["Runtime CONFIRMED is not agent-message SUCCESS"]
    elif state == State.WAITING_FOR_HUMAN:
        status, unknowns, limitations = "BLOCKED", [], ["Existing Policy requires live human consent/permission"]
    elif state == State.UNKNOWN:
        status, unknowns, limitations = "UNKNOWN", ["Effect state cannot currently be established"], ["No blind retry is performed"]
    elif state == State.FAILED:
        status, unknowns, limitations = "FAILED", [], []
    else:
        status, unknowns, limitations = "PARTIAL", [], ["Runtime ended in a non-terminal state"]
    scoped.ledger.append("AGENT_MESSAGE_RESULT", {"task_id": task_id, "status": status, "runtime_state": state.value,
                          "evidence_ref": evidence_ref, "unknowns": unknowns, "limitations": limitations})
    return DispatchResult(status, state.value, task_id, capability_id, message["agent_id"], evidence_ref, unknowns, limitations)
