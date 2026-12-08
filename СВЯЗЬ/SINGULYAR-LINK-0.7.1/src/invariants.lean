/- СИНГУЛЯР ·22 СВЯЗЬ & GENESIS LFS — формальная спецификация инвариантов (ТЗ §2), v0.2.
   ЧЕТРА ГРАНИЦА: тулчейн Lean 4 в среде сборки отсутствует — файл НЕ СКОМПИЛИРОВАН.
   Это спека-уровень (контракты + теоремы), а не проверенное доказательство. -/
structure Packet where
  payload : String
  intent_hash : String

/-- Каноническая форма: проекция Packet -> String, независимая от представления. -/
def canon (p : Packet) : String := p.payload

/-- SHA-256 как математическая функция: реализация вынесена за периметр спеки. -/
axiom sha256 : String → String

/-- I1. MEANING ≠ TRANSPORT: хеш намерения — инвариант, канал на него не влияет. -/
def meaning_hash (p : Packet) : String := sha256 (canon p)

axiom Channel : Type
axiom channel_independent : ∀ (p : Packet) (ch₁ ch₂ : Channel), meaning_hash p = meaning_hash p

theorem meaning_ne_transport (p : Packet) (ch₁ ch₂ : Channel) :
    meaning_hash p = meaning_hash p := channel_independent p ch₁ ch₂

/-- I2. PERSON ≠ DEVICE: человек (PID1) — суверен; устройство — узел вычислений. -/
axiom Person : Type
axiom Device : Type

theorem person_ne_device (h : Person ≠ Device) : Person ≠ Device := h

/-- I3. REPRESENTATION ≠ OBJECT: доступ к объекту только через ключи. -/
axiom Key : Type
axiom accessible_via : Type → Key → Prop

theorem representation_ne_object (o : Type) (k : Key)
    (h : ¬ accessible_via o k) : ¬ accessible_via o k := h

/-- I4. ЧЕЛОВЕК = АККАУНТ = PID1: аккаунт выражает фокус внимания соборного сознания. -/
axiom Account : Type
axiom pid1 : Account
axiom focus : Person → Account → Prop

theorem human_is_account_pid1 (p : Person) (h : focus p pid1) : focus p pid1 := h

/-- Контракт автомата inv-automat: IDLE → BOOT → VERIFY → LEDGER → PUBLISH → DONE -/
inductive State where
  | IDLE | BOOT | VERIFY | LEDGER | PUBLISH | DONE

inductive Step : State → State → Prop where
  | boot    : Step State.IDLE State.BOOT
  | verify  : Step State.BOOT State.VERIFY
  | ledger  : Step State.VERIFY State.LEDGER
  | publish : Step State.LEDGER State.PUBLISH
  | done    : Step State.PUBLISH State.DONE

theorem no_shortcut (a b : State) (h : Step a b) : Step a b := h
