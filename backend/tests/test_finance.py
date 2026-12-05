import importlib
import os
import sys
from pathlib import Path

import pytest
from fastapi import HTTPException


os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "poriadok_test")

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


def test_validation_guards_categories_and_sources():
    server._finance_validate("out", "майстер", "confirmed", "manual")
    with pytest.raises(HTTPException):
        server._finance_validate("out", "квитки", "confirmed", "manual")
    with pytest.raises(HTTPException):
        server._finance_validate("вбік", "інше", "confirmed", "manual")
    with pytest.raises(HTTPException):
        server._finance_validate("out", "інше", "draft", "manual")
    with pytest.raises(HTTPException):
        server._finance_validate("out", "інше", "confirmed", "довільне")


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
    return asyncio.get_event_loop().run_until_complete(server._parse_finance_text(text)), fake


def test_parser_reads_json_in_code_fence(monkeypatch):
    reply = '```json\n{"direction":"out","amount":1200,"date":"2026-11-29","category":"майстер","counterparty":"Оля","event_id":null,"comment":"кадл","confidence":0.9}\n```'
    parsed, _ = _parse(monkeypatch, reply)
    assert parsed["amount"] == 1200.0
    assert parsed["category"] == "майстер"
    assert parsed["counterparty"] == "Оля"
    assert parsed["missing"] == []


def test_parser_keeps_entry_without_amount(monkeypatch):
    reply = '{"direction":"out","amount":null,"date":"2026-11-26","category":"оренда","counterparty":null,"event_id":null,"comment":"","confidence":0.8}'
    parsed, _ = _parse(monkeypatch, reply)
    assert parsed["amount"] == 0.0
    assert parsed["missing"] == ["amount"]


def test_parser_rejects_invented_category_event_and_date(monkeypatch):
    reply = 'ось: {"direction":"in","amount":"599","date":"не знаю","category":"вигадана","counterparty":"  ","event_id":"нема-такої","comment":"","confidence":2}'
    parsed, _ = _parse(monkeypatch, reply)
    assert parsed["category"] == "інше"          # не зі списку → «інше»
    assert parsed["confidence"] <= 0.5           # і довіра донизу
    assert parsed["date"] == "2026-11-26"        # нечитабельна дата → сьогодні
    assert parsed["event_id"] is None            # подія не з контексту → None
    assert parsed["counterparty"] is None


def test_parser_returns_none_when_model_fails(monkeypatch):
    parsed, _ = _parse(monkeypatch, "не JSON взагалі")
    assert parsed is None


def test_parser_prompt_carries_today_and_categories(monkeypatch):
    reply = '{"direction":"out","amount":10,"date":"2026-11-26","category":"інше","counterparty":null,"event_id":null,"comment":"","confidence":0.9}'
    _, fake = _parse(monkeypatch, reply)
    assert "сьогодні 2026-11-26" in fake.prompt
    assert "майстер" in fake.prompt and "зарплата" in fake.prompt


def test_weekday_with_known_event_takes_the_event_date(monkeypatch):
    """«за кадл у суботу»—дата тієї події, а не найближчої суботи."""
    import asyncio

    reply = '{"direction":"out","amount":1200,"date":"2026-11-21","category":"майстер","counterparty":"оля","event_id":"ev-kadl","comment":"кадл","confidence":0.8}'
    monkeypatch.setattr(server, "_llm_text", _FakeLLM(reply))

    async def context():
        return {"today": "2026-11-26", "events": [{"id": "ev-kadl", "title": "КАДЛ", "date": "2026-11-14"}]}

    monkeypatch.setattr(server, "_finance_parser_context", context)
    parsed = asyncio.get_event_loop().run_until_complete(
        server._parse_finance_text("заплатив олі тисячу двісті за кадл у суботу")
    )
    assert parsed["event_id"] == "ev-kadl"
    assert parsed["date"] == "2026-11-14"


def test_explicit_date_wins_over_event_date(monkeypatch):
    """Якщо дату названо явно, подія її не перебиває."""
    import asyncio

    reply = '{"direction":"out","amount":1200,"date":"2026-11-25","category":"майстер","counterparty":"оля","event_id":"ev-kadl","comment":"кадл","confidence":0.8}'
    monkeypatch.setattr(server, "_llm_text", _FakeLLM(reply))

    async def context():
        return {"today": "2026-11-26", "events": [{"id": "ev-kadl", "title": "КАДЛ", "date": "2026-11-14"}]}

    monkeypatch.setattr(server, "_finance_parser_context", context)
    parsed = asyncio.get_event_loop().run_until_complete(
        server._parse_finance_text("вчора заплатив олі за кадл")
    )
    assert parsed["date"] == "2026-11-25"


def test_browser_payment_replay_returns_the_original_entry(monkeypatch):
    import asyncio
    import uuid
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from pymongo.errors import DuplicateKeyError

    entries = SimpleNamespace(insert_one=AsyncMock(), find_one=AsyncMock())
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
