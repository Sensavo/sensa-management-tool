import asyncio
from contextlib import asynccontextmanager
import importlib
import os
import sys
from pathlib import Path

import pytest
from fastapi import HTTPException


os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "poriadok_qa")

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

server = importlib.import_module("server")


def test_month_bounds_covers_whole_month():
    assert server._finance_month_bounds("2026-11") == ("2026-11-01", "2026-11-30")
    assert server._finance_month_bounds("2026-12") == ("2026-12-01", "2026-12-31")
    assert server._finance_month_bounds("2028-02") == ("2028-02-01", "2028-02-29")


def test_month_bounds_rejects_garbage():
    with pytest.raises(HTTPException):
        server._finance_month_bounds("листопад")


def test_transaction_date_is_kyiv_day():
    # Altegio віддає час із власним зсувом +0400: 00:30 там — це ще 22:30
    # попереднього київського дня, і гроші належать тому дню.
    assert server._finance_tx_date("2026-11-25T17:33:23+0400") == "2026-11-25"
    assert server._finance_tx_date("2026-11-26T00:30:00+0400") == "2026-11-25"
    assert server._finance_tx_date("") == server._today_kyiv()


def test_category_from_altegio_row():
    service = {"sold_item_type": "service", "expense": {"title": "Services rendered"}}
    deposit = {"sold_item_type": "deposit_topup", "expense": {"title": "Client account top-up"}}
    fee = {"sold_item_type": None, "expense": {"title": "Acquiring fee"}}
    salary = {"sold_item_type": None, "expense": {"title": "Salary"}}
    assert server._finance_tx_category(service, "in") == "квитки"
    assert server._finance_tx_category(deposit, "in") == "квитки"
    assert server._finance_tx_category(fee, "out") == "інше"
    assert server._finance_tx_category(salary, "out") == "зарплата"


def test_counterparty_prefers_client_name():
    row = {"client": {"name": "Юрій", "surname": "Кравцов"}, "master": [], "supplier": []}
    assert server._finance_tx_counterparty(row) == "Юрій Кравцов"
    assert server._finance_tx_counterparty({"client": {}, "master": {"name": "Оля"}}) == "Оля"
    assert server._finance_tx_counterparty({}) is None


@pytest.fixture
def default_categories(monkeypatch):
    async def categories():
        return [
            {"direction": direction, "name": name}
            for direction, names in (("in", server.FINANCE_CATEGORIES_IN), ("out", server.FINANCE_CATEGORIES_OUT))
            for name in names
        ]

    monkeypatch.setattr(server, "_finance_categories", categories)


def test_validation_guards_categories_and_sources(default_categories):
    asyncio.run(server._finance_validate("out", "майстер", "confirmed", "manual"))
    with pytest.raises(HTTPException):
        asyncio.run(server._finance_validate("out", "квитки", "confirmed", "manual"))
    with pytest.raises(HTTPException):
        asyncio.run(server._finance_validate("вбік", "інше", "confirmed", "manual"))
    with pytest.raises(HTTPException):
        asyncio.run(server._finance_validate("out", "інше", "draft", "manual"))
    with pytest.raises(HTTPException):
        asyncio.run(server._finance_validate("out", "інше", "confirmed", "довільне"))


class _FakeLLM:
    """Підміна _llm_text: парсер має витримувати будь-яку відповідь моделі."""

    def __init__(self, reply):
        self.reply = reply
        self.prompt = None

    async def __call__(self, system_prompt, user_prompt, max_tokens=1200):
        self.prompt = user_prompt
        return self.reply


def _parse(monkeypatch, reply, text="заплатив олі тисячу двісті за кадл"):
    import asyncio

    fake = _FakeLLM(reply)
    monkeypatch.setattr(server, "_llm_text", fake)

    async def no_events():
        return {"today": "2026-11-26", "events": []}

    monkeypatch.setattr(server, "_finance_parser_context", no_events)
    return asyncio.run(server._parse_finance_text(text)), fake


