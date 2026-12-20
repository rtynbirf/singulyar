# -*- coding: utf-8 -*-
"""GENESIS ENGINE — автомат производственного цикла.
Читает GENESIS_ALGORITHMS_1585.json, строит план по профилю проекта,
выдаёт исполнительные брифы по этапам, проверяет ворота G01-G16.

Использование:
  python3 genesis_engine.py --plan                     # план всего цикла по профилю
  python3 genesis_engine.py --brief 27                 # бриф этапа 27 (задания агентам)
  python3 genesis_engine.py --gates                    # все ворота с этапами
  python3 genesis_engine.py --stats                    # статистика базы
  python3 genesis_engine.py --profile FULL --plan      # выбор профиля
"""
import json, argparse, sys

DB_PATH = "/home/z/my-project/download/GENESIS_ALGORITHMS_1585.json"

# ---------------------------------------------------------------- профили
# Какие этапы отключены в профиле (1585 операций ≠ каждый проект выполняет всё)
PROFILES = {
    "FULL": dict(
        title="Полный цикл (2D/3D/stop-motion/hybrid — все 71 этапов)",
        excluded_stages=[],
        note="Все этапы и операции активны.",
    ),
    "AI-2D-SERIES": dict(
        title="AI-сериал 2D (генеративный слой, модель «А ПОЧЕМУ?»)",
        excluded_stages=[19, 20, 21, 23, 65, 66],
        note="Отключены: 19-21 (3D-моделирование/ретопология), 23 (риггинг 3D), 65 (трад. 2D), 66 (stop-motion). "
             "Включён AI-слой: генерация с фиксированными seed, референс/LoRA консистентности персонажей, "
             "реестр промптов, AI-QC (артефакты анатомии, дрейф стиля), маркировка ИИ-контента при публикации.",
        ai_overlay=True,
    ),
    "AI-3D-FILM": dict(
        title="AI-3D фильм (3D-конвейер + генеративный слой)",
        excluded_stages=[65, 66],
        note="Отключены только традиционные технологии (65, 66). 3D-конвейер полный, генеративный слой добавлен.",
        ai_overlay=True,
    ),
    "LITE": dict(
        title="LITE — короткое видео / минимальный цикл",
        excluded_stages=[15, 33, 58, 65, 66, 67, 68],
        note="Отключены: previz (15), спец. виды анимации (33), локализация (58), спец. технологии (65-68).",
        ai_overlay=False,
    ),
}

STATE_MACHINE = ["planned", "in_progress", "review", "approved", "locked", "rendered", "qc", "delivered"]


