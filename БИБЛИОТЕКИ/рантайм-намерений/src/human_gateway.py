"""Pluggable human-intent gateway; unknown or ambiguous intent is never guessed."""
from dataclasses import dataclass
@dataclass(frozen=True)
class GatewayResult:
    status: str
    proposal: dict|None=None
    resolver_ids: tuple=()
    reason: str=""
class HumanIntentGateway:
    def __init__(self,*,max_chars=4000): self.max_chars=max_chars; self._resolvers={}
    def register(self,resolver_id,resolver):
        if not isinstance(resolver_id,str) or not resolver_id.strip(): raise ValueError("resolver_id required")
        if resolver_id in self._resolvers: raise ValueError("duplicate resolver_id")
        if not callable(resolver): raise TypeError("resolver must be callable")
        self._resolvers[resolver_id]=resolver
    def resolve(self,utterance):
        if not isinstance(utterance,str) or not utterance.strip(): return GatewayResult("UNKNOWN",reason="empty human intent")
        text=utterance.strip()
        if len(text)>self.max_chars: return GatewayResult("REJECTED",reason="intent exceeds size limit")
        candidates=[]; errors=[]
        for rid,resolver in sorted(self._resolvers.items()):
            try: proposal=resolver(text)
            except Exception as exc: errors.append(rid+":"+type(exc).__name__); continue
            if proposal is None: continue
            if not isinstance(proposal,dict) or any(k not in proposal for k in ("operation","capability_id","intent")):
                errors.append(rid+":incomplete proposal"); continue
            if not all(isinstance(proposal[k],str) and proposal[k].strip() for k in ("operation","capability_id")) or not isinstance(proposal["intent"],dict):
                errors.append(rid+":invalid proposal"); continue
            candidates.append((rid,proposal))
        if not candidates: return GatewayResult("UNKNOWN",reason="no complete proposal; "+";".join(errors))
        if len(candidates)!=1: return GatewayResult("AMBIGUOUS",resolver_ids=tuple(x[0] for x in candidates),reason="multiple resolvers proposed a route")
        rid,proposal=candidates[0]
        return GatewayResult("RESOLVED",proposal,(rid,),"one resolver proposed a bounded task")
