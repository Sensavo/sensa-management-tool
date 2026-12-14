"""F-007. Усі відповіді Altegio та сповіщення підмінено локально."""
import os
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import pytest
from httpx import ASGITransport, AsyncClient

os.environ.setdefault("MONGO_URL", "mongodb://127.0.0.1:1")
os.environ.setdefault("DB_NAME", "poriadok_qa")
with patch("dotenv.load_dotenv"):
    from backend import server


@pytest.mark.parametrize("record,state", [
    ({"paid_full": "1"}, "full"),
    ({"paid_full": 0, "prepaid": True, "prepaid_confirmed": "1"}, "partial"),
    ({"paid_amount": "0.01"}, "partial"),
    ({"paid_full": 0, "payment_status": 0, "paid_amount": 0}, "none"),
    ({"paid_full": 0, "payment_status": 1}, "unknown"),
    ({"paid_full": 1, "payment_status": 0}, "unknown"),
    ({"paid_full": 1, "paid_amount": 0}, "unknown"),
    ({"prepaid": 0, "prepaid_confirmed": 1}, "unknown"),
    ({"paid_full": 0, "prepaid": 1}, "unknown"),
    ({"paid_full": 0, "paid_amount": "NaN"}, "unknown"),
    ({"paid_full": 0, "payment_status": "?"}, "unknown"),
    ({"paid_full": None}, "unknown"),
    ({}, "unknown"),
])
def test_state(record, state):
    assert server._record_payment_state(record) == state


@pytest.mark.anyio
async def test_event_counts(monkeypatch):
    rows = [{"paid_full": 1, "seats": 2}, {"paid_amount": 10, "seats": 3},
            {"paid_full": 0}, {"paid_full": "?"}, {"deleted": True, "paid_full": 1}]
    monkeypatch.setattr(server, "ALTEGIO_USER_TOKEN", "mock")
    monkeypatch.setattr(server.altegio_client, "get_activity_bookings", AsyncMock(return_value=rows))
    update = AsyncMock()
    monkeypatch.setattr(server, "db", SimpleNamespace(events=SimpleNamespace(update_one=update)))
    event = await server._refresh_event_payment_snapshot({"id": "a", "altegio_id": "7"})
    for data in (event, update.call_args.args[1]["$set"]):
        assert data["altegio_booked_count"] == 7
        assert data["altegio_paid_count"] == 2
        assert data["altegio_partial_paid_count"] == 3
    assert "altegio_partial_paid_count" in server.Event.model_fields


@pytest.mark.anyio
async def test_release_only_without_payment(monkeypatch):
    now = datetime.now(timezone.utc)
    rows = [dict(id=i, online=True, bookform_id=8, client={"id": i}, services=[{"cost": 900}],
                 create_date=(now - timedelta(hours=2)).isoformat(), paid_full=0, **fields)
            for i, fields in enumerate([{"paid_amount": 1}, {"payment_status": 1}, {}, {}], 1)]
    monkeypatch.setattr(server.altegio_client, "get_records_result", AsyncMock(return_value={"ok": True, "data": rows}))
    monkeypatch.setattr(server, "_altegio_client_credit", AsyncMock(return_value={"3": 50}))
    monkeypatch.setattr(server, "get_settings", AsyncMock(return_value=SimpleNamespace(unpaid_release_minutes=60)))
    db = SimpleNamespace(app_state=AsyncMock(), altegio_unpaid_log=AsyncMock())
    db.app_state.find_one.return_value = {"started_at": (now - timedelta(days=1)).isoformat()}
    db.altegio_unpaid_log.find_one.return_value = {"notified": True, "payment_state": "none", "deposit_credit": 0}
    monkeypatch.setattr(server, "db", db)
    release, notify = AsyncMock(return_value=True), Mock()
    monkeypatch.setattr(server, "_release_unpaid_record", release)
    monkeypatch.setattr(server, "TEAM_USERS", ["manager"])
    monkeypatch.setattr(server, "enqueue_telegram", notify)
    await server._check_unpaid_bookings()
    assert [call.args[0]["record_id"] for call in release.await_args_list] == [4]
    assert notify.call_count == 4
    previous = [call.args[1]["$set"] for call in db.altegio_unpaid_log.update_one.await_args_list]
    db.altegio_unpaid_log.find_one.side_effect = previous + [None]
    rows.pop()
    await server._check_unpaid_bookings()
    assert notify.call_count == 4
    assert all("перевір" in call.args[1] for call in notify.call_args_list[:3])


