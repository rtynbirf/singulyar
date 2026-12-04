"""Human → resolver → live capability → agent mailbox → EIR → postcondition verifier."""
from dataclasses import asdict
from capability_discovery import discover_capabilities, READY
from human_gateway import HumanIntentGateway
class VerifiedPipeline:
    def __init__(self,*,gateway:HumanIntentGateway,capabilities,adapters,runtime_factory,mailbox,
                 coordinator_id="singulyar.coordinator",executor_id="singulyar.executor",ledger=None):
        self.gateway=gateway; self.capabilities=list(capabilities); self.adapters=adapters
        self.runtime_factory=runtime_factory; self.mailbox=mailbox
        self.coordinator_id=coordinator_id; self.executor_id=executor_id; self.ledger=ledger
    def run(self,human_text):
        resolved=self.gateway.resolve(human_text)
        if resolved.status!="RESOLVED": return {"status":resolved.status,"reason":resolved.reason}
        proposal=resolved.proposal; operation=proposal["operation"]; requested=proposal["capability_id"]
        report=discover_capabilities(self.capabilities,self.adapters,self.ledger)
        eligible=[c for c in self.capabilities if getattr(c,"operation",None)==operation
                  and getattr(c,"capability_id",None)==requested
                  and any(f.capability_id==requested and f.status==READY for f in report.findings)]
        if not eligible:
            finding=next((f for f in report.findings if f.capability_id==requested),None)
            status=("CAPABILITY_UNKNOWN" if finding is None or finding.status=="UNKNOWN" else
                    "CAPABILITY_CONTRADICTED" if finding.status=="CONTRADICTED" else "CAPABILITY_UNAVAILABLE")
            from dataclasses import asdict as _asdict
            return {"status":status,"finding":_asdict(finding) if finding else None}
        from singulyar_runtime import Intent
        try: intent=Intent(**proposal["intent"])
        except (TypeError,ValueError) as exc: return {"status":"REJECTED","reason":"invalid intent: "+type(exc).__name__}
        if intent.operation!=operation: return {"status":"REJECTED","reason":"intent operation mismatch"}
        task_id=intent.intent_id; dispatch_id=task_id+":dispatch"
        import hashlib
        self.mailbox.send(self.coordinator_id,self.executor_id,dispatch_id,{
            "kind":"EXECUTE_INTENT","task_id":task_id,"capability_id":requested,"intent":asdict(intent),
            "human_text_sha256":hashlib.sha256(human_text.encode("utf-8")).hexdigest()})
        incoming=self.mailbox.receive(self.executor_id)
        expected_body={"kind":"EXECUTE_INTENT","task_id":task_id,"capability_id":requested,"intent":asdict(intent)}
        if (incoming is None or incoming["message_id"]!=dispatch_id
            or any(incoming.get("body",{}).get(k)!=v for k,v in expected_body.items())):
            if incoming: self.mailbox.requeue(self.executor_id,incoming["message_id"])
            return {"status":"TRANSPORT_REJECTED","reason":"received envelope differs from assigned task"}
        try:
            runtime=self.runtime_factory(eligible); state=runtime.run(intent)
            runtime_state=getattr(state,"value",str(state))
            verifier_id=getattr(getattr(runtime,"verifier",None),"verifier_id","UNKNOWN")
            result_id=task_id+":result"
            self.mailbox.send(self.executor_id,self.coordinator_id,result_id,{
                "kind":"EXECUTION_RESULT","task_id":task_id,"state":runtime_state,"verifier_id":verifier_id,
                "ledger_head":getattr(runtime.ledger,"head","")})
            if not self.mailbox.ack(self.executor_id,dispatch_id):
                return {"status":"TRANSPORT_UNKNOWN","task_id":task_id,"runtime_state":runtime_state,
                        "reason":"executor acknowledgement was not recorded"}
            returned=self.mailbox.receive(self.coordinator_id)
            result_body={"kind":"EXECUTION_RESULT","task_id":task_id,"state":runtime_state,"verifier_id":verifier_id}
            if (returned is None or returned["message_id"]!=result_id
                or any(returned.get("body",{}).get(k)!=v for k,v in result_body.items())):
                if returned: self.mailbox.requeue(self.coordinator_id,returned["message_id"])
                return {"status":"TRANSPORT_REJECTED","task_id":task_id,"runtime_state":runtime_state,
                        "reason":"result envelope failed correlation checks"}
            if not self.mailbox.ack(self.coordinator_id,result_id):
                return {"status":"TRANSPORT_UNKNOWN","task_id":task_id,"runtime_state":runtime_state,
                        "reason":"coordinator acknowledgement was not recorded"}
            if self.ledger: self.ledger.append("HUMAN_INTENT_PIPELINE_RESULT",{
                "task_id":task_id,"resolver_ids":list(resolved.resolver_ids),"capability_id":requested,
                "runtime_state":runtime_state,"verifier_id":verifier_id,"dispatch_message_id":dispatch_id,
                "result_message_id":result_id})
            return {"status":runtime_state,"task_id":task_id,"capability_id":requested,
                    "resolver_ids":list(resolved.resolver_ids),"verifier_id":verifier_id,
                    "ledger_head":getattr(runtime.ledger,"head","")}
        except Exception as exc:
            self.mailbox.requeue(self.executor_id,dispatch_id)
            return {"status":"EXECUTION_ERROR","task_id":task_id,"reason":type(exc).__name__}
