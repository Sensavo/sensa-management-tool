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
        self.assertEqual(plan["audiences"], draft["audiences"])
        for name in ("SENSA_IG_ENG_30D", "SENSA_IG_ENG_180D", "SENSA_IG_DM_365D", "SENSA_IG_SAVED_365D",
                     "VO_IG_ENG_180D", "custom_audiences", "exclude_audiences"):
            self.assertIn(name, prompt)
        self.assertIn("одне вікно на всю кампанію", prompt)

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
