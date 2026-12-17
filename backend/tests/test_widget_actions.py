import unittest
from unittest.mock import patch, AsyncMock
from types import SimpleNamespace
from backend import widget_ads


class Widget(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.item = dict(name="Кадл", id="c", status="active", spend=1939, leads=6,
                         cost_per_lead=323, meta_campaign_id="123")
        today = dict(spend=400, leads=0)
        info = dict(direct=True, booked=7, capacity=16, paid=0, partial_paid=6,
                    groups={"42": dict(spend=1939, leads=6, today=today)})
        self.data = dict(date_from="2026-12-11", date_to="2026-12-17", data_as_of="2026-12-17T12:47:00+02:00",
                         complete=True, refreshed=True, details={"c": info}, campaigns=[self.item],
                         ad_account_id="222", today=today, spend=1939, leads=6)
        self.monitor = dict(date="2026-12-17", at="2026-12-17T12:30:00+02:00", groups={"42": dict(name="Теплі", mature=True)})

    def test_decision(self):
        text = widget_ads.render(self.data, self.item, self.monitor)
        for word in ["Дорого", "12:47", "7 із 16", "Частково оплачено 6", "розмов 0", "323 ₴"]:
            self.assertIn(word, text)
        self.assertNotIn("Дорого", widget_ads.render(self.data, self.item, self.monitor, ["issue"]))
        self.assertNotIn("Дорого", widget_ads.render(self.data, self.item,
            dict(self.monitor, at="2026-12-17T08:00:00+02:00")))
        self.monitor["groups"]["42"]["mixed"] = True
        self.assertNotIn("Дорого", widget_ads.render(self.data, self.item, self.monitor))

    async def test_private(self):
        from backend import server as s
        message = AsyncMock()
        update = SimpleNamespace(message=message, effective_chat=SimpleNamespace(type="group", id=1),
                                 effective_user=SimpleNamespace(id=1))
        with patch.object(s.mcp_server, "ads_summary", AsyncMock()) as read:
            await s.telegram_start_command(update, SimpleNamespace(args=["ads_123"]))
            read.assert_not_called()

    async def test_buttons(self):
        from backend import server as s
        message = AsyncMock()
        db = AsyncMock()
        db.ad_campaigns.find_one.return_value = {"id": "c", "status": "active", "delivery_monitor": self.monitor}
        with patch.object(s, "db", db), patch.object(s.mcp_server, "ads_summary", AsyncMock(return_value=self.data)):
            for fresh in (True, False):
                self.data["refreshed"] = fresh
                await s._widget_report(message, "123")
                call = message.reply_text.await_args
                keys = [b.callback_data for r in call.kwargs["reply_markup"].inline_keyboard for b in r]
                self.assertEqual("ad:media:c" in keys, fresh)
                self.assertIn("ad:widget:123", keys)
                self.assertNotIn("ad:pause:c", keys)
                self.assertEqual("застарілі" in call.args[0], not fresh)
