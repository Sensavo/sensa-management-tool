import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch, AsyncMock

os.environ.setdefault("MONGO_URL", "mongodb://127.0.0.1:1")
os.environ.setdefault("DB_NAME", "poriadok_qa")
with patch("dotenv.load_dotenv"):
    from backend import server as app


def payment(account, **extra):
    return dict({"id": 23, "record_id": 1, "amount": 699, "account": {"title": account},
                 "client": {"id": 7}}, **extra)


class EventParticipants(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.row = {"id": 1, "activity_id": 2, "client": {"id": 7, "name": "Іра", "surname": "Гай"},
                    "services": [{"amount": 2}], "paid_full": 0}

    def test_original_methods(self):
        for account, method in [("еквайринг Monobank", "altegio"), ("Основна каса", "cash")]:
            item = app._participant_row(self.row, [payment(account)])
            self.assertEqual((item["name"], item["amount"], item["method"], item["seats"]), ("Іра Гай", 699, method, 2))
        self.assertEqual(app._participant_payment(self.row, []), (0, "none"))

    def test_no_guess(self):
        tx = payment("еквайринг Monobank", record_id=0, sold_item_type="deposit_topup", document_id=4)
        self.assertEqual(app._participant_payment(self.row, [tx]), (None, None))
        self.assertEqual(app._participant_payment(dict(self.row, document_id=4), [tx]), (699, "altegio"))
        self.assertEqual(app._participant_payment(self.row, None), (None, None))
        self.assertEqual(app._participant_payment(dict(self.row, paid_amount=350), []), (350, None))
        self.assertEqual(app._participant_payment(self.row, [payment("Інше")]), (699, None))

    def test_duplicate_refund_mixed(self):
        tx = payment("Основна каса")
        refund = payment("Основна каса", amount=-199, id=33)
        self.assertEqual(app._participant_payment(self.row, [tx, tx, refund]), (500, "cash"))
        self.assertEqual(app._participant_payment(self.row, [tx, payment("еквайринг Monobank", id=32)]), (1398, None))

    async def test_list_scope(self):
        event = {"date": "2026-12-29", "altegio_id": 2}
        rows = [self.row, dict(self.row, id=2, deleted=True), dict(self.row, id=3, activity_id=3)]
        with patch.object(app, "db", SimpleNamespace(events=SimpleNamespace(find_one=AsyncMock(return_value=event)))), \
             patch.object(app.altegio_client, "get_records_result", AsyncMock(return_value={"ok": True, "data": rows})), \
             patch.object(app, "_participant_transactions", AsyncMock(return_value=[])):
            res = await app.list_event_participants("e", app.Response())
            self.assertEqual([r["id"] for r in res["participants"]], [1])

    async def test_profile_no_other_client(self):
        req = SimpleNamespace(state=SimpleNamespace())
        other = {"id": 34, "client": {"id": 8}}
        with patch.object(app, "_participant_records", AsyncMock(return_value=({"date":"2026-12-29"}, [self.row]))), \
             patch.object(app.altegio_client, "get_records_result", AsyncMock(return_value={"ok":True, "data":[other]})), \
             patch.object(app, "_participant_transactions", AsyncMock(return_value=[])):
            profile = await app.participant_profile("e", "1", app.Response(), req)
            self.assertEqual([v["id"] for v in profile["visits"]], [1])
            with self.assertRaises(app.HTTPException):
                await app.participant_profile("e", "34", app.Response(), req)
            req.state.demo_grant_id = "demo"
            with self.assertRaises(app.HTTPException):
                await app.participant_profile("e", "1", app.Response(), req)

    def test_shared_document(self):
        rows = [dict(self.row, id=i, document_id=5) for i in (1, 2)]
        tx = payment("Основна каса", record_id=0, document_id=5)
        for row in rows:
            self.assertEqual(app._participant_payment(row, [tx], app._shared_documents(rows)), (None, None))

    def test_deposit_pairing(self):
        r = dict(self.row, create_date="2026-12-23T13:24:00+0200", services=[{"amount":2, "cost":1398}])
        tx = payment("еквайринг Monobank", record_id=0, sold_item_type="deposit_topup", amount=1398,
                     date="2026-12-23T11:26:34Z")
        matches = app._deposit_matches([r], [tx], {})
        self.assertEqual(app._participant_payment(r, [tx], deposit=matches[1]), (1398, "altegio"))
        for rows, txs in [([r, dict(r, id=2)], [tx]), ([r], [tx, dict(tx, id=35)]),
                          ([r], [dict(tx, amount=699)]), ([r], [dict(tx, client={"id":4})]),
                          ([r], [dict(tx, date="2026-12-23T10:00:00Z")])]:
            self.assertEqual(app._deposit_matches(rows, txs, {}), {})

    def test_deposit_already_reserved(self):
        tx = payment("еквайринг Monobank", record_id=0, sold_item_type="deposit_topup",
                     document_id=5, date="2026-12-23T11:26:34Z")
        a = dict(self.row, document_id=5)
        b = dict(self.row, id=2, create_date=tx["date"], services=[{"cost":699}])
        self.assertEqual(app._deposit_matches([a, b], [tx], {}), {})
        self.assertEqual(app._participant_payment(a, [tx]), (699, "altegio"))
        self.assertEqual(app._participant_payment(b, [tx]), (None, None))
