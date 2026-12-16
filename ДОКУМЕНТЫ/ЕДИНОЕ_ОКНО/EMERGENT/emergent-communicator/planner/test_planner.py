import os, sys
sys.path.insert(0, os.path.dirname(__file__))
from route_planner import ModalityGraph, Edge, Preferences, authorize, ConsentError

E = Edge
g = ModalityGraph()
g.register([
    E("speech-ru", "text-ru", 300, 600, 0.94, 0.5, "local", ("ru-RU",), (), ("prosody",), "asr-local"),
    E("speech-ru", "text-ru", 150, 300, 0.98, 1.0, "cloud", ("ru-RU",), ("self",), ("prosody",), "asr-cloud"),
    E("text-ru", "braille-ru", 10, 30, 0.995, 0.1, "local", ("ru-RU",), (), (), "braille"),
])

# 1. Полнота: предпочтение «только локально» НЕ удаляет облачный маршрут, а классифицирует его
rs = g.routes("speech-ru", "braille-ru", Preferences(allowed_privacy=("local",)))
assert len(rs) == 2
assert rs[0].status == "within_policy" and rs[1].status == "outside_preferences"

# 2. Согласие — шлюз исполнения
cloud = rs[1]
try:
    authorize(cloud, granted=set()); assert False
except ConsentError: pass
assert authorize(cloud, granted=set(), chosen_by_person=True)   # человек сам выбрал для себя

# 3. Согласие собеседника не обходится даже выбором человека
g.register([E("video-sign", "text-ru", 500, 900, 0.9, 1.0, "local", (), ("counterparty",), ("gesture_nuance",), "sign-asr")])
r = g.routes("video-sign", "text-ru")[0]
assert r.status == "needs_consent"
try:
    authorize(r, granted={"self"}, chosen_by_person=True); assert False
except ConsentError: pass
assert authorize(r, granted={"counterparty"})

# 4. Эмерджентность: один новый адаптер — новый сквозной маршрут
assert g.routes("speech-ru", "vibro") == []
g.register([E("text-ru", "vibro", 40, 80, 0.9, 0.1, "local", (), (), (), "vibro-morse")])
assert len(g.routes("speech-ru", "vibro")) == 2

# 5. Язык: маршрут остаётся в списке, но помечен unavailable
rs = g.routes("speech-ru", "braille-ru", Preferences(language="en-US"))
assert all(x.status == "unavailable" for x in rs) and len(rs) == 2

# 6. Отзыв доверия к адаптеру
g.revoke("asr-local")
rs = g.routes("speech-ru", "braille-ru")
assert any(x.status == "unavailable" and "отозвано" in " ".join(x.reasons) for x in rs)

# 7. Калибровка меняет модель достоверности
g2 = ModalityGraph(calibration={"asr-local": lambda a: a * 0.9})
g2.register([E("speech-ru", "text-ru", 1, 2, 0.94, adapter_id="asr-local")])
x = g2.routes("speech-ru", "text-ru")[0]
assert x.confidence_model == "calibrated_product" and abs(x.confidence - 0.846) < 1e-9
g3 = ModalityGraph(calibration={"a": lambda x: x})
g3.register([E("x", "y", 1, 2, 0.9, adapter_id="a"), E("y", "z", 1, 2, 0.9, adapter_id="b")])
assert g3.routes("x", "z")[0].confidence_model == "partially_calibrated_product"
print("OK v3.1: all tests passed")
