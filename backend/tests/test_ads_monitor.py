from datetime import datetime, timedelta
from unittest import TestCase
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
