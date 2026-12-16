from datetime import datetime, timedelta
from unittest import TestCase, IsolatedAsyncioTestCase
from backend import ads_monitor as watch, meta_ads


class AdsMonitor(TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 17, 15, tzinfo=meta_ads.KYIV)
        self.base = dict(spend=100, views=15, leads=3)
        self.initial, _ = watch.track({}, "a", self.base, self.now)

    def test_lead_cost(self):
        for cost, label in [(99, "відмінно"), (100, "у межах цілі"), (150, "у межах цілі"),
                            (151, "понад ціль"), (200, "дорого")]:
            self.assertEqual(watch.band(cost), label)
        data = dict(spend="300", impressions="200", actions=[
            dict(action_type="link_click", value="50"), dict(action_type=meta_ads.CONVERSATION_STARTED, value="2")])
        self.assertIn("150 ₴ за розмову", watch.describe(watch.metrics(data, True)))
        self.assertNotIn("розмов", watch.describe(watch.metrics(data, False)))
        self.assertIsNone(watch.metrics({}, True))
        self.assertIsNone(watch.metrics({"spend": "0"}, True))
        with self.assertRaises(ValueError):
            watch.index(dict(data=[], paging={"next": "more"}))

    def test_time_and_sample(self):
        for hours, spend, leads, code in [(2, 400, 0, None), (6, 299, 0, None), (6, 300, 0, "empty"),
                                           (6, 400, 1, None), (6, 600, 3, "high"), (6, 450, 3, None)]:
            observation = dict(spend=100+spend, leads=3+leads, views=300)
            _, alert = watch.track(self.initial, "a", observation, self.now+timedelta(hours=hours))
            self.assertEqual(alert and alert[0], code)
        _, alert = watch.track(self.initial, "a", self.base, self.now+timedelta(hours=2))
        self.assertEqual(alert[0], "idle")

    def test_restart_measurement(self):
        for key, values in [("a", None), ("b", self.base), ("a", dict(self.base, views=1))]:
            state, alert = watch.track(self.initial, key, values, self.now + timedelta(hours=7))
            self.assertIsNone(alert)
            self.assertEqual(state["base"], values)
            self.assertNotEqual(state["since"], self.initial["since"])

    def test_small_sample(self):
        self.assertIn("попередньо", watch.describe(dict(self.base, spend=900)))
        self.assertIn("попередньо", watch.describe(dict(self.base, spend=400, leads=1), mature=True))
        self.assertIn("дорого", watch.describe(dict(self.base, spend=900), mature=True))

    def test_authoritative_group_state(self):
        row = {"meta": {"adset_ids": ["1", "2"]}, "paused_targets": ["1", "9"]}
        active = {"status": "ACTIVE", "effective_status": "CAMPAIGN_PAUSED"}
        for bad in [{}, {"1": active}, {"1": active, "2": {"status": "ARCHIVED"}},
                    {"1": active, "2": active, "3": active}]:
            self.assertIsNone(watch.group_changes(row, bad))
        _, paused, changes = watch.group_changes(row, {"1": active, "2": active})
        self.assertEqual(paused, ["9"])
        self.assertEqual(len(changes), 1)

    def test_unknown_is_not_zero(self):
        item = dict(spend="450", impressions="125")
        metric = dict(action_type=meta_ads.CONVERSATION_STARTED, value="3")
        self.assertIsNone(watch.metrics(item, True)["leads"])
        for actions in (None, {}, [None], [{}], [metric, metric], [dict(metric, value=None)],
                        [dict(metric, value=-1)], [dict(metric, value=1.5)]):
            data = watch.metrics(dict(item, actions=actions), True)
            self.assertIsNone(data["leads"])
            self.assertNotIn("розмов 0", watch.describe(data))
            _, alert = watch.track(self.initial, "a", data, self.now + timedelta(hours=7))
            self.assertIsNone(alert)
        for actions in ([], [dict(action_type="link_click", value="1")], [dict(metric, value="0")]):
            self.assertEqual(watch.metrics(dict(item, actions=actions), True)["leads"], 0)
        for bad in (dict(spend="NaN"), dict(spend=True), dict(impressions=1.8), dict(impressions=0)):
            with self.assertRaises(ValueError):
                watch.metrics({**item, **bad}, True)

    def test_lag_is_not_idle(self):
        state, alert = watch.track(self.initial, "a", dict(self.base, spend=500), self.now + timedelta(hours=7))
        self.assertEqual(alert[0], "lag")
        _, alert = watch.track(state, "a", dict(self.base, spend=500, views=1000), self.now + timedelta(hours=8))
        self.assertIsNone(alert)


class Delivery(IsolatedAsyncioTestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 17, 12, tzinfo=meta_ads.KYIV)
        self.row = {"meta": {"campaign_id": "88"}, "destination": "direct"}
        self.groups = {"1": dict(status="ACTIVE", effective_status="ACTIVE")}
        self.ad = dict(id="5", adset_id="1", status="ACTIVE", effective_status="ACTIVE")
        self.data = [dict(adset_id="1", impressions="22", spend="30", actions=[])]

    async def observe(self, hour):
        calls = []
        async def request(method, path, args):
            calls.append((method, path))
            return {"data": [self.ad] if path.endswith("/ads") else self.data}

        state, issues = await watch.read(request, self.row, self.groups, self.now + timedelta(hours=hour))
        self.assertEqual(calls, [("GET", "88/ads"), ("GET", "88/insights"), ("GET", "88/insights")])
        self.row["delivery_monitor"] = state
        return issues

    async def test_pause_and_review_do_not_count_as_idle(self):
        for entity in (self.ad, self.groups["1"]):
            self.row.pop("delivery_monitor", None)
            await self.observe(0)
            entity["effective_status"] = "PENDING_REVIEW" if entity is self.ad else "CAMPAIGN_PAUSED"
            for hour in (1, 2, 3):
                self.assertNotIn("1/idle", await self.observe(hour))
            entity["effective_status"] = "ACTIVE"
            for hour in (4, 5):
                self.assertNotIn("1/idle", await self.observe(hour))
            self.assertIn("1/idle", await self.observe(6))

    async def test_bad_counters_isolated_to_one_group(self):
        self.groups["2"] = dict(self.groups["1"])
        self.data.append(dict(adset_id="2", spend="NaN", impressions="10"))
        self.data[0].pop("actions")
        issues = await self.observe(0)
        self.assertIn("2/missing", issues)
        self.assertIn("2/daily", issues)
        self.assertIn("1/actions", issues)
        self.assertEqual(self.row["delivery_monitor"]["groups"]["1"]["totals"]["views"], 22)
