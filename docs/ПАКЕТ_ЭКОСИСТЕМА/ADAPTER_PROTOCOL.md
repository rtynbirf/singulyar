# Протокол адаптера исполнителя v0.1

## Цель
Один контракт для локальных и удалённых исполнителей. Конкретный транспорт (процесс, HTTP, очередь, browser bridge) остаётся деталью адаптера.

## Методы
- `describe()` → `{id, version, capabilities, trust_boundary}`
- `health()` → `{status: "ready"|"degraded"|"unavailable", details?}`
- `execute(task, context)` → `{status, artifacts[], events[], limitations[]}`
- `cancel(task_id)` → `{accepted: boolean}`
- `get_evidence(task_id)` → `{events[], artifacts[]}`

## Инварианты
1. Адаптер не расширяет permissions из Task Contract.
2. Отсутствие capability возвращается явно; нельзя имитировать успешное исполнение.
3. Секреты доступны только через credential provider среды и не сериализуются в task/context/events.
4. Артефакты содержат media type, размер, SHA-256 и способ получения.
5. Таймаут, отмена и повторная доставка различаются в статусах.
6. Внешние побочные эффекты требуют policy gate и idempotency key там, где это поддерживает целевая система.
7. Ошибка адаптера не превращается в пустой ответ со статусом completed.

## Минимальный профиль адаптера
- `local-process`: локальная команда в ограниченном workspace, без внешней сети по умолчанию.
- `remote-api`: HTTPS API с allowlist, короткоживущими credentials и явным лимитом данных.
- `repository-host`: GitHub/GitLab/Codeberg как сменные адаптеры репозиториев, не как runtime системы.
