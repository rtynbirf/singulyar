"""Подключение адаптера: только после проверки подписи и отзыва (fail closed)."""
from datetime import datetime
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "planner"))
from route_planner import Edge
from .trust import TrustStore


def edges_from_manifest(m: dict):
    out = []
    for e in m["edges"]:
        out.append(Edge(
            src=e["from"], dst=e["to"],
            latency_p50_ms=e.get("latency_p50_ms", e["latency_p95_ms"]), latency_p95_ms=e["latency_p95_ms"],
            accuracy=e["accuracy_estimate"], cost=e.get("cost", 0.0), privacy=m["privacy_class"],
            languages=tuple(e.get("languages", ())), consent_of=tuple(e.get("consent_of", ())),
            loses=tuple(e.get("loses", ())), adapter_id=m["id"],
        ))
    return out


def register_adapter(graph, manifest: dict, store: TrustStore, now: datetime):
    """Бросает TrustError, если подпись/цепочка/отзыв не прошли; граф при этом не меняется."""
    store.verify_manifest(manifest, now)
    graph.register(edges_from_manifest(manifest))
