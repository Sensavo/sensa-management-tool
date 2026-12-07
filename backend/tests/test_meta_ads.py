"""Інтеграція з окремою порожньою локальною poriadok_qa; без lifespan і зовнішніх викликів."""
import os
import unittest
import uuid
from datetime import datetime, timedelta
from unittest.mock import patch

import httpx
from motor.motor_asyncio import AsyncIOMotorClient

from backend import meta_ads


class MetaAdsQA(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        url = os.getenv("AD001_QA_MONGO_URL", "")
        if not url:
            self.skipTest("Потрібна окрема MongoDB в AD001_QA_MONGO_URL")
        self.assertRegex(url, r"^mongodb://127\.0\.0\.1:\d+/?$")
        self.assertEqual(os.environ.get("DB_NAME"), "poriadok_qa")
        for name in ("META_ACCESS_TOKEN", "TELEGRAM_BOT_TOKEN", "ALTEGIO_USER_TOKEN",
                     "ALTEGIO_PARTNER_TOKEN", "ALTEGIO_PUSH_USER_TOKEN", "PORIADOK_ACCESS_CODE"):
            self.assertEqual(os.getenv(name), "", name)
        self.assertEqual(os.environ["ADS_DRY_RUN"], "1")
        with patch("dotenv.load_dotenv"):
            from backend import server
        self.server = server
        self.client = AsyncIOMotorClient(url, serverSelectionTimeoutMS=2000)
        self.db = self.client.poriadok_qa
        self.addCleanup(self.client.close)
        await self.db.command("ping")
        self.assertEqual(await self.db.ad_campaigns.count_documents({}), 0,
                         "Тест потребує окремої порожньої MongoDB")
        self.eid = "ad001-qa-" + uuid.uuid4().hex
        self.fixed = datetime(2026, 12, 7, 12, tzinfo=meta_ads.KYIV)
        self.event = {"id": self.eid, "date": "2026-12-23", "price": 1000, "spots": 20,
                      "title": "Тестова подія", "booking_url": "https://example.org/book?x=1#info",
                      "ad_image_hash_dry": "dry_photo"}
        audience = {"name": "Група", "geo": "Львів + 30 км", "age_min": 18, "age_max": 45,
                    "genders": "all", "interests": ["йога"]}
        self.plan = {"kind": "start", "objective": "traffic", "daily_budget": 500, "days": 4,
                     "audiences": [audience, dict(audience)], "placements": ["instagram_feed", "reels"],
                     "creatives": [{"format": "пост", "hook": "Зустрінемось?", "primary_text": "Приходь у сад.",
                                    "headline": "Подія", "cta": "забронювати"}]}
        await self.db.events.insert_one(dict(self.event))
        self.addAsyncCleanup(self.clean)
        self.db_patch = patch.object(server, "db", self.db)
        self.db_patch.start()
        self.addCleanup(self.db_patch.stop)
        clock = patch.object(meta_ads, "now", return_value=self.fixed)
        clock.start()
        self.addCleanup(clock.stop)
        telegram = patch.object(server, "send_telegram", side_effect=self.fail_delivery)
        telegram.start()
        self.addCleanup(telegram.stop)
        self.executor = await server._ads_executor()
        self.api = httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://qa.local")
        self.addAsyncCleanup(self.api.aclose)
        # Будь-яка спроба використати HTTP-транспорт для зовнішнього виклику зірве тест.
        network = patch.object(httpx.AsyncHTTPTransport, "handle_async_request",
                               side_effect=AssertionError("Зовнішній HTTP у dry-run"))
        network.start()
        self.addCleanup(network.stop)
        await self.seed("stopped", 10000, 0)

    async def fail_delivery(self, *args):
        self.fail("Спроба надіслати повідомлення у dry-run")

    async def clean(self):
        for name in ("events", "task_runs", "ad_campaigns"):
            await self.db[name].delete_many({"$or": [{"id": self.eid}, {"event_id": self.eid},
                                                     {"event_id": self.eid + "-other"}]})

    async def seed(self, status, spent, daily):
        row = {"id": uuid.uuid4().hex, "event_id": self.eid + "-other", "dry_run": True,
               "status": status, "spent_total": spent, "spent_by_month": {"2026-12": spent},
               "daily_budget": daily, "ends_at": (self.fixed + timedelta(days=7)).isoformat()}
        await self.db.ad_campaigns.insert_one(row)
        return row["id"]

    async def submit(self, **overrides):
        rid = uuid.uuid4().hex
        await self.db.task_runs.insert_one({"id": rid, "event_id": self.eid, "plan": {**self.plan, **overrides}})
        response = await self.api.post("/api/ads", json={"run_id": rid})
        row = await self.db.ad_campaigns.find_one({"run_id": rid})
        return response, row

    async def test_active_reserve_16000_refused(self):
        await self.seed("active", 0, 500)
        response, row = await self.submit()
        self.assertEqual(response.status_code, 409)
        self.assertIn("16000", response.json()["detail"])
        self.assertIn("15000", response.json()["detail"])
        self.assertEqual(row["status"], "failed")
        self.assertFalse(any(x["op"] == "graph" for x in row["ops"]))
        notes = [x for x in row["ops"] if x["op"] == "notify"]
        self.assertEqual([x["args"]["recipient"] for x in notes], ["marketer", "manager"])
        for x in notes:
            self.assertIn(self.event["title"], x["args"]["message"])
            self.assertIn("16000", x["args"]["message"])
            self.assertIn("15000", x["args"]["message"])
            self.assertFalse(x["result"]["delivered"])

    async def test_no_active_reserve_12000_passes(self):
        response, row = await self.submit()
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(row["status"], "paused")
        cid = row["id"]
        self.assertTrue(row["meta"]["campaign_id"].startswith("dry_"))
        calls = [x["args"] for x in row["ops"] if x["op"] == "graph" and x["args"]["method"] == "POST"]
        self.assertTrue(all(x["body"]["status"] == "PAUSED" for x in calls))
        groups = [x["body"] for x in calls if x["path"].endswith("/adsets")]
        self.assertEqual([g["daily_budget"] for g in groups], [25000, 25000])
        ads = [x["body"] for x in calls if x["path"].endswith("/ads")]
        self.assertEqual(len(ads), 2)
        self.assertIn("utm_campaign=" + self.eid, ads[0]["creative"]["object_story_spec"]["link_data"]["link"])
        self.assertEqual((await self.api.get("/api/ads/" + cid)).json()["stats"]["this_month"], {})
        self.assertIn(cid, [r["id"] for r in (await self.api.get("/api/ads")).json()])
        self.assertTrue((await self.api.get("/api/admin/ads/status")).json()["dry_run"])
        for changes, reason in (({"daily_budget": 601}, "Денний"), ({"days": 7}, "Бюджет події"),
                                ({"days": 17}, "день перед"), ({"audiences": [
                                    {**self.plan["audiences"][0], "geo": "Львів + 31 км"}]}, "Радіус"),
                                ({"audiences": [{**self.plan["audiences"][0], "geo": "Київ"}]}, "місто")):
            refused, attempt = await self.submit(**changes)
            self.assertGreaterEqual(refused.status_code, 400)
            self.assertIn(reason, refused.json()["detail"])
            self.assertFalse(any(x["op"] == "graph" for x in attempt["ops"]))

        await self.db.events.update_one({"id": self.eid}, {"$set": {"spots": 8}})
        refused, attempt = await self.submit()
        self.assertEqual(refused.status_code, 409)
        self.assertIn("1600", refused.json()["detail"])
        self.assertFalse(any(x["op"] == "graph" for x in attempt["ops"]))

    async def test_paused_reserves_nothing_and_activation_rechecks(self):
        other = await self.seed("paused", 0, 500)
        response, row = await self.submit()
        self.assertEqual(response.status_code, 200)
        cid = row["id"]
        await self.db.ad_campaigns.update_one({"id": other}, {"$set": {"status": "active"}})
        with self.assertRaisesRegex(meta_ads.BudgetExceeded, "16000"):
            await self.executor.operate(cid, {"op": "activate"}, trusted=True, by="vo")
        self.assertEqual((await self.executor.get(cid))["status"], "paused")
        await self.db.ad_campaigns.update_one({"id": other}, {"$set": {"status": "paused"}})
        active = await self.executor.operate(cid, {"op": "activate"}, trusted=True, by="vo")
        self.assertEqual(active["status"], "active")
        queued = await self.api.post(f"/api/ads/{cid}/ops", json={"op": "set_daily_budget", "daily_budget": 550})
        self.assertEqual(queued.json()["status"], "pending")
        original = self.executor.graph.request
        async def partial(method, path, args):
            if path == row["meta"]["adset_ids"][1] and "daily_budget" in args:
                raise meta_ads.AdsError("Тест часткового збою", 502)
            return await original(method, path, args)
        with patch.object(self.executor.graph, "request", side_effect=partial):
            with self.assertRaisesRegex(meta_ads.AdsError, "часткового"):
                await self.executor.operate(cid, {}, trusted=True, by="vo", approval_id=queued.json()["request_id"])
        retry = await self.api.post(f"/api/ads/{cid}/ops", json={"op": "set_daily_budget", "daily_budget": 550})
        self.assertEqual(retry.status_code, 409)
        await self.executor.operate(cid, {}, trusted=True, by="vo", approval_id=queued.json()["request_id"])
        self.assertEqual((await self.executor.get(cid))["daily_budget"], 550)
        await self.executor.operate(cid, {"op": "pause_campaign"}, trusted=True, by="vo")
        self.assertEqual((await self.executor.get(cid))["status"], "paused")
