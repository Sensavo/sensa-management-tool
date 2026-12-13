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

URI = "mongodb://127.0.0.1:27505"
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
            elif method == "GET" and not s.google:
                values = list(s.rows.values()) if "/records/" not in path else s.records
                data = {"data": values, "meta": {"total_count": len(values)}, "success": True}
                if fault in ("stale", "partial"):
                    data["data"] = []
                    data["meta"]["total_count"] = int(fault == "partial")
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

    do_GET = do_POST = do_PUT = do_DELETE = handle_request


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
    assert os.environ["MONGO_URL"] == URI and os.environ["DB_NAME"] == "poriadok_qa"
    client = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=2000)
    overrides = dict(db=client.poriadok_qa, ALTEGIO_BASE_URL_V2=a, ALTEGIO_BASE_URL=a,
                     ALTEGIO_PARTNER_TOKEN="fake", ALTEGIO_USER_TOKEN="fake",
                     ALTEGIO_DEFAULT_STAFF_ID=0, ALTEGIO_PUSH_USER_TOKEN="fake",
                     get_google_calendar_service=AsyncMock(return_value=Calendar(g)),
                     _altegio_service_for_new_activity=AsyncMock(return_value=11),
                     _resolve_altegio_service_id=AsyncMock(return_value=11),
                     _ensure_altegio_service_price_matches=AsyncMock(return_value={}),
                     _altegio_service_state=AsyncMock(return_value=None),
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
