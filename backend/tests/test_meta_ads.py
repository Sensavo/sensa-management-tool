"""Інтеграція з окремою порожньою локальною poriadok_qa; без lifespan і зовнішніх викликів."""
import json
import os
import unittest
import uuid
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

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
        self.plan = {"kind": "start", "destination": "link", "objective": "traffic", "daily_budget": 500, "days": 4,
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
        ids = await self.db.ad_campaigns.distinct("id", {"event_id": self.eid})
        await self.db.ad_card_stats.delete_many({"_id": {"$in": ids}})
        for name in ("events", "task_runs", "ad_campaigns"):
            await self.db[name].delete_many({"$or": [{"id": self.eid}, {"event_id": self.eid},
                                                     {"event_id": self.eid + "-other"}]})

    async def seed(self, status, spent, daily):
        row = {"id": uuid.uuid4().hex, "event_id": self.eid + "-other", "dry_run": True,
               "status": status, "spent_total": spent, "spent_by_month": {"2026-12": spent},
               "daily_budget": daily, "ends_at": (self.fixed + timedelta(days=7)).isoformat()}
        await self.db.ad_campaigns.insert_one(row)
        return row["id"]

    async def draft(self, plan):
        run = {"id": uuid.uuid4().hex, "event_id": self.eid, "status": "draft", "plan": plan}
        await self.db.task_runs.insert_one(dict(run))
        return run

    async def submit(self, **overrides):
        run = await self.draft({**self.plan, **overrides})
        response = await self.api.post("/api/ads", json={"run_id": run["id"]})
        row = await self.db.ad_campaigns.find_one({"run_id": run["id"]})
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

    async def test_adset_stats_api_cache_and_telegram_totals(self):
        day = "2026-12-08"
        stamp = datetime.fromisoformat(day).replace(hour=12, tzinfo=meta_ads.KYIV)
        cid = uuid.uuid4().hex
        await self.db.ad_campaigns.insert_one({
            "id": cid, "dry_run": True, "event_id": self.eid, "status": "active", "daily_budget": 500,
            "meta": {"campaign_id": "campaign", "adset_ids": ["cold", "warm"]},
            "prepared_audiences": [{"name": "Холодна"}, {"name": "Тепла"}], "destination": "direct",
        })

        def response(method, path, args):
            self.assertEqual(method, "GET")
            if path == "campaign/insights":
                return {"data": [{"spend": "999.00"}]}
            self.assertEqual(args["fields"], "spend,impressions,reach,clicks,actions,cost_per_action_type")
            self.assertEqual(args["time_range"]["since"], args["time_range"]["until"])
            count, cost, spend = {"cold/insights": ("4", "95.46", "381.84"),
                                  "warm/insights": ("3", "126.72", "380.16")}[path]
            def actions(value):
                return [{"action_type": "link_click", "value": "88"},
                        {"action_type": meta_ads.CONVERSATION_STARTED, "value": value}]
            return {"data": [{"actions": actions(count), "cost_per_action_type": actions(cost),
                              "spend": spend, "impressions": "108", "reach": "85", "clicks": "17"}]}

        update = SimpleNamespace(message=SimpleNamespace(reply_text=AsyncMock()))
        with patch.object(meta_ads.Graph, "request", AsyncMock(side_effect=response)) as graph, \
             patch.object(meta_ads, "now", return_value=stamp) as clock, \
             patch.object(self.server, "_telegram_is_marketer", AsyncMock(return_value=True)):
            url = "/api/ads/" + cid
            report = (await self.api.get(url, params={"date": day})).json()
            self.assertEqual(report["adset_stats_date"], day)
            self.assertEqual(report["stats"]["maximum"], {"spend": "999.00"})
            self.assertEqual([(g["adset_id"], g["name"], g["conversations"], g["cost_per_conversation"])
                              for g in report["adset_stats"]],
                             [("cold", "Холодна", 4, 95.46), ("warm", "Тепла", 3, 126.72)])
            self.assertEqual(graph.await_count, 4)
            self.assertEqual(graph.await_args_list[-1].args[2]["time_range"], {"since": day, "until": day})
            async def telegram_stats(*args):
                return {"campaign": {"total": {}, "yesterday": {}}, "ads": {}, "adsets": {
                    key: {"total": {"error": "недоступна"} if g.get("error") else
                          response("GET", key + "/insights", {"fields": "spend,impressions,reach,clicks,actions,cost_per_action_type",
                                                             "time_range": {"since": day, "until": day}})["data"][0]}
                    for key, g in zip(("cold", "warm"), report["adset_stats"])}}
            with patch.object(self.server, "_ads_review_stats", telegram_stats):
                await self.server._ads_show_report(update.message, self.executor, await self.executor.get(cid))
            card = update.message.reply_text.await_args.args[0]
            self.assertRegex(card, r"Холодна +381,84 +4 +95,46")
            self.assertRegex(card, r"Тепла +380,16 +3 +126,72")

            self.assertEqual(graph.await_count, 4)
            clock.return_value += meta_ads.STATS_TTL
            await self.api.get(url)
            self.assertEqual(graph.await_count, 8)
            await self.api.get(url, params={"date": "2026-12-07"})
            self.assertEqual(graph.await_args_list[-1].args[2]["time_range"],
                             {"since": "2026-12-07", "until": "2026-12-07"})
            def partial(method, path, args):
                if path == "cold/insights":
                    raise meta_ads.AdsError("Група недоступна", 502)
                return response(method, path, args)
            graph.side_effect = partial
            report = (await self.api.get(url)).json()
            self.assertEqual(report["stats"]["maximum"], {"spend": "999.00"})
            cold, warm = report["adset_stats"]
            self.assertIsNone(cold["spend"])
            self.assertIn("недоступна", cold["error"])
            self.assertEqual(warm["conversations"], 3)
            with patch.object(self.server, "_ads_review_stats", telegram_stats):
                await self.server._ads_show_report(update.message, self.executor, await self.executor.get(cid))
            card = update.message.reply_text.await_args.args[0]
            self.assertRegex(card, r"Холодна +— +— +—")
            self.assertRegex(card, r"Тепла +380,16 +3 +126,72")

            graph.side_effect = response
            clock.return_value += timedelta(seconds=30)
            self.assertEqual((await self.api.get(url)).json()["adset_stats"][0]["conversations"], 4)

    async def test_no_active_reserve_12000_passes(self):
        response, row = await self.submit()
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(row["status"], "paused")
        cid = row["id"]
        self.assertTrue(row["meta"]["campaign_id"].startswith("dry_"))
        calls = [x["args"] for x in row["ops"] if x["op"] == "graph" and x["args"]["method"] == "POST"]
        self.assertTrue(all(x["body"]["status"] == "PAUSED" for x in calls))
        campaign = next(x["body"] for x in calls if x["path"].endswith("/campaigns"))
        self.assertEqual(campaign["objective"], "OUTCOME_TRAFFIC")
        groups = [x["body"] for x in calls if x["path"].endswith("/adsets")]
        self.assertEqual([g["daily_budget"] for g in groups], [25000, 25000])
        self.assertTrue(all(g["optimization_goal"] == "LINK_CLICKS" for g in groups))
        self.assertTrue(all("destination_type" not in g for g in groups))
        ads = [x["body"] for x in calls if x["path"].endswith("/ads")]
        self.assertEqual(len(ads), 2)
        self.assertIn("utm_campaign=" + self.eid, ads[0]["creative"]["object_story_spec"]["link_data"]["link"])
        detail = (await self.api.get("/api/ads/" + cid)).json()
        self.assertEqual(detail["stats"]["this_month"], {})
        self.assertEqual([g["adset_id"] for g in detail["adset_stats"]], row["meta"]["adset_ids"])
        for group in detail["adset_stats"]:
            self.assertEqual(group, {"adset_id": group["adset_id"], "name": "Група", "spend": 0,
                                     "impressions": 0, "reach": 0, "clicks": 0, "conversations": 0,
                                     "cost_per_conversation": None})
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


    async def test_operations_without_op_are_never_queued(self):
        response, row = await self.submit()
        self.assertEqual(response.status_code, 200, response.text)
        cid = row["id"]
        await self.executor.operate(cid, {"op": "activate"}, trusted=True, by="vo")

        for payload in ({}, {"op": None}, {"op": ""}, {"op": []}):
            with self.subTest(payload=payload):
                rejected = await self.api.post(f"/api/ads/{cid}/ops", json=payload)
                self.assertEqual(rejected.status_code, 422, rejected.text)
        self.assertEqual((await self.executor.get(cid))["pending_ops"], [])

    async def test_delete_removes_only_the_requested_approval_and_telegram_can_dismiss(self):
        response, row = await self.submit()
        self.assertEqual(response.status_code, 200, response.text)
        cid = row["id"]
        stuck = {"id": "stuck", "operation": {"op": None}}
        pending = {"id": "valid", "operation": {"op": "set_daily_budget", "daily_budget": 550}}
        await self.db.ad_campaigns.update_one({"id": cid}, {"$set": {"pending_ops": [stuck, pending]}})
        path = f"/api/ads/{cid}/ops/stuck"
        with patch.object(self.server, "PORIADOK_ACCESS_CODE", "ad014-test"):
            unauthorized = await self.api.delete(path)
        self.assertEqual(unauthorized.status_code, 401)
        missing = await self.api.delete("/api/ads/foreign/ops/stuck")
        self.assertEqual(missing.status_code, 404)
        removed = await self.api.delete(path)
        self.assertEqual(removed.status_code, 204, removed.text)
        self.assertEqual(removed.content, b"")
        self.assertEqual((await self.api.delete(path)).status_code, 404)
        self.assertEqual((await self.executor.get(cid))["pending_ops"], [pending])

        query = SimpleNamespace(data="ad:drop:valid", answer=AsyncMock(),
                                message=SimpleNamespace(reply_text=AsyncMock()),
                                edit_message_reply_markup=AsyncMock())
        with patch.object(self.server, "_telegram_is_marketer", return_value=True):
            await self.server.telegram_ads_callback(SimpleNamespace(callback_query=query), None)
        query.message.reply_text.assert_awaited_once_with("добре, лишаємо як є")
        query.edit_message_reply_markup.assert_awaited_once_with(reply_markup=None)
        self.assertEqual((await self.executor.get(cid))["pending_ops"], [])

    async def test_pause_and_stop_clear_pending_approvals(self):
        response, row = await self.submit()
        self.assertEqual(response.status_code, 200, response.text)
        cid = row["id"]
        path = f"/api/ads/{cid}/ops"
        operation = {"op": "set_daily_budget", "daily_budget": 550}
        legacy = {"id": "before-pause", "operation": operation}
        await self.db.ad_campaigns.update_one({"id": cid}, {"$set": {"pending_ops": [legacy]}})
        for action, status in (("pause_campaign", "paused"), ("stop_campaign", "stopped")):
            with self.subTest(action=action):
                await self.executor.operate(cid, {"op": "activate"}, trusted=True, by="vo")
                if action == "pause_campaign":
                    with self.assertRaisesRegex(meta_ads.AdsError, "не знайдено"):
                        await self.executor.operate(cid, {}, trusted=True, approval_id=legacy["id"])
                queued = await self.api.post(path, json=operation)
                self.assertEqual(queued.json()["status"], "pending", queued.text)
                retired = await self.api.post(path, json={"op": action, "approve": True})
                self.assertEqual(retired.json()["status"], status, retired.text)
                rejected = await self.api.post(path, json=operation)
                self.assertEqual(rejected.status_code, 409, rejected.text)
                self.assertEqual((await self.executor.get(cid))["pending_ops"], [])

    async def test_extend_one_day_with_approval_and_event_deadline(self):
        response, row = await self.submit()
        self.assertEqual(response.status_code, 200, response.text)
        cid = row["id"]
        await self.executor.operate(cid, {"op": "activate"}, trusted=True, by="vo")
        before = await self.executor.get(cid)
        old_end = datetime.fromisoformat(before["ends_at"])
        new_end = (old_end + timedelta(days=1)).isoformat()
        url = f"/api/ads/{cid}/ops"
        operation = {"op": "extend", "ends_at": new_end}
        queued = await self.api.post(url, json={**operation, "approve": "true"})
        self.assertEqual(queued.json()["status"], "pending")
        self.assertEqual((await self.executor.get(cid))["ends_at"], before["ends_at"])
        for bad_end, reason in ((None, "ISO 8601"), ("2026-12-15T20:00:00", "часовим поясом"),
                                (old_end.isoformat(), "пізнішою за поточну"),
                                ("2026-12-24T12:00:00+02:00", "до 21:00 дня перед подією")):
            rejected = await self.api.post(url, json={**operation, "ends_at": bad_end, "approve": True})
            self.assertEqual(rejected.status_code, 422, rejected.text)
            self.assertIn(reason, rejected.json()["detail"])
        approved = await self.api.post(url, json={**operation, "approve": True})
        self.assertEqual(approved.status_code, 200, approved.text)
        self.assertEqual(approved.json(), {"status": "active", "op": "extend", "ends_at": new_end})
        after = await self.executor.get(cid)
        self.assertEqual(after["ends_at"], new_end)
        self.assertEqual(after["daily_budget"], before["daily_budget"])
        self.assertEqual(after["meta"], before["meta"])
        self.assertNotIn("ends_at_pending", after)
        self.assertEqual(after["pending_ops"], [])
        writes = [x["args"] for x in after["ops"][len(before["ops"]):] if x["op"] == "graph"]
        self.assertEqual(writes, [{"method": "POST", "path": group, "body": {"end_time": new_end}}
                                 for group in before["meta"]["adset_ids"]])

    async def test_extend_rechecks_limits_for_event_and_next_month(self):
        self.fixed = datetime(2026, 12, 28, 12, tzinfo=meta_ads.KYIV)
        with patch.object(meta_ads, "now", return_value=self.fixed):
            await self.db.events.update_one({"id": self.eid}, {"$set": {"date": "2027-01-10"}})
            response, row = await self.submit()
            self.assertEqual(response.status_code, 200, response.text)
            cid = row["id"]
            executor = await self.server._ads_executor()
            await executor.operate(cid, {"op": "activate"}, trusted=True, by="vo")
            row = await executor.get(cid)
            new_end = "2027-01-01T23:59:59+02:00"
            url = f"/api/ads/{cid}/ops"
            operation = {"op": "extend", "ends_at": new_end}
            queued = await self.api.post(url, json=operation)
            self.assertEqual(queued.json()["status"], "pending", queued.text)

            await self.db.events.update_one({"id": self.eid}, {"$set": {"spots": 11}})
            event_refusal = await self.api.post(url, json={**operation, "approve": True})
            self.assertEqual(event_refusal.status_code, 409, event_refusal.text)
            self.assertRegex(event_refusal.json()["detail"], r"Бюджет події: 2500(?:\.0)? ₴ за межі 2200(?:\.0)? ₴")

            await self.db.events.update_one({"id": self.eid}, {"$set": {"spots": 20}})
            other = await self.seed("stopped", 0, 0)
            await self.db.ad_campaigns.update_one({"id": other}, {"$set": {"spent_by_month": {"2027-01": 15000}}})
            month_refusal = await self.api.post(url, json={**operation, "approve": True})
            self.assertEqual(month_refusal.status_code, 409, month_refusal.text)
            self.assertRegex(month_refusal.json()["detail"], r"Бюджет за 2027-01: 15500(?:\.0)? ₴ за межі 15000(?:\.0)? ₴")
            after = await self.executor.get(cid)
            self.assertEqual(after["ends_at"], row["ends_at"])
            self.assertFalse(any(x["op"] == "graph" for x in after["ops"][len(row["ops"]):]))

    async def test_telegram_extend_button_retries_partial_update(self):
        response, row = await self.submit()
        self.assertEqual(response.status_code, 200, response.text)
        cid = row["id"]
        await self.executor.operate(cid, {"op": "activate"}, trusted=True, by="vo")
        new_end = (datetime.fromisoformat(row["ends_at"]) + timedelta(days=1)).isoformat()
        operation = {"op": "extend", "ends_at": new_end}
        queued = await self.api.post(f"/api/ads/{cid}/ops", json=operation)
        pending = queued.json()
        delivery = AsyncMock(return_value=True)
        notification_executor = SimpleNamespace(
            graph=SimpleNamespace(dry=False), operate=AsyncMock(return_value=pending),
            get=self.executor.get, event=self.executor.event,
        )
        with patch.object(self.server, "_ads_executor", return_value=notification_executor), patch.object(
            self.server, "send_telegram", delivery,
        ):
            await self.server.ads_operation(cid, operation)
        recipient, text, keyboard = delivery.await_args.args
        self.assertEqual(recipient, "marketer")
        self.assertIn("11.12.2026 о 23:59 за Києвом", text)
        button = keyboard.inline_keyboard[0][0]
        self.assertLessEqual(len(button.callback_data.encode()), 64)
        query = SimpleNamespace(data=button.callback_data, answer=AsyncMock(),
                                message=SimpleNamespace(reply_text=AsyncMock()),
                                edit_message_reply_markup=AsyncMock())
        update = SimpleNamespace(callback_query=query)
        with patch.object(self.server, "_telegram_is_marketer", return_value=False):
            await self.server.telegram_ads_callback(update, None)
        query.answer.assert_awaited_once_with("ця кнопка доступна лише маркетологу")
        self.assertEqual((await self.executor.get(cid))["ends_at"], row["ends_at"])

        simulate = meta_ads.Graph.simulate

        def partial(graph, method, path, args):
            if path == row["meta"]["adset_ids"][1] and "end_time" in args:
                return {"success": False}
            return simulate(graph, method, path, args)

        with patch.object(self.server, "_telegram_is_marketer", return_value=True):
            with patch.object(meta_ads.Graph, "simulate", partial):
                await self.server.telegram_ads_callback(update, None)
            query.message.reply_text.assert_awaited_once()
            self.assertIn("Meta не підтвердила", query.message.reply_text.await_args.args[0])
            query.edit_message_reply_markup.assert_not_awaited()
            failed = await self.executor.get(cid)
            self.assertEqual(failed["ends_at"], row["ends_at"])
            self.assertEqual(failed["ends_at_pending"], new_end)
            self.assertEqual(failed["pending_ops"][0]["id"], pending["request_id"])
            other_event = {**self.event, "id": self.eid + "-candidate"}
            with self.assertRaisesRegex(meta_ads.BudgetExceeded, r"Бюджет за 2026-12: 15500(?:\.0)? ₴ за межі 15000(?:\.0)? ₴"):
                await self.executor.validate_draft_budget(other_event, {**self.plan, "days": 6})

            await self.server.telegram_ads_callback(update, None)
        self.assertIn("показ продовжено", query.message.reply_text.await_args.args[0])
        query.edit_message_reply_markup.assert_awaited_once_with(reply_markup=None)
        after = await self.executor.get(cid)
        self.assertEqual(after["ends_at"], new_end)
        self.assertNotIn("ends_at_pending", after)
        self.assertEqual(after["pending_ops"], [])

    async def test_extend_recovers_with_another_date_after_pending_end_passes(self):
        response, row = await self.submit()
        self.assertEqual(response.status_code, 200, response.text)
        cid = row["id"]
        old_end = datetime.fromisoformat(row["ends_at"])
        await self.db.ad_campaigns.update_one({"id": cid}, {"$set": {
            "ends_at_pending": (old_end + timedelta(days=1)).isoformat(),
        }})
        new_end = (old_end + timedelta(days=3)).isoformat()
        with patch.object(meta_ads, "now", return_value=old_end + timedelta(days=2)):
            approved = await self.api.post(f"/api/ads/{cid}/ops", json={
                "op": "extend", "ends_at": new_end, "approve": True,
            })
        self.assertEqual(approved.status_code, 200, approved.text)
        after = await self.executor.get(cid)
        self.assertEqual(after["ends_at"], new_end)
        self.assertNotIn("ends_at_pending", after)

    async def test_default_and_explicit_direct_without_booking_url(self):
        await self.db.events.update_one({"id": self.eid}, {"$unset": {"booking_url": ""}})
        plans = [dict(self.plan), {**self.plan, "destination": "direct", "objective": "engagement"}]
        plans[0].pop("destination")
        for plan in plans:
            with self.subTest(destination=plan.get("destination")):
                run = await self.draft(plan)
                response = await self.api.post("/api/ads", json={"run_id": run["id"]})
                self.assertEqual(response.status_code, 200, response.text)
                row = response.json()
                self.assertEqual(row["status"], "paused")
                self.assertEqual(row["destination"], "direct")
                self.assertTrue(row["dry_run"])
                calls = [op["args"] for op in row["ops"] if op["op"] == "graph" and op["args"]["method"] == "POST"]
                self.assertTrue(all(call["body"]["status"] == "PAUSED" for call in calls))
                campaign = next(call["body"] for call in calls if call["path"].endswith("/campaigns"))
                self.assertEqual(campaign["objective"], "OUTCOME_ENGAGEMENT")
                groups = [call["body"] for call in calls if call["path"].endswith("/adsets")]
                self.assertEqual(len(groups), 2)
                for group in groups:
                    self.assertEqual(group["destination_type"], "INSTAGRAM_DIRECT")
                    self.assertEqual(group["optimization_goal"], "CONVERSATIONS")
                    self.assertEqual(group["targeting"]["publisher_platforms"], ["instagram"])
                ads = [call["body"] for call in calls if call["path"].endswith("/ads")]
                self.assertEqual(len(ads), 2)
                for ad in ads:
                    data = ad["creative"]["object_story_spec"]["link_data"]
                    self.assertEqual(data["image_hash"], "dry_photo")
                    self.assertNotIn("link", data)
                    self.assertEqual(data["call_to_action"], {
                        "type": "INSTAGRAM_MESSAGE", "value": {"app_destination": "INSTAGRAM_DIRECT"},
                    })

    async def test_custom_audiences_separate_warm_and_new_groups_in_dry_run(self):
        base = self.plan["audiences"][0]
        warm = {**base, "name": "Тепла", "interests": [],
                "custom_audiences": ["SENSA_IG_DM_365D", "SENSA_IG_ENG_180D", "MISSING_WARM"]}
        new = {**base, "name": "Нові люди",
               "exclude_audiences": ["sensa_ig_dm_365d", "VO_IG_ENG_180D", "MISSING_EXCLUSION"]}
        response, _ = await self.submit(destination="direct", audiences=[warm, new])
        self.assertEqual(response.status_code, 200, response.text)
        row = response.json()
        self.assertEqual(row["status"], "paused")
        lookups = [op for op in row["ops"] if op["op"] == "graph"
                   and op["args"]["path"].endswith("/customaudiences")]
        self.assertEqual(len(lookups), 1)
        self.assertEqual(lookups[0]["args"]["method"], "GET")
        directory = {item["name"]: {"id": item["id"]} for item in lookups[0]["result"]["data"]}
        self.assertTrue(all(item["id"].startswith("dry_") for item in directory.values()))
        groups = {op["args"]["body"]["name"]: op["args"]["body"] for op in row["ops"]
                  if op["op"] == "graph" and op["args"]["path"].endswith("/adsets")}
        self.assertEqual(set(groups), {"Тепла", "Нові люди"})
        self.assertTrue(all(group["destination_type"] == "INSTAGRAM_DIRECT" for group in groups.values()))
        self.assertEqual(groups["Тепла"]["targeting"]["custom_audiences"],
                         [directory["SENSA_IG_DM_365D"], directory["SENSA_IG_ENG_180D"]])
        self.assertNotIn("custom_audiences", groups["Нові люди"]["targeting"])
        self.assertCountEqual(groups["Нові люди"]["targeting"]["excluded_custom_audiences"],
                              [directory["SENSA_IG_DM_365D"], directory["SENSA_IG_ENG_180D"], directory["VO_IG_ENG_180D"]])
        self.assertEqual(row["unmatched_custom_audiences"], ["MISSING_WARM", "MISSING_EXCLUSION"])
        message = SimpleNamespace(reply_text=AsyncMock())
        await self.server._telegram_ad_summary(message, row, self.event["title"])
        summary = message.reply_text.await_args.args[0]
        self.assertIn("спеціальні аудиторії: SENSA_IG_DM_365D, SENSA_IG_ENG_180D\n", summary)
        self.assertIn("виключення: SENSA_IG_DM_365D, VO_IG_ENG_180D, SENSA_IG_ENG_180D\n", summary)
        self.assertIn("не знайдено серед спеціальних аудиторій Meta: MISSING_WARM, MISSING_EXCLUSION", summary)

    async def test_custom_audience_lookup_reads_later_pages_without_logging_next_url(self):
        simulate_default = meta_ads.Graph.simulate
        directory_path = "/customaudiences"

        def simulate(graph, method, path, args):
            if not path.endswith(directory_path):
                return simulate_default(graph, method, path, args)
            if not args.get("after"):
                return {"data": [{"id": "1", "name": "SENSA_IG_DM_365D_COPY"}],
                        "paging": {"next": "https://example.invalid/?access_token=secret",
                                   "cursors": {"after": "directory-page-2"}}}
            return {"data": [{"id": "2", "name": "SENSA_IG_DM_365D"}]}

        warm = {**self.plan["audiences"][0], "custom_audiences": ["SENSA_IG_DM_365D"]}
        with patch.object(meta_ads.Graph, "simulate", simulate):
            response, row = await self.submit(audiences=[warm])
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(row["unmatched_custom_audiences"], [])
        lookups = [op for op in row["ops"] if op["op"] == "graph" and op["args"]["path"].endswith(directory_path)]
        self.assertEqual(len(lookups), 2)
        self.assertEqual(lookups[1]["args"]["body"]["after"], "directory-page-2")
        self.assertNotIn("paging", lookups[0]["result"])
        adset = next(op["args"]["body"] for op in row["ops"]
                     if op["op"] == "graph" and op["args"]["path"].endswith("/adsets"))
        self.assertEqual(adset["targeting"]["custom_audiences"], [{"id": "2"}])

    async def test_custom_audience_engagement_windows_cannot_be_mixed(self):
        base = self.plan["audiences"][0]
        warm = {**base, "custom_audiences": ["SENSA_IG_ENG_30D"]}
        new = {**base, "exclude_audiences": ["sensa_ig_eng_180d"]}
        with patch.object(meta_ads.Graph, "request", side_effect=AssertionError("Неочікуваний виклик Meta")):
            response, _ = await self.submit(audiences=[warm, new])
        self.assertEqual(response.status_code, 422, response.text)
        self.assertIn("одне вікно: 30 або 180 днів", response.json()["detail"])

    async def test_unresolved_warm_group_does_not_target_a_broad_audience(self):
        base = self.plan["audiences"][0]
        warm = {**base, "name": "Тепла", "custom_audiences": ["MISSING_WARM"]}
        new = {**base, "name": "Нові люди", "exclude_audiences": ["MISSING_WARM"]}
        response, _ = await self.submit(audiences=[warm, new])
        self.assertEqual(response.status_code, 200, response.text)
        row = response.json()
        adsets = [op["args"]["body"] for op in row["ops"]
                  if op["op"] == "graph" and op["args"]["path"].endswith("/adsets")]
        self.assertEqual([adset["name"] for adset in adsets], ["Нові люди"])
        self.assertEqual(adsets[0]["daily_budget"], 25000)
        self.assertEqual(row["daily_budget"], 250)
        self.assertEqual(row["skipped_audiences"], ["Тепла"])
        message = SimpleNamespace(reply_text=AsyncMock())
        await self.server._telegram_ad_summary(message, row, self.event["title"])
        summary = message.reply_text.await_args.args[0]
        self.assertIn("250.0 ₴ на день", summary)
        self.assertIn("не знайдено серед спеціальних аудиторій Meta: MISSING_WARM", summary)
        self.assertIn("групи без знайдених теплих аудиторій пропущено: Тепла", summary)

        response, row = await self.submit(audiences=[warm])
        self.assertEqual(response.status_code, 422, response.text)
        self.assertIn("MISSING_WARM", response.json()["detail"])
        self.assertEqual(row["unmatched_custom_audiences"], ["MISSING_WARM"])
        self.assertFalse(any(op["op"] == "graph" and op["args"]["method"] == "POST" for op in row["ops"]))

    async def test_campaign_plan_prompt_includes_the_working_custom_audiences(self):
        draft = {**self.plan, "audiences": [
            {**self.plan["audiences"][0], "custom_audiences": ["SENSA_IG_DM_365D"]},
            {**self.plan["audiences"][1], "exclude_audiences": ["SENSA_IG_DM_365D"]},
        ]}
        with (patch.object(self.server, "_llm_text", new=AsyncMock(return_value=json.dumps(draft))) as llm,
              patch.object(self.server, "_event_brief", new=AsyncMock(return_value="Подія"))):
            plan = await self.server._generate_campaign_plan(self.event, "start")
        prompt = llm.await_args.args[1]
        # Вік зводиться до меж Во: тепла група 18–40, нові люди 21–37.
        self.assertEqual(plan["audiences"], [
            {**draft["audiences"][0], "age_min": 19, "age_max": 37},
            {**draft["audiences"][1], "age_min": 19, "age_max": 37, "interest_queries": {}},
        ])
        for name in ("SENSA_IG_ENG_30D", "SENSA_IG_ENG_180D", "SENSA_IG_DM_365D", "SENSA_IG_SAVED_365D",
                     "VO_IG_ENG_180D", "custom_audiences", "exclude_audiences"):
            self.assertIn(name, prompt)
        self.assertIn("одне вікно на всю кампанію", prompt)

    async def test_reels_hook_moves_team_advice_out_of_ad_name(self):
        warning = "У Direct одразу уточніть, що майстер-клас починається о 18:00."
        self.assertEqual(meta_ads.viewer_hook("Напиши в Direct, щоб забронювати місце"), "Напиши в Direct, щоб забронювати місце")
        self.assertFalse(meta_ads.viewer_hook("Підказка для команди", "Підказка для команди"))
        media = {"media_id": "dry_reel_1", "permalink": "https://www.instagram.com/reel/test/", "why": "Про подію"}
        draft = {**self.plan, "hook": warning, "creative_media": media, "photo_creatives": self.plan["creatives"]}
        with (patch.object(self.server, "_llm_text", AsyncMock(return_value=json.dumps(draft))),
              patch.object(self.server, "_event_brief", AsyncMock(return_value="Подія"))):
            plan = await self.server._generate_campaign_plan(self.event, "start", videos=[media])
        self.assertEqual(plan["hook"], "Зустрінемось?")
        self.assertEqual(plan["operator_note"], warning)
        self.assertIn("для команди: " + warning, self.server._render_campaign_plan(plan))

    async def test_interest_type_translation_alternative_and_missing(self):
        audience = {**self.plan["audiences"][0], "interests": ["йога", "вигадка", "невідоме"],
                    "interest_queries": {"вигадка": {"english": "No such interest", "alternative": "Dance"}}}
        original = meta_ads.Graph.simulate

        def catalog(graph, method, path, args):
            if path.endswith("/targetingsearch"):
                data = {"Yoga": [{"type": "work_employers", "id": "bad", "name": "Yoga"},
                                 {"type": "interests", "id": "y", "name": "Yoga (fitness)"}],
                        "Dance": [{"type": "interests", "id": "d", "name": "Dance (art)"}]}
                return {"data": data.get(args["q"], [])}
            return original(graph, method, path, args)

        with patch.object(meta_ads.Graph, "simulate", catalog):
            response, row = await self.submit(audiences=[audience])
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(row["unmatched_interests"], ["невідоме"])
            self.assertIn("вигадка → Dance (art)", " ".join(row["interest_report"]))
            self.assertIn("невідоме", " ".join(row["interest_report"]))
            group = next(op["args"]["body"] for op in row["ops"] if op["args"].get("path", "").endswith("/adsets"))
            self.assertEqual([i["id"] for i in group["targeting"]["flexible_spec"][0]["interests"]], ["y", "d"])
            response, row = await self.submit(audiences=[{**audience, "interests": ["невідоме"]}])
            self.assertEqual(response.status_code, 422, response.text)
            self.assertFalse(any(op["args"].get("method") == "POST" for op in row["ops"]))

    async def test_male_performer_forces_women_cold_group_whatever_the_model_returned(self):
        await self.db.events.update_one({"id": self.eid}, {"$set": {
            "performers": [{"role": "перформер", "gender": "man"}, {"role": "ведуча", "gender": "woman"}]}})
        warm = {**self.plan["audiences"][0], "name": "Тепла", "interests": [],
                "custom_audiences": ["SENSA_IG_DM_365D"], "age_max": 50}
        cold = {**self.plan["audiences"][1], "name": "Нова", "genders": "all", "age_min": 18, "age_max": 45}
        response, row = await self.submit(audiences=[warm, cold])
        self.assertEqual(response.status_code, 200, response.text)
        targets = [op["args"]["body"]["targeting"] for op in row["ops"]
                   if op["op"] == "graph" and op["args"]["path"].endswith("/adsets")]
        # Модель віддала «усі статі» і ширший вік—код звів холодну групу до жінок 19–37.
        self.assertEqual([(t["age_min"], t["age_max"], t.get("genders")) for t in targets],
                         [(19, 37, None), (19, 37, [2])])
        self.assertEqual([a["genders"] for a in row["prepared_audiences"]], ["all", "women"])

    async def test_women_group_is_not_forced_without_male_performer(self):
        await self.db.events.update_one({"id": self.eid}, {"$set": {
            "performers": [{"role": "ведуча", "gender": "woman"}]}})
        response, row = await self.submit()
        self.assertEqual(response.status_code, 200, response.text)
        targets = [op["args"]["body"]["targeting"] for op in row["ops"]
                   if op["op"] == "graph" and op["args"]["path"].endswith("/adsets")]
        self.assertEqual([t.get("genders") for t in targets], [None, None])

    async def test_plan_from_model_gets_women_group_before_vo_sees_it(self):
        await self.db.events.update_one({"id": self.eid}, {"$set": {
            "performers": [{"role": "перформер", "gender": "man"}]}})
        event = await self.db.events.find_one({"id": self.eid})
        draft = {**self.plan, "audiences": [
            {**self.plan["audiences"][0], "name": "Тепла", "interests": [],
             "custom_audiences": ["SENSA_IG_DM_365D"]},
            {**self.plan["audiences"][1], "name": "Нова", "genders": "all", "age_min": 18, "age_max": 45},
        ]}
        llm = AsyncMock(return_value=json.dumps(draft, ensure_ascii=False))
        with (patch.object(self.server, "_llm_text", new=llm),
              patch.object(self.server, "_event_brief", new=AsyncMock(return_value="Подія"))):
            plan = await self.server._generate_campaign_plan(event, "start")
        self.assertEqual([(a["age_min"], a["age_max"], a["genders"]) for a in plan["audiences"]],
                         [(19, 37, "all"), (19, 37, "women")])
        self.assertIn("перформер", llm.await_args.args[1])

    def test_audience_age_and_needs_women_group(self):
        warm = {"custom_audiences": ["SENSA_IG_DM_365D"]}
        for standard in (warm, {}, {"custom_audiences": ["Lookalike"]}, {"age_min": 18, "age_max": 45},
                         {**warm, "age_min": 26, "age_max": 33}):
            self.assertEqual(meta_ads.audience_age(standard), (19, 37))
        self.assertEqual(meta_ads.audience_age({"age_custom": True, "age_min": 25, "age_max": 45}), (25, 45))
        for invalid in ((17, 37), (19, 70), (True, 30), (32, 30), (None, 30)):
            with self.assertRaises(meta_ads.AdsError):
                meta_ads.audience_age({"age_custom": True, "age_min": invalid[0], "age_max": invalid[1]})
        man = {"performers": [{"role": "перформер", "gender": "man"}]}
        self.assertTrue(meta_ads.needs_women_group(man, {}))
        self.assertTrue(meta_ads.needs_women_group({}, {"has_male_performer": True}))
        self.assertFalse(meta_ads.needs_women_group({"performers": []}, {"has_male_performer": None}))
        self.assertFalse(meta_ads.needs_women_group({"performers": [{"role": "ведуча"}]}, {}))

    async def test_link_requires_booking_url_and_unknown_destination_never_calls_graph(self):
        await self.db.events.update_one({"id": self.eid}, {"$unset": {"booking_url": ""}})
        with patch.object(meta_ads.Graph, "request", side_effect=AssertionError("Неочікуваний виклик Meta")):
            response, row = await self.submit()
            self.assertEqual(response.status_code, 422, response.text)
            self.assertIn("booking_url", response.json()["detail"])
            self.assertEqual(row["status"], "failed")
            for value in ("whatsapp", "", None, []):
                with self.subTest(destination=value):
                    response, row = await self.submit(destination=value)
                    self.assertEqual(response.status_code, 422, response.text)
                    self.assertIn("Невідомий destination", response.json()["detail"])
                    self.assertIsNone(row)

    async def test_direct_optimization_refusal_explains_and_never_falls_back(self):
        original = meta_ads.Graph.simulate
        rejection = "Оптимізація CONVERSATIONS недоступна для цього кабінету"

        def simulate(graph, method, path, args):
            if path.endswith("/adsets"):
                self.assertEqual(args["optimization_goal"], "CONVERSATIONS")
                self.assertEqual(args["destination_type"], "INSTAGRAM_DIRECT")
                raise meta_ads.GraphRejected("Meta відхилила запит", 502, rejection)
            return original(graph, method, path, args)

        with patch.object(meta_ads.Graph, "simulate", simulate):
            response, row = await self.submit(destination="direct")
        self.assertEqual(response.status_code, 502)
        self.assertIn(rejection, response.json()["detail"])
        self.assertEqual(row["status"], "failed")
        self.assertEqual(row["meta"]["adset_ids"], [])
        calls = [op["args"] for op in row["ops"] if op["op"] == "graph" and op["args"]["method"] == "POST"]
        self.assertEqual([call["path"].rsplit("/", 1)[-1] for call in calls], ["campaigns", "adsets"])
        self.assertTrue(all(call["body"]["status"] == "PAUSED" for call in calls))

    async def reels_draft(self, choice="dry_reel_1"):
        payload = {**self.plan, "destination": "direct", "hook": "Практика у саду",
                   "creative_media": {"media_id": choice, "permalink": "https://untrusted.example/",
                                      "why": "У дописі показана практика майбутньої події."},
                   "photo_creatives": self.plan["creatives"]}
        payload.pop("creatives")
        async def respond(system, prompt, **kwargs):
            plan = payload if '"creative_media"' in prompt else self.plan
            return json.dumps(plan, ensure_ascii=False)
        llm = AsyncMock(side_effect=respond)
        task_id = "mktg_start_targeting"
        with patch.object(self.server, "_llm_text", llm), patch.object(
            self.server, "_event_brief", AsyncMock(return_value="Подія · практика уваги"),
        ):
            run = await self.server._create_task_run(self.event, "marketing", task_id, {"id": task_id})
        self.assertTrue(llm.await_args.kwargs["claude_only"])
        return run

    def reels_chat(self):
        sends = []

        async def send(text, reply_markup=None, parse_mode=None):
            message = SimpleNamespace(chat_id=42, message_id=len(sends) + 1, reply_text=send)
            sends.append((message, text, reply_markup))
            return message

        get_photo = AsyncMock(return_value=SimpleNamespace(
            download_as_bytearray=AsyncMock(return_value=bytearray(b"qa photo")),
        ))
        context = SimpleNamespace(bot=SimpleNamespace(get_file=get_photo))
        chat = SimpleNamespace(id=42, type="private")
        user = SimpleNamespace(id=42)
        find_user = patch.object(self.server, "_find_user_by_chat", AsyncMock(return_value={"user_id": "marketer"}))
        find_user.start()
        self.addCleanup(find_user.stop)

        async def click(label, sent=None):
            message, _, markup = sends[-1] if sent is None else sent
            button = next(button for row in markup.inline_keyboard for button in row if button.text == label)
            query = SimpleNamespace(data=button.callback_data, message=message, answer=AsyncMock())
            await self.server.telegram_task_run_callback(
                SimpleNamespace(callback_query=query, effective_chat=chat, effective_user=user), context,
            )

        async def say(text=None, *, reply=None, photo=None, change=None):
            message = SimpleNamespace(chat_id=42, text=text, photo=photo, reply_to_message=reply, reply_text=send)
            llm = AsyncMock(return_value=json.dumps(change or {}))
            with patch.object(self.server, "_llm_text", llm):
                await self.server.telegram_text_command(
                    SimpleNamespace(message=message, effective_chat=chat, effective_user=user), context,
                )
            return llm

        return SimpleNamespace(sends=sends, send=send, click=click, say=say, get_photo=get_photo)

    async def notify_reels_draft(self, run, chat):
        async def deliver(user, text, markup):
            self.assertEqual(user, "marketer")
            return await chat.send(text, markup)
        delivery = AsyncMock(side_effect=deliver)
        with patch.object(self.server, "telegram_app", object()), patch.object(
            self.server, "_send_telegram_message", delivery,
        ):
            await self.server._notify_task_run(run, self.event, {"name": "запуск таргетингу"})
        self.assertEqual(delivery.await_count, 1)

    async def test_reels_draft_buttons_and_claude_text_share_validated_changes(self):
        base = self.plan["audiences"][0]
        self.plan["audiences"] = [
            {**base, "name": "Тепла", "interests": [], "custom_audiences": ["SENSA_IG_DM_365D"]},
            {**base, "name": "Нові люди", "exclude_audiences": ["SENSA_IG_DM_365D"]},
        ]
        await self.db.events.update_one({"id": self.eid}, {"$unset": {"booking_url": "", "ad_image_hash_dry": ""}})
        chat = self.reels_chat()
        run = await self.reels_draft()
        media = run["plan"]["creative_media"]
        self.assertEqual(media, {"media_id": "dry_reel_1", "permalink": "https://www.instagram.com/reel/dry_run_1/",
                                 "why": "У дописі показана практика майбутньої події."})
        self.assertNotIn("creatives", run["plan"])
        self.assertNotIn("photo_creatives", run["plan"])
        await self.notify_reels_draft(run, chat)
        original = chat.sends[-1]

        def assert_plan(value):
            _, text, markup = chat.sends[-1]
            self.assertIn(value, text)
            self.assertEqual([button.text for button in markup.inline_keyboard[0]],
                             ["Погодити план", "змінити план"])

        assert_plan(media["permalink"])
        # У телеграм іде коротка версія плану: пояснення вибору Reels лишається в застосунку.
        self.assertNotIn(media["why"], original[1])
        self.assertIn(media["why"], run["output"])
        await chat.click("змінити план")
        self.assertEqual([[button.text for button in row] for row in chat.sends[-1][2].inline_keyboard],
                         [["денний бюджет", "скільки днів"], ["аудиторії", "інший Reels"]])
        await chat.click("денний бюджет")
        llm = await chat.say("450", reply=chat.sends[-1][0], change={"kind": "daily_budget", "value": 450})
        self.assertEqual(json.loads(llm.await_args.args[1])["requested_field"], "daily_budget")
        assert_plan("450")
        await chat.say("постав 400 на день", change={"kind": "daily_budget", "value": 400})
        assert_plan("400")
        with patch.object(self.server, "_telegram_finance_text", AsyncMock(return_value=True)) as finance:
            llm = await chat.say("заплатив 900 за оренду")
            finance.assert_awaited_once()
            llm.assert_not_awaited()
        await chat.click("змінити план")
        await chat.click("скільки днів")
        await chat.say("5", reply=chat.sends[-1][0], change={"kind": "days", "value": 5})
        assert_plan("5 дн")
        await chat.say("крути 6 днів", change={"kind": "days", "value": 6})
        assert_plan("6 дн")

        await chat.click("змінити план")
        await chat.click("інший Reels")
        self.assertIn("https://www.instagram.com/reel/dry_run_2/", chat.sends[-1][1])
        await chat.click("2")
        from_button = (await self.db.task_runs.find_one({"id": run["id"]}))["plan"]["creative_media"]
        assert_plan(from_button["permalink"])
        await chat.click("змінити план")
        await chat.click("інший Reels")
        await chat.click("1")
        await chat.say("візьми попередній рілс", change={"kind": "media", "value": "previous"})
        assert_plan(from_button["permalink"])
        before = await self.db.task_runs.find_one({"id": run["id"]})
        self.assertEqual(before["plan"]["creative_media"], from_button)
        latest = chat.sends[-1]

        await chat.say("може, якось інакше", reply=latest[0])
        self.assertIn("що саме змінити?", chat.sends[-1][1])
        unchanged = await self.db.task_runs.find_one({"id": run["id"]})
        self.assertEqual(unchanged["plan"], before["plan"])
        self.assertEqual(unchanged["ads_revision"], before["ads_revision"])
        await chat.say("зроби 390 на день", reply=chat.sends[-1][0],
                       change={"kind": "daily_budget", "value": 390})
        assert_plan("390")
        await chat.click("змінити план")
        await chat.say("постав 400 на день", reply=chat.sends[-1][0],
                       change={"kind": "daily_budget", "value": 400})
        assert_plan("400")
        before = await self.db.task_runs.find_one({"id": run["id"]})
        latest = chat.sends[-1]
        for request, change, refusal in (
            ("постав 601", {"kind": "daily_budget", "value": 601}, "Денний бюджет"),
            ("постав 550", {"kind": "daily_budget", "value": 550}, "Бюджет події"),
            ("крути 25 днів", {"kind": "days", "value": 25}, "день перед"),
            ("візьми невідомий", {"kind": "media", "value": "not_ours"}, "обери інше відео"),
        ):
            await chat.say(request, reply=latest[0], change=change)
            self.assertIn(refusal, chat.sends[-1][1])
        await self.seed("active", 0, 500)
        await chat.say("постав 401", reply=latest[0], change={"kind": "daily_budget", "value": 401})
        self.assertIn("Бюджет за 2026-12", chat.sends[-1][1])
        await self.db.ad_campaigns.delete_many({"event_id": self.eid + "-other", "status": "active"})
        unchanged = await self.db.task_runs.find_one({"id": run["id"]})
        self.assertEqual(unchanged["plan"], before["plan"])
        self.assertEqual(unchanged["ads_revision"], before["ads_revision"])

        await chat.click("Погодити план", original)
        self.assertIn("план змінився", chat.sends[-1][1])
        self.assertIsNone(await self.db.ad_campaigns.find_one({"run_id": run["id"]}))
        await chat.click("Погодити план", latest)
        self.assertIn("кампанія на паузі", chat.sends[-1][1])
        self.assertIn("Запустити рекламу", [button.text for button in chat.sends[-1][2].inline_keyboard[0]])
        row = await self.db.ad_campaigns.find_one({"run_id": run["id"]})
        self.assertEqual(row["status"], "paused")
        calls = [entry["args"] for entry in row["ops"] if entry["op"] == "graph"]
        self.assertFalse(any(call["path"].endswith("/adimages") for call in calls))
        self.assertNotIn("image_hash", json.dumps(calls))
        ad = next(call["body"] for call in calls if call["path"].endswith("/ads"))
        self.assertEqual(ad["name"], row["plan"]["hook"])
        video = next(entry["result"]["id"] for entry in row["ops"]
                     if entry["args"].get("path", "").endswith("/advideos"))
        self.assertEqual(ad["creative"], {
            "object_id": "261958723675100", "video_id": video,
            "instagram_user_id": "dry_instagram", "source_instagram_media_id": "dry_reel_2",
            "call_to_action": {"type": "INSTAGRAM_MESSAGE", "value": {
                "app_destination": "INSTAGRAM_DIRECT", "link": "https://www.instagram.com/dry_profile/"}},
        })
        groups = {call["body"]["name"]: call["body"]["targeting"] for call in calls
                  if call["path"].endswith("/adsets")}
        warm_ids = groups["Тепла"]["custom_audiences"]
        self.assertEqual(len(warm_ids), 1)
        self.assertEqual(groups["Нові люди"]["excluded_custom_audiences"], warm_ids)
        chat.get_photo.assert_not_awaited()

    async def test_reels_url_fallback_when_profile_reading_fails(self):
        self.plan["destination"] = "direct"
        with patch.object(meta_ads.Graph, "recent_videos", side_effect=meta_ads.AdsError("немає доступу")) as read:
            run = await self.reels_draft()
        chat = self.reels_chat()
        await self.notify_reels_draft(run, chat)
        await chat.click("Погодити план")
        self.assertIn("не вдалося прочитати публікації", chat.sends[-1][1])
        self.assertIn("надішли посилання на reels", chat.sends[-1][1].lower())
        draft = await self.db.task_runs.find_one({"id": run["id"]})
        self.assertEqual(draft["ads_prompt"]["kind"], "reel_url")

        for invalid in ("це не посилання", "https://instagram.com.example.org/reel/DQA_7/",
                        "https://www.instagram.com/p/DQA_7/", "https://www.instagram.com/reel/"):
            llm = await chat.say(invalid, reply=chat.sends[-1][0])
            llm.assert_not_awaited()
            self.assertIn("надішли одне посилання", chat.sends[-1][1])
            unchanged = await self.db.task_runs.find_one({"id": run["id"]})
            self.assertEqual(unchanged["plan"], draft["plan"])
            self.assertEqual(unchanged["ads_revision"], draft["ads_revision"])
            self.assertEqual(unchanged["ads_prompt"]["kind"], "reel_url")
            self.assertIsNone(await self.db.ad_campaigns.find_one({"run_id": run["id"]}))

        permalink = "https://www.instagram.com/reel/DQA_7-a/"
        llm = await chat.say(permalink + "?igsh=dry#share", reply=chat.sends[-1][0])
        llm.assert_not_awaited()
        read.assert_awaited_once()
        self.assertIn("кампанія на паузі · dry-run", chat.sends[-1][1])
        self.assertIn("Запустити рекламу", [button.text for button in chat.sends[-1][2].inline_keyboard[0]])
        row = await self.db.ad_campaigns.find_one({"run_id": run["id"], "status": "paused"})
        selected = row["plan"]["creative_media"]
        self.assertEqual(selected["media_id"], "DQA_7-a")
        self.assertEqual(selected["permalink"], permalink)
        saved = await self.db.task_runs.find_one({"id": run["id"]})
        self.assertEqual(saved["plan"]["creative_media"], selected)
        self.assertNotIn("ads_prompt", saved)
        self.assertNotIn("creative_reel_reason", saved["plan"])
        calls = [entry["args"] for entry in row["ops"] if entry["op"] == "graph"]
        self.assertFalse(any(call["path"].endswith("/adimages") for call in calls))
        creative = next(call["body"]["creative"] for call in calls if call["path"].endswith("/ads"))
        self.assertEqual(creative, {
            "object_id": "261958723675100", "instagram_user_id": "dry_instagram", "instagram_permalink_url": permalink,
            "call_to_action": {"type": "INSTAGRAM_MESSAGE", "value": {
                "app_destination": "INSTAGRAM_DIRECT", "link": "https://www.instagram.com/dry_profile/"}},
        })
        chat.get_photo.assert_not_awaited()

    async def test_reels_url_fallback_without_suitable_candidate(self):
        other = {"media_id": "other", "permalink": "https://www.instagram.com/reel/Other/",
                 "timestamp": self.fixed.isoformat(), "caption": "Інша подія"}
        for videos, reason in (([], "немає придатного відео"), ([other], "немає придатного Reels")):
            with self.subTest(reason=reason), patch.object(meta_ads.Graph, "recent_videos", return_value=videos):
                run = await self.reels_draft(choice=None)
                chat = self.reels_chat()
                await self.notify_reels_draft(run, chat)
                await chat.click("Погодити план")
                self.assertIn(reason, chat.sends[-1][1])
                self.assertIn("надішли посилання на reels", chat.sends[-1][1].lower())
                draft = await self.db.task_runs.find_one({"id": run["id"]})
                self.assertEqual(draft["ads_prompt"]["kind"], "reel_url")

    async def test_ads_api_does_not_use_event_image_while_waiting_for_reels_url(self):
        with patch.object(meta_ads.Graph, "recent_videos", return_value=[]):
            run = await self.reels_draft()
        self.assertEqual(self.event["ad_image_hash_dry"], "dry_photo")
        response = await self.api.post("/api/ads", json={"run_id": run["id"]})
        self.assertEqual(response.status_code, 422)
        self.assertIn("Потрібне посилання на Reels", response.json()["detail"])
        attempt = await self.db.ad_campaigns.find_one({"run_id": run["id"]})
        self.assertEqual(attempt["status"], "failed")
        self.assertFalse(any(op["op"] == "graph" for op in attempt["ops"]))

    async def test_reels_photo_fallback_only_after_meta_rejects_the_supplied_url(self):
        simulate = meta_ads.Graph.simulate

        def reject_reel(graph, method, path, args):
            if path.endswith("/ads"):
                creative = args["creative"]
                if "source_instagram_media_id" in creative:
                    raise meta_ads.GraphRejected("Meta відхилила запит", 502, "захищена музика", code=100)
                if "instagram_permalink_url" in creative:
                    raise meta_ads.GraphRejected("Meta відхилила запит", 502, "публікації немає", code=100)
            return simulate(graph, method, path, args)

        with patch.object(meta_ads.Graph, "simulate", reject_reel):
            chat = self.reels_chat()
            run = await self.reels_draft()
            await self.notify_reels_draft(run, chat)
            await chat.click("Погодити план")
            self.assertIn("захищена музика", chat.sends[-1][1])
            self.assertIn("надішли посилання на reels", chat.sends[-1][1].lower())
            await chat.say("https://instagram.com/reel/DQA_7-a", reply=chat.sends[-1][0])
            self.assertIn("публікації немає", chat.sends[-1][1])
            self.assertIn("надішли фото", chat.sends[-1][1].lower())
            chat.get_photo.assert_not_awaited()
            await chat.say(reply=chat.sends[-1][0], photo=[SimpleNamespace(file_id="qa-photo")])
        row = await self.db.ad_campaigns.find_one({"run_id": run["id"], "status": "paused"})
        self.assertIsNotNone(row)
        self.assertNotIn("creative_media", row["plan"])
        self.assertTrue(any(entry["args"]["path"].endswith("/adimages")
                            for entry in row["ops"] if entry["op"] == "graph"))
        rejected = await self.db.ad_campaigns.find({"run_id": run["id"], "status": "failed"}).to_list(None)
        self.assertEqual(len(rejected), 2)
        for attempt in rejected:
            self.assertFalse(attempt["creation_started"])
            self.assertTrue(any(op["args"]["method"] == "DELETE" and op["result"]["success"]
                                for op in attempt["ops"] if op["op"] == "graph"))

    async def test_reels_rate_limit_does_not_request_a_photo(self):
        simulate = meta_ads.Graph.simulate

        def throttle(graph, method, path, args):
            if path.endswith("/ads"):
                raise meta_ads.GraphRejected("Meta обмежила частоту запитів", 502, "", code=80004)
            return simulate(graph, method, path, args)

        chat = self.reels_chat()
        run = await self.reels_draft()
        await self.notify_reels_draft(run, chat)
        with patch.object(meta_ads.Graph, "simulate", throttle):
            await chat.click("Погодити план")
        self.assertIn("обмежила частоту", chat.sends[-1][1])
        draft = await self.db.task_runs.find_one({"id": run["id"]})
        self.assertEqual(draft["plan"]["creative_media"], run["plan"]["creative_media"])
        self.assertNotIn("ads_prompt", draft)

    async def test_ads_status_reports_granted_and_missing_instagram_basic(self):
        dry = (await self.api.get("/api/admin/ads/status")).json()
        self.assertIsNone(dry["instagram_basic"])
        for permission, expected in (
            ("granted", True), ("declined", False), ("media_allowed", True),
            ("media_denied", False), ("unknown", None),
        ):
            async def request(graph, method, path, args):
                if path == "me/permissions":
                    if permission in ("granted", "declined"):
                        return {"data": [{"permission": "instagram_basic", "status": permission}]}
                    raise meta_ads.GraphRejected("edge недоступний", 502, "", code=100)
                if path.endswith("/media"):
                    if permission == "media_denied":
                        raise meta_ads.GraphRejected("доступ відхилено", 502, "", code=200)
                    if permission == "unknown":
                        raise meta_ads.AdsError("не вдалося зʼєднатися з Meta", 502)
                return graph.simulate(method, path, args)
            with patch.dict(os.environ, {"ADS_DRY_RUN": "0", "META_ACCESS_TOKEN": "fake"}), patch.object(
                meta_ads.Graph, "request", request,
            ):
                response = await self.api.get("/api/admin/ads/status")
            self.assertEqual(response.status_code, 200)
            self.assertTrue(response.json()["token_valid"])
            self.assertIs(response.json()["instagram_basic"], expected)

    async def test_recent_instagram_media_filters_old_posts_and_uses_paging_cursor(self):
        graph = meta_ads.Graph()
        graph.instagram = "42"

        def media(number, age, media_type, permalink=None):
            return {"id": str(number), "timestamp": (self.fixed - timedelta(days=age)).isoformat(),
                    "permalink": permalink or f"https://www.instagram.com/reel/{number}/",
                    "media_type": media_type, "caption": "практика"}

        request = AsyncMock(side_effect=[
            {"data": [media(1, 3, "IMAGE"), media(2, 100, "VIDEO"), media(3, 4, "VIDEO")],
             "paging": {"next": "https://example.org/?secret=ignored", "cursors": {"after": "cursor"}}},
            {"data": [media(4, 5, "VIDEO", "https://another.example/4"),
                      media(5, 2, "VIDEO"), {**media(6, 6, "OTHER"), "media_product_type": "REELS"}]},
        ])
        with patch.object(graph, "request", request):
            candidates = await graph.recent_videos()
        self.assertEqual([item["media_id"] for item in candidates], ["5", "3", "6"])
        self.assertEqual(request.await_args.args[:2], ("GET", "42/media"))
        self.assertEqual(request.await_args.args[2]["after"], "cursor")
        self.assertIn("thumbnail_url", request.await_args.args[2]["fields"])

    async def test_telegram_requests_photo_for_both_routes_and_booking_url_only_for_link(self):
        await self.db.events.update_one({"id": self.eid}, {"$unset": {"booking_url": "", "ad_image_hash_dry": ""}})
        prompt = SimpleNamespace(chat_id=42, message_id=10)
        message = SimpleNamespace(reply_text=AsyncMock(return_value=prompt))
        image = SimpleNamespace(download_as_bytearray=AsyncMock(return_value=bytearray(b"qa image")))
        context = SimpleNamespace(bot=SimpleNamespace(get_file=AsyncMock(return_value=image)))
        photo_reply = SimpleNamespace(
            chat_id=42, reply_to_message=prompt, photo=[SimpleNamespace(file_id="qa-file")],
            reply_text=message.reply_text,
        )
        for destination in ("direct", "link"):
            with self.subTest(destination=destination):
                await self.db.events.update_one({"id": self.eid}, {"$unset": {"ad_image_hash_dry": ""}})
                run = await self.draft({**self.plan, "destination": destination})
                await self.server._telegram_ad_prepare(message, context, run, self.executor)
                self.assertIn("надішли фото", message.reply_text.await_args.args[0])
                with patch.object(self.server, "_telegram_is_marketer", AsyncMock(return_value=True)):
                    self.assertTrue(await self.server._telegram_ads_reply(SimpleNamespace(message=photo_reply), context))
                    text = message.reply_text.await_args.args[0]
                    if destination == "direct":
                        self.assertIn("кампанія на паузі", text)
                        self.assertIn("кнопка: написати", text)
                        self.assertNotIn("facebook_reels", text)
                        self.assertNotIn("надішли посилання", text)
                        self.assertNotIn("booking_url", await self.db.events.find_one({"id": self.eid}))
                    else:
                        self.assertIn("надішли посилання", text)
                        link_reply = SimpleNamespace(
                            chat_id=42, reply_to_message=prompt, text="https://example.org/book",
                            reply_text=message.reply_text,
                        )
                        self.assertTrue(await self.server._telegram_ads_reply(SimpleNamespace(message=link_reply), context))
                        self.assertIn("кампанія на паузі", message.reply_text.await_args.args[0])
                row = await self.db.ad_campaigns.find_one({"run_id": run["id"]})
                self.assertEqual(row["status"], "paused")
        self.assertEqual(context.bot.get_file.await_count, 2)

    async def test_direct_new_ad_reuses_destination_without_booking_url(self):
        await self.db.events.update_one({"id": self.eid}, {"$unset": {"booking_url": ""}})
        response, row = await self.submit(destination="direct")
        self.assertEqual(response.status_code, 200, response.text)
        result = await self.executor.operate(row["id"], {
            "op": "new_ad", "adset_id": row["meta"]["adset_ids"][0], "creative": self.plan["creatives"][0],
        }, trusted=True)
        self.assertEqual(result["op"], "new_ad")
        updated = await self.executor.get(row["id"])
        self.assertEqual(len(updated["meta"]["ad_ids"]), 3)

    async def reels_campaign(self):
        """Кампанія з Reels у dry-run: по одному оголошенню в кожній із двох груп."""
        await self.db.events.update_one({"id": self.eid}, {"$unset": {"booking_url": ""}})
        plan = {**self.plan, "destination": "direct", "hook": "Практика у саду",
                "creative_media": {"media_id": "dry_reel_1", "why": "У дописі практика події.",
                                   "permalink": "https://www.instagram.com/reel/dry_run_1/"}}
        plan.pop("creatives")
        run = await self.draft(plan)
        response = await self.api.post("/api/ads", json={"run_id": run["id"]})
        self.assertEqual(response.status_code, 200, response.text)
        row = await self.db.ad_campaigns.find_one({"run_id": run["id"]})
        self.assertEqual(len(row["meta"]["ad_ids"]), 2)
        self.assertEqual([item["adset_id"] for item in row["meta"]["ads"]], row["meta"]["adset_ids"])
        return row

    async def test_second_reels_ad_joins_existing_group_and_shows_separately(self):
        row = await self.reels_campaign()
        cid, group = row["id"], row["meta"]["adset_ids"][0]
        link = "https://www.instagram.com/reel/DgOther7-a/"

        # Без іншого Reels операція не має сенсу: текст береться з того самого допису.
        empty = await self.api.post(f"/api/ads/{cid}/ops",
                                    json={"op": "new_ad", "approve": True, "adset_id": group})
        self.assertEqual(empty.status_code, 422, empty.text)
        self.assertIn("reel_url", empty.json()["detail"])
        self.assertNotIn("опублікованого допису", empty.json()["detail"])

        same = await self.api.post(f"/api/ads/{cid}/ops", json={
            "op": "new_ad", "approve": True, "adset_id": group, "media_id": "dry_reel_1"})
        self.assertEqual(same.status_code, 422, same.text)
        self.assertIn("уже стоїть у кампанії", same.json()["detail"])

        foreign = await self.api.post(f"/api/ads/{cid}/ops", json={
            "op": "new_ad", "approve": True, "adset_id": "not_ours", "reel_url": link})
        self.assertEqual(foreign.status_code, 422, foreign.text)
        self.assertIn("Група не належить", foreign.json()["detail"])

        added = await self.api.post(f"/api/ads/{cid}/ops", json={
            "op": "new_ad", "approve": True, "adset_id": group, "reel_url": link})
        self.assertEqual(added.status_code, 200, added.text)
        self.assertEqual(added.json()["op"], "new_ad")

        updated = await self.executor.get(cid)
        self.assertEqual(len(updated["meta"]["ad_ids"]), 3)
        inside = [item for item in updated["meta"]["ads"] if item["adset_id"] == group]
        self.assertEqual([item["permalink"] for item in inside],
                         ["https://www.instagram.com/reel/dry_run_1/", link])
        self.assertEqual(len({item["name"] for item in inside}), 2)

        body = next(entry["args"]["body"] for entry in reversed(updated["ops"])
                    if entry["op"] == "graph" and entry["args"]["path"].endswith("/ads"))
        self.assertEqual(body["adset_id"], group)
        self.assertEqual(body["status"], "PAUSED")
        self.assertEqual(body["creative"]["call_to_action"], {
            "type": "INSTAGRAM_MESSAGE", "value": {"app_destination": "INSTAGRAM_DIRECT",
                                                   "link": "https://www.instagram.com/dry_profile/"}})
        self.assertEqual(body["creative"]["instagram_permalink_url"], link)
        self.assertNotIn("object_story_spec", body["creative"])
        self.assertIn("DgOther7-a", body["name"])

        detail = (await self.api.get("/api/ads/" + cid)).json()
        update = SimpleNamespace(message=SimpleNamespace(reply_text=AsyncMock()))
        with patch.object(self.server, "_telegram_is_marketer", AsyncMock(return_value=True)):
            await self.server._ads_show_report(update.message, self.executor, await self.executor.get(cid))
        card = update.message.reply_text.await_args.args[0]
        self.assertIn("Практика у саду: — ₴", card)
        self.assertIn("Практика у саду · DgOther7-a: — ₴", card)
        first, second = detail["adset_stats"]
        self.assertEqual([ad["ad_id"] for ad in first["ads"]], [item["id"] for item in inside])
        self.assertEqual([ad["permalink"] for ad in first["ads"]],
                         ["https://www.instagram.com/reel/dry_run_1/", link])
        self.assertTrue(all(ad["spend"] == 0 for ad in first["ads"]))
        self.assertNotIn("ads", second)

    async def test_second_reels_ad_waits_for_approval_and_keeps_chosen_reel(self):
        row = await self.reels_campaign()
        cid, group = row["id"], row["meta"]["adset_ids"][1]
        await self.executor.operate(cid, {"op": "activate"}, trusted=True, by="vo")
        operation = {"op": "new_ad", "adset_id": group, "media_id": "dry_reel_2", "why": "перевіряємо кадр"}
        pending = await self.api.post(f"/api/ads/{cid}/ops", json=operation)
        self.assertEqual(pending.status_code, 200, pending.text)
        self.assertEqual(pending.json()["status"], "pending")
        waiting = await self.executor.get(cid)
        self.assertEqual(len(waiting["meta"]["ad_ids"]), 2)
        saved = waiting["pending_ops"][0]["operation"]["creative_media"]
        self.assertEqual(saved["permalink"], "https://www.instagram.com/reel/dry_run_2/")

        with patch.object(meta_ads.Graph, "recent_videos",
                          side_effect=AssertionError("повторне читання профілю після погодження")):
            await self.executor.operate(cid, {}, by="vo", trusted=True,
                                        approval_id=pending.json()["request_id"])
        approved = await self.executor.get(cid)
        self.assertEqual(len(approved["meta"]["ad_ids"]), 3)
        self.assertEqual(approved["pending_ops"], [])
        self.assertEqual([item["media_id"] for item in approved["meta"]["ads"]
                          if item["adset_id"] == group], ["dry_reel_1", "dry_reel_2"])

    async def test_telegram_button_adds_second_reel_to_campaign_without_ad_map(self):
        row = await self.reels_campaign()
        cid, group = row["id"], row["meta"]["adset_ids"][0]
        await self.executor.operate(cid, {"op": "activate"}, trusted=True, by="vo")
        # Кампанії до AD-011 не знають, у якій групі стоїть оголошення.
        await self.db.ad_campaigns.update_one({"id": cid}, {"$unset": {"meta.ads": ""}})
        pending = await self.api.post(f"/api/ads/{cid}/ops", json={
            "op": "new_ad", "adset_id": group, "reel_url": "https://www.instagram.com/reel/DgOther7-a/"})
        self.assertEqual(pending.status_code, 200, pending.text)
        request_id = pending.json()["request_id"]

        message = SimpleNamespace(reply_text=AsyncMock())
        query = SimpleNamespace(data=f"ad:do:{request_id}", message=message,
                                answer=AsyncMock(), edit_message_reply_markup=AsyncMock())
        with patch.object(self.server, "_telegram_is_marketer", AsyncMock(return_value=True)):
            await self.server.telegram_ads_callback(
                SimpleNamespace(callback_query=query, effective_chat=SimpleNamespace(id=42, type="private"),
                                effective_user=SimpleNamespace(id=42)), None)
        self.assertEqual(message.reply_text.await_args.args[0], "зроблено")

        updated = await self.executor.get(cid)
        self.assertEqual(len(updated["meta"]["ad_ids"]), 3)
        self.assertEqual([item["adset_id"] for item in updated["meta"]["ads"]],
                         row["meta"]["adset_ids"] + [group])
        detail = (await self.api.get("/api/ads/" + cid)).json()
        self.assertEqual(len(detail["adset_stats"][0]["ads"]), 2)

    async def test_photo_campaign_still_takes_a_second_ad_without_a_reel(self):
        response, row = await self.submit()
        self.assertEqual(response.status_code, 200, response.text)
        result = await self.executor.operate(row["id"], {
            "op": "new_ad", "adset_id": row["meta"]["adset_ids"][0], "creative": self.plan["creatives"][0],
        }, trusted=True)
        self.assertEqual(result["op"], "new_ad")
        updated = await self.executor.get(row["id"])
        self.assertEqual(len(updated["meta"]["ad_ids"]), 3)
        self.assertEqual(len([item for item in updated["meta"]["ads"]
                              if item["adset_id"] == row["meta"]["adset_ids"][0]]), 2)

    async def test_stop_report_uses_route_insights_and_preserves_bookings(self):
        action_type = meta_ads.CONVERSATION_STARTED
        for destination, fields, insights, expected in (
            ("direct", "actions,cost_per_action_type", {
                "actions": [{"action_type": "link_click", "value": "30"}, {"action_type": action_type, "value": "3"}],
                "cost_per_action_type": [{"action_type": action_type, "value": "5.10"}],
            }, "розпочаті розмови 3 · ціна розмови 5.10 ₴"),
            ("link", "inline_link_clicks,cost_per_inline_link_click", {
                "inline_link_clicks": "5", "cost_per_inline_link_click": "3.06", "clicks": "12",
            }, "кліки за посиланням 5 · ціна кліку 3.06 ₴"),
        ):
            with self.subTest(destination=destination):
                response, row = await self.submit(destination=destination)
                self.assertEqual(response.status_code, 200, response.text)
                report = {"title": self.event["title"], "reason": "тестова автозупинка", "added": 2}
                await self.db.ad_campaigns.update_one({"id": row["id"]}, {"$set": {"auto_stop": report}})
                report_row = await self.executor.get(row["id"])
                if destination == "link":
                    report_row.pop("destination")
                request = AsyncMock(return_value={"data": [{**insights, "spend": "15.30"}]})
                deliver = AsyncMock(return_value=False)
                with patch.object(self.executor.graph, "request", request), patch.object(self.server, "send_telegram", deliver):
                    await self.server._ads_deliver_stop_report(self.executor, report_row, tokenless_dry_run=True)
                self.assertEqual(request.await_count, 2)
                self.assertTrue(all(fields in call.args[2]["fields"] for call in request.await_args_list))
                saved = (await self.executor.get(row["id"]))["auto_stop"]
                self.assertIn(expected, saved["message"])
                self.assertIn("додалося броней 2", saved["message"])

    async def watch(self, hours, impressions=0, ads=(), account=1, delivered=True, status=None):
        """Одна перевірка показу через hours годин після запуску; повертає надіслані тексти."""
        async def request(method, path, args):
            self.assertEqual(method, "GET")
            if isinstance(status, Exception):
                raise status
            if path.endswith("/insights"):
                return {"data": [{"impressions": str(impressions)}] if impressions else []}
            if path.endswith("/ads"):
                return {"data": list(ads)}
            return {"account_status": account}

        executor = self.server.meta_ads.Executor(
            self.db, await self.server.get_settings(), None, self.server._ads_fill_state,
            clock=lambda: self.fixed + timedelta(hours=hours))
        executor.graph = SimpleNamespace(dry=False, account="act_1", request=AsyncMock(side_effect=request))
        deliver = AsyncMock(return_value=delivered)
        with patch.object(self.server, "_ads_executor", AsyncMock(return_value=executor)), \
             patch.object(self.server, "telegram_app", object()), \
             patch.object(self.server, "send_telegram", deliver):
            await self.server._ads_delivery_watch()
        self.requests = executor.graph.request.await_count
        return [call.args[1] for call in deliver.await_args_list]

    async def watched_campaign(self):
        response, row = await self.submit(destination="direct")
        self.assertEqual(response.status_code, 200, response.text)
        await self.executor.operate(row["id"], {"op": "activate"}, by="vo", trusted=True)
        state = (await self.api.get(f"/api/ads/{row['id']}/delivery")).json()
        self.assertEqual((state["impressions"], state["ads"]), (0, []))
        self.assertEqual(state["watch"]["since"], self.fixed.isoformat())
        await self.db.ad_campaigns.update_one({"id": row["id"]}, {"$set": {"dry_run": False}})
        return row["id"]

    async def watch_state(self, cid):
        return (await self.db.ad_campaigns.find_one({"id": cid}))["delivery_watch"]

    async def test_delivery_watch_reports_first_impressions_once(self):
        cid = await self.watched_campaign()
        review = [{"id": "a1", "effective_status": "PENDING_REVIEW"}, {"id": "a2", "effective_status": "ACTIVE"}]
        self.assertEqual(await self.watch(1, ads=review), [])
        # Частіше ніж раз на 15 хвилин Meta не питаємо.
        self.assertEqual(await self.watch(1.1, impressions=3, ads=review), [])
        self.assertEqual(self.requests, 0)
        # Телеграм не прийняв: повідомлення повториться.
        self.assertEqual(len(await self.watch(2, impressions=3, ads=review, delivered=False)), 1)
        sent = await self.watch(3, impressions=3, ads=review)
        self.assertEqual(len(sent), 1)
        self.assertIn("покази пішли", sent[0])
        # Друге оголошення ще на перевірці: стежимо, але про покази не повторюємо.
        self.assertFalse((await self.watch_state(cid)).get("done"))
        rejected = [{**review[0], "effective_status": "DISAPPROVED", "adset": {"name": "нові"},
                     "ad_review_feedback": {"global": {"Adult <content>": "Причина <1>"}}}, review[1]]
        sent = await self.watch(4, impressions=9, ads=rejected)
        self.assertEqual(len(sent), 1)
        self.assertIn("нові: Причина &lt;1&gt;", sent[0])
        self.assertIn("решта оголошень", sent[0])
        self.assertTrue((await self.watch_state(cid))["done"])
        self.assertEqual(await self.watch(30, impressions=0), [])
        self.assertEqual(self.requests, 0)

    async def test_delivery_watch_warns_after_twelve_hours_and_survives_meta_errors(self):
        cid = await self.watched_campaign()
        active = [{"id": "a1", "effective_status": "ACTIVE"}]
        self.assertEqual(await self.watch(11.5, ads=active), [])
        self.assertEqual(await self.watch(12, ads=active, status=meta_ads.AdsError("немає звʼязку", 502)), [])
        sent = await self.watch(12.5, ads=active, account=3)
        self.assertEqual(len(sent), 1)
        self.assertIn("за 12 годин жодного показу. у кабінеті є неоплачений борг", sent[0])
        self.assertEqual(await self.watch(14, ads=active), [])
        # Запізнілі покази теж повідомляємо.
        self.assertIn("покази пішли", (await self.watch(15, impressions=1, ads=active))[0])
        self.assertTrue((await self.watch_state(cid))["done"])

    async def test_delivery_watch_ignores_paused_and_old_campaigns(self):
        cid = await self.watched_campaign()
        await self.db.ad_campaigns.update_one({"id": cid}, {"$set": {"status": "paused"}})
        self.assertEqual(await self.watch(13), [])
        self.assertEqual(self.requests, 0)
        await self.db.ad_campaigns.update_one({"id": cid}, {"$set": {"status": "active"}, "$unset": {"delivery_watch": ""}})
        self.assertEqual(await self.watch(13), [])
        self.assertEqual(self.requests, 0)

    async def test_delivery_watch_says_rejection_instead_of_late_warning(self):
        await self.watched_campaign()
        ads = [{"id": "a1", "effective_status": "DISAPPROVED"}]
        sent = await self.watch(13, ads=ads)
        self.assertEqual(len(sent), 1)
        self.assertIn("причину Meta не назвала", sent[0])
        self.assertEqual(await self.watch(14, ads=ads), [])

    async def launch_setup(self):
        """КАДЛ поруч із тестовою подією; сьогодні 07.12 і для Meta, і для списку подій."""
        today = patch.object(self.server, "_today_kyiv", return_value="2026-12-07")
        today.start()
        self.addCleanup(today.stop)
        kadl = {"id": self.eid + "-other", "date": "2026-12-19", "price": 1500, "spots": 16, "title": "КАДЛ",
                "altegio_booked_count": 6}
        await self.db.events.insert_one(dict(kadl))
        self.addAsyncCleanup(self.db.events.delete_many, {"id": kadl["id"]})
        await self.db.ad_campaigns.delete_many({"event_id": kadl["id"]})
        await self.db.events.update_one({"id": self.eid}, {"$set": {"title": "ЧАЮВАННЯ + НІДРА"}})
        return kadl, self.reels_chat()

    def launch_llm(self, **overrides):
        plan = {**self.plan, "destination": "direct", "hook": "Обійми без поспіху", "daily_budget": 300,
                "creative_media": {"media_id": "dry_reel_1", "permalink": "x", "why": "Про цю практику."},
                "photo_creatives": self.plan["creatives"], **overrides}
        plan.pop("creatives")
        return AsyncMock(return_value="```json\n" + json.dumps(plan, ensure_ascii=False) + "\n```")

    async def say(self, chat, text, llm, reply=None):
        message = SimpleNamespace(chat_id=42, text=text, photo=None, reply_to_message=reply, reply_text=chat.send)
        user = SimpleNamespace(id=42)
        with patch.object(self.server, "_llm_text", llm), patch.object(
            self.server, "_event_brief", AsyncMock(return_value="Подія"),
        ):
            await self.server.telegram_text_command(SimpleNamespace(
                message=message, effective_user=user, effective_chat=SimpleNamespace(id=42, type="private"),
            ), None)

    async def press(self, chat, button, llm=None):
        query = SimpleNamespace(data=button.callback_data, answer=AsyncMock(), edit_message_reply_markup=AsyncMock(),
                                message=SimpleNamespace(chat_id=42, message_id=1, reply_text=chat.send, reply_markup=None))
        update = SimpleNamespace(callback_query=query, effective_user=SimpleNamespace(id=42),
                                 effective_chat=SimpleNamespace(id=42, type="private"))
        handler = (self.server.telegram_ads_callback if button.callback_data.startswith("ad:")
                   else self.server.telegram_task_run_callback)
        with patch.object(self.server, "_llm_text", llm or AsyncMock(side_effect=AssertionError("зайвий виклик"))), \
             patch.object(self.server, "_event_brief", AsyncMock(return_value="Подія")):
            await handler(update, None)

    async def test_launch_text_builds_a_plan_for_the_named_event_and_reaches_meta(self):
        kadl, chat = await self.launch_setup()
        # Два старі плани іншої події раніше перехоплювали це прохання як правку.
        for number in (1, 2):
            run = await self.draft({**self.plan, "destination": "direct"})
            await self.db.task_runs.update_one({"id": run["id"]}, {"$set": {
                "ads_revision": 0, "ads_plan_message": {"chat_id": 42, "message_id": 900 + number}}})
        stale = await self.draft({**self.plan, "destination": "direct", "days": 30})
        await self.db.task_runs.update_one({"id": stale["id"]}, {"$set": {
            "ads_revision": 0, "event_id": kadl["id"], "created_at": self.fixed.isoformat()}})

        llm = self.launch_llm()
        await self.say(chat, "запусти рекламу на кадл", llm)
        llm.assert_awaited_once()
        self.assertIn("складаю план", chat.sends[0][1])
        _, text, markup = chat.sends[-1]
        self.assertIn("«КАДЛ»", text)
        self.assertEqual((await self.db.task_runs.find_one({"id": stale["id"]}))["status"], "superseded")
        fresh = await self.db.task_runs.find_one({"event_id": kadl["id"], "status": "draft"})
        await self.db.task_runs.update_one({"id": fresh["id"]}, {"$set": {"created_at": self.fixed.isoformat()}})

        # Повторне прохання показує той самий план і не витрачає ще один виклик моделі.
        await self.say(chat, "запусти рекламу на кадл", llm)
        llm.assert_awaited_once()

        await self.press(chat, chat.sends[-1][2].inline_keyboard[0][0])
        self.assertIn("збираю кампанію", chat.sends[-2][1])
        row = await self.db.ad_campaigns.find_one({"run_id": fresh["id"]})
        self.assertEqual(row["status"], "paused")
        start = chat.sends[-1][2].inline_keyboard[0][0]
        self.assertEqual(start.text, "Запустити рекламу")
        await self.press(chat, start)
        self.assertIn("рекламу увімкнено", chat.sends[-1][1])
        self.assertIn("напишу, коли підуть перші покази", chat.sends[-1][1])
        self.assertEqual((await self.db.ad_campaigns.find_one({"id": row["id"]}))["status"], "active")

        await self.say(chat, "запусти рекламу на кадл", llm)
        self.assertIn("вже крутиться", chat.sends[-1][1])
        llm.assert_awaited_once()

    async def test_launch_passes_requested_budget_and_asks_when_event_is_unclear(self):
        _, chat = await self.launch_setup()
        llm = self.launch_llm()
        await self.say(chat, "запусти рекламу", llm)
        llm.assert_not_awaited()
        labels = [row[0].text for row in chat.sends[-1][2].inline_keyboard]
        self.assertEqual(labels, ["КАДЛ · 19.12 · вільно 10", "ЧАЮВАННЯ + НІДРА · 23.12 · вільно 20"])
        self.assertTrue(all(len(row[0].callback_data.encode()) <= 64 for row in chat.sends[-1][2].inline_keyboard))
        await self.press(chat, chat.sends[-1][2].inline_keyboard[0][0], llm)
        self.assertIn("«КАДЛ»", chat.sends[-1][1])
        await self.say(chat, "запусти рекламу на нідру, 300 грн на день", llm)
        self.assertIn("300 грн на день", llm.await_args.args[1])
        self.assertIn("«ЧАЮВАННЯ + НІДРА»", chat.sends[-1][1])

    async def test_launch_text_is_not_confused_with_expenses_or_refusals(self):
        launch = self.server._is_ads_launch_text
        for text in ("запусти рекламу на кадл", "Запускай таргет на нідру", "зроби рекламу для кадлу", "рекламуй кадл"):
            self.assertTrue(launch(text), text)
        for text in ("заплатив за рекламу 500", "реклама 1200", "не запускай рекламу", "реклама",
                     "запуск реклами 500 грн", "постав 400 на день", "запустив рекламу за 300"):
            self.assertFalse(launch(text), text)

    async def test_ads_menu_drops_past_campaigns_and_offers_upcoming_events(self):
        _, chat = await self.launch_setup()
        response, row = await self.submit()
        self.assertEqual(response.status_code, 200, response.text)
        await self.db.ad_campaigns.update_one({"id": row["id"]}, {"$set": {
            "ends_at": (self.fixed - timedelta(days=1)).isoformat()}})
        update = SimpleNamespace(message=SimpleNamespace(reply_text=chat.send),
                                 effective_user=SimpleNamespace(id=42), effective_chat=SimpleNamespace(id=42, type="private"))
        await self.server.telegram_ads_command(update, None)
        self.assertEqual(len(chat.sends), 1)
        self.assertIn("Немає активних", chat.sends[0][1])
        await self.press(chat, self.ad018_button(chat, "＋ Нова реклама"))
        self.assertIn("вільно 10", chat.sends[-1][2].inline_keyboard[0][0].text)
        self.assertEqual(len(chat.sends[-1][2].inline_keyboard), 3)
        self.assertEqual((await self.executor.get(row["id"]))["status"], "stopped")
        self.assertEqual((await self.db.task_runs.find_one({"id": row["run_id"]}))["status"], "superseded")

    async def test_outdated_plan_button_builds_a_new_plan(self):
        kadl, chat = await self.launch_setup()
        run = await self.draft({**self.plan, "destination": "direct", "days": 30})
        await self.db.task_runs.update_one({"id": run["id"]}, {"$set": {
            "ads_revision": 0, "event_id": kadl["id"], "task_id": "mktg_start_targeting"}})
        await self.press(chat, SimpleNamespace(callback_data=f"run:ok-0:{run['id']}"), self.launch_llm())
        self.assertIn("уже не вміщається", chat.sends[0][1])
        self.assertIn("«КАДЛ»", chat.sends[-1][1])
        self.assertEqual((await self.db.task_runs.find_one({"id": run["id"]}))["status"], "superseded")

    async def test_archived_campaign_can_be_cancelled_and_other_refusals_are_explained(self):
        _, chat = await self.launch_setup()
        for subcode, status, answer in ((meta_ads.META_ARCHIVED_SUBCODE, "stopped", "кампанію скасовано"),
                                        (33, "paused", "пояснення Meta")):
            with self.subTest(subcode=subcode):
                _, row = await self.submit()
                error = meta_ads.GraphRejected("Meta відхилила запит (HTTP 400, код 100)", 502, "пояснення Meta",
                                               code=100, subcode=subcode)
                with patch.object(meta_ads.Graph, "request", AsyncMock(side_effect=error)):
                    await self.press(chat, SimpleNamespace(callback_data=f"ad:cancel:{row['id']}"))
                self.assertIn(answer, chat.sends[-1][1])
                self.assertEqual((await self.executor.get(row["id"]))["status"], status)

    async def test_model_json_is_read_inside_markdown(self):
        read = self.server._ads_llm_json
        self.assertEqual(read('```json\n[{"op": "nothing"}]\n```'), [{"op": "nothing"}])
        self.assertEqual(read('ось правка: {"kind": "days", "value": 5}.'), {"kind": "days", "value": 5})
        for broken in (None, "", "немає", "{зламано"):
            self.assertIsNone(read(broken))

    async def test_bot_changes_audiences_and_they_reach_meta(self):
        await self.db.events.update_one({"id": self.eid}, {"$set": {
            "performers": [{"role": "перформер", "gender": "man"}]}})
        self.event["performers"] = [{"role": "перформер", "gender": "man"}]
        base = self.plan["audiences"][0]
        self.plan["audiences"] = [
            {**base, "name": "Тепла", "interests": [], "custom_audiences": ["SENSA_IG_DM_365D"]},
            {**base, "name": "Нові люди", "exclude_audiences": ["SENSA_IG_DM_365D"]},
        ]
        chat = self.reels_chat()
        run = await self.reels_draft()
        self.assertEqual([(a["age_min"], a["age_max"], a["genders"]) for a in run["plan"]["audiences"]],
                         [(19, 37, "all"), (19, 37, "women")])
        await self.notify_reels_draft(run, chat)

        async def audiences():
            return (await self.db.task_runs.find_one({"id": run["id"]}))["plan"]["audiences"]

        await chat.click("змінити план")
        await chat.click("аудиторії")
        self.assertIn("1. Тепла: 19–37, усі", chat.sends[-1][1])
        llm = await chat.say("вік 25–45, радіус 25", reply=chat.sends[-1][0], change={"kind": "audiences", "value": {
            "update": [{"index": i, "age_min": 25, "age_max": 45, "radius_km": 25} for i in (0, 1)]}})
        sent = json.loads(llm.await_args.args[1])
        self.assertEqual((sent["requested_field"], [a["warm"] for a in sent["audiences"]]), ("audiences", [True, False]))
        self.assertEqual([(a["age_min"], a["age_max"], a["geo"]) for a in await audiences()],
                         [(25, 45, "Львів + 25 км")] * 2)
        self.assertIn("25–45", chat.sends[-1][1])

        # Пряме прохання про стать головніше за правило жіночої групи; вік із попередньої правки лишається.
        await chat.say("нові люди всі, і додай танці", change={"kind": "audiences", "value": {"update": [{
            "index": 1, "genders": "all", "interests": ["йога", "танці"],
            "interest_queries": {"танці": {"english": "Dance", "alternative": "Contemporary dance"}}}]}})
        await chat.say("додай саму теплу за збереженнями", change={"kind": "audiences", "value": {
            "add": [{"name": "Зберігали", "custom_audiences": ["SENSA_IG_SAVED_365D"]}]}})
        groups = await audiences()
        self.assertEqual((groups[1]["genders"], groups[1]["interests"]), ("all", ["йога", "танці"]))
        self.assertEqual(groups[1]["exclude_audiences"], ["SENSA_IG_DM_365D", "SENSA_IG_SAVED_365D"])
        self.assertEqual((groups[2]["age_min"], groups[2]["age_max"]), (19, 37))
        latest = chat.sends[-1]

        for value, refusal in (
            ({"update": [{"index": 0, "age_min": 12}]}, "18–65"),
            ({"update": [{"index": 9, "genders": "men"}]}, "такої групи"),
            ({"update": [{"index": 1, "interests": []}]}, "потрібен хоча б один інтерес"),
            ({"update": [{"index": 0, "radius_km": 80}]}, "30 км"),
            ({"update": [{"index": 0, "custom_audiences": ["ALL_UKRAINE"]}]}, "Невідомі теплі"),
            ({"update": [{"index": 0, "budget": 5}]}, "можна змінити вік"),
            ({"remove": [0, 1, 2]}, "від 1 до 4"),
            ({"remove": 1}, "не зрозумів"),
        ):
            await chat.say("правка", reply=latest[0], change={"kind": "audiences", "value": value})
            self.assertIn(refusal, chat.sends[-1][1])
        self.assertEqual(await audiences(), groups)

        await chat.say("прибери останню", change={"kind": "audiences", "value": {"remove": [2]}})
        await chat.click("Погодити план")
        row = await self.db.ad_campaigns.find_one({"run_id": run["id"]})
        self.assertEqual(row["status"], "paused", chat.sends[-1][1])
        targets = [op["args"]["body"]["targeting"] for op in row["ops"]
                   if op["op"] == "graph" and op["args"]["path"].endswith("/adsets")]
        self.assertEqual([(t["age_min"], t["age_max"], t.get("genders")) for t in targets], [(25, 45, None)] * 2)
        self.assertEqual(targets[0]["geo_locations"]["cities"][0]["radius"], 25)
        self.assertEqual(len(targets[1]["flexible_spec"][0]["interests"]), 2)
        self.assertEqual(len(targets[1]["excluded_custom_audiences"]), 1)

    def test_edit_without_reply_goes_to_named_or_latest_plan(self):
        drafts = [{"event_title": "КАДЛ", "ads_plan_message": {"message_id": 5}},
                  {"event_title": "ЧАЮВАННЯ + НІДРА", "ads_plan_message": {"message_id": 9}}]
        pick = self.server._ads_current_draft
        self.assertEqual(pick(drafts, "вік 19–37")[0]["event_title"], "ЧАЮВАННЯ + НІДРА")
        self.assertEqual(pick(drafts, "для кадлу вік 25–35")[0]["event_title"], "КАДЛ")
        drafts[0]["ads_prompt"] = {"message_id": 12}
        self.assertEqual(pick(drafts, "вік 19–37")[0]["event_title"], "КАДЛ")

    async def test_broken_plan_json_is_requested_once_more(self):
        good = json.dumps(self.plan, ensure_ascii=False)
        for replies, calls in (([good[:200], good], 2), ([good[:200], "немає"], 2), ([good], 1)):
            llm = AsyncMock(side_effect=replies)
            with patch.object(self.server, "_llm_text", llm), patch.object(
                self.server, "_event_brief", AsyncMock(return_value="Подія"),
            ):
                plan = await self.server._generate_campaign_plan(self.event, "start")
            self.assertEqual(llm.await_count, calls)
            self.assertEqual(bool(plan), replies[-1] == good)

    async def test_rejected_reel_offers_other_videos_and_is_not_chosen_again(self):
        simulate = meta_ads.Graph.simulate
        reason = "Допис містить захищену музику."

        def reject_event_reel(graph, method, path, args):
            if path.endswith("/ads") and args["creative"].get("source_instagram_media_id") == "dry_reel_1":
                raise meta_ads.GraphRejected("Meta відхилила запит", 502, reason, code=100)
            return simulate(graph, method, path, args)

        chat = self.reels_chat()
        run = await self.reels_draft()
        await self.notify_reels_draft(run, chat)
        with patch.object(meta_ads.Graph, "simulate", reject_event_reel):
            await chat.click("Погодити план")
            _, text, markup = chat.sends[-1]
            self.assertIn("захищену музику", text)
            self.assertIn("https://www.instagram.com/reel/dry_run_2/", text)
            self.assertNotIn("dry_run_1", text)
            self.assertEqual(len(markup.inline_keyboard), 1)
            label = markup.inline_keyboard[0][0].text
            self.assertIn("Практика уваги і руху", label)
            await chat.click(label)
            self.assertIn("dry_run_2", chat.sends[-1][1])
            await chat.click("Погодити план")
        self.assertIn("кампанія на паузі", chat.sends[-1][1])

        self.assertEqual(await self.server._ads_rejected_reels(True), {"dry_run_1"})
        again = await self.reels_draft()
        self.assertEqual([item["media_id"] for item in again["ads_media_candidates"]], ["dry_reel_2"])
        self.assertNotIn("creative_media", again["plan"])

    async def test_reel_choice_puts_event_videos_first_and_accepts_link_without_reply(self):
        chat = self.reels_chat()
        run = await self.reels_draft()
        stamp = self.fixed.isoformat()
        run["ads_media_candidates"] = [
            {"media_id": "1", "permalink": "https://www.instagram.com/reel/A/", "timestamp": stamp, "caption": "шибарі"},
            {"media_id": "2", "permalink": "https://www.instagram.com/reel/B/", "timestamp": stamp, "caption": "кадл—вечір обіймів"},
        ]
        message = await chat.send("план")
        await self.server._ask_for_ad_reel(message, run, "КАДЛ", "причина")
        first = chat.sends[-1][2].inline_keyboard[0][0]
        self.assertIn("кадл", first.text)
        self.assertTrue(first.callback_data.startswith("run:pick1-"))
        llm = await chat.say("https://www.instagram.com/reel/DQA_7-a/")
        llm.assert_not_awaited()
        self.assertIn("кампанія на паузі", chat.sends[-1][1])

    async def test_reel_with_event_runs_as_separate_ad_with_the_same_video(self):
        simulate = meta_ads.Graph.simulate
        reason = "Дописи в Instagram, які містять подію, не можна використовувати для реклами. Виберіть інший допис."

        def reject_event_reel(graph, method, path, args):
            if path.endswith("/ads") and "source_instagram_media_id" in args["creative"]:
                raise meta_ads.GraphRejected("Meta відхилила запит", 502, reason, code=100)
            if args.get("fields") == "caption":
                return {"caption": "текст допису"}
            return simulate(graph, method, path, args)

        self.plan["audiences"] = [dict(self.plan["audiences"][0], name=name) for name in ("Перша", "Друга")]
        chat = self.reels_chat()
        run = await self.reels_draft()
        await self.notify_reels_draft(run, chat)
        with patch.object(meta_ads.Graph, "simulate", reject_event_reel):
            await chat.click("Погодити план")
        self.assertIn("кампанія на паузі", chat.sends[-1][1])
        self.assertIn("dry_run_1", chat.sends[-1][1])
        row = await self.db.ad_campaigns.find_one({"run_id": run["id"]})
        self.assertEqual((row["status"], len(row["meta"]["ad_ids"])), ("paused", 2))
        calls = [op for op in row["ops"] if op["op"] == "graph"]
        video = next(op["result"]["id"] for op in calls if op["args"]["path"].endswith("/advideos"))
        ads = [op["args"]["body"]["creative"] for op in calls if op["args"]["path"].endswith("/ads")]
        # Перша спроба—сам допис, далі обидві групи беруть окреме оголошення.
        self.assertIn("source_instagram_media_id", ads.pop(0))
        self.assertEqual(len(ads), 2)
        for creative in ads:
            data = creative["object_story_spec"]["video_data"]
            self.assertEqual((data["video_id"], data["message"]), (video, "текст допису"))
            self.assertEqual(data["call_to_action"]["type"], "INSTAGRAM_MESSAGE")
        self.assertFalse(any(op["args"]["method"] == "DELETE" for op in calls))

        # Попередня відмова через подію не виключає відео з наступних планів.
        await self.db.ad_campaigns.update_one({"id": row["id"]}, {
            "$set": {"status": "failed", "meta.ad_ids": []},
            "$push": {"ops": {"op": "create", "error": "Meta відхилила публікацію. " + reason}}})
        self.assertEqual(await self.server._ads_rejected_reels(True), set())

    async def test_interests_missing_in_catalog_get_the_closest_real_one(self):
        catalog = {
            "Meditation": ["Meditations (philosophy)", "Opera (music)"],
            "Contemporary dance": ["Contemporary dance (dance)", "Ballet (dance)"],
            "Massage": ["Stone massage (massage therapy)", "Spas (personal care)"],
            "Stone massage": ["Stone massage (massage therapy)"],
            "Spa": ["Spas (personal care)", "Spa, Belgium (place)", "Spain (place)"],
            "масаж": ["Massachusetts"],
        }

        async def call(method, path, args):
            return {"data": [{"type": "interests", "id": name, "name": name} for name in catalog.get(args["q"], [])]}

        audience = {"interests": ["усвідомленість", "контактна імпровізація", "масаж", "спа", "вигадка"],
                    "interest_queries": {
                        "усвідомленість": {"english": "Mindfulness", "alternative": "Yoga"},
                        "контактна імпровізація": {"english": "Contact improvisation", "alternative": "Dance"},
                        "масаж": {"english": "Massage", "alternative": "Spa"}, "спа": {"english": "Spa"}}}
        found, missing, report = await meta_ads.resolve_interests(call, "act_1", audience, {})
        self.assertEqual([item["name"] for item in found], [
            "Meditations (philosophy)", "Contemporary dance (dance)", "Stone massage (massage therapy)",
            "Spas (personal care)"])
        self.assertEqual(missing, ["вигадка"])
        self.assertIn("усвідомленість → Meditations (philosophy)", report)

    def ad018_button(self, chat, label):
        return next(b for line in chat.sends[-1][2].inline_keyboard for b in line if b.text == label)

    async def test_ad018_report(self):
        from xml.etree import ElementTree
        row = await self.ad017_campaign()
        row["prepared_audiences"] = [{"name": "жінки 19–37"}, {"name": "загальна"}]
        row["destination"] = "direct"
        row["meta"]["ads"][0]["name"] = "Reels «Обійми»"
        row["meta"]["ads"][1]["name"] = "Reels з події"
        await self.db.events.update_one({"id": self.eid}, {"$set": {"title": "КАДЛ", "altegio_booked_count": 6}})
        def data(spend, count):
            return {"spend": str(spend), "actions": [{"action_type": meta_ads.CONVERSATION_STARTED,
                                                     "value": str(count)}]}
        stats = {"campaign": {"total": data(420, 15), "yesterday": data(120, 4)}}
        for key, ids in (("adsets", row["meta"]["adset_ids"]), ("ads", row["meta"]["ad_ids"])):
            stats[key] = {gid: {"total": entry} for gid, entry in zip(ids, [data(180, 10), data(240, 5)])}
        suggestion = [{"op": "set_daily_budget", "daily_budget": 200, "adset_id": row["meta"]["adset_ids"][1],
                       "why": "У жіночій групі розмова коштує 18 ₴, у загальній—48 ₴. Пропоную зменшити бюджет загальної групи до 200 ₴ на день."}]
        message = SimpleNamespace(reply_text=AsyncMock())
        with patch.object(self.server, "_ads_review_stats", AsyncMock(return_value=stats)), patch.object(
                self.server, "_llm_text", AsyncMock(return_value=json.dumps(suggestion))) as llm:
            await self.server._ads_show_report(message, self.executor, row)
            call = message.reply_text.await_args
            self.assertEqual(call.kwargs["parse_mode"], "HTML")
            report = call.args[0]
            print(report)
            self.assertIn("ціна розмови 28 ₴", report)
            self.assertIn("броні 6 з 20 місць · 30%", report)
            self.assertIn("<blockquote expandable>", report)
            self.assertIn("Головне.", report)
            self.assertIn("застосувати пропозицію", str(call.kwargs["reply_markup"]))
            stats["ads"].update({str(i): {"total": data(20, 1)} for i in range(250)})
            row = await self.executor.get(row["id"])
            row["meta"]["ads"].extend({"id": str(i), "name": f"{i} <&> 🎥"} for i in range(250))
            pages, _, _ = await self.server._ads_campaign_report(self.executor, row)
            self.assertGreater(len(pages), 1)
            for page in [report] + pages:
                self.assertLessEqual(len(page), 4096)
                root = ElementTree.fromstring("<root>" + page.replace(" expandable>", ' expandable="">') + "</root>")
                self.assertTrue(all(e.tag in ("root", "b", "i", "pre", "blockquote") for e in root.iter()))
                for table in root.iter("pre"):
                    self.assertLessEqual(max(map(len, table.text.splitlines())), 34)
            self.assertIn("249 &lt;&amp;&gt;", pages[-1])
            llm.assert_awaited_once()
            row["report_review"]["at"] = (self.fixed - timedelta(hours=12)).isoformat()
            llm.return_value = None
            pages, buttons, _ = await self.server._ads_campaign_report(self.executor, row)
            self.assertEqual(llm.await_count, 2)
            self.assertNotIn("Головне", pages[0])
            self.assertNotIn("пропозицію", str(buttons))

    async def test_ad018_change(self):
        row = await self.ad017_campaign()
        chat = self.reels_chat()
        first, second = row["meta"]["adset_ids"]
        edits = [{"op": "set_daily_budget", "daily_budget": 200, "adset_id": first},
                 {"op": "pause_adset", "adset_id": second}]
        with patch.object(meta_ads.Graph, "request", AsyncMock(return_value={"success": True})) as graph:
            await self.press(chat, SimpleNamespace(callback_data="ad:edit:" + row["id"]))
            self.assertEqual(len(chat.sends[-1][2].inline_keyboard), 4)
            self.ad018_button(chat, "Додати оголошення")
            await chat.say("жінкам 200, загальну вимкни", reply=chat.sends[-1][0], change=edits)
            self.assertIn("250 → 200", chat.sends[-1][1])
            self.assertIn("500 → 200", chat.sends[-1][1])
            self.assertIn("вимкнено", chat.sends[-1][1])
            apply = self.ad018_button(chat, "застосувати")
            with patch.object(self.server, "_telegram_is_marketer", AsyncMock(return_value=False)):
                await self.press(chat, apply)
            graph.assert_not_awaited()
            await self.press(chat, apply)
            self.assertIn("Готово. Meta прийняла зміни о 12:00", chat.sends[-1][1])
            await self.press(chat, apply)
            self.assertEqual([c.args for c in graph.await_args_list],
                             [("POST", second, {"status": "PAUSED"}), ("POST", first, {"daily_budget": 20000})])
        current = await self.executor.get(row["id"])
        self.assertEqual(current["adset_cents"], [20000, 25000])
        self.assertEqual(current["paused_targets"], [second])

    async def test_ad018_suggestion_voice_and_cancel(self):
        row = await self.ad017_campaign()
        chat = self.reels_chat()
        proposal = [{"op": "set_daily_budget", "daily_budget": 400, "why": "Зменшити до 400 ₴."}]
        with patch.object(self.server, "_ads_review_proposal", AsyncMock(return_value=(proposal, []))):
            await self.server._ads_daily_reviews(self.fixed.replace(hour=21))
            self.assertNotIn("daily_review", await self.executor.get(row["id"]))
            await self.server._ads_daily_reviews(self.fixed.replace(hour=22))
        current = await self.executor.get(row["id"])
        self.assertIn("статистика тимчасово недоступна", current["daily_review"]["message"])
        self.assertEqual(current["daily_budget"], 500)
        with patch.object(meta_ads.Graph, "request", AsyncMock()) as graph:
            await self.press(chat, SimpleNamespace(callback_data="ad:suggest:" + current["report_review"]["id"]))
            self.assertIn("500 → 400", chat.sends[-1][1])
            old = self.ad018_button(chat, "застосувати")
            await self.press(chat, self.ad018_button(chat, "ще змінити"))
            file = SimpleNamespace(download_as_bytearray=AsyncMock(return_value=b"qa"))
            message = SimpleNamespace(chat_id=42, voice=SimpleNamespace(get_file=AsyncMock(return_value=file)),
                                      reply_to_message=chat.sends[-1][0], reply_text=chat.send)
            update = SimpleNamespace(message=message, effective_user=SimpleNamespace(id=42),
                                     effective_chat=SimpleNamespace(id=42, type="private"))
            with patch.object(self.server, "_transcribe_audio", AsyncMock(return_value="бюджет 350")), patch.object(
                    self.server, "_llm_text", AsyncMock(return_value='[{"op":"set_daily_budget","daily_budget":350}]')):
                await self.server.telegram_voice_entry(update, None)
            self.assertIn("500 → 350", chat.sends[-1][1])
            await self.press(chat, self.ad018_button(chat, "скасувати"))
            await self.press(chat, old)
            graph.assert_not_awaited()
        for item in ({"op": "set_daily_budget", "daily_budget": 50000},
                     {"op": "set_daily_budget", "daily_budget": 350, "age_min": 18},
                     {"op": "pause_adset", "adset_id": "other"}):
            with self.assertRaises(meta_ads.AdsError):
                await self.server._ads_preview(message, self.executor, current, [item])

    async def test_ad018_retry_requires_same_split(self):
        row = await self.ad017_campaign()
        cid = row["id"]
        chat = self.reels_chat()
        first, second = row["meta"]["adset_ids"]
        message = SimpleNamespace(reply_text=chat.send)

        async def confirm(a, b):
            ops = [{"op": "set_daily_budget", "adset_id": group, "daily_budget": amount}
                   for group, amount in ((first, a), (second, b))]
            await self.server._ads_preview(message, self.executor, await self.executor.get(cid), ops)
            await self.press(chat, self.ad018_button(chat, "застосувати"))

        with patch.object(meta_ads.Graph, "request", AsyncMock(side_effect=[
            {"success": True}, meta_ads.AdsError("Втрачена відповідь Meta", 502),
            {"success": True}, {"success": True},
        ])) as graph:
            await confirm(300, 200)
            self.assertIn("Втрачена відповідь Meta", chat.sends[-1][1])
            self.assertEqual(graph.await_args_list[0].args, ("POST", second, {"daily_budget": 20000}))
            await confirm(200, 300)
            self.assertIn("повтор погодженого розподілу", chat.sends[-1][1])
            with self.assertRaises(meta_ads.AdsError):
                await self.executor.operate(cid, {"op": "set_daily_budget", "daily_budget": 500}, trusted=True)
            self.assertEqual(graph.await_count, 2)
            await confirm(300, 200)
            self.assertEqual(graph.await_count, 4)
        current = await self.executor.get(cid)
        self.assertNotIn("budget_pending", current)
        self.assertNotIn("budget_pending_cents", current)
        self.assertEqual(current["adset_cents"], [30000, 20000])

    async def test_ad018_fields_and_stale_confirmation(self):
        row = await self.ad017_campaign()
        chat = self.reels_chat()
        cid = row["id"]
        group = row["meta"]["adset_ids"][0]
        for field, text, change, expected in (
            ("budget", "350", {"op": "set_daily_budget", "daily_budget": 350}, "500 → 350"),
            ("disable", "першу", {"op": "pause_adset", "adset_id": group}, "вимкнено"),
            ("dates", "до 11.12", {"op": "extend", "ends_at": "2026-12-11T21:00:00+02:00"}, "11.12 21:00"),
            ("media", "новий текст", {"op": "new_ad", "adset_id": group, "creative": {
                "hook": "Вечір", "headline": "Сад", "primary_text": "Тут & зараз", "cta": "забронювати"}},
             "Тут &amp; зараз"),
            ("audience", "першій 290", {"op": "set_daily_budget", "daily_budget": 290, "adset_id": group}, "250 → 290"),
        ):
            await self.press(chat, SimpleNamespace(callback_data=f"ad:{field}:{cid}"))
            await chat.say(text, change=[change])
            self.assertIn(expected, chat.sends[-1][1])
        apply = self.ad018_button(chat, "застосувати")
        await self.executor.operate(cid, {"op": "pause_campaign"}, trusted=True)
        with patch.object(meta_ads.Graph, "request", AsyncMock()) as graph:
            await self.press(chat, apply)
            self.assertIn("Онови звіт", chat.sends[-1][1])
            graph.assert_not_awaited()


    async def legacy_review(self, row, proposal, day):
        # Старі погодження AD-003 досі доступні з надісланих раніше повідомлень.
        return [await self.executor.operate(row["id"], {**op, "review_id": f"{day}:{i}"},
                                            review_version=row.get("control_version", 0))
                for i, op in enumerate(proposal)]


    async def ad017_campaign(self, active=True, **options):
        response, row = await self.submit(**options)
        self.assertEqual(response.status_code, 200)
        if active:
            await self.executor.operate(row["id"], {"op": "activate"}, by="vo", trusted=True)
        return await self.executor.get(row["id"])

    async def test_ad017_stop_deleted_manual(self):
        row = await self.ad017_campaign()
        await self.db.events.delete_one({"id": self.eid})
        for op, status in [("pause_campaign", "paused"), ("stop_campaign", "stopped")]:
            result = await self.executor.operate(row["id"], {"op": op}, by="vo", trusted=True)
            self.assertEqual(result["status"], status)

    async def test_ad017_stop_deleted_and_cancelled_reports(self):
        for deleted in (False, True):
            with self.subTest(deleted=deleted):
                await self.db.events.update_one({"id": self.eid}, {"$set": {"cancelled": False}})
                row = await self.ad017_campaign(days=1)
                if deleted:
                    await self.db.events.delete_one({"id": self.eid})
                else:
                    await self.db.events.update_one({"id": self.eid}, {"$set": {"cancelled": True}})
                await self.server._ads_stop_eligible(self.executor)
                self.assertEqual((await self.executor.get(row["id"]))["status"], "stopped")
                with patch.object(self.server, "send_telegram", AsyncMock(return_value=True)) as send:
                    await self.server._ads_deliver_stop_reports(self.executor, False)
                    self.assertIn("видалено" if deleted else "скасовано", send.await_args.args[1])

    async def test_ad017_stop_cancelled_no_launch_or_resume(self):
        _, chat = await self.launch_setup()
        for resume in (False, True):
            await self.db.events.update_one({"id": self.eid}, {"$set": {"cancelled": False}})
            row = await self.ad017_campaign(active=resume)
            cid = row["id"]
            if resume:
                await self.executor.operate(cid, {"op": "pause_campaign"}, trusted=True)
            await self.db.events.update_one({"id": self.eid}, {"$set": {"cancelled": True}})
            with patch.object(self.server, "_decide_ad_task_run", AsyncMock(return_value={"ok": True})), \
                    patch.object(meta_ads.Graph, "request", AsyncMock(return_value={"success": True})) as request:
                with self.subTest(resume=resume, via="bot"):
                    await self.press(chat, SimpleNamespace(callback_data=f"ad:{'resume' if resume else 'start'}:{cid}"))
                    self.assertIn("скасовано", chat.sends[-1][1])
                with self.subTest(resume=resume, via="api"):
                    result = await self.api.post(f"/api/ads/{cid}/ops", json={"op": "activate", "approve": True})
                    self.assertEqual(result.status_code, 409)
                request.assert_not_awaited()

    async def test_ad017_stop_needs_confirmation(self):
        row = await self.ad017_campaign()
        for op in ("pause_campaign", "stop_campaign"):
            for reply in ({}, {"success": False}):
                with self.subTest(op=op, reply=reply), patch.object(
                    self.executor.graph, "request", AsyncMock(side_effect=[reply, {"status": "ACTIVE"}])
                ) as graph:
                    with self.assertRaises(meta_ads.AdsError):
                        await self.executor.operate(row["id"], {"op": op}, trusted=True)
                    self.assertEqual(graph.await_args.args[0], "GET")
                    self.assertEqual((await self.executor.get(row["id"]))["status"], "active")
        await self.db.events.update_one({"id": self.eid}, {"$set": {"altegio_booked_count": 16}})
        with patch.object(self.executor.graph, "request", AsyncMock(side_effect=[{}, {"status": "PAUSED"}])) as graph:
            await self.server._ads_stop_eligible(self.executor)
            self.assertEqual(graph.await_count, 2)
        self.assertEqual((await self.executor.get(row["id"]))["status"], "stopped")
        with patch.object(self.server, "send_telegram", AsyncMock(return_value=True)) as send:
            await self.server._ads_deliver_stop_reports(self.executor, False)
            send.assert_awaited_once()

    async def test_ad017_stop_alert_then_recovery(self):
        row = await self.ad017_campaign()
        await self.db.events.update_one({"id": self.eid}, {"$set": {"altegio_booked_count": 16}})
        with patch.object(self.server, "send_telegram", AsyncMock(return_value=True)) as send:
            with patch.object(meta_ads.Graph, "request", AsyncMock(side_effect=meta_ads.AdsError("timeout", 502))):
                for minute in (0, 10, 11, 12):
                    with patch.object(meta_ads, "now", return_value=self.fixed + timedelta(minutes=minute)):
                        await self.server._ads_stop_eligible(await self.server._ads_executor())
                        self.assertEqual(send.await_count, int(minute > 10))
            self.assertIn("Ads Manager", send.await_args.args[1])
            self.assertEqual((await self.executor.get(row["id"]))["status"], "active")
            await self.server._ads_stop_eligible(self.executor)
            for _ in range(2):
                await self.server._ads_deliver_stop_reports(self.executor, False)
            self.assertEqual(send.await_count, 2)
            self.assertIn("зупинена", send.await_args.args[1])

    async def test_ad017_stop_legacy_and_bad_neighbor(self):
        bad = await self.ad017_campaign(days=1)
        good = await self.ad017_campaign(days=1)
        await self.db.ad_campaigns.update_one({"id": bad["id"]}, {"$unset": {"meta.campaign_id": ""}})
        await self.db.ad_campaigns.update_one({"id": good["id"]}, {"$unset": {
            "fill_at_start": "", "booked_at_start": "", "spent_total": ""}})
        await self.db.events.update_one({"id": self.eid}, {"$set": {"altegio_booked_count": 16}})
        await self.server._ads_stop_eligible(self.executor)
        self.assertEqual((await self.executor.get(good["id"]))["status"], "stopped")
        with patch.object(self.server, "send_telegram", AsyncMock(return_value=True)) as send:
            await self.server._ads_deliver_stop_reports(self.executor, False)
            send.assert_awaited_once()

    async def test_ad017_stop_cancel_during_preparation(self):
        row = await self.ad017_campaign(active=False)
        async def cancel_during_setup(method, path, args):
            if path == row["meta"]["ad_ids"][-1]:
                await self.db.events.update_one({"id": self.eid}, {"$set": {"cancelled": True}})
            return self.executor.graph.simulate(method, path, args)
        with patch.object(self.executor.graph, "request", side_effect=cancel_during_setup) as graph:
            with self.assertRaisesRegex(meta_ads.AdsError, "скасовано"):
                await self.executor.operate(row["id"], {"op": "activate"}, trusted=True)
            self.assertNotIn(row["meta"]["campaign_id"], [call.args[1] for call in graph.await_args_list])
        self.assertEqual((await self.executor.get(row["id"]))["status"], "paused")

    async def test_ad017_money_preserve_spend(self):
        row = await self.ad017_campaign()
        await self.db.ad_campaigns.update_one({"id": row["id"]}, {"$set": {
            "spent_total": 123, "spent_by_month": {"2026-12": 93, "2026-11": 30}}})
        # Ізольований двійник, жодної можливості звернутися до Meta.
        self.executor.graph = SimpleNamespace(dry=False, request=AsyncMock(side_effect=[
            {"data": []}, {"data": [{}]}, {"data": [{"spend": "130"}]}, {"data": []}]))
        for expected in (123, 130):
            with self.subTest(total=expected):
                await self.executor.stats(row)
                saved = await self.db.ad_campaigns.find_one({"id": row["id"]})
                self.assertEqual(saved["spent_total"], expected)
                self.assertEqual(saved["spent_by_month"], {"2026-12": 93, "2026-11": 30})

    async def test_ad017_money_group_confirmation_and_reserve(self):
        row = await self.ad017_campaign()
        cid = row["id"]
        for reply in ({"success": False}, {}):
            with self.subTest(reply=reply), patch.object(self.executor.graph, "request", AsyncMock(
                side_effect=[{"success": True}, reply, {"daily_budget": "25000"}])):
                with self.assertRaises(meta_ads.AdsError):
                    await self.executor.operate(cid, {"op": "set_daily_budget", "daily_budget": 300}, trusted=True)
                saved = await self.executor.get(cid)
                self.assertEqual((saved["daily_budget"], saved["budget_pending"]), (500, 300))
                with self.assertRaises(meta_ads.BudgetExceeded):
                    await self.executor.validate_draft_budget(self.event, {**self.plan, "daily_budget": 400})
        with patch.object(self.executor.graph, "request", AsyncMock(
                side_effect=[{"success": True}, {}, {"daily_budget": "15000"}])) as request:
            await self.executor.operate(cid, {"op": "set_daily_budget", "daily_budget": 300}, trusted=True)
            self.assertEqual(request.await_args.args[:2], ("GET", row["meta"]["adset_ids"][1]))
        self.assertNotIn("budget_pending", await self.executor.get(cid))

    async def test_ad017_money_budget_message_and_old_buttons(self):
        row = await self.ad017_campaign()
        cid = row["id"]
        notify = AsyncMock(return_value=True)
        other = {"id": "other", "operation": {"op": "stop_campaign"}}
        await self.db.ad_campaigns.update_one({"id": cid}, {"$push": {"pending_ops": other}})
        with patch.object(self.executor, "notify", notify), patch.object(
            self.executor, "graph", SimpleNamespace(dry=False, request=AsyncMock())), patch.object(
            self.executor, "limits", AsyncMock()), patch.object(
            self.executor, "edit_snapshot", AsyncMock(return_value="verified")) as snapshot:
            queued = await self.executor.change(row, {"op": "set_daily_budget", "daily_budget": 550}, "claude", False)
            snapshot.assert_awaited_once()
        for value in ("500", "550"):
            with self.subTest(value=value):
                self.assertIn(value, notify.await_args.args[1])
        await self.executor.operate(cid, {"op": "set_daily_budget", "daily_budget": 300}, trusted=True)
        self.assertEqual((await self.executor.get(cid))["pending_ops"], [other])
        with self.assertRaises(meta_ads.AdsError):
            await self.executor.operate(cid, {}, trusted=True, approval_id=queued["request_id"])

    async def test_ad017_money_lost_activation_menu_and_retry(self):
        _, chat = await self.launch_setup()
        row = await self.ad017_campaign(active=False)
        cid, target = row["id"], row["meta"]["campaign_id"]

        async def lost(method, path, args):
            if path == target:
                raise meta_ads.AdsError("обрив", 502)
            return self.executor.graph.simulate(method, path, args)

        with patch.object(self.executor.graph, "request", side_effect=lost):
            with self.assertRaises(meta_ads.AdsError):
                await self.executor.operate(cid, {"op": "activate"}, trusted=True)
        pending = await self.executor.get(cid)
        self.assertTrue(pending["activation_pending"])
        update = SimpleNamespace(message=SimpleNamespace(reply_text=chat.send),
                                 effective_user=SimpleNamespace(id=42), effective_chat=SimpleNamespace(id=42, type="private"))
        await self.server.telegram_ads_command(update, None)
        with self.subTest(stage="menu"):
            self.assertIn("не підтверджено", chat.sends[0][1])
        with self.subTest(stage="watch"):
            self.assertEqual(pending["delivery_watch"]["since"], self.fixed.isoformat())
        with patch.object(self.executor.graph, "request", AsyncMock(return_value={"status": "ACTIVE"})) as graph:
            await self.executor.operate(cid, {"op": "activate"}, trusted=True)
            self.assertEqual([c.args[:2] for c in graph.await_args_list], [("GET", target)])
        confirmed = await self.executor.get(cid)
        self.assertFalse(confirmed["activation_pending"])
        self.assertEqual(confirmed["delivery_watch"]["since"], self.fixed.isoformat())

    async def test_ad017_money_activation_requires_ack(self):
        row = await self.ad017_campaign(active=False)
        target = row["meta"]["campaign_id"]
        async def ambiguous(method, path, args):
            if path == target:
                return {}
            return self.executor.graph.simulate(method, path, args)
        with patch.object(self.executor.graph, "request", side_effect=ambiguous) as graph:
            for _ in range(2):
                graph.reset_mock()
                with self.assertRaises(meta_ads.AdsError):
                    await self.executor.operate(row["id"], {"op": "activate"}, trusted=True)
            self.assertEqual([c.args[:2] for c in graph.await_args_list], [("GET", target)])
        with patch.object(self.executor.graph, "request", AsyncMock(side_effect=[
            {"status": "PAUSED"}, {"success": True}])) as graph:
            await self.executor.operate(row["id"], {"op": "activate"}, trusted=True)
            self.assertEqual([c.args[:2] for c in graph.await_args_list], [("GET", target), ("POST", target)])

    async def test_ad017_sync_api_closed_plan(self):
        row = await self.ad017_campaign(active=False)
        for status in ("superseded", "approved", "declined", "rejected", "done"):
            with self.subTest(status=status):
                await self.db.task_runs.update_one({"id": row["run_id"]}, {"$set": {"status": status}})
                with patch.object(meta_ads.Graph, "request", AsyncMock(return_value={"success": True})) as graph:
                    reply = await self.api.post(f"/api/ads/{row['id']}/ops", json={"op": "activate", "approve": True})
                    self.assertEqual(reply.status_code, 409)
                    graph.assert_not_awaited()
        self.assertEqual((await self.executor.get(row["id"]))["status"], "paused")

    async def test_ad017_sync_daily_changed_while_waiting(self):
        row = await self.ad017_campaign()
        cid = row["id"]
        async def manual(*args):
            await self.executor.operate(cid, {"op": "set_daily_budget", "daily_budget": 450}, by="vo", trusted=True)
            return [{"op": "set_daily_budget", "daily_budget": 350, "why": "тест"},
                    {"op": "pause_ad", "ad_id": row["meta"]["ad_ids"][0], "why": "тест"}], []
        with patch.object(self.server, "_ads_review_proposal", side_effect=manual):
            result = await self.server._ads_review_campaign(self.executor, cid, self.fixed.date(), send_report=False)
        current = await self.executor.get(cid)
        self.assertEqual(current["daily_budget"], 450)
        self.assertFalse(current.get("paused_targets"))
        self.assertIn("кампанію змінено", result["message"])

    async def test_ad017_sync_review_approval_after_manual_change(self):
        row = await self.ad017_campaign()
        cid = row["id"]
        proposal = [{"op": "set_daily_budget", "daily_budget": 550, "why": "тест"}]
        approval = (await self.legacy_review(row, proposal, self.fixed.date()))[0]["request_id"]

        await self.executor.operate(cid, {"op": "pause_ad", "ad_id": row["meta"]["ad_ids"][0]}, trusted=True)
        with self.assertRaises(meta_ads.AdsError):
            await self.executor.operate(cid, {}, by="vo", trusted=True, approval_id=approval)
        self.assertEqual((await self.executor.get(cid))["daily_budget"], 500)

    async def test_ad017_sync_extra_ad_after_lost_reply(self):
        for reels in (False, True):
            with self.subTest(reels=reels):
                row = await self.reels_campaign() if reels else await self.ad017_campaign(days=1)
                cid, group = row["id"], row["meta"]["adset_ids"][0]
                if reels:
                    await self.executor.operate(cid, {"op": "activate"}, trusted=True)
                data = {"media_id": "dry_reel_2"} if reels else {"creative": self.plan["creatives"][0]}
                op = {"op": "new_ad", "adset_id": group, **data}
                approval = (await self.executor.operate(cid, op))["request_id"]
                ads, reads = [], []
                async def remote(method, path, args):
                    if method == "POST" and path.endswith("/ads"):
                        ads.append({"id": "created", "name": args["name"], "adset_id": group})
                        raise meta_ads.AdsError("обрив", 502)
                    if method == "GET" and path == group + "/ads":
                        reads.append(path)
                        return {"data": [{"id": "other", "name": "інше"}, *ads]}
                    return self.executor.graph.simulate(method, path, args)
                with patch.object(meta_ads.Graph, "request", AsyncMock(side_effect=remote)):
                    with self.assertRaises(meta_ads.AdsError):
                        await self.executor.operate(cid, {}, trusted=True, approval_id=approval)
                    restarted = await self.server._ads_executor()
                    await restarted.operate(cid, {}, trusted=True, approval_id=approval)
                self.assertEqual((len(ads), len(reads)), (1, 1))
                current = await self.executor.get(cid)
                self.assertEqual(current["meta"]["ad_ids"].count("created"), 1)
                self.assertEqual(current["meta"]["ads"][-1]["adset_id"], group)
                self.assertFalse(current["pending_ops"])

    async def test_ad017_sync_unknown_extra_ad_no_duplicate(self):
        row = await self.ad017_campaign()
        group = row["meta"]["adset_ids"][0]
        data = {"op": "new_ad", "adset_id": group, "creative": self.plan["creatives"][0]}
        async def remote(method, path, args):
            if path.endswith("/ads"):
                return {"data": []} if method == "GET" else {}
            return self.executor.graph.simulate(method, path, args)
        with patch.object(self.executor.graph, "request", side_effect=remote) as graph:
            for _ in range(2):
                with self.assertRaises(meta_ads.AdsError):
                    await self.executor.operate(row["id"], data, trusted=True)
            posts = [c for c in graph.await_args_list if c.args[0] == "POST"]
            self.assertEqual(len(posts), 1)
            self.assertIn(("GET", group + "/ads"), [c.args[:2] for c in graph.await_args_list])

    async def test_ad017_sync_hourly_read_only_once(self):
        active = await self.ad017_campaign(days=1)
        paused = await self.ad017_campaign(active=False, days=1)
        rows = {r["meta"]["campaign_id"]: r for r in (active, paused)}
        mismatch = True
        async def remote(method, path, args):
            self.assertEqual(method, "GET")
            row = rows[path.split("/")[0]]
            if path.endswith("/adsets"):
                cents = 35000 if mismatch and row == active else 25000
                return {"data": [{"id": aid, "daily_budget": str(cents)} for aid in row["meta"]["adset_ids"]]}
            return {"status": "ACTIVE" if mismatch and row == paused else row["status"].upper()}
        graph = AsyncMock(side_effect=remote)
        send = AsyncMock(return_value=True)
        with patch.object(self.executor.graph, "request", graph), patch.object(self.server, "send_telegram", send):
            for minute, count in ((0, 2), (30, 2), (60, 2), (120, 2), (180, 4)):
                mismatch = minute != 120
                with patch.object(self.executor, "clock", return_value=self.fixed + timedelta(minutes=minute)):
                    await self.server._ads_reconcile(self.executor)
                self.assertEqual(send.await_count, count)
                if minute == 30:
                    self.assertEqual(graph.await_count, 4)
        self.assertTrue(all(c.args[0] == "GET" for c in graph.await_args_list))
        self.assertEqual(graph.await_count, 16)
        messages = " ".join(c.args[1] for c in send.await_args_list)
        for part in ("500", "700", "Ads Manager", "пауз"):
            self.assertIn(part, messages)
        for row in rows.values():
            saved = await self.executor.get(row["id"])
            self.assertEqual((saved["status"], saved["daily_budget"]), (row["status"], 500))

    async def test_ad017_sync_prior_day_after_automatic_change(self):
        row = await self.ad017_campaign()
        cid = row["id"]
        day1 = [{"op": "set_daily_budget", "daily_budget": 550, "why": "тест"}]
        day2 = [{"op": "pause_ad", "ad_id": aid, "why": "тест"} for aid in row["meta"]["ad_ids"]]
        first = await self.legacy_review(row, day1, self.fixed.date())
        await self.legacy_review(row, day2, self.fixed.date() + timedelta(days=1))

        current = await self.executor.get(cid)
        self.assertEqual(current["paused_targets"], row["meta"]["ad_ids"])
        with self.assertRaises(meta_ads.AdsError):
            await self.executor.operate(cid, {}, trusted=True, approval_id=first[0]["request_id"])
        self.assertEqual((await self.executor.get(cid))["daily_budget"], 500)

    async def test_ad017_sync_two_approvals_of_one_review(self):
        for first, second in ((0, 1), (1, 0)):
            row = await self.ad017_campaign()
            cid = row["id"]
            proposal = [
                {"op": "set_daily_budget", "daily_budget": 550, "why": "тест"},
                {"op": "new_ad", "adset_id": row["meta"]["adset_ids"][0], "creative": self.plan["creatives"][0],
                 "why": "тест"},
            ]
            ids = [op["request_id"] for op in await self.legacy_review(row, proposal, self.fixed.date())]

            self.assertEqual(len(ids), 2)
            for index in (first, second):
                await self.executor.operate(cid, {}, by="vo", trusted=True, approval_id=ids[index])
            current = await self.executor.get(cid)
            self.assertEqual(current["daily_budget"], 550)
            self.assertEqual(len(current["meta"]["ad_ids"]), len(row["meta"]["ad_ids"]) + 1)
            await self.executor.operate(cid, {"op": "stop_campaign"}, by="vo", trusted=True)

    async def test_ad017_sync_legacy_review_approval(self):
        row = await self.ad017_campaign()
        old = {"id": "old", "operation": {"op": "set_daily_budget", "daily_budget": 550,
                                          "review_id": "2026-12-06:0"}}
        await self.db.ad_campaigns.update_one({"id": row["id"]}, {"$push": {"pending_ops": old}})
        with self.assertRaises(meta_ads.AdsError):
            await self.executor.operate(row["id"], {}, trusted=True, approval_id="old")
        self.assertEqual((await self.executor.get(row["id"]))["daily_budget"], 500)

    async def test_ad019_parallel_launch(self):
        kadl, chat = await self.launch_setup()
        active = await self.ad017_campaign()
        menu = SimpleNamespace(callback_data="ad:menu:0")
        await self.press(chat, menu)
        self.assertIn("500 грн/день", chat.sends[-1][1])
        detail = chat.sends[-1][2].inline_keyboard[1][0]
        await self.press(chat, detail, AsyncMock(return_value="[]"))
        self.ad018_button(chat, "Редагувати кампанію")
        self.ad018_button(chat, "Оновити статистику")
        await self.press(chat, self.ad018_button(chat, "＋ Нова реклама"))
        choice = chat.sends[-1][2].inline_keyboard[0][0]
        self.assertEqual(choice.callback_data, "ad:new:" + kadl["id"])
        await self.press(chat, choice, self.launch_llm())
        await self.press(chat, self.ad018_button(chat, "Погодити план"))
        await self.press(chat, menu)
        await self.press(chat, self.ad018_button(chat, "Чернетки · 1"))
        await self.press(chat, chat.sends[-1][2].inline_keyboard[0][0])
        start = self.ad018_button(chat, "Запустити рекламу")
        other = await self.db.ad_campaigns.find_one({"event_id": kadl["id"], "status": "paused"})
        self.assertIsNotNone(other)
        await self.press(chat, start)
        for campaign in (active, other):
            self.assertEqual((await self.executor.get(campaign["id"]))["status"], "active")

    async def test_ad019_pause_stop(self):
        _, chat = await self.launch_setup()
        row = await self.ad017_campaign()
        cid = row["id"]
        await self.press(chat, SimpleNamespace(callback_data="ad:pause:" + cid))
        await self.press(chat, SimpleNamespace(callback_data="ad:menu:0"))
        self.assertIn("на паузі", chat.sends[-1][1])
        self.ad018_button(chat, "＋ Нова реклама")
        stop = SimpleNamespace(callback_data="ad:stop:" + cid)
        await self.press(chat, stop)
        old = self.ad018_button(chat, "Так, завершити")
        await self.press(chat, self.ad018_button(chat, "Залишити без змін"))
        await self.press(chat, old)
        self.assertEqual((await self.executor.get(cid))["status"], "paused")
        await self.press(chat, stop)
        await self.press(chat, self.ad018_button(chat, "Так, завершити"))
        self.assertEqual((await self.executor.get(cid))["status"], "stopped")

    async def test_ad019_pagination(self):
        _, chat = await self.launch_setup()
        events = [dict(self.event, id=str(uuid.uuid4()), title=f"Подія {i}") for i in range(10)]
        events[0]["altegio_booked_count"] = 16
        events[1]["date"] = "2026-12-08"
        await self.db.events.insert_many(events)
        self.addAsyncCleanup(self.db.events.delete_many, {"id": {"$in": [e["id"] for e in events]}})
        await self.press(chat, SimpleNamespace(callback_data="ad:pick:0"))
        await self.press(chat, self.ad018_button(chat, "Наступні →"))
        self.assertIn("80%", chat.sends[-1][1])
        self.assertIn("день або менше", chat.sends[-1][1])
        self.ad018_button(chat, "← Попередні")

    async def test_ad021_live_shape_with_mock_graph(self):
        cid = str(uuid.uuid4())
        row = dict(id=cid, event_id=self.eid, dry_run=False, status="active", daily_budget=500,
                   destination="direct", meta=dict(campaign_id="10", adset_ids=["11", "12"]),
                   prepared_audiences=[dict(name="Нові <1>"), dict(name="Теплі")])
        await self.db.ad_campaigns.insert_one(row)
        phase = 0

        async def request(method, path, args):
            self.assertEqual(method, "GET")
            if path == "10":
                return {"status": "ACTIVE"}
            if path == "10/adsets":
                return {"data": [dict(id=g, status="ACTIVE", effective_status="ACTIVE",
                                      name="Після зміни" if g=="11" else "Теплі",
                                      daily_budget=b, targeting={"age_min": 20 if phase else 18})
                                 for g, b in [("11", "30000"), ("12", "20000")]]}
            if path == "10/ads":
                return {"data": [dict(id="2"+g, adset_id=g, effective_status="ACTIVE", status="ACTIVE",
                                      creative=dict(id="3"+g)) for g in ("11", "12")]}
            self.assertEqual(path, "10/insights")
            if phase == 2:
                raise meta_ads.AdsError("unavailable", 502)
            return {"data": [dict(adset_id=g, spend="300", impressions=str(100+phase),
                                  actions=[dict(action_type=meta_ads.CONVERSATION_STARTED, value="2")])
                             for g in ("11", "12")]}

        executor = SimpleNamespace(graph=SimpleNamespace(dry=False, request=request), clock=lambda: self.fixed)
        send = AsyncMock(return_value=SimpleNamespace(message_id=123))
        with (patch.object(self.server, "telegram_app", object()), patch.object(self.server, "_send_telegram_message", send),
              patch.object(self.server, "telegram_bot_status", "polling"),
              patch.object(self.server, "_llm_text", side_effect=AssertionError("Unexpected AI"))):
            for minute, phase, count in [(0, 0, 1), (10, 0, 1), (60, 0, 1), (120, 1, 2),
                                         (180, 2, 3), (240, 2, 3), (300, 1, 3)]:
                executor.clock = lambda: self.fixed + timedelta(minutes=minute)
                await self.server._ads_reconcile(executor)
                await self.server._ads_flush_monitor(executor.clock())
                self.assertEqual(send.await_count, count)
                if minute == 120:
                    snapshot = await self.db.ad_campaigns.find_one({"id": cid})
                    group = snapshot["delivery_monitor"]["groups"]["11"]
                    self.assertTrue(group["mixed"])
                    self.assertEqual(group["name"], "Після зміни")
        self.assertIn("Нові &lt;1&gt;", send.await_args_list[0].args[1])
        self.assertIn("змінилися", send.await_args_list[1].args[1])
        self.assertIn("Не вдалося", send.await_args_list[2].args[1])
        current = await self.db.ad_campaigns.find_one({"id": cid})
        self.assertEqual(current["status"], "active")
        self.assertEqual(current["daily_budget"], 500)
        self.assertEqual(current["delivery_monitor"]["groups"]["11"]["today"]["leads"], 2)

    async def test_ad022_status_sync_and_telegram(self):
        cid = uuid.uuid4().hex
        row = dict(id=cid, event_id=self.eid, dry_run=False, status="active", daily_budget=500,
                   meta=dict(campaign_id="100", adset_ids=["11", "12"]), paused_targets=["11", "99"],
                   prepared_audiences=[dict(name="Теплі"), dict(name="Нові")], control_version=2,
                   edit_preview={"version": 2}, report_review={"control_version": 2},
                   reconciled_at=self.fixed-timedelta(minutes=5), monitor_claimed=True)
        await self.db.ad_campaigns.insert_one(row)

        async def request(method, path, args):
            self.assertEqual(method, "GET")
            if path == "100":
                return {"status": "ACTIVE"}
            if path == "100/adsets":
                return {"data": [dict(id=gid, status=status, effective_status=status, name=name, daily_budget="25000")
                                 for gid, status, name in [("11", "ACTIVE", "теплі"), ("12", "PAUSED", "Нові")]]}
            if path == "100/ads":
                return {"data": [dict(id="111", adset_id="11", status="ACTIVE", effective_status="ACTIVE")]}
            return {"data": [dict(adset_id="11", spend="99", impressions="500")]}

        executor = SimpleNamespace(graph=SimpleNamespace(dry=False, request=request), clock=lambda: self.fixed)
        await self.server._ads_reconcile(executor)
        campaign = self.db.ad_campaigns
        saved = await campaign.find_one({"id": cid})
        self.assertEqual(saved["paused_targets"], ["99", "12"])
        self.assertEqual(saved["control_version"], 3)
        self.assertNotIn("edit_preview", saved)
        self.assertNotIn("report_review", saved)
        self.assertEqual(saved["monitor_issues"], [])
        self.assertEqual(saved["group_sync"]["statuses"], {"11": "ACTIVE", "12": "PAUSED"})
        self.assertIn("увімкнена", saved["monitor_queue"][0]["pages"][0])
        self.assertIn("на паузі", saved["monitor_queue"][0]["pages"][0])
        send = AsyncMock(side_effect=[None, SimpleNamespace(message_id=5678)])
        with (patch.object(self.server, "telegram_app", object()),
              patch.object(self.server, "_send_telegram_message", send),
              patch.object(self.server, "telegram_bot_status", "waiting_for_lock")):
            await self.server._ads_flush_monitor(self.fixed)
            send.assert_not_awaited()
            self.server.telegram_bot_status = "polling"
            for minutes in (0, 1, 4, 8):
                await self.server._ads_flush_monitor(self.fixed+timedelta(minutes=minutes))
            self.assertEqual(send.await_count, 2)
            self.assertEqual(send.await_args.args[0], "marketer")
        current = await campaign.find_one({"id": cid})
        self.assertEqual(current["monitor_queue"], [])
        self.assertEqual(current["monitor_receipt"]["message_id"], 5678)
        self.assertTrue(current["monitor_receipt"]["sync"])
        # An old snapshot must not overwrite a more recent manual action.
        await campaign.update_one({"id": cid}, {"$inc": {"control_version": 1}})
        await self.server._ads_monitor_alert(current, {}, self.fixed, changes=({}, [], ["stale"]))
        self.assertEqual((await campaign.find_one({"id": cid}))["paused_targets"], ["99", "12"])

    async def test_ad022_concurrent_alert_and_stop(self):
        row = dict(id=uuid.uuid4().hex, event_id=self.eid, dry_run=False, status="active", daily_budget=500,
                   meta=dict(adset_ids=["11"]), paused_targets=["11"], reconciled_at=self.fixed)
        campaigns = self.db.ad_campaigns
        await campaigns.insert_one(row)
        await self.server._ads_monitor_alert(row, {}, self.fixed, changes=({"11": "ACTIVE"}, [], ["теплі"]))
        async def send(user, text):
            if "теплі" in text:
                current = await campaigns.find_one({"_id": row["_id"]})
                await self.server._ads_monitor_alert(current, {"insights": "недоступно"}, self.fixed)
                return SimpleNamespace(message_id=101)
            return SimpleNamespace(message_id=102)
        await campaigns.update_one({"_id": row["_id"]}, {"$set": {"status": "stopped"}})
        with (patch.object(self.server, "telegram_app", object()),
              patch.object(self.server, "_send_telegram_message", side_effect=send) as sender,
              patch.object(self.server, "telegram_bot_status", "polling")):
            for i in range(3):
                await self.server._ads_flush_monitor(self.fixed + timedelta(minutes=i))
            self.assertEqual(sender.await_count, 2)
        saved = await campaigns.find_one({"_id": row["_id"]})
        self.assertEqual(saved["last_sync_receipt"]["message_id"], 101)
        self.assertEqual(saved["monitor_receipt"]["message_id"], 102)
        self.assertEqual(saved["monitor_notified"], ["insights"])
        self.assertEqual(saved["monitor_queue"], [])

    async def test_ad023_live_budget_rechecks_before_write(self):
        cid = uuid.uuid4().hex
        row = dict(id=cid, event_id=self.eid, dry_run=False, status="active", daily_budget=500,
                   ends_at=(self.fixed + timedelta(days=3)).isoformat(), control_version=1,
                   meta=dict(campaign_id="100", adset_ids=["11", "12"], ad_ids=["21", "22"]))
        await self.db.ad_campaigns.insert_one(row)
        groups = [dict(id=gid, name=gid, status="ACTIVE", daily_budget="25000", targeting={"age_min": 19},
                       end_time=row["ends_at"]) for gid in ("11", "12")]
        creatives = [dict(id=aid, adset_id=gid, status="ACTIVE", creative={"id": "3"+gid})
                     for aid, gid in zip(("21", "22"), ("11", "12"))]
        async def request(method, path, args):
            self.assertEqual(method, "GET")
            return {"100": {"status": "ACTIVE"}, "100/adsets": {"data": groups},
                    "100/ads": {"data": creatives}}[path]

        message = SimpleNamespace(reply_text=AsyncMock())
        ops = [dict(op="set_daily_budget", daily_budget=600)]
        ex = self.executor
        async def prepare():
            await self.server._ads_preview(message, ex, await ex.get(cid), ops)
            return (await ex.get(cid))["edit_preview"]["id"]

        with (patch.object(ex.graph, "dry", False), patch.object(ex.graph, "request", side_effect=request),
              patch.object(ex, "check_budget", new=AsyncMock()), patch.object(ex, "limits", new=AsyncMock()),
              patch.object(ex, "change", new=AsyncMock(return_value={"ok": True})) as write):
            groups[0]["end_time"] = (self.fixed + timedelta(days=4)).isoformat()
            with self.assertRaises(meta_ads.AdsError):
                await prepare()
            groups[0]["end_time"] = row["ends_at"].replace("+02:00", "+0200")
            missing = creatives.pop()
            with self.assertRaises(meta_ads.AdsError):
                await prepare()
            creatives.append(missing)
            for obj, key, value in [(groups[0], "status", "PAUSED"), (groups[1], "daily_budget", "35000"),
                                    (groups[0], "targeting", {"age_min": 30}), (creatives[0], "creative", {"id": "88"})]:
                preview = await prepare()
                before = obj[key]
                obj[key] = value
                with self.assertRaises(meta_ads.AdsError):
                    await self.server._ads_edit_callback(message, ex, "apply", preview)
                obj[key] = before
                write.assert_not_awaited()
            preview = await prepare()
            await self.db.events.update_one({"id": self.eid}, {"$set": {"cancelled": True}})
            with self.assertRaises(meta_ads.AdsError):
                await self.server._ads_edit_callback(message, ex, "apply", preview)
            write.assert_not_awaited()
            await self.db.events.update_one({"id": self.eid}, {"$set": {"cancelled": False}})
            preview = await prepare()
            await self.server._ads_edit_callback(message, ex, "apply", preview)
            write.assert_awaited_once()
            self.assertEqual(write.await_args.args[1]["daily_budget"], 600)
            with self.assertRaises(meta_ads.AdsError):
                await self.server._ads_edit_callback(message, ex, "apply", preview)
            write.assert_awaited_once()

    async def test_ad023_stop_never_needs_snapshot(self):
        graph = SimpleNamespace(dry=False, request=AsyncMock())
        for op in ("pause_ad", "pause_adset", "stop_campaign"):
            self.assertIsNone(await self.server._ads_edit_snapshot(SimpleNamespace(graph=graph), {}, [{"op": op}]))
        graph.request.assert_not_awaited()

    async def test_ad023_summary_and_incomplete_data(self):
        values = self.server._ads_report_values
        self.assertEqual(values({}, True), ("—", "—", "—"))
        self.assertEqual(values({"spend": 0, "actions": []}, True), ("0", "0", "—"))
        self.assertEqual(values({"spend": "55", "inline_link_clicks": "5"}, False), ("55", "5", "11"))
        self.assertEqual(values({"spend": 250}, True), ("250", "—", "—"))
        row = await self.ad017_campaign()
        row["destination"] = "direct"
        row["report_review"] = dict(id="old", at=self.fixed.isoformat(),
                                    control_version=row.get("control_version", 0),
                                    operations=[dict(op="set_daily_budget", daily_budget=600, why="застаріле")])
        await self.db.ad_campaigns.update_one({"id": row["id"]}, {"$set": {"report_review": row["report_review"]}})
        stats = dict(campaign=dict(total={"spend": 250}, yesterday={}), ads={},
                     adsets={gid: {"total": {}} for gid in row["meta"]["adset_ids"]})
        with (patch.object(self.executor.graph, "dry", False),
              patch.object(self.server, "_ads_review_stats", AsyncMock(return_value=stats)),
              patch.object(self.server, "_ads_review_proposal", AsyncMock()) as model):
            pages, buttons, _ = await self.server._ads_campaign_report(self.executor, row)
            model.assert_not_awaited()
            self.assertNotIn("застаріле", str(pages))
            self.assertNotIn("застосувати пропозицію", str(buttons))
        self.assertNotIn("report_review", await self.executor.get(row["id"]))

    async def test_ad023_old_buttons_expire_and_recheck(self):
        ex = self.executor
        row = await self.ad017_campaign()
        cid = row["id"]
        await self.db.ad_campaigns.update_one({"id": cid}, {"$set": {"dry_run": False}})
        request = dict(op="extend", ends_at=(self.fixed + timedelta(days=6)).isoformat())
        with (patch.object(ex.graph, "dry", False), patch.object(ex, "limits", AsyncMock()),
              patch.object(ex, "edit_snapshot", AsyncMock(return_value="first")) as snapshot):
            result = await ex.operate(cid, request)
            key = result["request_id"]
            async def apply():
                return await ex.operate(cid, {}, by="vo", trusted=True, approval_id=key)
            with patch.object(ex, "change", AsyncMock(return_value={"op": "extend"})) as change:
                snapshot.return_value = "second"
                with self.assertRaises(meta_ads.AdsError):
                    await apply()
                snapshot.return_value = "first"
                with patch.object(ex, "clock", return_value=self.fixed + timedelta(minutes=15)):
                    with self.assertRaises(meta_ads.AdsError):
                        await apply()
                change.assert_not_awaited()
                await apply()
                change.assert_awaited_once()
                with self.assertRaises(meta_ads.AdsError):
                    await apply()
                await self.db.ad_campaigns.update_one({"id": cid}, {"$push": {"pending_ops": {
                    "id": key, "operation": {"op": "set_daily_budget", "daily_budget": 700}}}})
                with self.assertRaises(meta_ads.AdsError):
                    await apply()
                change.assert_awaited_once()
