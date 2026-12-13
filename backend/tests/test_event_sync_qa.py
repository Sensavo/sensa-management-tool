"""EV-005. Run with EV005_QA=1 against a dedicated local mongod only."""
import asyncio
import json
import os
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import requests
from motor.motor_asyncio import AsyncIOMotorClient

URI = os.environ.get("MONGO_URL")
DAY = "2030-05-01"
REQUEST = SimpleNamespace(query_params={}, headers={})


class Remote(ThreadingHTTPServer):
    """Independent HTTP state. Faults can occur on either side of the commit."""
    def __init__(self, google=False):
        super().__init__(("127.0.0.1", 0), Handler)
        self.url = "http://127.0.0.1:%s" % self.server_port
        self.google = google
        self.reset()
        threading.Thread(target=self.serve_forever, args=(.02,), daemon=True).start()

    def reset(self):
        self.rows, self.records, self.faults, self.history = {}, [], {}, []
        self.lock = threading.Lock()
        self.written = threading.Event()
        self.services = {}
        self.serial = 100

    def close(self):
        self.shutdown()
        self.server_close()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def handle_request(self):
        s, method = self.server, self.command
        path = self.path.split("?")[0].rstrip("/")
        key = path.split("/")[-1]
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or "{}")
        status = 200
        with s.lock:
            faults = s.faults.get("records" if "/records/" in path else method, [])
            fault = faults.pop(0) if faults else None
            if isinstance(fault, int):
                status, data = fault, {}
            elif path.endswith("/services") and method == "GET":
                data = {"data": list(s.services.values())}
            elif "/services/" in path and not s.google:
                if key not in s.services:
                    status, data = 404, {}
                else:
                    if method == "PATCH":
                        s.services[key].update(body)
                    data = {"data": s.services[key]}
            elif method == "GET" and not s.google:
                values = list(s.rows.values()) if "/records/" not in path else s.records
                data = {"data": values, "meta": {"total_count": len(values), "count": len(values)}, "success": True}
                if fault == "malformed":
                    data.pop("data")
                if fault in ("stale", "partial"):
                    data["data"] = []
                    data["meta"] = {"total_count": int(fault == "partial"), "count": 0}
            elif method == "GET":
                status, data = (200, s.rows[key]) if key in s.rows else (404, {})
            else:
                if method == "POST":
                    s.serial += 1
                    key = body.get("id", str(s.serial))
                if method == "DELETE":
                    if not s.rows.pop(key, None):
                        status = 404
                    data = {}
                elif method == "POST" and key in s.rows:
                    status, data = 409, {}
                elif method == "PUT" and key not in s.rows:
                    status, data = 404, {}
                else:
                    data = s.rows[key] = {**body, "id": key}
                s.history.append((method, key, body))
                s.written_at = time.monotonic()
                s.written.set()
                if not s.google:
                    data = {"data": data}
        if fault == "drop":
            self.close_connection = True
            return
        if fault == "after500":
            status = 500
        if isinstance(fault, float):
            time.sleep(fault)
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())

    do_PATCH = do_GET = do_POST = do_PUT = do_DELETE = handle_request


class Calendar:
    def __init__(self, url):
        self.url = url

    def events(self):
        return self

    def __getattr__(self, op):
        def request(calendarId, eventId="", body=None, **kwargs):
            def execute():
                method = dict(insert="POST", update="PUT", delete="DELETE", get="GET")[op]
                r = requests.request(method, self.url + "/" + eventId, json=body, timeout=3)
                if r.status_code >= 400:
                    exc = RuntimeError(r.status_code)
                    exc.resp = SimpleNamespace(status=r.status_code)
                    raise exc
                return r.json()
            return SimpleNamespace(execute=execute)
        return request


