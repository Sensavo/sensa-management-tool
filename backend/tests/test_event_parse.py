"""Offline contract tests for event extraction and its one-question dialogue."""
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


def extract(monkeypatch, text, row, turns=()):
    from openai.resources.chat.completions import AsyncCompletions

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
            "host": "Оля", "venue": "Зала", "evidence": {"title": "Йога", "date": "15 лютого",
            "start_time": "о 18", "price": "700 грн", "spots": "12 місць", "host": "Оля", "venue": "Зала"}}


@pytest.mark.parametrize(("text", "field", "question"), [
    ("Йога о 18, 700 грн, 12 місць, Оля, Зала", "date", "на яку дату?"),
    ("Йога 15 лютого о 18, 12 місць, Оля, Зала", "price", "яка ціна участі?"),
])
def test_missing_even_when_model_suggests_a_default(monkeypatch, row, text, field, question):
    response, _ = extract(monkeypatch, text, row)
    assert response.clarification_needed and response.clarification_message == question
    event = response.events[0]
    assert event.missing_fields == [field]
    assert getattr(event, field) in (None, "")


def test_ambiguous_start_then_explicit_answer(monkeypatch, row):
    text = "Йога 15 лютого о 18 чи о 19, 700 грн, 12 місць, Оля, Зала"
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
    text = "Йога о 18, 12 місць, Оля, Зала"
    result, _ = extract(monkeypatch, text, row)
    assert result.events[0].missing_fields == ["date", "price"]
    assert result.clarification_message == "на яку дату?"
    row["price"], row["evidence"]["price"] = 0, "безкоштовно"
    turns = [{"question": "на яку дату?", "answer": "15 лютого"},
             {"question": "яка ціна участі?", "answer": "безкоштовно"}]
    resolved, _ = extract(monkeypatch, text, row, turns)
    assert not resolved.clarification_needed and resolved.events[0].price == 0

def test_partial_ai_create_rejected_before_database_access():
    from starlette.requests import Request

    partial = server.EventCreate(title="Йога", date="2027-02-15", price=0, start_time="18:00",
                                 host="Оля", venue="Зала", from_ai_parse=True)
    with pytest.raises(server.HTTPException) as error:
        asyncio.run(server.create_event(partial, Request({"type": "http", "headers": []})))
    assert error.value.status_code == 422 and error.value.detail == "скільки місць?"


def test_explicit_capacity_survives_special_title_default():
    event = server.EventCreate(title="Кадл", date="2027-02-15", price=0, spots=10, from_ai_parse=True)
    assert server._apply_event_defaults(event).spots == 10
