"""Бронь з оплатою на депозиті не можна зняти лише тому, що Altegio не віддав платежі."""
import os
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

os.environ.setdefault("MONGO_URL", "mongodb://127.0.0.1:1")
os.environ.setdefault("DB_NAME", "poriadok_qa")
with patch("dotenv.load_dotenv"):
    from backend import server


def deposit(number, client=7, amount=1500):
    return {"id": number, "client": {"id": client}, "amount": amount}


class UnpaidBookingsTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.record = {
            "id": 1, "activity_id": 2, "date": "2099-01-01", "paid_full": 0, "bookform_id": 5,
            "client": {"id": 7, "name": "Тест"}, "services": [{"title": "Подія", "cost": 1500}],
            "create_date": datetime.now(timezone.utc).isoformat(),
        }

    async def run_with(self, *pages):
        """Кожна сторінка: (код, дані) або виняток."""
        answers = [page if isinstance(page, Exception) else SimpleNamespace(
            status_code=page[0], text="", json=lambda page=page: {"data": page[1]}) for page in pages]
        get = AsyncMock(side_effect=answers)
        records = AsyncMock(return_value={"ok": True, "data": [self.record]})
        with patch.object(server.httpx.AsyncClient, "get", get), \
             patch.object(server.altegio_client, "get_records_result", records), \
             patch.object(server, "_record_is_manual", return_value=False), \
             patch.object(server, "_record_amount_due", return_value=1500.0):
            result = await server._unpaid_online_records()
        self.calls = get.await_count
        return result

    async def test_deposit_covers_the_booking(self):
        self.assertTrue((await self.run_with((200, [deposit(1)])))[0]["covered_by_deposit"])

    async def test_no_payments_means_not_covered(self):
        self.assertFalse((await self.run_with((200, [])))[0]["covered_by_deposit"])

    async def test_unreadable_payments_stop_the_check(self):
        for page in ((500, []), (200, None), server.httpx.ReadTimeout("тест")):
            with self.subTest(page=page):
                self.assertIsNone(await self.run_with(page))

    async def test_second_page_is_read_and_its_failure_stops_the_check(self):
        first = [deposit(number, client=1) for number in range(500)]
        self.assertTrue((await self.run_with((200, first), (200, [deposit(900)])))[0]["covered_by_deposit"])
        self.assertEqual(self.calls, 2)
        self.assertIsNone(await self.run_with((200, first), (500, [])))
        # Altegio проігнорував номер сторінки й повторив першу.
        self.assertIsNone(await self.run_with((200, first), (200, first)))

    async def test_sweep_releases_nothing_when_payments_are_unknown(self):
        release = AsyncMock()
        with patch.object(server, "get_settings", AsyncMock(return_value=SimpleNamespace(unpaid_release_minutes=60))), \
             patch.object(server, "_altegio_client_credit", AsyncMock(return_value=None)), \
             patch.object(server.altegio_client, "get_records_result",
                          AsyncMock(return_value={"ok": True, "data": [self.record]})), \
             patch.object(server, "_release_unpaid_record", release):
            result = await server._check_unpaid_bookings()
        self.assertFalse(result["ok"])
        release.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