def configure(s, a, g):
    if URI not in ("mongodb://127.0.0.1:27505", "mongodb://127.0.0.1:27508") or os.environ["DB_NAME"] != "poriadok_qa":
        raise RuntimeError("dedicated local MongoDB required")
    client = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=2000)
    overrides = dict(db=client.poriadok_qa, ALTEGIO_BASE_URL_V2=a, ALTEGIO_BASE_URL=a,
                     ALTEGIO_PARTNER_TOKEN="fake", ALTEGIO_USER_TOKEN="fake",
                     ALTEGIO_DEFAULT_STAFF_ID=0, ALTEGIO_PUSH_USER_TOKEN="fake",
                     get_google_calendar_service=AsyncMock(return_value=Calendar(g)),
                     _altegio_service_for_new_activity=AsyncMock(return_value=11),
                     _resolve_altegio_service_id=AsyncMock(return_value=11),
                     _ensure_altegio_service_price_matches=AsyncMock(return_value={}),
                     _altegio_service_state=AsyncMock(return_value={
                         "id": 11, "active": True, "is_online": True, "has_staff": True}),
                     _create_cancellation_tasks=AsyncMock(return_value=0),
                     _altegio_paid_map=AsyncMock(return_value={}))
    stack = patch.multiple(s, **overrides)
    stack.start()
    adapter = patch.object(s, "altegio_client", s.AltegioClient())
    adapter.start()
    return client, stack, adapter


def sample(key="qa", linked=True, google=True):
    return dict(id=key, title="Зустріч " + key, date=DAY, price=200, spots=10,
                start_time="14:00", end_time="19:00", altegio_service_id=11,
                altegio_id="1" if linked else None, google_calendar_id="g" if google else None)


