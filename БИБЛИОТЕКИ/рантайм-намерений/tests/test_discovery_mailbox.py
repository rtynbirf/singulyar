import sys, tempfile, unittest
from pathlib import Path
from types import SimpleNamespace
SRC=Path(__file__).resolve().parents[1]/"src"
sys.path.insert(0,str(SRC))
from capability_discovery import discover_capabilities, READY, UNKNOWN, CONTRADICTED
from agent_mailbox import SQLiteAgentMailbox, MessageConflict
from human_gateway import HumanIntentGateway
from verified_pipeline import VerifiedPipeline
from singulyar_runtime import Intent, Capability, MemoryAdapter, Policy, Runtime, EvidenceLedger, State

CAP=SimpleNamespace(capability_id="local.echo.v1",operation="echo",adapter_id="local",
                    risk_ceiling="low",offline=True,idempotent=True,local_only=True)

class ProbeAdapter:
    adapter_id="local"
    def describe(self):
        return {"id":"local","version":"1","trust_boundary":"local-only","capabilities":[{
            "operation":"echo","risk_ceiling":"low","offline":True,"idempotent":True,"local_only":True}]}
    def health(self): return {"status":"ready"}
    def probe(self,operation):
        return {"status":"READY","evidence_ref":"probe://local/echo/1","checks":[{"name":"readback","passed":True}]}

class DiscoveryTests(unittest.TestCase):
    def test_live_probe_required(self):
        self.assertEqual(discover_capabilities([CAP],{"local":ProbeAdapter()}).findings[0].status,READY)
    def test_legacy_adapter_without_probe_is_unknown(self):
        legacy=SimpleNamespace(adapter_id="local",execute=lambda *a:None,read_state=lambda *a:None)
        self.assertEqual(discover_capabilities([CAP],{"local":legacy}).findings[0].status,UNKNOWN)
    def test_manifest_mismatch_is_contradicted(self):
        bad=ProbeAdapter(); bad.describe=lambda:{"id":"local","version":"1","trust_boundary":"local-only","capabilities":[{
            "operation":"echo","risk_ceiling":"high","offline":True,"idempotent":True,"local_only":True}]}
        self.assertEqual(discover_capabilities([CAP],{"local":bad}).findings[0].status,CONTRADICTED)
    def test_failed_probe_not_ready(self):
        bad=ProbeAdapter(); bad.probe=lambda op:{"status":"READY","evidence_ref":"","checks":[]}
        self.assertEqual(discover_capabilities([CAP],{"local":bad}).findings[0].status,UNKNOWN)
    def test_unavailable_health_not_ready(self):
        bad=ProbeAdapter(); bad.health=lambda:{"status":"unavailable"}
        self.assertEqual(discover_capabilities([CAP],{"local":bad}).findings[0].status,"UNAVAILABLE")

class MailboxTests(unittest.TestCase):
    def test_delivery_ack_and_idempotency(self):
        with tempfile.TemporaryDirectory() as d:
            b=SQLiteAgentMailbox(Path(d)/"m.sqlite"); a=b.send("planner","executor","m1",{"task":"t1"})
            z=b.send("planner","executor","m1",{"task":"t1"}); self.assertEqual(a["body_hash"],z["body_hash"])
            self.assertEqual(b.receive("executor")["body"]["task"],"t1")
            self.assertTrue(b.ack("executor","m1")); self.assertFalse(b.ack("executor","m1")); b.close()
    def test_message_id_conflict(self):
        with tempfile.TemporaryDirectory() as d:
            b=SQLiteAgentMailbox(Path(d)/"m.sqlite"); b.send("p","e","m1",{"x":1})
            with self.assertRaises(MessageConflict): b.send("p","e","m1",{"x":2})
            b.close()
    def test_wrong_agent_cannot_receive_or_ack(self):
        with tempfile.TemporaryDirectory() as d:
            b=SQLiteAgentMailbox(Path(d)/"m.sqlite"); b.send("p","e","m1",{"x":1})
            self.assertIsNone(b.receive("other")); self.assertFalse(b.ack("other","m1")); b.close()
    def test_requeue(self):
        with tempfile.TemporaryDirectory() as d:
            b=SQLiteAgentMailbox(Path(d)/"m.sqlite"); b.send("p","e","m1",{"x":1})
            first=b.receive("e"); self.assertTrue(b.requeue("e","m1")); second=b.receive("e")
            self.assertEqual(first["body"],second["body"]); self.assertTrue(b.ack("e","m1")); b.close()
    def test_expired_lease_rejects_stale_worker_ack(self):
        with tempfile.TemporaryDirectory() as d:
            b=SQLiteAgentMailbox(Path(d)/"m.sqlite",lease_seconds=0); b.send("p","e","m1",{"x":1})
            b.receive("e",worker_id="w1"); b.receive("e",worker_id="w2")
            self.assertFalse(b.ack("e","m1",worker_id="w1")); self.assertTrue(b.ack("e","m1",worker_id="w2")); b.close()

