"""Минимальный permission broker v3.5 (ADR-018) — исполняемая часть capability-модели.

Принцип: права выдаются владельцем ЯВНО и на цель; адаптер, чей манифест требует
возможность (capability), которую владелец не выдал, НЕ устанавливается в устройство
(fail closed). Каждое использование возможности пишется в аудит-журнал с хеш-цепочкой
(подделку задним числом видно).

Честная граница: это брокер на уровне установки и журнала использования; изоляция
исполнения (WASM-песочница) остаётся незакрытой частью этапа 3.4/4.0 и здесь НЕ
заявляется.
"""
from dataclasses import dataclass
from .harness import HashChain


class PermissionDenied(Exception):
    pass


@dataclass
class CapabilityGrant:
    capability: str
    purpose: str
    granted_by: str
    at: str


class PermissionBroker:
    def __init__(self):
        self.grants: dict[str, CapabilityGrant] = {}
        self.chain = HashChain()

    def grant(self, capability: str, purpose: str, granted_by: str, at: str) -> CapabilityGrant:
        if not capability or not purpose:
            raise ValueError("capability и purpose обязательны")
        g = CapabilityGrant(capability, purpose, granted_by, at)
        self.grants[capability] = g
        self.chain.append("grant", {"capability": capability, "purpose": purpose,
                                    "granted_by": granted_by}, at)
        return g

    def revoke(self, capability: str, at: str):
        self.grants.pop(capability, None)
        self.chain.append("revoke", {"capability": capability}, at)

    def check_install(self, adapter_id: str, manifest: dict) -> list[str]:
        """Все возможности манифеста должны быть выданы владельцем — иначе отказ."""
        missing = []
        for p in manifest.get("permissions", []):
            cap = p.get("capability")
            if cap not in self.grants:
                missing.append(cap)
        if missing:
            raise PermissionDenied(
                f"адаптер «{adapter_id}» требует невыданные возможности: "
                + ", ".join(sorted(missing)) + " (fail closed)")
        return sorted({p.get("capability") for p in manifest.get("permissions", [])})

    def log_use(self, adapter_id: str, capability: str, purpose: str, at: str):
        if capability not in self.grants:
            raise PermissionDenied(
                f"использование невыданной возможности «{capability}» адаптером "
                f"«{adapter_id}» запрещено")
        self.chain.append("use", {"adapter_id": adapter_id, "capability": capability,
                                  "purpose": purpose}, at)

    def audit_ok(self) -> bool:
        return self.chain.ok()
