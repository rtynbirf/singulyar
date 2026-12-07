"""Live, evidence-backed capability discovery. A manifest is a claim, not proof."""
from dataclasses import dataclass
from typing import Any, Iterable, Mapping
READY, UNKNOWN, UNAVAILABLE, CONTRADICTED = "READY", "UNKNOWN", "UNAVAILABLE", "CONTRADICTED"
@dataclass(frozen=True)
class CapabilityFinding:
    capability_id: str
    operation: str
    adapter_id: str
    status: str
    evidence_ref: str = ""
    reason: str = ""
@dataclass(frozen=True)
class DiscoveryReport:
    findings: tuple
    def ready(self, operation=None):
        return tuple(x for x in self.findings if x.status == READY and (operation is None or x.operation == operation))
def _get(obj: Any, key: str, default=None):
    return obj.get(key, default) if isinstance(obj, Mapping) else getattr(obj, key, default)
def discover_capabilities(capabilities: Iterable[Any], adapters: Mapping[str, Any], ledger=None):
    """READY requires describe + health + a side-effect-free evidence-bearing probe."""
    findings=[]
    for cap in sorted(capabilities, key=lambda x: _get(x,"capability_id","")):
        cid, op, aid = (str(_get(cap,k,"")) for k in ("capability_id","operation","adapter_id"))
        adapter=adapters.get(aid); status, evidence, reason = UNKNOWN, "", ""
        if not cid or not op or not aid: status, reason = CONTRADICTED, "incomplete capability declaration"
        elif adapter is None: reason = "adapter is not registered"
        elif not all(callable(getattr(adapter,n,None)) for n in ("describe","health","probe")):
            reason = "adapter lacks live describe/health/probe; declaration remains UNKNOWN"
        else:
            try:
                desc, health = adapter.describe(), adapter.health()
                declared=[x for x in _get(desc,"capabilities",[]) if _get(x,"operation")==op]
                if (_get(desc,"id") != aid or not _get(desc,"version") or not _get(desc,"trust_boundary")):
                    status, reason = CONTRADICTED, "adapter identity/version/trust_boundary mismatch"
                elif len(declared) != 1: status, reason = CONTRADICTED, "operation must be declared exactly once"
                else:
                    spec=declared[0]
                    mismatch=[k for k in ("risk_ceiling","offline","idempotent","local_only") if _get(spec,k) != _get(cap,k)]
                    if mismatch: status, reason = CONTRADICTED, "declaration mismatch: "+",".join(mismatch)
                    elif str(_get(health,"status",_get(health,"state",""))).upper() != READY:
                        status, reason = UNAVAILABLE, "adapter health is not READY"
                    else:
                        probe=adapter.probe(op); checks=_get(probe,"checks",[])
                        evidence=str(_get(probe,"evidence_ref","") or "")
                        if (str(_get(probe,"status","")).upper()==READY and evidence and checks
                            and all(_get(c,"name") and _get(c,"passed") is True for c in checks)):
                            status, reason = READY, "live probe passed"
                        elif str(_get(probe,"status","")).upper()==UNAVAILABLE:
                            status, reason = UNAVAILABLE, "probe reports unavailable"
                        else: reason = "probe did not establish capability"
            except Exception as exc:
                status, reason = UNKNOWN, "probe error: "+type(exc).__name__; evidence=""
        finding=CapabilityFinding(cid,op,aid,status,evidence,reason); findings.append(finding)
        if ledger: ledger.append("CAPABILITY_DISCOVERY",{"capability_id":cid,"operation":op,"adapter_id":aid,
                                                         "status":status,"evidence_ref":evidence,"reason":reason})
    return DiscoveryReport(tuple(findings))
