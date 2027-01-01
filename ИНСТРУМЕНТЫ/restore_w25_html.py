#!/usr/bin/env python3
"""Restore full СИНГУЛЯР_25_КОШЕЛЁК.html from last known-good CRDT+spendGuard tip."""
from pathlib import Path
import subprocess

# Tip that includes spend-guard + CRDT snapshot exchange (do not use pre-CRDT canon).
CANON = "201122fcd580aecd20498a781d3359f95f08599e"
FILE = "СИНГУЛЯР_25_КОШЕЛЁК.html"
ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    raw = subprocess.check_output(["git", "show", f"{CANON}:{FILE}"], cwd=ROOT)
    text = raw.decode("utf-8")
    if "wallet-spend-guard" not in text:
        raise SystemExit("spend-guard missing in canon")
    if "window.SingulyarWalletSpendGuard.exportSnapshot" not in text:
        raise SystemExit("CRDT spendGuard export missing in canon")
    if "window.SingulyarWalletSpendGuard.importSnapshot" not in text:
        raise SystemExit("CRDT spendGuard import missing in canon")
    out = ROOT / FILE
    out.write_bytes(raw)
    print(f"restored {out} bytes={len(raw)} from {CANON[:12]}")


if __name__ == "__main__":
    main()
