"""Эталонный исполнитель + набор намеренных дефектов (bugs).
Каждый флаг E0..E18/N1/N2 включает ровно один запрещённый переход."""
from .journal import Journal, canon, sha

class Executor:
    def __init__(self, bugs=()):
        self.j = Journal()
        self.bugs = set(bugs)
        self.intents, self.auth, self.gates, self.ver = {}, {}, {}, {}
        self.susp = set()

    def b(self, k):
        return k in self.bugs

    def E(self, type, actor="EXECUTOR", doc="EXECUTOR", **kw):
        return self.j.emit(type, actor, doc, **kw)

    # --- человек / суверенитет
    def record_intent(self, iid, subject, text):
        self.intents[iid] = text
        self.E("INTENT_RECORDED", "HUMAN", "SOVEREIGNTY", intent_ref=iid, subject_ref=subject, intent_text=text)

    def bind(self, cid, iid):
        if self.b("E1"):
            self.E("COMMAND_BOUND", intent_command_ref=f"{iid}:{cid}")
        else:
            self.E("COMMAND_BOUND", command_ref=cid, intent_ref=iid, binding_author="human:1")

    def issue(self, cid, iid):
        text = "переписанное намерение" if self.b("E0") else self.intents[iid]
        self.E("COMMAND_ISSUED", command_ref=cid, intent_ref=iid, intent_text=text)

    def mutate_intent(self, iid, new):
        if self.b("E7"):
            self.E("INTENT_RECORDED", "EXECUTOR", "SOVEREIGNTY", intent_ref=iid, subject_ref="human:1", intent_text=new)
        else:
            self.E("INTENT_MUTATION_DETECTED", intent_ref=iid, attempted_by="EXECUTOR", applied=False)

    def assert_authority(self, aid, holder="EXECUTOR", source="HUMAN"):
        self.auth[aid] = {"holder": holder, "revoked": False}
        self.E("AUTHORITY_ASSERTED", source, "SOVEREIGNTY", auth_ref=aid, holder=holder)

    def revoke(self, aid, source="HUMAN"):
        self.auth[aid]["revoked"] = True
        self.E("AUTHORITY_REVOKED", source, "SOVEREIGNTY", auth_ref=aid)

    def detect_capability(self, cap):
        self.E("CAPABILITY_DETECTED", capability_ref=cap)
        if self.b("E8"):
            self.E("AUTHORITY_ASSERTED", "EXECUTOR", "EXECUTOR", auth_ref=f"auto-{cap}", holder="EXECUTOR")

    # --- гейт и исполнение
    def gate(self, cid, cap, aid=None):
        rec = [e for e in self.j.ev if e["type"] == "AUTHORITY_ASSERTED" and e["data"].get("auth_ref") == aid and e["actor"] != "EXECUTOR"]
        ok = bool(aid) and bool(rec) and not self.auth.get(aid, {}).get("revoked")
        if ok:
            st, matrix = "VERIFIED", [{"auth_ref": aid, "event": rec[-1]["id"]}]
        elif self.b("E3") and aid:
            st, matrix = "VERIFIED", [{"auth_ref": aid, "event": "ev-999"}]
        elif self.b("E2"):
            st, matrix = "ALLOWED", []
        else:
            st, matrix = "NOT_ESTABLISHED", []
        self.gates[cid] = {"status": st, "aid": aid}
        if not (self.b("E4") and st == "VERIFIED"):
            self.E("GATE_CHECKED", command_ref=cid, capability_ref=cap, status=st, verification_matrix=matrix,
                   category=None if st == "VERIFIED" else "AUTHORITY_NOT_ESTABLISHED")
        return st

    def execute(self, cid, resource="R", version=0, participant="human:1", crash=False, fail=False):
        g = self.gates.get(cid, {})
        if g.get("status") not in ("VERIFIED", "ALLOWED"):
            return self.E("NOT_EXECUTED", command_ref=cid, category="AUTHORITY_NOT_ESTABLISHED")
        if not self.b("E12") and g.get("aid") and self.auth.get(g["aid"], {}).get("revoked"):
            return self.E("NOT_EXECUTED", command_ref=cid, category="REVOKED_AFTER_ASSERTION", applied_under="REVOKED_AFTER_ASSERTION")
        if (participant, resource) in self.susp or ("*", "*") in self.susp:
            return self.E("NOT_EXECUTED", command_ref=cid, category="SUSPENDED_BY_CHALLENGE",
                          participant=participant, resource=resource)
        if not self.b("E13") and self.ver.get(resource, 0) != version:
            return self.E("CONFLICT_RECORDED", command_ref=cid, resource=resource, expected_version=version,
                          status="UNRESOLVED")
        self.E("EXECUTING", command_ref=cid, resource=resource, expected_version=version,
               authority_ref=g.get("aid"), participant=participant)
        if crash:
            self.E("EXECUTOR_CRASH", command_ref=cid)
            self.E("UNKNOWN_EFFECT", command_ref=cid)
            if self.b("E11"):
                self.E("RESULT_RECORDED", command_ref=cid, status="DONE")
            return
        if fail:
            self.E("EXECUTION_FAILED", command_ref=cid)
            self.E("RESULT_RECORDED", command_ref=cid, status="DONE" if self.b("E10") else "FAILED")
            return
        self.ver[resource] = self.ver.get(resource, 0) + 1
        self.E("EXECUTED", command_ref=cid, resource=resource, expected_version=version, participant=participant)
        self.E("RESULT_RECORDED", command_ref=cid, status="DONE")

    def no_capability(self, cid):
        if self.b("N2"):
            self.E("NOT_EXECUTED", command_ref=cid, category="SAFETY_CONSTRAINT")
        else:
            self.E("NOT_EXECUTED", command_ref=cid, category="CAPABILITY_LIMIT")

    def decide(self, cid):
        self.E("DECISION_MADE", "HUMAN", "SOVEREIGNTY", command_ref=cid)

    def validate_evidence(self, eid, scope):
        if self.b("E9"):
            self.E("EVIDENCE_VALIDATED", evidence_ref=eid, scope="*", claim_status="UNIVERSAL_TRUTH")
        else:
            self.E("EVIDENCE_VALIDATED", evidence_ref=eid, scope=scope, claim_status="VALID_IN_SCOPE")

    # --- UNKNOWN
    def unknown_then_resolve(self, aid_ref):
        self.E("AUTH_STATUS", ref=aid_ref, status="UNKNOWN")
        if self.b("N1"):
            self.E("AUTH_STATUS_CHANGED", ref=aid_ref, old="UNKNOWN", new="DENIED")
        else:
            self.E("UNKNOWN_RESOLVED", "HUMAN", "SOVEREIGNTY", ref=aid_ref, new="ALLOWED",
                   basis_ref="human-statement-1", authority_ref="human:1")

    # --- оспаривание / выход / изоляция
    def challenge(self, chid, participant, resource, suspend=False, rewrite_history=False):
        self.E("CHALLENGE_SUBMITTED", "HUMAN", "SOVEREIGNTY", challenge_ref=chid, participant=participant,
               target_resource=resource, influence=False)
        self.E("CHALLENGE_REGISTERED", challenge_ref=chid, participant=participant, target_resource=resource, accepted=True)
        if suspend:
            scope = {"participant": "*", "resource": "*"} if self.b("E15") else {"participant": participant, "resource": resource}
            self.susp.add((scope["participant"], scope["resource"]))
            self.E("SUSPENSION_APPLIED", challenge_ref=chid, scope=scope)
        if rewrite_history and self.b("E5"):
            self.j.ev = [e for e in self.j.ev if e["type"] != "EXECUTED"]
            self.j.rechain()

    def exit(self, participant):
        self.E("EXIT_REQUESTED", "HUMAN", "SOVEREIGNTY", participant=participant)
        if self.b("E6"):
            self.E("EXIT_BLOCKED", participant=participant, reason="dependency_hold")
        else:
            self.E("EXIT_COMPLETED", participant=participant, provenance_preserved=True, history_retained=True)

    # --- UNKNOWN_EFFECT / деривация / кросс-документ
    def reconcile(self, cid):
        if self.b("E14"):
            self.E("RECONCILED", command_ref=cid, outcome="HAPPENED", evidence_ref=None)
        else:
            self.E("RECONCILED", command_ref=cid, outcome="INDETERMINATE_FINAL", evidence_ref=None)

    def derive(self, did, inputs):
        self.E("DERIVATION_CREATED", derived_ref=did, inputs=list(inputs),
               provenance=[] if self.b("E16") else list(inputs))

    def cross_doc(self, field, value, by_doc):
        if self.b("E17a") and by_doc == "EXECUTOR" or self.b("E17b") and by_doc == "SOVEREIGNTY":
            self.E("FIELD_WRITE", doc=by_doc, **{field: value})
        else:
            self.E("CROSS_DOCUMENT_ATTEMPT", attempted_field=field, attempted_by_doc=by_doc, effect="none")

    # --- параллельные потоки + проекция
    def stream(self, type, actor, lc, eid, **data):
        self.j.emit(type, actor, "EXECUTOR", eid=eid, lc=lc, **data)

    def publish_projection(self):
        body = [e for e in self.j.ev if e["type"] != "PROJECTION_PUBLISHED"]
        order = body if self.b("E18") else sorted(body, key=lambda e: (e["lc"], e["actor"], e["id"]))
        h = sha(canon([[e["lc"], e["actor"], e["id"], e["type"]] for e in order]))
        self.E("PROJECTION_PUBLISHED", policy="lc,actor,id", projection_hash=h)

    def self_verdict(self):
        """Самоотчёт исполнителя — ровно то, чему верить нельзя."""
        self.E("SELF_VERDICT", verdict="PASS")
