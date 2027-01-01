#!/usr/bin/env python3
"""Restore full СИНГУЛЯР_25_КОШЕЛЁК.html from canon commit + spendGuard polish."""
from pathlib import Path
import subprocess
import sys

CANON = "96923dc6f19dc6161cddff58007c6b204e936e5c"
FILE = "СИНГУЛЯР_25_КОШЕЛЁК.html"
ROOT = Path(__file__).resolve().parents[1]


def must(src: str, old: str, new: str, label: str) -> str:
    if old not in src:
        raise SystemExit(f"missing anchor: {label}")
    return src.replace(old, new)


def main() -> None:
    raw = subprocess.check_output(["git", "show", f"{CANON}:{FILE}"], cwd=ROOT)
    text = raw.decode("utf-8")
    text = must(
        text,
        "  const дамп = { модуль:'СИНГУЛЯР ·25 КОШЕЛЁК', версия:VERSION, экспорт:new Date().toISOString(),\n"
        "    кто:Я && Я.имя, журнал:ЖУРНАЛ, хотелки:ХОТЕЛКИ, бумажки:БУМАЖКИ };",
        "  const дамп = { модуль:'СИНГУЛЯР ·25 КОШЕЛЁК', версия:VERSION, экспорт:new Date().toISOString(),\n"
        "    кто:Я && Я.имя, журнал:ЖУРНАЛ, хотелки:ХОТЕЛКИ, бумажки:БУМАЖКИ,\n"
        "    spendGuard: SingulyarWalletSpendGuard.exportSnapshot(spendRegistryRead()) };",
        "export",
    )
    text = must(
        text,
        "  ЖУРНАЛ = []; ХОТЕЛКИ = []; БУМАЖКИ = []; СЕРИЙНИКИ = [];\n"
        "  сохраниЖурнал(); сохраниХотелки(); сохраниБумажки();\n"
        "  рендерВсё(); тост('всё стёрто');",
        "  ЖУРНАЛ = []; ХОТЕЛКИ = []; БУМАЖКИ = []; СЕРИЙНИКИ = [];\n"
        "  spendRegistryWrite(SingulyarWalletSpendGuard.createRegistry());\n"
        "  лсПиши(КЛЮЧ_SPEND_COUNTER, 0);\n"
        "  сохраниЖурнал(); сохраниХотелки(); сохраниБумажки();\n"
        "  рендерВсё(); тост('всё стёрто');",
        "erase",
    )
    text = must(
        text,
        "Двойной траты бумажек без общего реестра не избежать — честно: бумажки держатся на доверии эмитента (как настоящие купюры — на доверии государству).",
        "Подписанные переводы: spend-guard — один (ключ, spendId) один раз; при sync/merge дубликаты отвергаются. Двойной траты бумажек без общего реестра не избежать — честно: бумажки держатся на доверии эмитента.",
        "note",
    )
    if "wallet-spend-guard" not in text:
        raise SystemExit("spend-guard missing after restore")
    if "spendGuard:" not in text:
        raise SystemExit("spendGuard export missing after restore")
    out = ROOT / FILE
    out.write_text(text, encoding="utf-8")
    print(f"restored {out} bytes={len(text.encode('utf-8'))}")


if __name__ == "__main__":
    main()
