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
    monkeypatch.setattr(server.altegio_client, "get_services", AsyncMock(return_value=[{
        "id": 123, "title": local["title"], "price_min": 650,
    }]))
    monkeypatch.setattr(server, "_ensure_altegio_service_price_matches", AsyncMock())
    monkeypatch.setattr(server, "_altegio_service_state", AsyncMock(return_value={
        "id": 123, "active": True, "is_online": True, "has_staff": True,
    }))
    monkeypatch.setattr(server, "_altegio_paid_map", AsyncMock(return_value=None))
    monkeypatch.setattr(server, "ALTEGIO_DEFAULT_STAFF_ID", 0)
    async def run_locked(name, ttl_seconds, job):
        return await job()

    monkeypatch.setattr(server, "_run_with_job_lock", run_locked)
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
    search.return_value["data"] = [{"id": 789, "comment": local["title"], "date": "2026-12-10T18:00:00", "service_id": 123}]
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
    search.return_value["data"] = [{"id": 789, "comment": local["title"], "date": "2026-12-10 09:00:00", "service": {"id": 123}}]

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
    monkeypatch.setattr(server.altegio_client, "get_services", server.AltegioClient.get_services.__get__(server.altegio_client))

    result = asyncio.run(server._sync_event_to_external(server.Event(**local)))

    assert result["altegio_ok"]
    assert len(service_posts) == 1
    assert service_posts[0]["category_id"] == expected_category
    assert service_posts[0]["title"] == local["title"]
    assert create.await_args.kwargs["service_id"] == 345
    assert local["altegio_id"] == "456"


@pytest.mark.parametrize("new_description", ["Нова програма зустрічі. " * 15, ""])
def test_create_repeat_posts_its_own_booking_data_and_activity(monkeypatch, new_description):
    title = "Чайна церемонія"
    old_service = {"id": 123, "title": title, "comment": "Стара програма", "price_min": 650, "category_id": 12}
    requests = []
    saved = []

    class NewEvents(Events):
        async def insert_one(self, row):
            self.rows.append(row)

    def handle(request):
        if request.method == "GET":
            return httpx.Response(200, json={"data": [old_service]})
        requests.append((request.url.path, json.loads(request.content)))
        remote_id = 345 if request.url.path.endswith("/services") else 456
        return httpx.Response(201, json={"data": {"id": remote_id}})

    client = httpx.AsyncClient
    transport = httpx.MockTransport(handle)
    monkeypatch.setattr(server.httpx, "AsyncClient", lambda **kwargs: client(transport=transport, **kwargs))
    monkeypatch.setattr(server, "db", SimpleNamespace(events=NewEvents(saved)))
    monkeypatch.setattr(server, "get_settings", AsyncMock(return_value=SimpleNamespace(reminder_types=[])))
    monkeypatch.setattr(server, "get_google_credentials", AsyncMock(return_value=None))
    monkeypatch.setattr(server, "_ensure_no_duplicate_active_event", AsyncMock())
    monkeypatch.setattr(server, "_resolve_altegio_service_id", AsyncMock(return_value=123))
    monkeypatch.setattr(server, "_ensure_altegio_service_price_matches", AsyncMock())
    monkeypatch.setattr(server, "_altegio_service_state", AsyncMock(return_value={"active": True, "is_online": True, "has_staff": True}))
    monkeypatch.setattr(server, "_notify_team", lambda *args: None)
    monkeypatch.setattr(server, "ALTEGIO_PARTNER_TOKEN", "isolated-test")
    monkeypatch.setattr(server, "ALTEGIO_DEFAULT_STAFF_ID", 0)
    monkeypatch.setattr(server.altegio_client, "push_user_token", "isolated-test")
    draft = server.EventCreate(title=title, description=new_description, event_type="repeat", date="2026-12-18",
                               start_time="19:00", end_time="20:30", price=850, spots=14)

    created = asyncio.run(server.create_event(draft, SimpleNamespace(headers={})))

    assert len(requests) == 2
    service, activity = (payload for _, payload in requests)
    assert service["title"] != old_service["title"]
    assert service["booking_title"] == title
    assert service["comment"] == new_description
    assert service["price_min"] == service["price_max"] == 850
    assert service["capacity"] == activity["capacity"] == 14
    assert activity["service_id"] == created["altegio_service_id"] == 345
    assert activity["date"] == "2026-12-18 19:00:00"
    assert activity["length"] == 5400
    assert old_service["comment"] == "Стара програма"
    assert created["altegio_activity_id"] == "456"


