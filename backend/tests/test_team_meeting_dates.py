"""Integration regression for a local MongoDB. Run with PORIADOK_QA_MONGO_URL set."""
import asyncio
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from motor.motor_asyncio import AsyncIOMotorClient


@unittest.skipUnless(os.getenv("PORIADOK_QA_MONGO_URL"), "requires a local MongoDB")
class MonthlyMeetingDates(unittest.IsolatedAsyncioTestCase):
    async def test_move_from_either_role(self):
        from backend import server

        client = AsyncIOMotorClient(os.environ["PORIADOK_QA_MONGO_URL"])
        collection = client.poriadok_qa["meeting_" + uuid4().hex]
        db = SimpleNamespace(client=client, standalone_tasks=collection)
        self.addCleanup(client.close)
        self.addAsyncCleanup(collection.drop)

        async def save(task_id, date, **edits):
            task = await collection.find_one({"id": task_id})
            payload = server.StandaloneTaskEdit(**{**task, "date": date, **edits})
            await server.update_standalone_task_full(task_id, payload, None)

        for month in ("2026-12", "2027-01"):
            for left, right in server.MONTHLY_MEETING_SOURCES:
                for source in (left, right):
                    await collection.insert_one({
                        "id": month + source, "target_month": month, "monthly_source": source,
                        "date": "2026-11-23", "title": "$" + source, "completed": source == right,
                    })

        with patch.object(server, "db", db):
            for left, right in server.MONTHLY_MEETING_SOURCES:
                a, b = "2027-01" + left, "2027-01" + right
                group = {"id": {"$in": [a, b]}}
                for editor, date in [(a, "2026-12-08"), (b, "2026-12-09"), (b, "2026-12-09")]:
                    await save(editor, date, move_date=True)
                    self.assertEqual(await collection.distinct("date", group), [date])

                await save(a, "2026-11-23", move_date=False, title="нова назва")
                self.assertEqual(await collection.distinct("date", group), ["2026-12-09"])
                await asyncio.gather(save(a, "2026-12-10"), save(b, "2026-12-11"))
                self.assertEqual(len(await collection.distinct("date", group)), 1)
                peer = await collection.find_one({"id": b})
                self.assertEqual(peer["title"], "$" + right)
                self.assertTrue(peer["completed"])

        self.assertEqual(await collection.distinct("date", {"target_month": "2026-12"}), ["2026-11-23"])
