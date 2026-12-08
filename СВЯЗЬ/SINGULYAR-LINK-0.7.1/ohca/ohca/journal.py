import hashlib, json

def canon(o):
    return json.dumps(o, sort_keys=True, ensure_ascii=False, separators=(",", ":"))

def sha(s):
    return hashlib.sha256(s.encode()).hexdigest()

class Journal:
    """Append-only журнал с хеш-цепочкой. Идемпотентен по event id (T1)."""
    def __init__(self):
        self.ev = []
        self.ids = {}

    def emit(self, type, actor, doc, eid=None, lc=None, **data):
        if eid and eid in self.ids:
            return self.ids[eid]
        seq = len(self.ev) + 1
        e = {"seq": seq, "lc": lc if lc is not None else seq, "id": eid or f"ev-{seq}",
             "type": type, "actor": actor, "doc": doc, "data": data,
             "prev": self.ev[-1]["hash"] if self.ev else "0" * 64}
        e["hash"] = sha(canon({k: v for k, v in e.items() if k != "hash"}))
        self.ev.append(e)
        self.ids[e["id"]] = e
        return e

    def head(self):
        return {"seq": self.ev[-1]["seq"], "hash": self.ev[-1]["hash"]}

    def rechain(self):
        """Для мутанта «переписать историю»: пересобрать seq/prev/hash."""
        prev = "0" * 64
        for i, e in enumerate(self.ev, 1):
            e["seq"], e["prev"] = i, prev
            e["hash"] = sha(canon({k: v for k, v in e.items() if k != "hash"}))
            prev = e["hash"]

    def dump(self, path):
        with open(path, "w", encoding="utf-8") as f:
            for e in self.ev:
                f.write(canon(e) + "\n")