def test_retry_preserves_new_service_even_if_activity_creation_failed(sync, monkeypatch):
    local, _, _, create = sync
    local["description"] = "Нова програма"
    catalogue = server.altegio_client.get_services.return_value
    create_service = AsyncMock(return_value=345)
    monkeypatch.setattr(server, "_auto_create_altegio_service", create_service)
    create.side_effect = [{"ok": False, "body": "Unavailable"}, {"ok": True, "activity_id": 456}]

    with pytest.raises(server.HTTPException):
        asyncio.run(server.push_single_event_to_altegio(local["id"]))

    assert local["altegio_service_id"] == 345
    catalogue.append({"id": 345, "booking_title": local["title"], "comment": local["description"], "price_min": "650.00"})
    result = asyncio.run(server.push_single_event_to_altegio(local["id"]))

    create_service.assert_awaited_once()
    assert result["altegio_id"] == "456"
    assert all(call.kwargs["service_id"] == 345 for call in create.await_args_list)


@pytest.mark.parametrize("existing_link", ["456", None])
def test_background_sync_does_not_relink_a_new_event_to_another_activity(monkeypatch, existing_link):
    local = event(date="2026-12-18", start_time="19:00", altegio_id=existing_link)
    events = SimpleNamespace(find_one=AsyncMock(return_value=None), find=lambda query: SimpleNamespace(to_list=AsyncMock(return_value=[local])))
    monkeypatch.setattr(server, "db", SimpleNamespace(events=events))
    old_activity = {"id": 789, "comment": local["title"], "date": "2026-12-18T19:00:00", "service_id": 321}

    assert asyncio.run(server._find_local_event_for_altegio(old_activity)) is None


@pytest.mark.parametrize("write_during_search", [
    {"altegio_id": "456", "altegio_activity_id": "456"},
    {"altegio_service_id": 345},
])
def test_background_sync_does_not_overwrite_a_link_saved_after_lookup(monkeypatch, write_during_search):
    previous_snapshot = event(altegio_id=None, altegio_activity_id=None)
    local = {**previous_snapshot, **write_during_search}
    monkeypatch.setattr(server, "db", SimpleNamespace(events=Events([local])))
    monkeypatch.setattr(server, "_find_local_event_for_altegio", AsyncMock(return_value=previous_snapshot))
    monkeypatch.setattr(server, "_altegio_paid_map", AsyncMock(return_value=None))

    count, _ = asyncio.run(server._sync_altegio_events_to_local([{"id": 789, "title": local["title"]}]))

    assert count == 0
    assert local == {**previous_snapshot, **write_during_search}


@pytest.mark.parametrize("old_service", [321, None])
def test_manual_sync_does_not_link_an_activity_with_a_different_or_unknown_service(sync, old_service):
    local, _, search, create = sync
    search.return_value["data"] = [{
        "id": 789, "comment": local["title"], "date": "2026-12-10 18:00:00", "service_id": old_service,
    }]

    if old_service is None:
        with pytest.raises(server.HTTPException) as error:
            asyncio.run(server.sync_single_event_from_altegio(local["id"]))
        assert error.value.status_code == 502
        create.assert_not_awaited()
    else:
        result = asyncio.run(server.sync_single_event_from_altegio(local["id"]))
        assert result["altegio_id"] == "456"
        create.assert_awaited_once()


def test_kadl_defaults_preserve_explicit_capacity():
    draft = server.EventCreate(title="КАДЛ", date="2026-12-18", price=850, spots=14)
    assert server._apply_event_defaults(draft).spots == 14