@unittest.skipUnless(os.getenv("EV005_QA") == "1", "dedicated MongoDB required")
class SyncQA(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from backend import server as s
        self.s = s
        self.real_price = s._ensure_altegio_service_price_matches
        self.a, self.g = Remote(), Remote(True)
        self.addCleanup(self.a.close)
        self.addCleanup(self.g.close)
        client, stack, adapter = configure(s, self.a.url, self.g.url)
        self.addCleanup(stack.stop)
        self.addCleanup(adapter.stop)
        self.addCleanup(client.close)
        self.enter_mode = patch.dict(os.environ, EVENT_SYNC_MODE="on")
        self.enter_mode.start()
        self.addCleanup(self.enter_mode.stop)
        self.db = s.db
        await self.db.events.delete_many({"id": "qa"})
        await self.db.job_locks.delete_many({"_id": {"$regex": "qa$"}})

    async def seed(self, linked=True, google=True):
        await self.db.events.insert_one(sample(linked=linked, google=google))
        if linked:
            self.a.rows["1"] = dict(id="1", comment="Зустріч qa", service_id=11,
                                    date=DAY + " 14:00:00", capacity=10, length=18000)
        if google:
            self.g.rows["g"] = {"id": "g"}

    async def local(self):
        return await self.db.events.find_one({"id": "qa"})

    async def drain(self, n=8):
        if hasattr(self.s, "event_sync"):
            for _ in range(n):
                if not await self.s.event_sync.step(self.s, "qa", force=True):
                    break

    async def edit(self, hour, version=0):
        return await self.s.update_event("qa", self.s.EventUpdate(
            **{**sample(), "start_time": hour, "version": version}))

    async def push(self):
        try:
            await self.s.push_single_event_to_altegio("qa")
        except (httpx.TransportError, self.s.HTTPException):
            pass
        await self.drain()

    async def test_01_google_failure(self):
        await self.seed()
        self.g.faults["PUT"] = [503]
        try:
            await self.edit("15:00")
        except self.s.HTTPException as exc:
            self.assertEqual(exc.status_code, 502)
        await self.drain()
        self.assertIn("15:00", self.a.rows["1"]["date"])
        self.assertEqual((await self.local())["start_time"], "15:00")
        self.assertIn("15:00", self.g.rows["g"]["start"]["dateTime"])

    async def test_02_response_lost(self):
        await self.seed(False, False)
        self.a.faults["POST"] = ["drop"]
        await self.push()
        await self.push()
        self.assertEqual(len(self.a.rows), 1)
        self.assertIn((await self.local())["altegio_id"], self.a.rows)

    async def test_03_concurrent_push(self):
        await self.seed(False, False)
        self.a.faults["POST"] = [.18]
        await asyncio.gather(self.push(), self.push())
        await self.drain()
        self.assertEqual(len(self.a.rows), 1)
        self.assertIn((await self.local())["altegio_id"], self.a.rows)

    async def test_04_old_import(self):
        await self.seed()
        snapshot = (await self.s.altegio_client.get_group_events_result())["data"]
        await self.s.update_event("qa", self.s.EventUpdate(spots=16, version=0))
        await self.drain()
        await self.s._sync_altegio_events_to_local(snapshot)
        self.assertEqual((await self.local())["spots"], 16)
        self.assertEqual(self.a.rows["1"]["capacity"], 16)

    async def test_05_partial_cancel(self):
        await self.seed()
        self.g.faults["DELETE"] = [503]
        try:
            await self.s.patch_event("qa", {"cancelled": True}, REQUEST)
        except self.s.HTTPException as exc:
            self.assertEqual(exc.status_code, 502)
        await self.drain()
        self.assertFalse(self.a.rows)
        self.assertTrue((await self.local()).get("cancelled"))
        self.assertFalse((await self.local()).get("altegio_id"))
        self.assertFalse(self.g.rows)

    async def test_06_stale_form(self):
        await self.seed()
        await self.edit("15:00")
        with self.assertRaises(self.s.HTTPException) as conflict:
            await self.edit("16:00")
        self.assertEqual(conflict.exception.status_code, 409)
        self.assertEqual(conflict.exception.detail["current"]["start_time"], "15:00")
        await self.drain()
        self.assertEqual((await self.local())["start_time"], "15:00")
        self.assertIn("15:00", self.a.rows["1"]["date"])

    async def test_07_delete_in_flight(self):
        await self.seed(False, False)
        self.a.faults["POST"] = [.3]
        pending = asyncio.create_task(self.push())
        async def finish_push():
            await asyncio.gather(pending, return_exceptions=True)
        self.addAsyncCleanup(finish_push)
        self.assertTrue(await asyncio.to_thread(self.a.written.wait, 2))
        # A list can still be empty immediately after creation.
        self.a.faults["GET"] = ["stale"]
        await self.s.delete_event("qa", REQUEST)
        await pending
        await self.drain()
        self.assertFalse(self.a.rows)
        self.assertIsNone(await self.local())

    async def test_08_calendar_responsiveness(self):
        await self.seed(False)
        self.g.faults["PUT"] = [.3]
        async def write():
            await self.edit("15:00")
            await self.drain()
        task = asyncio.create_task(write())
        self.assertTrue(await asyncio.to_thread(self.g.written.wait, 2))
        self.assertLess(time.monotonic() - self.g.written_at, .2, "event loop waited for synchronous Google")
        await task
        self.assertIn("15:00", self.g.rows["g"]["start"]["dateTime"])
    async def test_09_fifo_after_lease_expiry(self):
        await self.seed()
        await self.edit("15:00")
        await self.edit("16:00", 1)
        self.a.faults["PUT"] = [.35]
        old = asyncio.create_task(self.drain(1))
        self.assertTrue(await asyncio.to_thread(self.a.written.wait, 2))
        await self.db.job_locks.update_one({"_id": "job:event_sync:qa"}, {"$unset": {"expires_at": ""}})
        await self.drain()
        await old
        await self.drain()
        self.assertEqual([item[2]["date"][11:16] for item in self.a.history], ["15:00", "16:00"])
        self.assertIn("16:00", self.g.rows["g"]["start"]["dateTime"])
        self.assertEqual((await self.local())["sync_status"], "synced")

    async def test_10_unknown_no_blind_repeat(self):
        await self.seed(False, False)
        self.a.faults["POST"] = ["after500"]
        self.a.faults["GET"] = [None, "stale"]
        await self.push()
        self.assertEqual((await self.local())["sync_status"], "action")
        self.assertEqual(len(self.a.rows), 1)
        await self.s.event_sync.retry(self.s, "qa")
        await self.drain()
        self.assertEqual((await self.local())["sync_status"], "synced")
        self.assertEqual(len(self.a.rows), 1)

    async def test_11_incomplete_or_ambiguous(self):
        await self.seed(False, False)
        self.a.faults["GET"] = ["partial"]
        await self.push()
        self.assertEqual((await self.local())["sync_status"], "action")
        self.assertFalse(self.a.rows)
        for k in ("6", "7"):
            self.a.rows[k] = dict(id=k, comment="Зустріч qa", service_id=11, date=DAY + " 14:00:00")
        await self.s.event_sync.retry(self.s, "qa")
        await self.drain()
        self.assertEqual((await self.local())["sync_status"], "action")
        self.assertEqual(set(self.a.rows), {"6", "7"})
        self.assertFalse(self.a.history)

    async def test_12_paid_during_delete(self):
        await self.seed()
        await self.s.delete_event("qa", REQUEST)
        self.a.records = [{"id": "r", "activity_id": 1, "paid_full": 1}]
        await self.drain()
        self.assertEqual((await self.local())["sync_status"], "action")
        self.assertIn("1", self.a.rows)
        self.assertIn("g", self.g.rows)
        self.a.faults["records"] = [401]
        with self.assertRaises(self.s.HTTPException):
            await self.s.patch_event("qa", {"cancelled": True, "manager_confirmed_cancellation": True}, REQUEST)
        self.assertIn("1", self.a.rows)
        with self.assertRaises(self.s.HTTPException):
            await self.s.patch_event("qa", {"cancelled": True, "manager_confirmed_cancellation": True}, REQUEST)
        await self.s.delete_event("qa", SimpleNamespace(headers={}, query_params={"manager_confirmed_cancellation": "true"}))
        await self.drain()
        self.assertFalse(self.a.rows or self.g.rows)
        self.assertIsNone(await self.local())

    async def test_13_shadow_and_rollback(self):
        await self.seed()
        await self.edit("15:00")
        with patch.dict(os.environ, EVENT_SYNC_MODE="shadow"):
            await self.drain()
            summary = await self.s.event_sync.shadow(self.s)
            self.assertGreaterEqual(summary["altegio"], 1)
            self.assertGreaterEqual(summary["google"], 1)
            self.assertFalse(self.a.history or self.g.history)
        with patch.dict(os.environ, EVENT_SYNC_MODE="off"):
            await self.edit("16:00", 1)
            await self.drain()
            self.assertFalse(self.a.history or self.g.history)
        await self.drain()
        self.assertEqual((await self.local())["sync_status"], "synced")
        self.assertIn("16:00", self.a.rows["1"]["date"])
        self.assertIn("16:00", self.g.rows["g"]["start"]["dateTime"])

    async def test_26_shadow_and_off_keep_existing_path(self):
        for value in ("shadow", "off"):
            await self.db.events.delete_many({})
            await self.seed()
            with patch.dict(os.environ, EVENT_SYNC_MODE=value):
                await self.edit("15:00")
                self.assertIn("15:00", self.a.rows["1"]["date"])
                self.assertIn("15:00", self.g.rows["g"]["start"]["dateTime"])
                saved = await self.local()
                self.assertNotIn("sync_queue", saved)
                self.assertEqual(self.s.Event(**saved).sync_status, "")

    async def test_27_missing_google_is_not_an_action(self):
        await self.seed(google=False)
        self.assertEqual(self.s.event_sync.display(await self.local())["sync_status"], "synced")

    async def test_28_same_snapshot_saves_only_once(self):
        """Both requests passed the first version check before either one wrote."""
        await self.seed()
        stale = await self.local()
        save = self.s.event_sync.save
        results = await asyncio.gather(
            save(self.s, stale, {"title": "перша"}, "edit", []),
            save(self.s, stale, {"title": "друга"}, "edit", []), return_exceptions=True)
        errors = [r for r in results if isinstance(r, Exception)]
        self.assertEqual([e.status_code for e in errors], [409])
        saved = next(r for r in results if not isinstance(r, Exception))
        self.assertEqual((await self.local())["title"], saved["title"])

    async def test_14_google_create_lost(self):
        await self.seed(False, False)
        self.g.faults["POST"] = ["drop"]
        await self.s.export_event_to_google_calendar("qa")
        await self.drain()
        await self.s.export_event_to_google_calendar("qa")
        await self.drain()
        self.assertEqual(len(self.g.rows), 1)
        self.assertIn((await self.local())["google_calendar_id"], self.g.rows)

    async def test_15_unknown_partial_delete(self):
        await self.seed()
        await self.s.delete_event("qa", REQUEST)
        self.a.faults["DELETE"] = ["drop"]
        self.a.faults["GET"] = [None, "partial"]
        await self.drain()
        self.assertEqual((await self.local())["sync_status"], "action")
        self.assertFalse(self.a.rows)
        self.assertIn("g", self.g.rows)
        await self.s.event_sync.retry(self.s, "qa")
        await self.drain()
        self.assertFalse(self.g.rows)
        self.assertIsNone(await self.local())

    async def test_16_delete_refused_then_stale(self):
        await self.seed()
        await self.s.delete_event("qa", REQUEST)
        self.a.faults["DELETE"] = [503]
        self.a.faults["GET"] = [None, "stale"]
        await self.drain(2)
        self.assertIn("1", self.a.rows)
        self.assertEqual((await self.local())["altegio_id"], "1")
        self.assertIn("g", self.g.rows)

    async def test_17_explicit_manager_only(self):
        await self.seed()
        self.a.records = [{"id": "r", "activity_id": 1, "paid_full": 1}]
        for bypass in ({"force": True}, {"manager_confirmed_cancellation": "false"}):
            with self.assertRaises(self.s.HTTPException):
                await self.s.patch_event("qa", {"cancelled": True, **bypass}, REQUEST)
        self.assertFalse((await self.local()).get("cancelled"))
        self.assertIn("1", self.a.rows)

    async def test_18_resume_price_phase(self):
        await self.seed()
        await self.edit("15:00")
        with patch.object(self.s, "_ensure_altegio_service_price_matches",
                          AsyncMock(side_effect=httpx.ReadTimeout("lost"))):
            await self.drain(1)
        result = {"ok": True, "data": {"id": 11, "price_min": 200, "price_max": 200}}
        with patch.object(self.s.altegio_client, "get_service_detail_result", AsyncMock(return_value=result)):
            await self.drain()
        self.assertIn("15:00", self.a.rows["1"]["date"])
        self.assertIn("15:00", self.g.rows["g"]["start"]["dateTime"])

    async def test_19_existing_linked_booking_blocks_delete(self):
        await self.seed()
        self.a.faults["records"] = ["malformed"]
        with self.assertRaises(self.s.HTTPException):
            await self.s.delete_event("qa", REQUEST)
        self.assertIn("1", self.a.rows)
        self.assertFalse((await self.local()).get("cancelled"))

    async def test_20_resume_unknown_service(self):
        await self.seed(False, False)
        with patch.object(self.s, "_altegio_service_for_new_activity",
                          AsyncMock(side_effect=httpx.ReadTimeout("lost"))):
            await self.s.push_single_event_to_altegio("qa")
            await self.drain(1)
        title = "Зустріч qa"
        mark = self.s._altegio_booking_fingerprint("qa", title, "", 200)
        service = dict(id=11, title=f"{title} · {DAY} · {mark}", booking_title=title,
                       price_min=200, price_max=200, comment="")
        with patch.object(self.s.altegio_client, "get_services", AsyncMock(return_value=[service])):
            await self.drain()
        self.assertEqual(len(self.a.rows), 1)
        self.assertIn((await self.local())["altegio_id"], self.a.rows)

    async def test_21_real_service_price_and_description(self):
        await self.seed()
        self.a.services["11"] = dict(id=11, title="Зустріч qa", comment="попередній",
                                     active=1, is_online=True, capacity=12, price_min=200, price_max=200)
        await self.db.events.update_one({"id": "qa"}, {"$set": {
            "description": "оновлений", "altegio_owned_service_id": 11,
            "base_price": 300, "price_tiers": [{"price": 200, "until": "2020-01-01"}]}})
        with patch.object(self.s, "_ensure_altegio_service_price_matches", self.real_price):
            await self.s._advance_early_bird_prices()
            self.assertEqual(self.a.services["11"]["price_min"], 200)
            await self.drain()
            self.assertEqual(self.a.services["11"]["price_min"], 300)
            self.assertIn("300", self.g.rows["g"]["description"])
            await self.s.sync_single_event_from_altegio("qa", publish_description=True)
            await self.drain()
            self.assertEqual(self.a.services["11"]["comment"], "оновлений")
            self.assertEqual(self.a.services["11"]["price_max"], 300)
            self.assertEqual((await self.local())["sync_status"], "synced")

    async def test_22_shared_service_price(self):
        await self.seed()
        self.a.services["11"] = dict(id=11, title="Зустріч qa", comment="спільний",
                                     active=1, is_online=True, capacity=12, price_min=200, price_max=200)
        await self.db.events.insert_one(sample("qa-shared", False, False))
        self.addAsyncCleanup(self.db.events.delete_one, {"id": "qa-shared"})
        with patch.object(self.s, "_ensure_altegio_service_price_matches", self.real_price):
            await self.s.update_event("qa", self.s.EventUpdate(price=300, version=0))
            await self.drain()
        self.assertEqual((await self.local())["sync_status"], "action")
        self.assertEqual(self.a.services["11"]["price_max"], 200)
        self.assertEqual(self.a.services["11"]["comment"], "спільний")

    async def test_23_create_cancel_restore_series(self):
        payload = self.s.EventCreate(title="Коло EV005", date=DAY, price=200, spots=10,
                                     start_time="14:00", end_time="19:00", event_type="regular", repeat_days=[2])
        new = await self.s.create_event(payload, REQUEST)
        self.addAsyncCleanup(self.db.events.delete_many, {"title": payload.title})
        docs = await self.db.events.find({"title": payload.title}).to_list(None)
        self.assertEqual(len(docs), 6)
        self.assertFalse(self.a.rows or self.g.rows)

        async def flush():
            for doc in docs:
                for _ in range(8):
                    if not await self.s.event_sync.step(self.s, doc["id"], force=True):
                        break

        await flush()
        self.assertEqual((len(self.a.rows), len(self.g.rows)), (6, 6))
        await self.s.cancel_event_series(new["id"], REQUEST)
        await flush()
        self.assertFalse(self.a.rows or self.g.rows)
        await self.s.patch_event(new["id"], {"cancelled": False}, REQUEST)
        await flush()
        self.assertEqual((len(self.a.rows), len(self.g.rows)), (1, 1))
        await self.s.delete_event_series(new["id"], REQUEST)
        await flush()
        self.assertFalse(self.a.rows or self.g.rows)
        self.assertEqual(await self.db.events.count_documents({"title": payload.title}), 0)

    async def test_24_shared_description(self):
        await self.seed()
        self.a.services["11"] = dict(id=11, title="Зустріч qa", comment="спільний",
                                     active=1, is_online=True, capacity=12, price_min=200, price_max=200)
        await self.db.events.insert_one(sample("qa-shared", False, False))
        self.addAsyncCleanup(self.db.events.delete_one, {"id": "qa-shared"})
        await self.db.events.update_one({"id": "qa"}, {"$set": {
            "description": "приватний", "altegio_owned_service_id": 11}})
        await self.s.sync_single_event_from_altegio("qa", publish_description=True)
        await self.drain()
        self.assertEqual((await self.local())["sync_status"], "action")
        self.assertEqual(self.a.services["11"]["comment"], "спільний")
        self.assertEqual(len(self.a.rows), 1)

    async def test_25_autonomous_restart(self):
        await self.seed()
        await self.edit("15:00")
        self.g.faults["PUT"] = ["drop"]
        await self.drain(2)
        self.assertTrue((await self.local())["sync_queue"])
        # Real poll and retry deadline, no manual step or force.
        task = asyncio.create_task(self.s.event_sync.worker(self.s))
        try:
            for _ in range(30):
                if not (await self.local())["sync_queue"]:
                    break
                await asyncio.sleep(.2)
            self.assertEqual((await self.local())["sync_status"], "synced")
            self.assertIn("15:00", self.g.rows["g"]["start"]["dateTime"])
            self.assertIn("15:00", self.a.rows["1"]["date"])
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
