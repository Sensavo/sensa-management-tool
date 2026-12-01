# BACKLOG · Порядок (Sensa Management Tool)

Задачі звідси їдуть в agent-hub. Формат заголовка:
`## F-001 · назва · [AGENT]`. Виконавець береться з тега в заголовку
або з рядка `**Executor:**`.

---

## F-001 · екран «гроші»: перебудова десктопа й мобайлу · [CODEX]

**Status:** assigned · у коді змін немає, роботу починати з нуля
**Priority:** high
**Executor:** CODEX

ТЗ: `docs/TZ-money-screen.md`. Еталон: `docs/mockups/money-desktop.html`.
Задача суто фронтова, `frontend/src/App.js`, бекенд не чіпати:
`summary`, `entries`, `parse` уже є.

Перевірка: нова збірка справді на проді (хеш `main.*.js` на
https://app.sensa.events змінився), попап відкривається двома кнопками,
теги завжди видимі, дата за замовчуванням сьогоднішня.

---

## F-002 · постійні витрати + добовий цикл · [CODEX]

**Status:** ✅ done · 43a8bec, ревʼю на проді 01.12: ідемпотентність і валідація тримають
**Priority:** high
**Executor:** CODEX

ТЗ: `docs/TZ-recurring-expenses.md`. Лише `backend/server.py`,
`frontend/` не чіпати—там паралельно йде F-001.

Колекція `recurring_expenses`, CRUD `/api/finance/recurring`, добовий цикл
із жорсткою ідемпотентністю за `recurring_id` + місяць, керування з бота.
Зарплати—ті самі рекуренти з категорією «зарплата».

---

## F-003 · заміна planned_revenue у статистиці · [CODEX]

**Status:** assigned
**Priority:** med
**Executor:** CODEX

Пʼятий етап `docs/FINANCE-SPEC.md`. Статистика має рахувати дохід із
`cash_entries`, а не з планових сум події. ТЗ: `docs/TZ-finance-stats.md`. Лише `backend/server.py`, `frontend/` не чіпати.