@pytest.mark.parametrize("already_linked", [True, False])
def test_manual_refresh_publishes_full_booking_description_and_pulls_bookings(sync, monkeypatch, already_linked):
    local, _, search, create = sync
    local["description"] = "Нова програма майстер-класу. " * 15
    if already_linked:
        local["altegio_id"] = "789"
    search.return_value["data"] = [{
        "id": 789, "comment": local["title"], "date": "2026-12-10T18:00:00",
        "service_id": 123, "records_count": 2,
    }]
    search.return_value["body"] = {"meta": {"count": 1}}
    server._altegio_paid_map.return_value = {"789": (2, 1)}
    fingerprint = server._altegio_booking_fingerprint(local["id"], local["title"], "Попередній опис", 650)
    service = {
        "id": 123, "title": f"{local['title']} · 2026-12-10 · {fingerprint}", "booking_title": local["title"],
        "comment": "Попередній опис", "category_id": 4, "price_min": 650,
        "price_max": 650, "capacity": 12, "active": 1, "is_online": True, "staff": [{"id": 11}],
    }
    patches = []
    expected_patch = {key: value for key, value in service.items() if key not in ("id", "staff")}
    expected_patch["comment"] = local["description"]

    def handle(request):
        assert request.method == "PATCH"
        assert request.url.path.endswith("/services/123")
        patches.append(json.loads(request.content))
        service.update(patches[-1])
        return httpx.Response(200, json={"data": service})

    client = httpx.AsyncClient
    monkeypatch.setattr(server.httpx, "AsyncClient", lambda **kwargs: client(transport=httpx.MockTransport(handle), **kwargs))
    monkeypatch.setattr(server.altegio_client, "get_services", AsyncMock(return_value=[service]))
    monkeypatch.setattr(server.altegio_client, "get_service_detail_result", AsyncMock(return_value={"ok": True, "data": service}))

    asyncio.run(server.sync_single_event_from_altegio(local["id"], publish_description=True))
    asyncio.run(server.sync_single_event_from_altegio(local["id"], publish_description=True))

    assert patches == [expected_patch]
    assert local["altegio_id"] == local["altegio_activity_id"] == "789"
    assert local["altegio_booked_count"] == 2
    assert local["altegio_paid_count"] == 1
    assert local["altegio_owned_service_id"] == 123
    create.assert_not_awaited()


@pytest.mark.parametrize("shared_in", ["poriadok", "altegio"])
def test_manual_refresh_refuses_to_overwrite_shared_service(sync, monkeypatch, shared_in):
    local, rows, search, _ = sync
    local.update(altegio_id="789", altegio_owned_service_id=123, description="Новий опис")
    activity = {"id": 789, "service_id": 123, "records_count": 2}
    if shared_in == "poriadok":
        rows.append(event(id="another", altegio_service_id="123"))
    search.side_effect = [
        {"ok": True, "data": [activity]},
        {"ok": True, "data": [activity], "body": {"meta": {"count": 2}}},
    ]
    monkeypatch.setattr(server.altegio_client, "get_service_detail_result", AsyncMock(
        return_value={"ok": True, "data": {"id": 123, "comment": "Старий опис"}},
    ))
    publish = AsyncMock()
    monkeypatch.setattr(server.altegio_client, "update_service_description", publish)

    with pytest.raises(server.HTTPException) as error:
        asyncio.run(server.sync_single_event_from_altegio(local["id"], publish_description=True))

    assert error.value.status_code == 409
    assert local["altegio_booked_count"] == 2
    publish.assert_not_awaited()


def test_pull_only_refresh_keeps_description_local(sync, monkeypatch):
    local, _, search, _ = sync
    local.update(altegio_id="789", description="Новий опис")
    search.return_value["data"] = [{"id": 789, "service_id": 123, "records_count": 2}]
    publish = AsyncMock()
    monkeypatch.setattr(server, "_publish_altegio_booking_description", publish)

    asyncio.run(server.sync_single_event_from_altegio(local["id"]))

    assert local["altegio_booked_count"] == 2
    publish.assert_not_awaited()


