"""Exercise single-event search and creation without a live database or Altegio."""
import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from test_price_reconciliation import Events, event, server


@pytest.fixture
def sync(monkeypatch):
    local = event(date="2026-12-10", start_time="18:00", end_time="20:00", spots=12)
    rows = [local]
    search = AsyncMock(return_value={"ok": True, "status_code": 200, "data": []})
    create = AsyncMock(return_value={"ok": True, "status_code": 201, "activity_id": 456})
    monkeypatch.setattr(server, "db", SimpleNamespace(events=Events(rows)))
    monkeypatch.setattr(server.altegio_client, "get_group_events_result", search)
    monkeypatch.setattr(server.altegio_client, "create_activity_result", create)
    monkeypatch.setattr(server, "_ensure_altegio_service_price_matches", AsyncMock())
    monkeypatch.setattr(server, "_altegio_service_state", AsyncMock(return_value={
        "id": 123, "active": True, "is_online": True, "has_staff": True,
    }))
    monkeypatch.setattr(server, "_altegio_paid_map", AsyncMock(return_value=None))
    monkeypatch.setattr(server, "ALTEGIO_DEFAULT_STAFF_ID", 0)
    return local, rows, search, create


@pytest.mark.parametrize("remote_date", [None, "2026-12-10 14:00:00"])
def test_sync_creates_when_no_activity_matches_the_start_time(sync, remote_date):
    local, rows, search, create = sync
    if remote_date:
        rows.append(event(id="other", altegio_id="789"))
        search.return_value["data"] = [{"id": 789, "comment": local["title"], "date": remote_date}]

    result = asyncio.run(server.sync_single_event_from_altegio(local["id"]))

    create.assert_awaited_once_with(
        title=local["title"], date=local["date"], start_time="18:00", end_time="20:00",
        capacity=12, comment="", service_id=123,
    )
    assert local["altegio_id"] == local["altegio_activity_id"] == result["altegio_id"] == "456"
    assert local["altegio_last_error"] is None


@pytest.mark.parametrize("already_linked", [True, False])
def test_sync_does_not_create_when_the_same_slot_exists(sync, already_linked):
    local, rows, search, create = sync
    search.return_value["data"] = [{"id": 789, "comment": local["title"], "date": "2026-12-10T18:00:00"}]
    if already_linked:
        rows.append(event(id="other", altegio_id="789", date=local["date"], start_time="18:00"))
        with pytest.raises(server.HTTPException) as error:
            asyncio.run(server.sync_single_event_from_altegio(local["id"]))
        assert error.value.status_code == 409
    else:
        result = asyncio.run(server.sync_single_event_from_altegio(local["id"]))
        assert result["altegio_id"] == local["altegio_id"] == "789"
    create.assert_not_awaited()


@pytest.mark.parametrize("incomplete_activity", [True, False])
def test_sync_does_not_create_when_lookup_cannot_confirm_absence(sync, incomplete_activity):
    local, _, search, create = sync
    if incomplete_activity:
        search.return_value["data"] = [{"id": 789, "comment": local["title"], "date": local["date"]}]
    else:
        search.return_value = {"ok": False, "status_code": 503, "body": "Unavailable"}

    with pytest.raises(server.HTTPException) as error:
        asyncio.run(server.sync_single_event_from_altegio(local["id"]))

    assert error.value.status_code == 502
    create.assert_not_awaited()


def test_sync_treats_single_digit_local_hour_as_the_same_slot(sync):
    local, _, search, create = sync
    local["start_time"] = "9:00"
    search.return_value["data"] = [{"id": 789, "comment": local["title"], "date": "2026-12-10 09:00:00"}]

    result = asyncio.run(server.sync_single_event_from_altegio(local["id"]))

    assert result["altegio_id"] == "789"
    create.assert_not_awaited()


def test_sync_does_not_create_if_service_is_known_to_hide_activities(sync):
    local, _, search, create = sync
    server._altegio_service_state.return_value = {
        "id": 123, "active": False, "is_online": False, "has_staff": True,
    }

    result = asyncio.run(server.sync_single_event_from_altegio(local["id"]))

    assert result["altegio_warning"]["type"] == "service_disabled"
    search.assert_not_awaited()
    create.assert_not_awaited()


def test_sync_waits_for_a_verified_service_if_search_returns_no_activities(sync):
    local, _, search, create = sync
    server._altegio_service_state.return_value = None

    result = asyncio.run(server.sync_single_event_from_altegio(local["id"]))

    assert result["altegio_warning"]["type"] == "service_unverified"
    search.assert_awaited_once()
    create.assert_not_awaited()


@pytest.mark.parametrize("body", [{"success": True}, {"success": False, "data": []}])
def test_activity_search_rejects_invalid_or_failed_response(monkeypatch, body):
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=body))
    client = httpx.AsyncClient
    monkeypatch.setattr(server.httpx, "AsyncClient", lambda **kwargs: client(transport=transport, **kwargs))

    result = asyncio.run(server.altegio_client.get_group_events_result())

    assert not result["ok"]


@pytest.mark.parametrize("history,expected_category", [([999, 123], 12), ([999], 24), ([], 24)])
def test_new_event_creates_missing_service_with_a_valid_template(sync, monkeypatch, history, expected_category):
    local, _, _, create = sync
    local["altegio_service_id"] = None
    service_posts = []

    def handle(request):
        if request.method == "GET":
            return httpx.Response(200, json={"data": [{"id": 123, "category_id": 12}, {"id": 234, "category_id": 24}]})
        service_posts.append(json.loads(request.content))
        return httpx.Response(201, json={"data": {"id": 345}})

    cursor = SimpleNamespace(to_list=AsyncMock(return_value=[{"altegio_service_id": sid} for sid in history]))
    cursor.sort = lambda *args: cursor
    cursor.limit = lambda *args: cursor
    monkeypatch.setattr(server.db.events, "find", lambda *args: cursor)
    monkeypatch.setattr(server, "_resolve_altegio_service_id", AsyncMock(return_value=None))
    monkeypatch.setattr(server, "get_google_credentials", AsyncMock(return_value=None))
    monkeypatch.setattr(server, "ALTEGIO_PARTNER_TOKEN", "isolated-test")
    monkeypatch.setattr(server, "ALTEGIO_DEFAULT_SERVICE_ID", 234)
    monkeypatch.setattr(server, "_altegio_services_cache", {"fetched_at": 0, "data": []})
    transport = httpx.MockTransport(handle)
    client = httpx.AsyncClient
    monkeypatch.setattr(server.httpx, "AsyncClient", lambda **kwargs: client(transport=transport, **kwargs))

    result = asyncio.run(server._sync_event_to_external(server.Event(**local)))

    assert result["altegio_ok"]
    assert len(service_posts) == 1
    assert service_posts[0]["category_id"] == expected_category
    assert service_posts[0]["title"] == local["title"]
    assert create.await_args.kwargs["service_id"] == 345
    assert local["altegio_id"] == "456"