class GatewayTests(unittest.TestCase):
    def test_unknown_and_ambiguous_are_not_guessed(self):
        g=HumanIntentGateway(); self.assertEqual(g.resolve("unknown").status,"UNKNOWN")
        p={"operation":"echo","capability_id":"c","intent":{}}
        g.register("a",lambda t:p); g.register("b",lambda t:p)
        self.assertEqual(g.resolve("check").status,"AMBIGUOUS")
    def test_empty_and_oversized_input_are_rejected(self):
        g=HumanIntentGateway(max_chars=4)
        self.assertEqual(g.resolve("").status,"UNKNOWN"); self.assertEqual(g.resolve("12345").status,"REJECTED")
    def test_gd1_ten_human_phrases_fixture(self):
        corpus={
          "Сохрани эту заметку локально":"save","Помоги мне разобраться с задачей":"explain",
          "Объясни сложную тему простыми словами":"explain","Проверь, что результат действительно записан":"verify",
          "Переведи текст на немецкий":"translate","Подготовь письмо работодателю":"draft_email",
          "Разбери приложенный документ":"analyze_document","Продолжи незавершённую задачу":"resume",
          "Покажи, какие возможности доступны офлайн":"discover",
          "Не отправляй ничего наружу без моего подтверждения":"policy_check"}
        g=HumanIntentGateway()
        g.register("fixture",lambda t:({"operation":corpus[t],"capability_id":"fixture."+corpus[t],"intent":{"fixture":True}} if t in corpus else None))
        results={t:g.resolve(t) for t in corpus}
        self.assertTrue(all(x.status=="RESOLVED" for x in results.values()))
        self.assertEqual({t:x.proposal["operation"] for t,x in results.items()},corpus)
        self.assertEqual(g.resolve("qzxv").status,"UNKNOWN")
    def test_human_to_agent_to_eir_verified_result(self):
        class LiveAdapter(MemoryAdapter):
            adapter_id="local"
            def describe(self): return {"id":"local","version":"1","trust_boundary":"local-only","capabilities":[{
                "operation":"echo","risk_ceiling":"low","offline":True,"idempotent":True,"local_only":True}]}
            def health(self): return {"status":"ready"}
            def probe(self,op): return {"status":"READY","evidence_ref":"probe://local/echo/1","checks":[{"name":"readback","passed":True}]}
        adapter=LiveAdapter(); cap=Capability("local.echo.v1","echo","local","low",True,True,True,10)
        ledger=EvidenceLedger(); g=HumanIntentGateway(); phrase="Сохрани эту заметку локально"
        g.register("g-d1-fixture",lambda t:({"operation":"echo","capability_id":"local.echo.v1","intent":{
            "intent_id":"g-d1-e2e","description":t,"operation":"echo","payload":{"text":"hello"},
            "expected":{"text":"hello"},"risk":"low","requires_consent":False,"constraints":{}}} if t==phrase else None))
        with tempfile.TemporaryDirectory() as d:
            box=SQLiteAgentMailbox(Path(d)/"agents.sqlite",ledger=ledger)
            def factory(caps): return Runtime(caps,[adapter],Policy({"echo"}),ledger=ledger,
                                               redaction_key=b"test-redaction-key-0123456789abcdef")
            result=VerifiedPipeline(gateway=g,capabilities=[cap],adapters={"local":adapter},
                runtime_factory=factory,mailbox=box,ledger=ledger).run(phrase)
            self.assertEqual(result["status"],State.CONFIRMED.value)
            self.assertEqual(result["verifier_id"],"postcondition-v2")
            self.assertTrue(ledger.verify())
            self.assertEqual(box.status("g-d1-e2e:dispatch"),"acked")
            self.assertEqual(box.status("g-d1-e2e:result"),"acked")
            box.close()

if __name__=="__main__": unittest.main(verbosity=2)