def test_parser_reads_json_in_code_fence(monkeypatch, default_categories):
    reply = '```json\n{"direction":"out","amount":1200,"date":"2026-11-29","category":"майстер","counterparty":"Оля","event_id":null,"comment":"кадл","confidence":0.9}\n```'
    parsed, _ = _parse(monkeypatch, reply)
    assert parsed["amount"] == 1200.0
    assert parsed["category"] == "майстер"
    assert parsed["counterparty"] == "Оля"
    assert parsed["missing"] == []


def test_parser_keeps_entry_without_amount(monkeypatch, default_categories):
    reply = '{"direction":"out","amount":null,"date":"2026-11-26","category":"оренда","counterparty":null,"event_id":null,"comment":"","confidence":0.8}'
    parsed, _ = _parse(monkeypatch, reply)
    assert parsed["amount"] == 0.0
    assert parsed["missing"] == ["amount"]


def test_parser_rejects_invented_category_event_and_date(monkeypatch, default_categories):
    reply = 'ось: {"direction":"in","amount":"599","date":"не знаю","category":"вигадана","counterparty":"  ","event_id":"нема-такої","comment":"","confidence":2}'
    parsed, _ = _parse(monkeypatch, reply)
    assert parsed["category"] == "інше"          # не зі списку → «інше»
    assert parsed["confidence"] <= 0.5           # і довіра донизу
    assert parsed["date"] == "2026-11-26"        # нечитабельна дата → сьогодні
    assert parsed["event_id"] is None            # подія не з контексту → None
    assert parsed["counterparty"] is None


def test_parser_returns_none_when_model_fails(monkeypatch, default_categories):
    parsed, _ = _parse(monkeypatch, "не JSON взагалі")
    assert parsed is None


def test_parser_prompt_carries_today_and_categories(monkeypatch, default_categories):
    reply = '{"direction":"out","amount":10,"date":"2026-11-26","category":"інше","counterparty":null,"event_id":null,"comment":"","confidence":0.9}'
    _, fake = _parse(monkeypatch, reply)
    assert "сьогодні 2026-11-26" in fake.prompt
    assert "майстер" in fake.prompt and "зарплата" in fake.prompt


def test_weekday_with_known_event_takes_the_event_date(monkeypatch, default_categories):
    """«за кадл у суботу»—дата тієї події, а не найближчої суботи."""
    import asyncio

    reply = '{"direction":"out","amount":1200,"date":"2026-11-21","category":"майстер","counterparty":"оля","event_id":"ev-kadl","comment":"кадл","confidence":0.8}'
    monkeypatch.setattr(server, "_llm_text", _FakeLLM(reply))

    async def context():
        return {"today": "2026-11-26", "events": [{"id": "ev-kadl", "title": "КАДЛ", "date": "2026-11-14"}]}

    monkeypatch.setattr(server, "_finance_parser_context", context)
    parsed = asyncio.run(
        server._parse_finance_text("заплатив олі тисячу двісті за кадл у суботу")
    )
    assert parsed["event_id"] == "ev-kadl"
    assert parsed["date"] == "2026-11-14"


def test_explicit_date_wins_over_event_date(monkeypatch, default_categories):
    """Якщо дату названо явно, подія її не перебиває."""
    import asyncio

    reply = '{"direction":"out","amount":1200,"date":"2026-11-25","category":"майстер","counterparty":"оля","event_id":"ev-kadl","comment":"кадл","confidence":0.8}'
    monkeypatch.setattr(server, "_llm_text", _FakeLLM(reply))

    async def context():
        return {"today": "2026-11-26", "events": [{"id": "ev-kadl", "title": "КАДЛ", "date": "2026-11-14"}]}

    monkeypatch.setattr(server, "_finance_parser_context", context)
    parsed = asyncio.run(
        server._parse_finance_text("вчора заплатив олі за кадл")
    )
    assert parsed["date"] == "2026-11-25"