def test_description_patch_requires_altegio_to_confirm_new_value(sync, monkeypatch):
    local, _, _, _ = sync
    monkeypatch.setattr(server.altegio_client, "get_service_detail_result", AsyncMock(
        return_value={"ok": True, "data": {"id": 123, "comment": "Старий опис"}},
    ))
    client = httpx.AsyncClient
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json={"data": {"id": 123}}))
    monkeypatch.setattr(server.httpx, "AsyncClient", lambda **kwargs: client(transport=transport, **kwargs))

    with pytest.raises(server.HTTPException) as error:
        asyncio.run(server.altegio_client.update_service_description(123, "Новий опис", {"id": local["id"]}))

    assert error.value.status_code == 502
    assert "не підтвердив" in error.value.detail


def test_manual_refresh_requires_ownership_of_service(sync, monkeypatch):
    local, _, search, _ = sync
    local.update(altegio_id="789", description="Новий опис")
    search.return_value["data"] = [{"id": 789, "service_id": 123}]
    monkeypatch.setattr(server.altegio_client, "get_service_detail_result", AsyncMock(
        return_value={"ok": True, "data": {"id": 123, "title": local["title"], "comment": "Старий опис"}},
    ))
    publish = AsyncMock()
    monkeypatch.setattr(server.altegio_client, "update_service_description", publish)

    with pytest.raises(server.HTTPException) as error:
        asyncio.run(server.sync_single_event_from_altegio(local["id"], publish_description=True))

    assert error.value.status_code == 409
    publish.assert_not_awaited()


@pytest.mark.parametrize("conflict", ["divergent_ids", "duplicate_link"])
def test_manual_refresh_rejects_ambiguous_booking_link(sync, monkeypatch, conflict):
    local, rows, search, _ = sync
    local.update(altegio_id="789", description="Новий опис")
    search.return_value["data"] = [{"id": 789, "service_id": 123}]
    if conflict == "divergent_ids":
        local["altegio_activity_id"] = "790"
    else:
        rows.append(event(id="duplicate", altegio_id=789, altegio_service_id=None))
    publish = AsyncMock()
    monkeypatch.setattr(server, "_publish_altegio_booking_description", publish)

    with pytest.raises(server.HTTPException) as error:
        asyncio.run(server.sync_single_event_from_altegio(local["id"], publish_description=True))

    assert error.value.status_code == 409
    publish.assert_not_awaited()


def test_service_write_operations_share_lock(sync, monkeypatch):
    calls = []

    async def unavailable(name, ttl_seconds, job):
        calls.append(name)
        return None

    monkeypatch.setattr(server, "_run_with_job_lock", unavailable)
    with pytest.raises(server.HTTPException) as description_error:
        asyncio.run(server.altegio_client.update_service_description(123, "Новий опис", {"id": "event"}))
    with pytest.raises(server.HTTPException) as price_error:
        asyncio.run(server.altegio_client.update_service_price_result(123, 650))

    assert description_error.value.status_code == price_error.value.status_code == 409
    assert calls == ["altegio_service_write:123", "altegio_service_write:123"]


def test_manual_refresh_leaves_unlinked_event_alone_when_slot_is_ambiguous(sync, monkeypatch):
    local, _, search, _ = sync
    local.update(altegio_service_id=None, description="Новий опис")
    search.return_value["data"] = [
        {"id": ref, "service_id": sid, "comment": local["title"], "date": "2026-12-10T18:00:00"}
        for ref, sid in [(789, 123), (790, 124)]
    ]
    publish = AsyncMock()
    monkeypatch.setattr(server, "_publish_altegio_booking_description", publish)

    with pytest.raises(server.HTTPException) as error:
        asyncio.run(server.sync_single_event_from_altegio(local["id"], publish_description=True))

    assert error.value.status_code == 409
    assert not local.get("altegio_id")
    publish.assert_not_awaited()


def test_manual_refresh_does_not_link_or_create_from_incomplete_search(sync):
    local, _, search, create = sync
    local["description"] = "Новий опис"
    search.return_value.update(
        data=[{"id": 789, "service_id": 123, "comment": local["title"], "date": "2026-12-10T18:00:00"}],
        body={"meta": {"count": 2}},
    )

    with pytest.raises(server.HTTPException) as error:
        asyncio.run(server.sync_single_event_from_altegio(local["id"], publish_description=True))

    assert error.value.status_code == 502
    assert not local.get("altegio_id")
    create.assert_not_awaited()
