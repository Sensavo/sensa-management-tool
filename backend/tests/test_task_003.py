"""TASK-003. Run only against a local, isolated poriadok_qa database."""
import os
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from motor.motor_asyncio import AsyncIOMotorClient


@unittest.skipUnless(os.getenv("PORIADOK_QA_MONGO_URL", "").startswith("mongodb://127.0.0.1:"), "local QA Mongo required")
class FairyBoard(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from backend import server
        self.s = server
        client = AsyncIOMotorClient(os.environ["PORIADOK_QA_MONGO_URL"])
        self.addCleanup(client.close)
        self.db = SimpleNamespace()
        for name in ("user_settings", "standalone_tasks", "events", "generated_months"):
            collection = client.poriadok_qa[name + uuid4().hex]
            setattr(self.db, name, collection)
            self.addAsyncCleanup(collection.drop)
        db_patch = patch.object(server, "db", self.db)
        db_patch.start()
        self.addCleanup(db_patch.stop)

    async def test_existing_and_generated(self):
        s = self.s
        await self.db.standalone_tasks.insert_one(dict(assignee="vo", title="попередня", date="2026-12-17"))
        await s.generate_monthly_tasks(2027, 2)
        dates = s.calculate_marketing_dates("2027-02-20")
        self.assertIn("mktg_check_announce", dates)
        done = {"mktg_check_announce": "2027-02-05"}
        await self.db.events.insert_one(dict(marketing_tasks=dates, completed_marketing_tasks=done))
        self.assertEqual(await s._collect_user_tasks("fairy"), [])
        tasks = await s._collect_user_tasks("marketer")
        self.assertIn("попередня", [t["title"] for t in tasks])
        self.assertEqual(sum(t["source"] == "event" for t in tasks), len(dates) - 1)
        self.assertEqual((await self.db.events.find_one({}))["completed_marketing_tasks"], done)
        self.assertGreater(sum(t["source"] == "standalone" for t in tasks), 1)
        self.assertFalse(any(t["column"] == "fairy" for t in s.DAILY_TASKS))
        task = s.StandaloneTaskCreate(assignee="fairy", title="вручну", date="2026-12-17", type="smm")
        await s.create_standalone_task(task, SimpleNamespace(headers={}))
        self.assertEqual([t["title"] for t in await s._collect_user_tasks("fairy")], ["вручну"])
        self.assertEqual(await s._collect_user_tasks("marketer"), tasks)

    async def test_link_only_private_account_and_single_use(self):
        s = self.s
        await self.db.user_settings.insert_one(dict(user_id="marketer", telegram_chat_id=77))
        code = (await s.create_telegram_link_code("fairy"))["code"]
        update = SimpleNamespace(effective_chat=SimpleNamespace(id=42, type="private"),
                                 effective_user=SimpleNamespace(id=42, username="another"),
                                 message=SimpleNamespace(reply_text=AsyncMock()))
        await s._telegram_link_chat(update, code)
        self.assertIsNone(await s._find_user_by_chat(42))
        update.effective_user.username = "Lebedianska"
        update.effective_chat.type = "group"
        await s._telegram_link_chat(update, code)
        self.assertIsNone(await s._find_user_by_chat(42))
        update.effective_chat.type = "private"
        await s._telegram_link_chat(update, code)
        self.assertEqual((await s._find_user_by_chat(42))["user_id"], "fairy")
        self.assertFalse(await s._telegram_is_marketer(update))
        self.assertIsNone(await s._operations_chat(42))
        await s._telegram_link_chat(update, (await s.create_telegram_link_code("marketer"))["code"])
        self.assertFalse(await s._telegram_is_marketer(update))
        update.effective_chat.id = update.effective_user.id = 43
        await s._telegram_link_chat(update, code)
        self.assertIsNone(await s._find_user_by_chat(43))
        self.assertEqual((await s._find_user_by_chat(77))["user_id"], "marketer")