def test_browser_payment_replay_returns_the_original_entry(monkeypatch, default_categories):
    import asyncio
    import uuid
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from pymongo.errors import DuplicateKeyError

    @asynccontextmanager
    async def no_lock():
        yield

    monkeypatch.setattr(server, "_finance_category_write", no_lock)
    entries = SimpleNamespace(insert_one=AsyncMock(), find_one=AsyncMock(return_value=None))
    monkeypatch.setattr(server, "db", SimpleNamespace(cash_entries=entries))
    request_id = uuid.uuid4()
    draft = server.CashEntryCreate(amount=150, direction="in", date="2026-12-05")
    first = asyncio.run(server.save_cash_request(request_id, draft))
    saved = entries.insert_one.call_args.args[0]
    entries.insert_one.side_effect = DuplicateKeyError("duplicate request")
    entries.find_one.return_value = saved
    replay = asyncio.run(server.save_cash_request(request_id, draft))
    assert first.id == replay.id
    entries.find_one.assert_awaited_with({"_id": f"entry-request:{request_id}"})
    changed = draft.model_copy(update={"amount": 200})
    with pytest.raises(HTTPException) as conflict:
        asyncio.run(server.save_cash_request(request_id, changed))
    assert conflict.value.status_code == 409


@pytest.mark.anyio
async def test_finance_category_lifecycle_on_qa(monkeypatch):
    import uuid
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    import httpx
    from motor.motor_asyncio import AsyncIOMotorClient

    qa_url = os.environ.get("PORIADOK_QA_MONGO_URL")
    if not qa_url:
        pytest.skip("потрібна локальна база poriadok_qa")
    assert qa_url.startswith("mongodb://127.0.0.1:")
    mongo = AsyncIOMotorClient(qa_url)
    database = mongo["poriadok_qa"]
    monkeypatch.setattr(server, "db", database)
    suffix = uuid.uuid4().hex[:10]
    original, renamed = f"фотограф {suffix}", f"фотографка {suffix}"
    entry_id, draft_id, rule_id = None, None, None
    category_ids = []
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://qa") as api:
            path = "/api/finance"
            defaults = (await api.get(f"{path}/categories")).json()["categories"]
            other = next(row for row in defaults if row["direction"] == "out" and row["name"] == "інше")
            assert (await api.delete(f"{path}/categories/{other['id']}")).status_code == 400
            assert (await api.patch(f"{path}/categories/{other['id']}", json={"name": "решта"})).status_code == 400
            created = await api.post(f"{path}/categories", json={"direction": "out", "name": f"  {original.upper()}  "})
            assert created.status_code == 201, created.text
            category = created.json()
            category_ids.append(category["id"])
            assert category["name"] == original
            duplicate = await api.post(f"{path}/categories", json={"direction": "out", "name": original})
            assert duplicate.status_code == 409
            income = await api.post(f"{path}/categories", json={"direction": "in", "name": original})
            assert income.status_code == 201
            category_ids.append(income.json()["id"])
            url = f"{path}/categories/{category['id']}"
            assert (await api.patch(url, json={"starred": True})).json()["starred"]
            assert any(row["id"] == category["id"] and row["starred"]
                       for row in (await api.get(f"{path}/categories")).json()["categories"])

            fake = _FakeLLM(f'{{"amount": 250, "direction": "out", "category": "{original}", "confidence": 0.9}}')
            monkeypatch.setattr(server, "_llm_text", fake)
            monkeypatch.setattr(server, "_find_user_by_chat", AsyncMock(return_value={"user_id": "qa"}))
            card = AsyncMock()
            monkeypatch.setattr(server, "_finance_reply_with_card", card)
            assert await server._telegram_finance_text(SimpleNamespace(effective_chat=SimpleNamespace(id=1)), f"{original} 250")
            draft = card.await_args.args[1]
            draft_id = draft["id"]
            assert draft["category"] == original and original in fake.prompt

            today = server._today_kyiv()
            request_url = f"{path}/requests/{uuid.uuid4()}"
            payload = {"category": original, "amount": 250, "direction": "out", "date": today}
            entry = await api.put(request_url, json=payload)
            assert entry.status_code == 200, entry.text
            entry_id = entry.json()["id"]
            rule = await api.post(f"{path}/recurring", json={
                "title": "тест фотографа", "category": original, "amount": 300, "day_of_month": 1, "active": False,
            })
            assert rule.status_code == 200, rule.text
            rule_id = rule.json()["id"]
            assert (await api.patch(url, json={"name": renamed})).status_code == 200
            replayed = await api.put(request_url, json=payload)
            assert replayed.status_code == 200 and replayed.json()["id"] == entry_id
            assert replayed.json()["category"] == renamed
            assert (await database.cash_entries.find_one({"id": draft_id}))["category"] == renamed
            assert (await database.recurring_expenses.find_one({"id": rule_id}))["category"] == renamed
            assert (await api.delete(url)).status_code == 200
            assert (await api.patch(f"{path}/entries/{entry_id}", json={"amount": 260, "category": renamed})).json()["category"] == renamed
            assert (await api.patch(f"{path}/recurring/{rule_id}", json={"title": "правка", "category": renamed})).status_code == 200
            assert (await api.post(f"{path}/entries", json={"category": renamed, "amount": 250, "direction": "out"})).status_code == 400
            summary = (await api.get(f"{path}/summary", params={"month": today[:7]})).json()
            assert any(row["category"] == renamed for row in summary["expense_by_category"])
            parsed = await server._parse_finance_text("заплатив фотографу 250")
            assert parsed["category"] == "інше"
            replacement = await api.post(f"{path}/categories", json={"direction": "out", "name": original})
            assert replacement.status_code == 201
            category_ids.append(replacement.json()["id"])
            assert (await api.patch(f"{path}/categories/{replacement.json()['id']}", json={"name": renamed})).status_code == 409
            restored = await api.post(f"{path}/categories", json={"direction": "out", "name": renamed})
            assert restored.status_code == 201 and restored.json()["id"] == category["id"]
    finally:
        await database.cash_entries.delete_many({"id": {"$in": [value for value in (entry_id, draft_id) if value]}})
        if rule_id:
            await database.recurring_expenses.delete_one({"id": rule_id})
        await database.finance_categories.delete_many({"_id": {"$in": category_ids}})
        mongo.close()


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.mark.anyio
async def test_browser_transcription_rejects_empty_oversized_and_long_audio(monkeypatch):
    import httpx
    from unittest.mock import AsyncMock

    transcribe = AsyncMock(return_value="заплатив фотографу 250 грн")
    monkeypatch.setattr(server, "_transcribe_audio", transcribe)
    # The container probe is exercised with actual Chrome recordings in QA.
    monkeypatch.setattr(server, "_webm_audio_duration", lambda audio: 60.1 if audio[-1] == 1 else 1.0)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://qa") as api:
        async def send(audio):
            return await api.post("/api/finance/transcribe", files={"audio": ("voice.webm", audio, "audio/webm")})

        assert (await send(b"")).status_code == 400
        assert (await send(b"x" * (10 * 1024 * 1024 + 1))).status_code == 413
        assert (await send(b"\x1a\x45\xdf\xa3\x01")).status_code == 413
        transcribe.assert_not_awaited()
        assert (await send(b"\x1a\x45\xdf\xa3\x00")).json() == {"text": "заплатив фотографу 250 грн"}
        transcribe.return_value = None
        error = await send(b"\x1a\x45\xdf\xa3\x00")
        assert error.status_code == 502
        assert "розпізнати" in error.json()["detail"]
