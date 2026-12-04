"""Local cross-process SQLite mailbox. Transport acceptance is not task completion."""
import hashlib, json, sqlite3, time
class MessageConflict(ValueError): pass
class SQLiteAgentMailbox:
    def __init__(self,path,*,max_bytes=65536,lease_seconds=60,ledger=None):
        self.max_bytes=int(max_bytes); self.lease_ns=int(float(lease_seconds)*1_000_000_000)
        if self.max_bytes<1 or self.lease_ns<0: raise ValueError("invalid mailbox limits")
        self.ledger=ledger; self.db=sqlite3.connect(str(path),timeout=10,isolation_level=None)
        self.db.execute("PRAGMA journal_mode=WAL"); self.db.execute("PRAGMA synchronous=FULL")
        self.db.execute("""CREATE TABLE IF NOT EXISTS agent_messages(
          message_id TEXT PRIMARY KEY,sender TEXT NOT NULL,recipient TEXT NOT NULL,body_json TEXT NOT NULL,
          body_hash TEXT NOT NULL,status TEXT NOT NULL,created_ns INTEGER NOT NULL,claimed_by TEXT,
          acked_ns INTEGER,lease_until_ns INTEGER)""")
        cols={r[1] for r in self.db.execute("PRAGMA table_info(agent_messages)")}
        if "lease_until_ns" not in cols: self.db.execute("ALTER TABLE agent_messages ADD COLUMN lease_until_ns INTEGER")
    @staticmethod
    def canonical(value): return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(",",":"))
    def send(self,sender,recipient,message_id,body):
        if not all(isinstance(x,str) and x.strip() for x in (sender,recipient,message_id)): raise ValueError("empty message identity")
        if not isinstance(body,dict): raise TypeError("body must be an object")
        raw=self.canonical(body)
        if len(raw.encode("utf-8"))>self.max_bytes: raise ValueError("message exceeds size limit")
        digest=hashlib.sha256(raw.encode("utf-8")).hexdigest(); self.db.execute("BEGIN IMMEDIATE")
        try:
            self.db.execute("""INSERT OR IGNORE INTO agent_messages VALUES(?,?,?,?,?,'pending',?,NULL,NULL,NULL)""",
                            (message_id,sender,recipient,raw,digest,time.time_ns()))
            row=self.db.execute("SELECT sender,recipient,body_hash,status FROM agent_messages WHERE message_id=?",
                                (message_id,)).fetchone()
            if row[:3]!=(sender,recipient,digest): raise MessageConflict("message_id reused with different content")
            self.db.execute("COMMIT")
        except BaseException: self.db.execute("ROLLBACK"); raise
        if self.ledger: self.ledger.append("AGENT_MESSAGE_SENT",{"message_id":message_id,"sender":sender,"recipient":recipient,"body_hash":digest})
        return {"message_id":message_id,"status":row[3],"body_hash":digest}
    def receive(self,agent_id,*,worker_id=None):
        if not isinstance(agent_id,str) or not agent_id.strip(): raise ValueError("agent_id required")
        worker_id=worker_id or agent_id; self.db.execute("BEGIN IMMEDIATE")
        try:
            now=time.time_ns()
            row=self.db.execute("""SELECT message_id,sender,recipient,body_json,body_hash FROM agent_messages
              WHERE recipient=? AND (status='pending' OR (status='in_flight' AND lease_until_ns<=?))
              ORDER BY created_ns,message_id LIMIT 1""",(agent_id,now)).fetchone()
            if row is None: self.db.execute("COMMIT"); return None
            self.db.execute("""UPDATE agent_messages SET status='in_flight',claimed_by=?,lease_until_ns=?
              WHERE message_id=?""",(worker_id,now+self.lease_ns,row[0])); self.db.execute("COMMIT")
        except BaseException: self.db.execute("ROLLBACK"); raise
        if self.ledger: self.ledger.append("AGENT_MESSAGE_CLAIMED",{"message_id":row[0],"agent_id":agent_id,"worker_id":worker_id})
        return {"message_id":row[0],"sender":row[1],"recipient":row[2],"body":json.loads(row[3]),
                "body_hash":row[4],"status":"in_flight","worker_id":worker_id}
    def ack(self,agent_id,message_id,*,worker_id=None):
        worker_id=worker_id or agent_id
        cur=self.db.execute("""UPDATE agent_messages SET status='acked',acked_ns=?,lease_until_ns=NULL
          WHERE message_id=? AND recipient=? AND claimed_by=? AND status='in_flight'""",
          (time.time_ns(),message_id,agent_id,worker_id)); ok=cur.rowcount==1
        if ok and self.ledger: self.ledger.append("AGENT_MESSAGE_ACKED",{"message_id":message_id,"agent_id":agent_id})
        return ok
    def requeue(self,agent_id,message_id,*,worker_id=None):
        worker_id=worker_id or agent_id
        cur=self.db.execute("""UPDATE agent_messages SET status='pending',claimed_by=NULL,lease_until_ns=NULL
          WHERE message_id=? AND recipient=? AND claimed_by=? AND status='in_flight'""",
          (message_id,agent_id,worker_id)); ok=cur.rowcount==1
        if ok and self.ledger: self.ledger.append("AGENT_MESSAGE_REQUEUED",{"message_id":message_id,"agent_id":agent_id})
        return ok
    def status(self,message_id):
        row=self.db.execute("SELECT status FROM agent_messages WHERE message_id=?",(message_id,)).fetchone()
        return row[0] if row else None
    def close(self): self.db.close()
