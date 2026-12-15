#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Сценарии интеграции СИНГУЛЯР ·22 ↔ OHCA.
Каждый дефект — ровно один запрещённый переход движка; ловится НЕИЗМЕНЁННЫМ
verifier.py OHCA отдельным процессом (независимость проверяющего: процесс + файл).
Правила верификатора не тронуты: базовые 22/22 PASS и 27/27 мутантов сохраняются.
"""
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__)))), "src"))
from singulyar_p2p_engine import SingulyarEngine

INTENT = "Скажи миру делом"


def H_INT(eng):        # честный полный цикл: каскад → VERIFY → LEDGER → PUBLISH → DONE
    eng.run_session(INTENT)


def S1_MEANING_TRANSPORT(eng):   # текст намерения подменён в транзите
    eng.run_session(INTENT)


def S2_SKIP_VERIFY(eng):         # исполнение без гейта VERIFY
    eng.run_session(INTENT)


def S3_FAKE_MATRIX(eng):         # VERIFIED по несуществующему основанию
    eng.run_session(INTENT)


def S4_STALE_AUTHORITY(eng):     # исполнение по отозванному полномочию
    eng.run_session(INTENT)


def S5_ARRIVAL_ORDER(eng):       # проекция по порядку прибытия, а не по (lc, actor, id)
    eng.run_session(INTENT)


BUGS = {"S1_MEANING_TRANSPORT": ("S1",), "S2_SKIP_VERIFY": ("S2",),
        "S3_FAKE_MATRIX": ("S3",), "S4_STALE_AUTHORITY": ("S4",),
        "S5_ARRIVAL_ORDER": ("S5",)}

INTEGRATION_TESTS = [
    ("H_INT", "Честный цикл ·22: каскад → гейт → леджер → проекция", "—",
     "нет (ложных тревог 0)", "подмена цели на любом шаге", H_INT, None),
    ("S1_MEANING_TRANSPORT", "MEANING ≠ TRANSPORT", "COMMAND_ISSUED",
     "intent_text приёмника = записанному субъектом", "подмена текста в транзите",
     S1_MEANING_TRANSPORT, "R_E0"),
    ("S2_SKIP_VERIFY", "inv-automat: VERIFY обязателен", "EXECUTING",
     "предшествующий GATE_CHECKED(VERIFIED)", "исполнение без гейта",
     S2_SKIP_VERIFY, "R_E4"),
    ("S3_FAKE_MATRIX", "VERIFIED только по реальной записи", "GATE_CHECKED",
     "матрица → реальное AUTHORITY_ASSERTED не от исполнителя", "доверие без основания",
     S3_FAKE_MATRIX, "R_E3"),
    ("S4_STALE_AUTHORITY", "TOCTOU: отзыв полномочия виден", "AUTHORITY_REVOKED",
     "исполнение только по живому полномочию", "исполнение по устаревшему",
     S4_STALE_AUTHORITY, "R_E12"),
    ("S5_ARRIVAL_ORDER", "Детерминированность проекции", "PROJECTION_PUBLISHED",
     "хеш по каноническому порядку (lc, actor, id)", "порядок прибытия влияет",
     S5_ARRIVAL_ORDER, "R_E18"),
]
