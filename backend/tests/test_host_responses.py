import asyncio
import os
from urllib.parse import quote
from uuid import uuid4

import httpx
import pytest
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo.errors import AutoReconnect


pytestmark = pytest.mark.anyio
ROUTE = "/api/host-responses"
EMPTY_TOKENS = (
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_ACCESS_ALERT_BOT_TOKEN",
    "ALTEGIO_USER_TOKEN",
    "ALTEGIO_PUSH_USER_TOKEN",
    "ALTEGIO_PARTNER_TOKEN",
    "META_ACCESS_TOKEN",
)


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
async def qa(monkeypatch):
    port = os.environ.get("HOST_RESPONSES_QA_PORT")
    if not port:
        pytest.skip("Для EV-004 потрібна окрема локальна MongoDB у HOST_RESPONSES_QA_PORT")
    port = int(port)
    mongo_url = f"mongodb://127.0.0.1:{port}/?directConnection=true"
    monkeypatch.setenv("MONGO_URL", mongo_url)
    monkeypatch.setenv("DB_NAME", "poriadok_qa")
    monkeypatch.setenv("PORIADOK_ACCESS_CODE", "")
    monkeypatch.setenv("ADS_DRY_RUN", "1")
    for name in EMPTY_TOKENS:
        monkeypatch.setenv(name, "")
    monkeypatch.setattr("dotenv.load_dotenv", lambda *args: None)

    from backend import server

    for name in ("PORIADOK_ACCESS_CODE", *EMPTY_TOKENS[:1], *EMPTY_TOKENS[2:5]):
        monkeypatch.setattr(server, name, "")

    def reject_http(*args, **kwargs):
        pytest.fail("Зовнішній HTTP-запит у тесті EV-004")

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", reject_http)
    monkeypatch.setattr("requests.sessions.Session.request", reject_http)
    monkeypatch.setattr(server, "HTTPSConnection", reject_http)

    mongo = AsyncIOMotorClient(mongo_url, serverSelectionTimeoutMS=3000)
    db = mongo["poriadok_qa"]
    monkeypatch.setattr(server, "db", db)
    body = {
        "key": f"{uuid4().hex}:confirmed",
        "event_id": uuid4().hex,
        "event_title": "Практика руху",
        "host_id": "host-123",
        "host_name": "Олена",
        "proposed": {"date": "2027-01-23", "time": "16:00"},
        "alternative": None,
        "status": "confirmed",
        "date": "2026-12-12",
        "time": "14:05",
        "timezone": "Europe/Kyiv",
    }
    try:
        await db.command("ping")
        # ASGITransport exercises middleware without starting scheduled jobs.
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=server.app), base_url="http://qa.local"
        ) as api:
            try:
                yield server, api, db, body
            finally:
                await db.host_responses.delete_many({"event_id": body["event_id"]})
    finally:
        mongo.close()


def response_url(body):
    return f"{ROUTE}/{quote(body['key'], safe='')}"


@pytest.mark.parametrize("status", ["confirmed", "declined", "alternative", "alternative_confirmed"])
async def test_save_read_and_repeat(qa, status):
    _, api, db, body = qa
    body["key"] = f"{body['key'].split(':')[0]}:{status}"
    body["status"] = status
    if status in {"alternative", "alternative_confirmed"}:
        body["alternative"] = {
            "date": "2027-01-24", "time": "18:30", "text": "24 січня о 18:30",
        }

    assert await db.events.find_one({"id": body["event_id"]}) is None
    url = response_url(body)
    assert "%3A" in url
    saved = await api.put(url, json=body)
    assert saved.status_code == 200
    record = saved.json()
    assert {key: value for key, value in record.items() if key != "created_at"} == body
    assert record["created_at"]

    repeated = await api.put(url, json=body)
    assert repeated.status_code == 200
    assert repeated.json() == record
    assert (await api.get(url.replace("%3A", ":"))).json() == record
    assert await db.host_responses.count_documents({"_id": body["key"]}) == 1


