"""Offline voice task contracts. No model calls."""
import asyncio
import os
import sys
from datetime import date
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("MONGO_URL", "mongodb://127.0.0.1:27017")
os.environ.setdefault("DB_NAME", "poriadok_qa")
import server


@pytest.mark.parametrize("phrase,expected", [
    ("завтра", "2026-12-18"), ("до пʼятниці", "2026-12-18"),
    ("наступного понеділка", "2026-12-21"), ("наступної п’ятниці", "2026-12-25"),
    ("3 січня", "2027-01-03"), ("через два дні", "2026-12-19"),
    ("31.02", None), ("потім", None), ("завтра або в суботу", None), (None, None),
])
def test_deadline(phrase, expected):
    day = server._task_deadline(phrase, f"зробити {phrase}", date(2026, 12, 17))
    assert (day.isoformat() if day else None) == expected


def test_no_invented_date():
    assert server._task_deadline("завтра", "післязавтра", date.today()) is None


def test_drafts(monkeypatch):
    today = server.datetime.now(server.ZoneInfo("Europe/Kyiv")).date()
    friday = server._task_deadline("до пʼятниці", "до пʼятниці", today)
    rows = [{"title": title, "deadline": term, "date": friday.isoformat() if term else None} for title, term in [
        ("презентація", "до пʼятниці"), ("бюджет", "до пʼятниці"), ("дзвінок", None)]]
    monkeypatch.setattr(server, "_extract_voice_tasks", AsyncMock(return_value=rows))
    result = asyncio.run(server.parse_voice_tasks(server.VoiceTaskRequest(
        text="До п’ятниці презентація і бюджет, ще дзвінок")))
    first, second, third = result["tasks"]
    assert first["date"] and first["date"] == second["date"]
    assert third["date"] is None


@pytest.mark.parametrize("rows", [None, {}, [{"title": " "}], [{"title": "ок"}, {}]])
def test_fail_closed(monkeypatch, rows):
    monkeypatch.setattr(server, "_extract_voice_tasks", AsyncMock(return_value=rows))
    with pytest.raises(server.HTTPException) as exc:
        asyncio.run(server.parse_voice_tasks(server.VoiceTaskRequest(text="ок")))
    assert exc.value.status_code == 502


def test_no_implicit_fallback(monkeypatch):
    for key in ("OPENAI_API_KEY", "EMERGENT_LLM_KEY"):
        monkeypatch.delenv(key, raising=False)
    with pytest.raises(server.HTTPException) as exc:
        asyncio.run(server.parse_voice_tasks(server.VoiceTaskRequest(text="завтра помити посуд")))
    assert exc.value.status_code == 503


@pytest.mark.parametrize("quote,value,expected", [
    ("завтра", "2026-12-19", None),
    ("завтра", "2026-12-18", "2026-12-18"),
    ("у кінці місяця", "2026-12-31", "2026-12-31"),
    ("у суботу", "2026-12-19", None),
    ("завтра", "2026-13-50", None),
    ("завтра", None, None),
    ("завтра чи в неділю", "2026-12-20", None),
])
def test_model_dates(quote, value, expected):
    result = server._verified_voice_date(
        {"deadline": quote, "date": value}, "завтра, у кінці місяця", date(2026, 12, 17))
    assert (result.isoformat() if result else None) == expected


def test_transcript_sent_whole(monkeypatch):
    from openai.resources.chat.completions import AsyncCompletions
    from types import SimpleNamespace
    import json

    monkeypatch.setenv("OPENAI_API_KEY", "offline-test")
    monkeypatch.delenv("EMERGENT_LLM_KEY", raising=False)
    text = "так сьогодні я хочу зробити task підмітання підлоги а завтра миття посуду"
    reply = {"tasks": [{"title": "Підмести підлогу", "deadline": "сьогодні", "date": "2026-12-17"},
                       {"title": "Помити посуд", "deadline": "завтра", "date": "2026-12-18"}]}
    message = SimpleNamespace(content=json.dumps(reply))
    call = AsyncMock(return_value=SimpleNamespace(choices=[SimpleNamespace(message=message)]))
    monkeypatch.setattr(AsyncCompletions, "create", call)
    result = asyncio.run(server._extract_voice_tasks(text, date(2026, 12, 17)))
    assert call.await_count == 1
    assert call.await_args.kwargs["messages"][-1] == {"role": "user", "content": text}
    assert result == reply["tasks"]


@pytest.mark.parametrize("quote", ["завтра", "неділю", "в неділю", "завтра чи в неділю"])
def test_partial_quote_does_not_resolve_choice(quote):
    assert server._verified_voice_date(
        {"deadline": quote, "date": "2026-12-18" if quote == "завтра" else "2026-12-20"},
        "прибрати завтра чи в неділю", date(2026, 12, 17)) is None


@pytest.mark.parametrize("quote,role,expected", [
    ("Юлі", "fairy", "fairy"), ("Юлії", "fairy", "fairy"),
    ("феєчці", "fairy", "fairy"), ("Во", "marketer", "marketer"),
    ("менеджеру", "manager", "manager"), ("ес ем ем", "smm", "smm"),
    ("Алі", "smm", "smm"), ("Алі", "manager", "manager"),
    ("Алі", "clarify", "clarify"), ("Алі", "fairy", "clarify"),
    ("мені", "self", "self"), ("Олі", "manager", "clarify"),
    ("Юлі", "marketer", "clarify"), ("Юлі", "admin", "clarify"),
    ("Юлі або Во", "fairy", "clarify"), (None, "fairy", "clarify"),
])
def test_voice_assignment(quote, role, expected):
    assignment = server._voice_assignment(
        {"assignee": role, "assigned_to": quote}, f"Завтра {quote} перевірити список")
    assert assignment["assignee"] == expected


def test_missing_or_invented_assignee():
    assert server._voice_assignment({"assignee": None, "assigned_to": None}, "подзвонити Юлі") == {}
    assert server._voice_assignment({"assignee": "marketer", "assigned_to": "Во"}, "Вода") == {"assignee": "clarify"}


def test_independent_voice_assignees(monkeypatch):
    rows = [
        {"title": "Подзвонити Во", "assignee": "fairy", "assigned_to": "Юлі"},
        {"title": "Зняти сторіс", "assignee": "smm", "assigned_to": "Алі"},
        {"title": "Звірити бронювання", "assignee": "manager", "assigned_to": "Алі"},
        {"title": "Перевірити список", "assignee": "clarify", "assigned_to": "Алі"},
    ]
    monkeypatch.setattr(server, "_extract_voice_tasks", AsyncMock(return_value=rows))
    request = server.VoiceTaskRequest(text="Юлі подзвонити Во, Алі зняти сторіс, звірити бронювання і перевірити список")
    tasks = asyncio.run(server.parse_voice_tasks(request))["tasks"]
    assert [task["assignee"] for task in tasks] == ["fairy", "smm", "manager", "clarify"]
    assert tasks[-1]["assignee_hint"] == "Алі"
