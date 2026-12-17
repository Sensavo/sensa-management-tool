import os
import unittest
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from datetime import timedelta
from motor.motor_asyncio import AsyncIOMotorClient
from backend import ads_places as places, meta_ads as ads


class Places(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from backend import server
        self.s = server
        url = os.environ["PORIADOK_QA_MONGO_URL"]
        self.assertRegex(url, r"^mongodb://127\.0\.0\.1:\d+$")
        self.client = AsyncIOMotorClient(url)
        self.db = self.client.poriadok_qa
        self.msg = AsyncMock(chat_id=55)
        self.ex = ads.Executor(self.db, {}, AsyncMock(), lambda e: {})
        self.ex.graph = SimpleNamespace(dry=False, account="act_99", request=self.graph)
        self.writes = []
        self.new = self.ex.clock()
        self.group = dict(id="12", campaign_id="123", account_id="99", status="ACTIVE", effective_status="ACTIVE",
                          updated_time=self.new.strftime("%Y-%m-%dT%H:%M:%S%z"), name="Нові", daily_budget="50000",
                          end_time=(self.new+timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%S%z"),
                          targeting=dict(publisher_platforms=["instagram"], instagram_positions=["stream", "story"],
                                         age_min=19, age_max=37, custom_audiences=[{"id":"40"}],
                                         geo_locations={"cities": [{"radius": 17, "key": "2378495"}], "location_types":["home"]}, targeting_automation={"advantage_audience": 0}))
        await self.db.events.insert_one(dict(id="evt-places", title="Кадл"))
        await self.ex.rows.insert_one(dict(id="test-places", dry_run=False, control_version=1, status="active",
            destination="direct", event_id="evt-places", meta=dict(campaign_id="123", adset_ids=["12"])))
        self.addAsyncCleanup(self.cleanup_places)

    async def cleanup_places(self):
        await self.db.events.delete_many({"id": "evt-places"})
        await self.ex.rows.delete_many({"id": "test-places"})
        self.client.close()

    async def graph(self, method, path, args):
        if method == "POST":
            self.assertEqual(path, "12")
            self.writes.append(args)
            if getattr(self,"reject", False):
                raise ads.AdsError("Meta не прийняла зміни")
            if not getattr(self,"ignore",False):
                self.group.update(args)
            return {"success": True}
        if path == "12":
            return deepcopy(self.group)
        if path == "123/adsets":
            return {"data": [deepcopy(self.group)]}
        if path == "123/ads":
            return {"data": [dict(id="90", adset_id="12", status="ACTIVE", creative={"id": "100"})]}
        if path == "123":
            return {"id": "123", "status": "ACTIVE"}
        if path == "12/insights":
            if getattr(self,"offline",False):
                raise ads.AdsError("offline")
            return {"data": [dict(publisher_platform="instagram", platform_position=k, impressions="1000",
                spend=v, actions=[dict(action_type=ads.CONVERSATION_STARTED, value=n)])
                for k, v, n in [("instagram_stories", "427", "4"), ("feed", "380", "0")]]}
        self.fail(path)

    async def run_button(self, action, target, authorized=True):
        q = SimpleNamespace(message=self.msg, data=f"ad:{action}:{target}", answer=AsyncMock())
        with patch.object(self.s, "_telegram_is_marketer", AsyncMock(return_value=authorized)), patch.object(
                self.s, "_ads_executor", AsyncMock(return_value=self.ex)):
            await self.s.telegram_ads_callback(SimpleNamespace(callback_query=q), None)

    async def preview(self, key="1"):
        await self.run_button("pickplace", "12."+key)
        self.assertFalse(self.writes)
        row = await self.ex.get("test-places")
        return row["place_preview"]["id"]

    async def test_full(self):
        await self.run_button("places", "12")
        self.assertIn("107 ₴", self.msg.reply_text.await_args.args[0])
        self.assertIn("протестувати", self.msg.reply_text.await_args.args[0])
        key = await self.preview()
        before = deepcopy(self.group["targeting"])
        await self.run_button("saveplace", key, False)
        self.assertFalse(self.writes)
        await self.run_button("saveplace", key)
        await self.run_button("saveplace", key)
        self.assertEqual(self.writes, [{"targeting": dict(before, instagram_positions=["story"])}])

    async def test_pause(self):
        await self.run_button("saveplace", await self.preview("pause"))
        self.assertEqual(self.writes, [{"status":"PAUSED"}])
        self.assertIn("12", (await self.ex.get("test-places"))["paused_targets"])
        await self.run_button("pickplace", "12.1")
        self.assertEqual(len(self.writes), 1)

    async def test_expired(self):
        key = await self.preview()
        self.ex.clock = lambda: self.new+timedelta(minutes=16)
        await self.run_button("saveplace", key)
        self.assertFalse(self.writes)

    async def test_cancel(self):
        key = await self.preview()
        await self.run_button("cancelplace", key)
        await self.run_button("saveplace", key)
        self.assertFalse(self.writes)

    async def test_drift(self):
        key = await self.preview()
        self.group["targeting"]["geo_locations"] = {}
        await self.run_button("saveplace", key)
        self.assertFalse(self.writes)

    async def test_missing(self):
        with self.assertRaises(ValueError):
            places.breakdown({"data":[dict(publisher_platform="instagram",platform_position="feed",spend="60",impressions=100)]})
        with self.assertRaises(ValueError):
            places.breakdown({"data":[], "paging":{"next":"..."}})

    async def test_card(self):
        item = dict(id="test-places", name="Кадл", meta_campaign_id="123", status="active", spend=427, leads=4,
                    cost_per_lead=107)
        today = dict(spend=85, leads=0)
        data = dict(date_from="2026-12-11", date_to="2026-12-17", data_as_of="2026-12-17T14:55:00+02:00",
                    refreshed=True, complete=True, campaigns=[item], ad_account_id="99",
                    details={"test-places":dict(direct=True, groups={"12":dict(**item, today=today)})})
        self.group["status"]="PAUSED"
        with patch.object(self.s,"db",self.db), patch.object(self.s.meta_ads,"Graph",return_value=self.ex.graph), patch.object(
                self.s.mcp_server, "ads_summary",AsyncMock(return_value=data)), patch.object(
                self.s,"_telegram_is_marketer",AsyncMock(return_value=True)):
            await self.s.telegram_start_command(SimpleNamespace(message=self.msg),SimpleNamespace(args=["ads_123"]))
        call = self.msg.reply_text.await_args
        self.assertIn("на паузі",call.args[0])
        self.assertIn("ad:places:12",[b.callback_data for row in call.kwargs["reply_markup"].inline_keyboard for b in row])
        self.assertFalse(self.writes)

    async def test_incomplete(self):
        del self.group["targeting"]["geo_locations"]
        await self.run_button("pickplace", "12.1")
        self.assertNotIn("place_preview", await self.ex.get("test-places"))
        await self.run_button("saveplace", await self.preview("pause"))
        self.assertEqual(self.writes, [{"status":"PAUSED"}])

    async def test_offline(self):
        self.offline = True
        await self.run_button("places", "12")
        keys = [b.callback_data for r in self.msg.reply_text.await_args.kwargs["reply_markup"].inline_keyboard for b in r]
        self.assertEqual(keys, ["ad:places:12", "ad:pickplace:12.pause", "ad:widget:123"])
        with patch.object(self.s, "_widget_report", AsyncMock()) as back:
            await self.run_button("widget", "123")
            back.assert_awaited_once_with(self.msg, "123")
        self.assertFalse(self.writes)

    async def test_reject(self):
        self.reject = True
        key = await self.preview()
        await self.run_button("saveplace", key)
        self.assertIn("не прийняла",self.msg.reply_text.await_args.args[0])
        await self.run_button("saveplace", key)
        self.assertEqual(len(self.writes),1)

    async def test_readback(self):
        self.ignore = True
        await self.run_button("saveplace", await self.preview())
        self.assertIn("не підтвердила",self.msg.reply_text.await_args.args[0])
