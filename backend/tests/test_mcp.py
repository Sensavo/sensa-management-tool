"""Run with PORIADOK_QA_MONGO_URL=mongodb://127.0.0.1:27831 python3 -m pytest backend/tests/test_mcp.py"""
import asyncio
import json
import os
import re
import unittest
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import httpx
from motor.motor_asyncio import AsyncIOMotorClient

from backend import mcp_server as m

URL = os.getenv("PORIADOK_QA_MONGO_URL", "")
PASSWORD = "test-only-Порядок"
VERIFIER = "z" * 64


@unittest.skipUnless(URL, "requires a local MongoDB")
class Connector(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.assertRegex(URL, r"^mongodb://(?:127\.0\.0\.1|localhost):\d+/?$")
        env = patch.dict(os.environ, MONGO_URL=URL, DB_NAME="poriadok_qa", PORIADOK_ACCESS_CODE="",
                         TELEGRAM_BOT_TOKEN="", ALTEGIO_USER_TOKEN="", ALTEGIO_PUSH_USER_TOKEN="",
                         ALTEGIO_PARTNER_TOKEN="")
        env.start()
        self.addCleanup(env.stop)
        with patch("dotenv.load_dotenv"):
            from backend import server
        mongo = AsyncIOMotorClient(URL, serverSelectionTimeoutMS=2000)
        self.addCleanup(mongo.close)
        prefix = "wid_" + uuid4().hex + "_"
        names = ("settings", "events", "standalone_tasks", "mcp_clients", "mcp_grants", "mcp_limits")
        self.db = SimpleNamespace(**{k: mongo.poriadok_qa[prefix + k] for k in names})
        for collection in vars(self.db).values():
            self.addAsyncCleanup(collection.drop)
        await m.ensure_indexes(self.db)
        db_patch = patch.object(server, "db", self.db)
        db_patch.start()
        self.addCleanup(db_patch.stop)
        gate = patch.object(server, "PORIADOK_ACCESS_CODE", PASSWORD)
        gate.start()
        self.addCleanup(gate.stop)
        os.environ["PORIADOK_ACCESS_CODE"] = PASSWORD
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url=m.ISSUER)
        self.addAsyncCleanup(self.http.aclose)
        self.today = m.now().astimezone(m.KYIV).date()

    async def login(self, method="none", callback=m.CALLBACKS[0]):
        r = await self.http.post("/oauth/register", json={"redirect_uris": [callback],
                                "token_endpoint_auth_method": method})
        self.assertEqual(r.status_code, 201)
        client = r.json()
        cid = client["client_id"]
        params = dict(client_id=cid, redirect_uri=callback, response_type="code", resource=m.RESOURCE,
                      state="abc&123", code_challenge=m.challenge(VERIFIER), code_challenge_method="S256")
        url = "/oauth/authorize"
        for bad in ({"redirect_uri": "https://example.org"}, {"code_challenge_method": "plain"}):
            self.assertEqual((await self.http.get(url, params={**params, **bad})).status_code, 400)
        form = await self.http.get(url, params=params)
        self.assertEqual(form.status_code, 200)
        self.assertEqual(form.headers["referrer-policy"], "strict-origin")
        csrf = re.search('name="csrf" value="([^"]+)"', form.text)[1]
        bad_form = await self.http.post(url, data={"csrf": "no", "access_code": "no"})
        self.assertEqual(bad_form.json(), {"error": "access_denied"})
        for bad in ({"access_code": "wrong-qa-input"}, {"csrf": "no"}):
            r = await self.http.post(url, data={"access_code": PASSWORD, "csrf": csrf, **bad})
            self.assertEqual(r.status_code, 403)
            if "access_code" in bad:
                self.assertNotIn(bad["access_code"], r.text)
                self.assertIn(f'name="csrf" value="{csrf}"', r.text)
                self.assertIn('type="password"', r.text)
                self.assertEqual(r.headers["referrer-policy"], "strict-origin")
        for origin in ("null", "https://example.org"):
            denied = await self.http.post(url, headers={"Origin": origin},
                                          data=dict(access_code=PASSWORD, csrf=csrf))
            self.assertEqual(denied.status_code, 403)
        r = await self.http.post(url, headers={"Origin": m.ISSUER},
                                 data=dict(access_code=" " + PASSWORD + "\u00a0", csrf=csrf))
        self.assertEqual(r.status_code, 303)
        location = r.headers["location"]
        self.assertEqual(location.split("?")[0], callback)
        self.assertNotIn("test-only", location)
        query = parse_qs(urlsplit(location).query)
        self.assertEqual(query["state"], ["abc&123"])
        self.creds = {"client_id": cid}
        self.auth = None
        if method == "client_secret_post":
            self.creds["client_secret"] = client["client_secret"]
        if method == "client_secret_basic":
            self.auth = (cid, client["client_secret"])
        data = dict(grant_type="authorization_code", code=query["code"][0],
                    code_verifier=VERIFIER, redirect_uri=callback)
        self.assertEqual((await self.exchange({**data, "code_verifier": "x"*64})).status_code, 400)
        r = await self.exchange(data)
        self.assertEqual(r.status_code, 200)
        self.assertEqual((await self.exchange(data)).status_code, 400)
        self.http.headers["Authorization"] = "Bearer " + r.json()["access_token"]
        return r.json()

    async def exchange(self, data):
        return await self.http.post("/oauth/token", data={**self.creds, **data}, auth=self.auth)

    async def rpc(self, method, params=None):
        r = await self.http.post("/mcp", json={"jsonrpc": "2.0", "method": method, "id": 7, "params": params or {}})
        self.assertEqual(r.status_code, 200)
        return r.json()

    async def call(self, name, **args):
        result = (await self.rpc("tools/call", {"name": name, "arguments": args}))["result"]
        self.assertEqual(json.loads(result["content"][0]["text"]), result["structuredContent"])
        return result["structuredContent"]

    async def test_oauth(self):
        for method in ("GET", "POST"):
            r = await self.http.request(method, "/mcp")
            self.assertEqual(r.status_code, 401)
            self.assertEqual(r.headers["www-authenticate"],
                             f'Bearer resource_metadata="{m.ISSUER}/.well-known/oauth-protected-resource"')
        self.assertEqual((await self.http.get("/api/settings")).status_code, 401)
        resource = (await self.http.get("/.well-known/oauth-protected-resource")).json()
        self.assertEqual(resource["resource"], m.RESOURCE)
        metadata = (await self.http.get("/.well-known/oauth-authorization-server")).json()
        self.assertEqual(metadata["code_challenge_methods_supported"], ["S256"])
        bad = await self.http.post("/oauth/register", json={"redirect_uris": [*m.CALLBACKS[:1], "https://example.org"]})
        self.assertEqual(bad.status_code, 400)
        tokens = await self.login()
        self.assertEqual(tokens["expires_in"], 3600)
        for key in ("access_token", "refresh_token"):
            doc = await self.db.mcp_grants.find_one({"_id": m.digest(tokens[key])})
            self.assertTrue(doc)
            self.assertNotIn(tokens[key], str(doc))
        refresh = dict(grant_type="refresh_token", refresh_token=tokens["refresh_token"], resource=m.RESOURCE)
        del self.http.headers["Authorization"]
        self.assertEqual((await self.exchange({**refresh, "resource": "https://example.org"})).status_code, 400)
        rotated = (await self.exchange(refresh)).json()
        self.assertNotEqual(rotated["refresh_token"], tokens["refresh_token"])
        bearer = {"Authorization": "Bearer " + rotated["access_token"]}
        self.assertEqual((await self.http.get("/mcp", headers=bearer)).status_code, 405)
        self.assertEqual((await self.exchange(refresh)).status_code, 400)
        self.assertEqual((await self.http.get("/mcp", headers=bearer)).status_code, 401)

    async def test_transport(self):
        tokens = await self.login("client_secret_basic", m.CALLBACKS[1])
        self.assertEqual((await self.rpc("initialize"))["result"]["protocolVersion"], "2025-06-18")
        notification = {"jsonrpc": "2.0", "method": "notifications/initialized"}
        self.assertEqual((await self.http.post("/mcp", json=notification)).status_code, 202)
        self.assertEqual((await self.http.post("/mcp", headers={"Origin": "https://example.org"})).status_code, 403)
        tools = (await self.rpc("tools/list"))["result"]["tools"]
        self.assertEqual([t["name"] for t in tools], ["list_today", "list_upcoming_events", "complete_task"])
        self.assertEqual([t["annotations"]["readOnlyHint"] for t in tools], [True, True, False])
        for days in (0, 15, True, "7"):
            response = await self.rpc("tools/call", {"name": "list_upcoming_events", "arguments": {"days": days}})
            self.assertEqual(response["error"]["code"], -32602)
        await self.db.mcp_grants.update_one({"_id": m.digest(tokens["access_token"])},
                                            {"$set": {"expires": m.now() - timedelta(seconds=1)}})
        self.assertEqual((await self.http.get("/mcp")).status_code, 401)

    async def test_tools(self):
        await self.login("client_secret_post")
        today = self.today.isoformat()
        past = (self.today - timedelta(days=1)).isoformat()
        future = (self.today + timedelta(days=7)).isoformat()
        event = dict(id="e", title="Сад", date=today, start_time="23:00", end_time="01:00",
                     reminders={"check_info": past, "pay_master": today, "send_feedback": today},
                     completed_tasks={"send_feedback": "done"}, smm_tasks={"smm_select_media": today},
                     marketing_tasks={"mktg_check_announce": today, "mktg_start_targeting": today},
                     task_overrides={"check_info": {"title": "Звірити дату"}}, phone="+380000000000", price=555)
        await self.db.events.insert_many([event.copy(), {**event, "id": "past", "date": past},
            {**event, "id": "cancel", "cancelled": True}, {**event, "id": "arch", "archived": True},
            {"id": "later", "title": "Коло", "date": future}])
        await self.db.standalone_tasks.insert_many([
            {"id": "one", "title": "Світло", "date": today, "event_id": "e"},
            {"id": "two", "title": "Звук", "date": today, "type": "smm"},
            {"id": "hidden", "title": "Номер +380 67 123 45 67", "date": today},
            {"id": "done", "title": "Лист", "date": today, "completed": True},
            {"id": "later", "title": "План", "date": future, "event_id": "e"}])
        rows = (await self.call("list_today"))["tasks"]
        self.assertEqual(len(rows), 5)
        self.assertEqual(next(t["url"] for t in rows if t["id"] == "two"), m.APP + "/?task=two")
        self.assertEqual(rows[0]["title"], "Звірити дату")
        self.assertTrue(rows[0]["overdue"])
        self.assertEqual(rows[0]["url"], m.APP + "/event/e/view")
        self.assertEqual(set(rows[0]), set("id kind title due overdue event_title event_start url".split()))
        self.assertEqual({r["kind"] for r in rows}, {"standalone", "reminder", "smm", "marketing"})
        events = (await self.call("list_upcoming_events"))["events"]
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["open_tasks"], 5)
        self.assertTrue(events[0]["end"].startswith(str(self.today + timedelta(days=1))))
        self.assertEqual(len((await self.call("list_upcoming_events", days=14))["events"]), 2)
        for bad in ("e:pay_master", "e:missing", "e:$set"):
            self.assertFalse((await self.call("complete_task", id=bad, kind="reminder"))["ok"])
        for row in rows:
            for _ in range(2):
                result = await self.call("complete_task", id=row["id"], kind=row["kind"])
                self.assertEqual(result, {"ok": True, "id": row["id"]})
        self.assertEqual((await self.call("list_today"))["tasks"], [])
        self.assertEqual((await self.call("list_upcoming_events"))["events"][0]["open_tasks"], 1)

    async def test_limit(self):
        await self.login()
        await self.db.standalone_tasks.insert_many([
            dict(id=f"t{i}", title="Зустріч", date=str(self.today - timedelta(days=i))) for i in range(45)])
        rows = (await self.call("list_today"))["tasks"]
        self.assertEqual(len(rows), 40)
        self.assertEqual(rows[0]["id"], "t44")

    async def test_concurrent_refresh(self):
        tokens = await self.login()
        del self.http.headers["Authorization"]
        data = dict(grant_type="refresh_token", refresh_token=tokens["refresh_token"])
        pair = await asyncio.gather(self.exchange(data), self.exchange(data))
        statuses = sorted(r.status_code for r in pair)
        self.assertIn(statuses, ([200, 400], [400, 400]))
        if statuses == [400, 400]:
            self.assertIsNotNone(await self.db.mcp_grants.find_one({"_id": {"$regex": "^revoked:"}}))
            return
        result = next(r.json() for r in pair if r.status_code == 200)
        denied = await self.http.get("/mcp", headers={"Authorization": "Bearer " + result["access_token"]})
        self.assertEqual(denied.status_code, 401)
        self.assertEqual((await self.exchange({**data, "refresh_token": result["refresh_token"]})).status_code, 400)

    async def test_concurrent_completion(self):
        await self.login()
        eid = "12345678-1234-4123-8123-abcdefabcdef"
        today = str(self.today)
        await self.db.events.insert_one(dict(id=eid, title="Сад", date=today,
            reminders={"check_info": today, "send_feedback": today}))
        rows = (await self.call("list_today"))["tasks"]
        self.assertEqual(len(rows), 2)
        await asyncio.gather(*(self.call("complete_task", id=row["id"], kind=row["kind"]) for row in rows))
        saved = await self.db.events.find_one({"id": eid})
        self.assertEqual(set(saved["completed_tasks"]), {"send_feedback", "check_info"})
        await self.call("complete_task", id=rows[0]["id"], kind="reminder")
        self.assertEqual((await self.db.events.find_one({"id": eid})), saved)
        from backend import server
        with patch.object(server, "PORIADOK_ACCESS_CODE", "qa"):
            r = await self.http.post("/api/tasks/complete", headers={"X-Access-Code": "qa"},
                                 json={"event_id": eid, "reminder_id": "check_info", "completed": False})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(set(r.json()["completed_tasks"]), {"send_feedback"})

    async def test_numeric_uuid_reminder(self):
        await self.login()
        key = "12345678-1234-4123-8123-abcdefabcdef"
        today = str(self.today)
        await self.db.settings.insert_one({"id": "global_settings",
            "reminder_types": [{"id": key, "name": "Підготувати зал"}]})
        await self.db.events.insert_one(dict(id="event", title="Сад", date=today, reminders={key: today}))
        await self.db.standalone_tasks.insert_one(dict(id=key, title="Світло", date=today))
        rows = (await self.call("list_today"))["tasks"]
        self.assertEqual({t["id"] for t in rows}, {key, "event:" + key})
        for row in rows:
            self.assertTrue((await self.call("complete_task", id=row["id"], kind=row["kind"]))["ok"])

    async def test_standalone_link_outside_first_page(self):
        from backend import server
        await self.db.standalone_tasks.insert_many([
            dict(id=str(i), title="Та сама назва", date=str(self.today)) for i in range(1001)])
        first = await server.get_standalone_tasks()
        missing, = set(map(str, range(1001))) - {t["id"] for t in first}
        self.assertEqual(len(await server.get_standalone_tasks(first[0]["id"])), 1000)
        self.assertIn(missing, {t["id"] for t in await server.get_standalone_tasks(missing)})

    async def test_private_standalone_tasks(self):
        await self.login()
        private = {"cancel-e-participants": "Нова назва", "cancel-e-external-cleanup": "Перевірити",
                   "refund": "Повернути кошти", "credit": "Занести на депозит", "cash": "Гроші"}
        await self.db.standalone_tasks.insert_many([
            dict(id=k, title=v, date=str(self.today)) for k, v in private.items()])
        self.assertEqual((await self.call("list_today"))["tasks"], [])
        for key in private:
            self.assertFalse((await self.call("complete_task", id=key, kind="standalone"))["ok"])
        self.assertEqual(await self.db.standalone_tasks.count_documents({"completed": True}), 0)