class GenesisEngine:
    def __init__(self, db_path=DB_PATH):
        self.db = json.load(open(db_path, encoding="utf-8"))
        self.algs = self.db["algorithms"]
        self.gates = self.db["gates"]
        self.by_stage = {}
        for a in self.algs:
            if a["stage"]:
                self.by_stage.setdefault(a["stage"], []).append(a)
        self.cross = [a for a in self.algs if a["mode"] == "cross"]

    def plan(self, profile="FULL"):
        p = PROFILES.get(profile)
        if not p:
            raise SystemExit(f"Профиль {profile} не найден. Доступны: {', '.join(PROFILES)}")
        excluded = set(p["excluded_stages"])
        rows = []
        for st in sorted(self.by_stage):
            if st in excluded:
                continue
            ops = self.by_stage[st]
            gate = next((g for g in self.gates if g["stages"][0] <= st <= g["stages"][1]), None)
            rows.append({
                "stage": st,
                "title": ops[0]["stage_title"],
                "ops": len(ops),
                "families": sorted({o["family"] for o in ops}),
                "gate": gate["id"] if gate else "-",
            })
        return p, rows

    def brief(self, stage_num, profile="FULL"):
        p, _ = self.plan(profile)
        if stage_num in p["excluded_stages"]:
            return f"Этап {stage_num} отключён профилем {profile}."
        ops = self.by_stage.get(stage_num)
        if not ops:
            return f"Этап {stage_num} не найден."
        gate = next((g for g in self.gates if g["stages"][0] <= stage_num <= g["stages"][1]), None)
        lines = [
            f"{'='*100}",
            f"ЭТАП {stage_num}: {ops[0]['stage_title']}",
            f"Профиль: {profile} — {p['title']}",
            f"Ворота выхода: {gate['id']} — {gate['name']}" if gate else "Ворота выхода: нет",
            f"Критерий ворот: {gate['criterion']}" if gate else "",
            f"Элементы ворот: {', '.join(gate['elements'])}" if gate else "",
            f"Операций: {len(ops)}",
            f"{'='*100}",
        ]
        for a in ops:
            lines.append(f"\n[{a['id']} | {a['hier']} | {a['family']}] {a['op_text']}")
            lines.append(f"  Агент: {a['agent_role']}")
            lines.append(f"  Триггер: {a['trigger']}")
            if a.get("depends_on"):
                lines.append(f"  Зависимости: {', '.join(a['depends_on'])}")
            for s in a["steps"]:
                lines.append(f"  Шаг {s['no']}: {s['action']}  [{s['tool']}]")
            lines.append(f"  ВОРОТА: {a['gate']['criterion']}")
            lines.append(f"  ВЫХОД: {', '.join(a['outputs'])}")
            lines.append(f"  ОТКАТ: {a['fallback']}")
        return "\n".join(lines)

    def check_gate(self, gate_id, passed_ids):
        """passed_ids: множество OPS-id со статусом APPROVED/QC-PASS."""
        g = next((g for g in self.gates if g["id"] == gate_id), None)
        if not g:
            raise SystemExit(f"Ворота {gate_id} не найдены")
        blocking = [a["id"] for a in self.algs
                    if a.get("gate_ref") == gate_id and a["id"] not in passed_ids]
        return g, blocking

    def stats(self):
        fams = {}
        for a in self.algs:
            fams[a["family"]] = fams.get(a["family"], 0) + 1
        return {
            "всего_алгоритмов": len(self.algs),
            "операции_этапов": len(self.algs) - len(self.cross),
            "сквозные_процессы": len(self.cross),
            "ворота": len(self.gates),
            "по_семействам": dict(sorted(fams.items(), key=lambda x: -x[1])),
            "машина_состояний": " → ".join(STATE_MACHINE),
            "правила_цикла": self.db["production_cycle_rules"],
        }


def main():
    ap = argparse.ArgumentParser(description="GENESIS ENGINE — автомат производственного цикла")
    ap.add_argument("--profile", default="FULL", choices=list(PROFILES))
    ap.add_argument("--plan", action="store_true")
    ap.add_argument("--brief", type=int, metavar="ЭТАП")
    ap.add_argument("--gates", action="store_true")
    ap.add_argument("--stats", action="store_true")
    args = ap.parse_args()

    eng = GenesisEngine()
    if args.plan:
        p, rows = eng.plan(args.profile)
        print(f"ПРОФИЛЬ: {args.profile} — {p['title']}")
        print(f"Примечание: {p['note']}")
        print(f"{'Этап':>4} | {'Опер.':>5} | {'Ворота':<6} | Этап")
        print("-" * 90)
        for r in rows:
            print(f"{r['stage']:>4} | {r['ops']:>5} | {r['gate']:<6} | {r['title'][:60]}")
        total_ops = sum(r["ops"] for r in rows)
        print("-" * 90)
        print(f"Этапов в плане: {len(rows)} | Операций: {total_ops} из 1585 "
              f"(отключено {1585 - total_ops - len(eng.cross)} операций этапов; {len(eng.cross)} сквозных всегда активны)")
    elif args.brief:
        print(eng.brief(args.brief, args.profile))
    elif args.gates:
        print(f"{'ID':<5} | {'Этапы':<8} | Название | Критерий")
        print("-" * 110)
        for g in eng.gates:
            print(f"{g['id']:<5} | {g['stages'][0]:>2}-{g['stages'][1]:<4} | {g['name']:<34} | {g['criterion'][:60]}")
    elif args.stats:
        print(json.dumps(eng.stats(), ensure_ascii=False, indent=1))
    else:
        ap.print_help()


if __name__ == "__main__":
    main()
