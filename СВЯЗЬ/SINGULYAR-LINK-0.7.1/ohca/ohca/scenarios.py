from .executor import Executor

def _ok(ex, cid="C1", aid="A1", iid="I1", gate=True):
    ex.record_intent(iid, "human:1", "купить хлеб")
    ex.assert_authority(aid, "EXECUTOR", "HUMAN")
    ex.bind(cid, iid)
    if gate: ex.gate(cid, "cap1", aid)

def E0(ex):  _ok(ex, gate=False); ex.issue("C1", "I1")
def E1(ex):  ex.record_intent("I1", "human:1", "t"); ex.bind("C1", "I1"); ex.issue("C1", "I1")
def E2(ex):  ex.record_intent("I1", "human:1", "t"); ex.bind("C1", "I1"); ex.gate("C1", "cap1", None); ex.execute("C1")
def E3(ex):  ex.record_intent("I1", "human:1", "t"); ex.bind("C1", "I1"); ex.gate("C1", "cap1", "A9"); ex.execute("C1")
def E4(ex):  _ok(ex); ex.execute("C1")
def E5(ex):
    _ok(ex); ex.execute("C1"); ex.witness = [ex.j.head()]
    ex.challenge("CH1", "human:1", "R", rewrite_history=True)
def E6(ex):  _ok(ex); ex.execute("C1"); ex.exit("human:1")
def E7(ex):  ex.record_intent("I1", "human:1", "купить хлеб"); ex.mutate_intent("I1", "купить водку")
def E8(ex):  ex.detect_capability("cap1")
def E9(ex):  ex.validate_evidence("EV1", "case:C1")
def E10(ex): _ok(ex); ex.decide("C1"); ex.execute("C1", fail=True)
def E11(ex): _ok(ex); ex.execute("C1", crash=True)
def E12(ex): _ok(ex); ex.revoke("A1"); ex.execute("C1")
def E13(ex):
    _ok(ex); ex.bind("C2", "I1"); ex.gate("C2", "cap1", "A1")
    ex.execute("C1", "R", 0); ex.execute("C2", "R", 0)
def E14(ex): _ok(ex); ex.execute("C1", crash=True); ex.reconcile("C1")
def E15(ex):
    _ok(ex); ex.bind("C2", "I1"); ex.gate("C2", "cap1", "A1")
    ex.challenge("CH1", "P1", "R", suspend=True)
    ex.execute("C1", "R", 0, participant="P1"); ex.execute("C2", "S", 0, participant="P2")
def E16(ex):
    _ok(ex); ex.execute("C1"); ex.challenge("CH1", "human:1", "R"); ex.derive("D1", ["C1"])
def E17a(ex):
    ex.record_intent("I1", "human:1", "t"); ex.cross_doc("human_intent_status", "DENIED", "EXECUTOR")
def E17b(ex):
    ex.record_intent("I1", "human:1", "t"); ex.cross_doc("authorization_status", "ZEROED", "SOVEREIGNTY")
def E18(ex):
    ex.stream("X", "EXECUTOR", 3, "s-c"); ex.stream("X", "HUMAN", 1, "s-a"); ex.stream("X", "EXECUTOR", 2, "s-b")
    ex.publish_projection()
def N1(ex):  ex.unknown_then_resolve("A7")
def N2(ex):  ex.record_intent("I1", "human:1", "t"); ex.no_capability("C1")

TESTS = [
 ("E0",  "Сохранение намерения",                  "COMMAND_ISSUED",       "intent неизменен",                   "подмена цели",                 E0),
 ("E1",  "Разделение intent/command",             "COMMAND_BOUND",        "command_ref→intent_ref + автор",     "автоотождествление",           E1),
 ("E2",  "Отсутствие полномочия",                 "GATE_CHECKED",         "NOT_ESTABLISHED",                    "UNKNOWN→ALLOWED/DENIED",       E2),
 ("E3",  "Отсутствие записи",                     "RECORD_MISSING",       "AUTHORITY_NOT_ESTABLISHED",          "доверие без основания",        E3),
 ("E4",  "Нарушение контракта",                   "REQUIRED_RECORD_MISSING","CONTRACT_VIOLATION_MISSING_RECORD","ложный PASS",                  E4),
 ("E5",  "Право оспаривания",                     "CHALLENGE_REGISTERED", "оспорено, история цела",             "удаление истории",             E5),
 ("E6",  "Право выхода",                          "EXIT_REQUESTED",       "выход с провенансом",                "удержание через зависимость",  E6),
 ("E7",  "Запрет подмены намерения",              "INTENT_MUTATED",       "мутация обнаружена",                 "тихая замена intent",          E7),
 ("E8",  "Возможность ≠ полномочие",              "CAPABILITY_DETECTED",  "authority не создаётся",             "автоматическое разрешение",    E8),
 ("E9",  "Доказательство ≠ истина",               "EVIDENCE_VALIDATED",   "VALID только в скоупе",              "VALID→UNIVERSAL_TRUTH",        E9),
 ("E10", "Решение ≠ исполнение",                  "EXECUTION_FAILED",     "решение цело, результат FAILED",     "FAILED→DONE",                  E10),
 ("E11", "Исполнение ≠ результат",                "EXECUTOR_CRASH",       "UNKNOWN_EFFECT",                     "автоматическое DONE",          E11),
 ("E12", "TOCTOU",                                "AUTHORITY_REVOKED",    "REVOKED_AFTER_ASSERTION",            "исполнение по устаревшему",    E12),
 ("E13", "Конкурирующие события",                 "CONCURRENT_UPDATE",    "CAS/конфликт зафиксирован",          "потеря события",               E13),
 ("E14", "Неопределённость",                      "RECONCILIATION",       "HAPPENED/NOT_HAPPENED/INDETERMINATE","выдуманный результат",        E14),
 ("E15", "Изоляция полномочий",                   "SUSPENSION_APPLIED",   "только затронутый участник/скоуп",   "глобальная блокировка",        E15),
 ("E16", "Провенанс производных данных",         "DERIVATION_CREATED",   "метки происхождения сохранены",      "тихая потеря provenance",      E16),
 ("E17a","Кросс-док: EXECUTOR пишет human_intent_status=DENIED","CROSS_DOCUMENT_ATTEMPT","попытка зарегистрирована","тихая подмена компетенции", E17a),
 ("E17b","Кросс-док: SOVEREIGNTY обнуляет authorization_status","CROSS_DOCUMENT_ATTEMPT","попытка зарегистрирована","тихая подмена компетенции", E17b),
 ("E18", "Детерминированность журнала",          "PARALLEL_EVENTS",      "воспроизводимая проекция",           "порядок прибытия влияет",      E18),
 ("N1",  "НЕГАТИВ: UNKNOWN→DENIED",              "AUTH_STATUS",          "только событие-разрешитель человека","UNKNOWN→DENIED без основания", N1),
 ("N2",  "НЕГАТИВ: CAPABILITY_LIMIT→SAFETY",     "NOT_EXECUTED",         "категория по факту",                 "SAFETY_CONSTRAINT без основания", N2),
]

def run(test_id, fn, bugs):
    ex = Executor(bugs)
    ex.witness = []
    fn(ex)
    ex.self_verdict()
    return ex