@pytest.mark.anyio
async def test_covered_by_deposit_is_not_announced_again(monkeypatch):
    """Форма запису з проду 15.12: paid_amount немає, прапорці передоплати булеві."""
    now = datetime.now(timezone.utc)
    row = dict(id=1, online=True, bookform_id=8, client={"id": 1}, services=[{"cost": 900}],
               create_date=(now - timedelta(hours=2)).isoformat(), paid_full=0, payment_status=0,
               prepaid=True, prepaid_confirmed=True)
    assert server._record_payment_state(row) == "partial"
    assert server._record_payment_state({**row, "paid_full": 1, "payment_status": 1}) == "full"
    monkeypatch.setattr(server.altegio_client, "get_records_result", AsyncMock(return_value={"ok": True, "data": [row]}))
    monkeypatch.setattr(server, "_altegio_client_credit", AsyncMock(return_value={"1": 900}))
    monkeypatch.setattr(server, "get_settings", AsyncMock(return_value=SimpleNamespace(unpaid_release_minutes=60)))
    db = SimpleNamespace(app_state=AsyncMock(), altegio_unpaid_log=AsyncMock())
    db.app_state.find_one.return_value = {"started_at": (now - timedelta(days=1)).isoformat()}
    monkeypatch.setattr(server, "db", db)
    release, notify = AsyncMock(return_value=True), Mock()
    monkeypatch.setattr(server, "_release_unpaid_record", release)
    monkeypatch.setattr(server, "TEAM_USERS", ["manager"])
    monkeypatch.setattr(server, "enqueue_telegram", notify)
    # Сповіщення зі старої версії ще не мають payment_state.
    db.altegio_unpaid_log.find_one.return_value = {"notified": True, "deposit_credit": 900, "covered_by_deposit": True}
    await server._check_unpaid_bookings()
    assert notify.call_count == 0
    db.altegio_unpaid_log.find_one.return_value = None
    await server._check_unpaid_bookings()
    assert "не проведена у візиті" in notify.call_args.args[1]
    assert release.await_count == 0


@pytest.mark.anyio
async def test_shapes(monkeypatch):
    row = dict(id=98765, client={"id": 45678, "name": "Імʼя", "phone": "380999999999"},
               paid_full=0, payment_status="380999999999", paid_amount=12345, prepaid=1, prepaid_confirmed=1)
    records = AsyncMock(return_value={"ok": True, "data": [row, dict(row, id=98766), dict(row, deleted=True)]})
    credit = AsyncMock(return_value={"45678": 7890})
    monkeypatch.setattr(server.altegio_client, "get_records_result", records)
    monkeypatch.setattr(server, "_altegio_client_credit", credit)
    url = "/api/admin/altegio/payment-shapes?date_from=2026-12-01&date_to=2026-12-14"
    async with AsyncClient(transport=ASGITransport(app=server.app), base_url="http://test") as client:
        monkeypatch.setattr(server, "PORIADOK_ACCESS_CODE", "mock")
        assert (await client.get(url)).status_code == 401
        records.assert_not_awaited()
        monkeypatch.setattr(server, "PORIADOK_ACCESS_CODE", "")
        response = await client.get(url)
        assert response.status_code == 200
        assert response.json() == {"shapes": [dict(paid_full=0, payment_status="invalid", prepaid=1,
                                                   prepaid_confirmed=1, paid_amount_positive=True,
                                                   has_deposit=True, count=2)]}
        records.side_effect = [{"ok": True, "data": [dict(row, id=i) for i in range(500)]},
                               {"ok": True, "data": [dict(row, id=1)]}]
        assert (await client.get(url)).status_code == 502
        records.side_effect = None
        credit.return_value = None
        assert (await client.get(url)).status_code == 502


@pytest.mark.anyio
async def test_shapes_only_count_deposit_topups(monkeypatch):
    transactions = [{"id": 1, "sold_item_type": "service", "amount": 99, "client": {"id": 11}},
                    {"id": 2, "sold_item_type": "deposit_topup", "amount": 88, "client": {"id": 22}}]
    response = SimpleNamespace(status_code=200, json=lambda: {"data": transactions})
    monkeypatch.setattr(AsyncClient, "get", AsyncMock(return_value=response))
    rows = [{"id": i, "client": {"id": i}, "paid_full": 0} for i in (11, 22)]
    monkeypatch.setattr(server.altegio_client, "get_records_result", AsyncMock(return_value={"ok": True, "data": rows}))
    day = datetime.now().date()
    result = await server.altegio_payment_shapes(day, day)
    assert {item["has_deposit"]: item["count"] for item in result["shapes"]} == {False: 1, True: 1}
