"""AD-023 · local, isolated queue tests. No lifespan or external services."""
import asyncio
import os
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from motor.motor_asyncio import AsyncIOMotorClient


class AdsOutbox(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        uri = os.getenv("AD001_QA_MONGO_URL")
        if not uri:
            self.skipTest("Потрібна окрема MongoDB в AD001_QA_MONGO_URL")
        self.assertRegex(uri, r"^mongodb://127\.0\.0\.1:\d+/?$")
        self.assertEqual(os.environ["DB_NAME"], "poriadok_qa")
        self.assertEqual(os.environ["ADS_DRY_RUN"], "1")
        for key in ("META_ACCESS_TOKEN", "TELEGRAM_BOT_TOKEN", "ALTEGIO_USER_TOKEN",
                    "ALTEGIO_PARTNER_TOKEN", "ALTEGIO_PUSH_USER_TOKEN", "PORIADOK_ACCESS_CODE"):
            self.assertEqual(os.getenv(key), "")
        with patch("dotenv.load_dotenv"):
            from backend import server
        client = AsyncIOMotorClient(uri, serverSelectionTimeoutMS=2000)
        self.addCleanup(client.close)
        self.rows = client.poriadok_qa.ad_campaigns
        self.assertEqual(await self.rows.count_documents({}), 0)
        self.event_id = uuid.uuid4().hex
        self.addAsyncCleanup(self.rows.delete_many, {"event_id": self.event_id})
        self.server = server
        self.send = AsyncMock(return_value=SimpleNamespace(message_id=9))
        mocks = patch.multiple(server, db=client.poriadok_qa, telegram_app=object(),
                               telegram_bot_status="polling", _send_telegram_message=self.send)
        mocks.start()
        self.addCleanup(mocks.stop)
        self.now = datetime(2026, 12, 17, tzinfo=timezone.utc)

    async def queue(self, *pages):
        row = dict(id=uuid.uuid4().hex, event_id=self.event_id, dry_run=False, status="active",
                   meta={"adset_ids": ["1"]}, daily_budget=500, reconciled_at=self.now, control_version=0)
        if pages:
            row["monitor_queue"] = [dict(id=uuid.uuid4().hex, pages=list(pages), next=0,
                                         codes=["1/delivery"], retry_at=self.now)]
        await self.rows.insert_one(row)
        return row["_id"]

    async def read(self, key):
        return await self.rows.find_one({"_id": key})

    async def test_failure_isolated_with_backoff_and_page_resume(self):
        first = await self.queue("first", "broken")
        other = await self.queue("second")

        async def fail(user, text):
            if text == "broken":
                raise RuntimeError("telegram")
            return SimpleNamespace(message_id=42)

        self.send.side_effect = fail
        for minute in (0, 1, 3, 6, 8):
            await self.server._ads_flush_monitor(self.now + timedelta(minutes=minute))
        self.assertEqual((await self.read(other))["monitor_queue"], [])
        self.assertEqual((await self.read(first))["monitor_queue"][0]["next"], 1)
        pages = [call.args[1] for call in self.send.await_args_list]
        self.assertCountEqual(pages, ["first", "broken", "broken", "second"])
        self.send.side_effect = None
        await self.server._ads_flush_monitor(self.now + timedelta(minutes=9))
        self.assertEqual((await self.read(first))["monitor_notified"], ["1/delivery"])

    async def test_concurrent_senders_and_lost_lease(self):
        key = await self.queue("one")
        async def send(user, text):
            await self.rows.update_one({"_id": key}, {"$set": {"monitor_queue.0.lease": "next-worker"}})
            return SimpleNamespace(message_id=13)
        self.send.side_effect = send
        await asyncio.gather(*(self.server._ads_flush_monitor(self.now) for _ in range(2)))
        self.send.assert_awaited_once()
        saved = await self.read(key)
        self.assertEqual(saved["monitor_queue"][0]["lease"], "next-worker")
        self.assertNotIn("monitor_receipt", saved)

    async def test_cleared_warning_cannot_suppress_recurrence(self):
        key = await self.queue("old")
        async def recover(user, text):
            await self.server._ads_monitor_alert(await self.read(key), {}, self.now, snapshot={})
            return SimpleNamespace(message_id=42)
        self.send.side_effect = recover
        await self.server._ads_flush_monitor(self.now)
        saved = await self.read(key)
        self.assertEqual(saved["monitor_queue"], [])
        self.assertEqual(saved["monitor_notified"], [])
        await self.server._ads_monitor_alert(saved, {"1/delivery": "знову"}, self.now, snapshot={})
        self.assertIn("знову", (await self.read(key))["monitor_queue"][0]["pages"][0])

    async def test_incomplete_read_preserves_warning_but_clears_sync_on_recovery(self):
        key = await self.queue("pending")
        await self.rows.update_one({"_id": key}, {"$set": {"monitor_notified": ["sync", "1/name"]}})
        await self.server._ads_monitor_alert(await self.read(key), {"insights": "немає даних"}, self.now,
                                             changes=({"1": "ACTIVE"}, [], []))
        current = await self.read(key)
        self.assertEqual(current["monitor_notified"], ["1/name"])
        self.assertEqual(current["monitor_queue"][0]["pages"], ["pending"])
        await self.server._ads_monitor_alert(current, {}, self.now, snapshot={},
                                             changes=({"1": "PAUSED"}, ["1"], ["зміна"]))
        saved = await self.read(key)
        self.assertEqual(saved["monitor_notified"], [])
        self.assertEqual(len(saved["monitor_queue"]), 1)
        self.assertTrue(saved["monitor_queue"][0]["sync"])
        self.assertEqual(saved["control_version"], 1)