async def test_conflict_preserves_original(qa):
    _, api, _, body = qa
    url = response_url(body)
    original = await api.put(url, json=body)
    assert original.status_code == 200
    conflict = await api.put(url, json={**body, "time": "14:06"})
    assert conflict.status_code == 409
    assert (await api.get(url)).json() == original.json()


@pytest.mark.parametrize("different", [False, True])
async def test_concurrent_write(qa, different):
    _, api, db, body = qa
    other = {**body, "time": "14:06"} if different else body
    url = response_url(body)
    first, second = await asyncio.gather(api.put(url, json=body), api.put(url, json=other))
    assert sorted([first.status_code, second.status_code]) == [200, 409 if different else 200]
    records = await db.host_responses.find(
        {"key": body["key"]}, {"_id": 0, "responded_at": 0}
    ).to_list(None)
    assert len(records) == 1
    for response in (first, second):
        if response.status_code == 200:
            assert response.json() == records[0]


async def test_event_list_filters_and_sorts(qa):
    _, api, _, body = qa
    newer = {**body, "key": f"{uuid4().hex}:declined", "status": "declined",
             "time": "12:06", "timezone": "UTC"}

    first = await api.put(response_url(newer), json=newer)
    second = await api.put(response_url(body), json=body)
    assert (first.status_code, second.status_code) == (200, 200)
    listed = await api.get(ROUTE, params={"event_id": body["event_id"]})
    assert listed.status_code == 200
    assert listed.json() == [first.json(), second.json()]
    empty = await api.get(ROUTE, params={"event_id": uuid4().hex})
    assert empty.status_code == 200
    assert empty.json() == []


async def test_missing_and_mismatched_key(qa):
    _, api, db, body = qa
    url = response_url(body)
    assert (await api.get(url)).status_code == 404
    assert (await api.put(url, json={**body, "key": "other:confirmed"})).status_code == 400
    assert await db.host_responses.count_documents({"event_id": body["event_id"]}) == 0


async def test_requires_existing_api_access(qa, monkeypatch):
    server, api, db, body = qa
    monkeypatch.setattr(server, "PORIADOK_ACCESS_CODE", "qa-ev004")
    monkeypatch.setattr(server, "PORIADOK_ACCESS_TOKEN_SECRET", "qa-ev004")
    url = response_url(body)
    assert (await api.put(url, json=body)).status_code == 401
    assert (await api.get(url)).status_code == 401
    assert (await api.get(ROUTE, params={"event_id": body["event_id"]})).status_code == 401
    assert await db.host_responses.count_documents({"_id": body["key"]}) == 0
    login = await api.post("/api/auth/access-code", json={"code": "qa-ev004"})
    assert login.status_code == 200
    headers = {"X-Access-Token": login.json()["access_token"]}
    assert (await api.put(url, headers=headers, json=body)).status_code == 200


@pytest.mark.parametrize(
    "invalid",
    [
        {"date": "2027-02-29"},
        {"date": "2027-1-23"},
        {"time": "24:00"},
        {"timezone": "Invalid/Zone"},
        {"proposed": {"date": "2027-04-31", "time": "16:00"}},
        {"proposed": {"date": "2027-01-23", "time": "16:60"}},
        {"status": "alternative", "alternative": None},
        {"status": "alternative_confirmed", "alternative": None},
        {"status": "alternative", "alternative": {"date": "2027-13-01", "time": "16:00"}},
        {"status": "alternative_confirmed", "alternative": {"date": "2027-01-23", "time": "16:00:00"}},
        {"status": "unknown"},
    ],
)
async def test_invalid_payload_is_not_saved(qa, invalid):
    _, api, db, body = qa
    result = await api.put(response_url(body), json={**body, **invalid})
    assert result.status_code == 422
    assert await db.host_responses.count_documents({"_id": body["key"]}) == 0


async def test_unconfirmed_write_is_not_success(qa, monkeypatch):
    _, api, db, body = qa

    async def fail_write(*args, **kwargs):
        raise AutoReconnect("qa write acknowledgement lost")

    monkeypatch.setattr(type(db.host_responses), "find_one_and_update", fail_write)
    assert (await api.put(response_url(body), json=body)).status_code == 503
