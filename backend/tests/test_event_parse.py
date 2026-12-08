"""Offline contract tests for voice event extraction, history and creation."""
import asyncio
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("MONGO_URL", "mongodb://127.0.0.1:27017")
os.environ.setdefault("DB_NAME", "poriadok_qa")
import server


def extract(monkeypatch, text, row, turns=(), history=None):
    from openai.resources.chat.completions import AsyncCompletions

    cursor = SimpleNamespace()
    async def documents():
        for document in history or []:
            yield document
    cursor.sort = lambda sort: documents()
    # Stand in only for the Mongo cursor, so normalized comparison runs for real.
    from unittest.mock import Mock
    find_mock = Mock(return_value=cursor)
    monkeypatch.setattr(server.db, "events", SimpleNamespace(find=find_mock))
    monkeypatch.delenv("EMERGENT_LLM_KEY", raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", "offline")
    message = SimpleNamespace(content=json.dumps({"events": [row]}))
    submit = AsyncMock(return_value=SimpleNamespace(choices=[SimpleNamespace(message=message)]))
    monkeypatch.setattr(AsyncCompletions, "create", submit)
    response = asyncio.run(server.parse_events_with_ai(server.ParseEventRequest(text=text, clarifications=turns)))
    assert submit.await_count == 1
    assert submit.await_args.kwargs["model"] == "gpt-6.2-sol"
    assert submit.await_args.kwargs["response_format"] == {"type": "json_object"}
    return response, submit.await_args.kwargs["messages"]


@pytest.fixture
def row():
    return {"title": "Йога", "date": "2027-02-15", "start_time": "18:00", "price": 700, "spots": 12,
            "host": "Оля", "duration_minutes": 90, "evidence": {"title": "Йога", "date": "15 лютого",
            "start_time": "о 18", "price": "700 грн", "spots": "12 місць", "host": "Оля", "duration_minutes": "90 хв"}}


@pytest.mark.parametrize(("text", "field", "question"), [
    ("Йога о 18, 700 грн, 12 місць, Оля, 90 хв", "date", "на яку дату?"),
    ("Йога 15 лютого о 18, 12 місць, Оля, 90 хв", "price", "яка ціна участі?"),
])
def test_missing_even_when_model_suggests_a_default(monkeypatch, row, text, field, question):
    response, _ = extract(monkeypatch, text, row)
    assert response.clarification_needed and response.clarification_message == question
    event = response.events[0]
    assert event.missing_fields == [field]
    assert getattr(event, field) in (None, "")


def test_ambiguous_start_then_explicit_answer(monkeypatch, row):
    text = "Йога 15 лютого о 18 чи о 19, 700 грн, 12 місць, Оля, 90 хв"
    # Even if the model selected 18:00, the spoken alternatives still need an answer.
    response, _ = extract(monkeypatch, text, row)
    question = response.clarification_message
    assert response.events[0].missing_fields == ["start_time"]
    assert question.count("?") == 1 and "18:00 чи 19:00" in question
    assert response.events[0].start_time == ""
    row["start_time"], row["evidence"]["start_time"] = "19:00", "19:00"
    resolved, messages = extract(monkeypatch, text, row, [{"question": question, "answer": "19:00"}])
    assert [msg["content"] for msg in messages[1:]] == [text, question, "19:00"]
    assert not resolved.clarification_needed and resolved.events[0].start_time == "19:00"


def test_two_missing_one_question_and_explicit_free_price(monkeypatch, row):
    text = "Йога о 18, 12 місць, Оля, 90 хв"
    result, _ = extract(monkeypatch, text, row)
    assert result.events[0].missing_fields == ["date", "price"]
    assert result.clarification_message == "на яку дату?"
    row["price"], row["evidence"]["price"] = 0, "безкоштовно"
    turns = [{"question": "на яку дату?", "answer": "15 лютого"},
             {"question": "яка ціна участі?", "answer": "безкоштовно"}]
    resolved, _ = extract(monkeypatch, text, row, turns)
    assert not resolved.clarification_needed and resolved.events[0].price == 0

def test_previous_normalized_title_fills_only_missing_fields(monkeypatch, row):
    history = [
        {"title": "Йога для всіх", "spots": 45},
        {"title": " ЙО-ГА ", "start_time": "21:45", "end_time": "23:15", "base_price": 650,
         "price": 500, "spots": 14, "host": "Аля"},
        {"title": "йога", "spots": 8},
    ]
    result, _ = extract(monkeypatch, "Йога 15 лютого о 18, 0 грн", {
        **row, "price": 0, "evidence": {**row["evidence"], "price": "0 грн"},
    }, history=history)
    event = result.events[0]
    assert (event.start_time, event.end_time, event.duration_minutes) == ("18:00", "19:30", 90)
    assert (event.price, event.spots, event.host) == (0, 14, "Аля")
    assert event.field_sources == {
        "title": "spoken", "date": "spoken", "start_time": "spoken",
        "duration_minutes": "previous_event", "price": "spoken",
        "spots": "previous_event", "host": "previous_event",
    }
    assert not result.clarification_needed


def test_missing_history_leaves_unspecified_values(monkeypatch, row):
    result, _ = extract(monkeypatch, "Йога 15 лютого", row, history=[{"title": "Йога нідра", "spots": 14}])
    event = result.events[0]
    assert event.duration_minutes is None and event.price is None and event.spots is None
    assert (event.host, event.start_time, event.end_time) == ("", "", "")
    assert event.field_sources == {
        "title": "spoken", "date": "spoken", "start_time": None,
        "duration_minutes": None, "price": None, "spots": None, "host": None,
    }
    assert "venue" not in event.model_dump()


def test_spoken_interval_wins_over_previous_duration(monkeypatch, row):
    row.update(end_time="01:00", start_time="23:30", evidence={
        **row["evidence"], "start_time": "з 23:30", "end_time": "до 01:00",
    })
    result, _ = extract(monkeypatch, "Йога 15 лютого з 23:30 до 01:00", row,
                        history=[{"title": "Йога", "duration_minutes": 60}])
    event = result.events[0]
    assert (event.duration_minutes, event.end_time) == (90, "01:00")
    assert event.field_sources["duration_minutes"] == "spoken"


def test_partial_ai_create_preserves_unspecified_fields(monkeypatch):
    from starlette.requests import Request

    settings = object()
    persist = AsyncMock(return_value=server.Event(title="Йога", date="2027-02-15", price=None, spots=None))
    duplicates = AsyncMock()
    monkeypatch.setattr(server, "get_settings", AsyncMock(return_value=settings))
    monkeypatch.setattr(server, "_ensure_no_duplicate_active_event", duplicates)
    monkeypatch.setattr(server, "_persist_event", persist)
    monkeypatch.setattr(server, "_notify_team", lambda *args: None)
    data = server.EventCreate(title="Йога", date="2027-02-15", from_ai_parse=True)
    result = asyncio.run(server.create_event(data, Request({"type": "http", "headers": []})))
    duplicates.assert_awaited_once_with("Йога", "2027-02-15", "")
    stored = persist.await_args.args[0]
    assert stored.price is None and stored.spots is None
    assert stored.start_time == stored.end_time == stored.host == ""
    assert persist.await_args.kwargs["sync_external"] is False
    assert result["title"] == "Йога"


def test_explicit_capacity_survives_special_title_default():
    event = server.EventCreate(title="Кадл", date="2027-02-15", price=0, spots=10, from_ai_parse=True)
    assert server._apply_event_defaults(event).spots == 10


def test_incomplete_voice_event_cannot_sync_to_altegio(monkeypatch):
    find_one = AsyncMock(return_value={"id": "voice", "booking_details_pending": True})
    monkeypatch.setattr(server.db, "events", SimpleNamespace(find_one=find_one))
    with pytest.raises(server.HTTPException) as error:
        asyncio.run(server.push_single_event_to_altegio("voice"))
    assert error.value.status_code == 422


def test_fill_booking_details_later_uses_saved_duration(monkeypatch):
    existing = {
        "id": "voice", "booking_details_pending": True, "title": "Йога", "date": "2027-02-15",
        "price": None, "spots": None, "start_time": "", "end_time": "", "duration_minutes": 90,
    }
    collection = SimpleNamespace(find_one=AsyncMock(return_value=existing), update_one=AsyncMock())
    duplicates = AsyncMock()
    monkeypatch.setattr(server.db, "events", collection)
    monkeypatch.setattr(server, "_ensure_no_duplicate_active_event", duplicates)
    asyncio.run(server.update_event("voice", server.EventUpdate(start_time="19:00", price=0, spots=14, host="Аля")))
    duplicates.assert_awaited_once_with("Йога", "2027-02-15", "19:00", exclude_id="voice")
    patch = collection.update_one.await_args.args[1]["$set"]
    assert (patch["start_time"], patch["end_time"], patch["duration_minutes"]) == ("19:00", "20:30", 90)
    assert patch["booking_details_pending"] is False
    assert (patch["price"], patch["spots"], patch["host"]) == (0, 14, "Аля")
