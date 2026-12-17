"""Run with PORIADOK_QA_MONGO_URL=mongodb://127.0.0.1:27831 python3 -m pytest backend/tests/test_mcp.py"""
import asyncio
import json
import os
import re
import unittest
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch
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
                         ALTEGIO_PARTNER_TOKEN="", META_ACCESS_TOKEN="", ADS_DRY_RUN="1")
        env.start()
        self.addCleanup(env.stop)
        with patch("dotenv.load_dotenv"):
            from backend import server
        mongo = AsyncIOMotorClient(URL, serverSelectionTimeoutMS=2000)
        self.addCleanup(mongo.close)
        prefix = "wid_" + uuid4().hex + "_"
        names = ("settings", "events", "standalone_tasks", "mcp_clients", "mcp_grants", "mcp_limits",
                 "ad_campaigns", "ad_card_stats", "ad_daily_insights", "ad_locks", "task_runs", "mcp_decisions")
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
        self.server = server
        self.today = m.now().astimezone(m.KYIV).date()

    async def login(self, method="none", callback=m.CALLBACKS[0], manager=None):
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
        data = dict(access_code=" " + PASSWORD + "\u00a0", csrf=csrf)
        if manager:
            data["manager"] = "yes"
        r = await self.http.post(url, headers={"Origin": m.ISSUER}, data=data)
        if manager:
            self.assertEqual(r.status_code, 200)
            self.assertNotIn(PASSWORD, r.text)
            payload = {"continue": "yes", "csrf": csrf}
            sent = self.server.send_telegram.await_args.kwargs["reply_markup"]
            button = sent.inline_keyboard[0][int(manager == "deny")]
            self.assertIn(button.callback_data.split(":")[-1][:6].upper(), r.text)
            self.assertEqual((await self.http.post(url, data=payload)).status_code, 200)
            query = SimpleNamespace(data=button.callback_data, answer=AsyncMock(), edit_message_text=AsyncMock())
            update = SimpleNamespace(callback_query=query, effective_chat=SimpleNamespace(id=567))
            handler = self.server.telegram_app.add_handler.call_args.args[0]
            await handler.callback(update, None)
            self.assertEqual((await self.http.post(url, data=payload)).status_code, 200)
            update.effective_chat.id = 123
            await handler.callback(update, None)
            await handler.callback(update, None)
            self.assertEqual(query.edit_message_text.await_count, 1)
            r = await self.http.post(url, headers={"Origin": m.ISSUER}, data=payload)
            if manager == "deny":
                self.assertEqual(r.status_code, 403)
                return
            self.assertEqual((await self.http.post(url, data=payload)).status_code, 403)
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

    async def test_today_columns(self):
        await self.login("client_secret_post")
        today = self.today.isoformat()
        await self.db.events.insert_one(dict(
            id="e", title="Сад", date=today, reminders={"check_info": today},
            smm_tasks={"smm_select_media": today}, marketing_tasks={"mktg_check_announce": today},
            task_overrides={"check_info": {"assignee": "kasya"}, "smm_select_media": {"assignee": "vo"}}))
        await self.db.standalone_tasks.insert_many([
            dict(id="a", date=today, title="План"),
            dict(id="b", date=today, title="Текст", type="smm"),
            dict(id="c", date=today, title="Разом", teamwork=True, assignee="manager",
                 team_members=["karolina", "marketing", "vo"]),
            dict(id="d", date=today, title="Анонс", type="smm", assignee="manager")])

        async def ids(column):
            return [row["id"] for row in (await self.call("list_today", column=column))["tasks"]]

        self.assertEqual(await ids("manager"), ["a", "c", "d"])
        self.assertEqual(await ids("smm"), ["b", "e:check_info"])
        self.assertEqual(await ids("marketing"), ["c", "e:mktg_check_announce", "e:smm_select_media"])
        self.assertEqual(await ids("all"), [t["id"] for t in (await self.call("list_today"))["tasks"]])
        self.assertEqual(len(await ids("all")), 7)
        for bad in ("vo", None, ["smm"]):
            reply = await self.rpc("tools/call", {"name": "list_today", "arguments": {"column": bad}})
            self.assertEqual(reply["error"]["code"], -32602)
        await self.db.standalone_tasks.insert_many([
            dict(id=f"old{i}", title="Раніше", date=(self.today - timedelta(days=1)).isoformat())
            for i in range(41)])
        self.assertEqual(len(await ids("all")), 40)
        self.assertEqual(await ids("smm"), ["b", "e:check_info"])
        self.assertTrue((await self.call("complete_task", kind="reminder", id="e:check_info"))["ok"])
        self.assertEqual(await ids("smm"), ["b"])

    async def test_fairy_and_vo_columns(self):
        await self.login("client_secret_post")
        today = self.today.isoformat()
        tools = (await self.rpc("tools/list"))["result"]["tools"]
        schema = next(t for t in tools if t["name"] == "list_today")["inputSchema"]
        self.assertIn("fairy", schema["properties"]["column"]["enum"])

        async def ids(column):
            return [t["id"] for t in (await self.call("list_today", column=column))["tasks"]]

        self.assertEqual(await ids("fairy"), [])
        await self.db.events.insert_one(dict(
            id="e", title="Сад", date=today, reminders={"check_info": today},
            task_overrides={"check_info": {"assignee": "fairy"}},
            marketing_tasks={"mktg_check_announce": today}))
        await self.db.standalone_tasks.insert_many([
            dict(id="f", date=today, title="Квіти", assignee="fairy"),
            dict(id="v", date=today, title="План", assignee="vo"),
            dict(id="t", date=today, title="Разом", teamwork=True, assignee="marketer",
                 team_members=["fairy", "vo"])])
        self.assertEqual(await ids("fairy"), ["e:check_info", "f", "t"])
        self.assertEqual(await ids("marketing"), ["e:mktg_check_announce", "t", "v"])
        self.assertEqual(await ids("manager"), [])
        self.assertEqual(await ids("smm"), [])
        self.assertEqual(await ids("all"), ["e:check_info", "e:mktg_check_announce", "f", "t", "v"])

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

    async def manager(self, choice="allow"):
        os.environ["MCP_MANAGER_CHAT_SHA256"] = m.digest("mcp-manager:123")
        for key, value in {
            "telegram_app": SimpleNamespace(handlers={}, add_handler=Mock()),
            "_telegram_send_setting": AsyncMock(return_value={"telegram_chat_id": 123}),
            "_telegram_is_marketer": AsyncMock(return_value=True),
            "send_telegram": AsyncMock(return_value=True),
        }.items():
            stub = patch.object(self.server, key, value)
            stub.start()
            self.addCleanup(stub.stop)
        return await self.login(manager=choice)

    async def test_manager_grant(self):
        await self.login()
        r = await self.rpc("tools/call", {"name": "decide", "arguments": {
            "kind": "ad_operation", "id": "fake", "approve": True}})
        self.assertEqual(r["error"]["code"], -32602)
        del self.http.headers["Authorization"]
        tokens = await self.manager()
        del self.http.headers["Authorization"]
        pair = await self.exchange(dict(grant_type="refresh_token", refresh_token=tokens["refresh_token"]))
        self.http.headers["Authorization"] = "Bearer " + pair.json()["access_token"]
        tools = (await self.rpc("tools/list"))["result"]["tools"]
        self.assertEqual([t["name"] for t in tools[-4:]], ["ads_summary", "week_events", "pending_decisions", "decide"])
        self.assertEqual([t["annotations"]["readOnlyHint"] for t in tools[-4:]], [True, True, True, False])
        self.assertTrue(all(not t["annotations"]["destructiveHint"] for t in tools))
        self.server._telegram_send_setting.return_value = {"telegram_chat_id": 456}
        self.assertEqual(len((await self.rpc("tools/list"))["result"]["tools"]), 3)

    async def test_telegram_denial(self):
        await self.manager("deny")
        self.assertEqual(await self.db.mcp_grants.count_documents({"type": "code"}), 0)

    async def test_week(self):
        await self.manager()
        await self.db.events.insert_many([
            dict(id="e", date=str(self.today), title="Сад", spots=16, altegio_booked_count=14,
                 reminders={"check_info": str(self.today)}, phone="123", clients=["PRIVATE"], price=1200),
            dict(id="future", date=str(self.today + timedelta(days=7)), title="Інша"),
            dict(id="unsynced", date=str(self.today + timedelta(days=6)), title="Вечір", spots=20)])
        rows = (await self.call("week_events"))["events"]
        self.assertEqual(rows[0], dict(id="e", title="Сад", seats_total=16, seats_taken=14,
                         start=str(self.today), url=m.APP + "/event/e/view", open_tasks=1))
        self.assertEqual(len(rows), 2)
        self.assertIsNone(rows[1]["seats_taken"])

    def insight(self, group, ago, spend, leads):
        stamp = str(self.today - timedelta(days=ago))
        return {"op": "graph", "args": {"method": "GET", "path": group + "/insights",
            "body": {"fields": "spend,actions", "time_range": {"since": stamp, "until": stamp}}},
            "result": {"data": [{"spend": spend, "actions": [
                {"action_type": self.server.meta_ads.CONVERSATION_STARTED, "value": str(leads)}]}]}}

    async def campaign(self, **extra):
        row = dict(id="c", event_id="e", dry_run=True, status="active", destination="direct",
                   created_at=m.now().isoformat(), ends_at=(m.now() + timedelta(hours=6)).isoformat(),
                   daily_budget=200, spent_total=0, meta={"campaign_id": "camp", "adset_ids": ["a", "b"],
                                                         "ad_ids": []})
        await self.db.ad_campaigns.insert_one({**row, **extra})
        await self.db.events.insert_one(dict(id="e", date=str(self.today + timedelta(days=6)),
            title="Сад", spots=20, altegio_booked_count=10, price=1000))

    async def test_summary(self):
        await self.manager()
        ops = [self.insight("a", 0, "1", 1), self.insight("a", 0, "300.25", 2),
               self.insight("camp", 0, "1500", 8), self.insight("ad1", 0, "800", 4),
               self.insight("b", 7, "90", 0), self.insight("a", 7, "30", 0)]
        await self.campaign(ops=ops)
        await self.db.ad_card_stats.insert_one({"_id": "c", "campaign": "camp", "dry_run": True,
            "day": str(self.today), "result": {"adset_stats": [
                {"adset_id": "b", "spend": 61.25, "conversations": 1, "clients": ["SECRET"]}]}})
        await self.db.ad_campaigns.insert_one({"id": "other", "dry_run": False, "status": "active",
            "meta": {"adset_ids": ["a"]}, "ops": [self.insight("a", 0, "99", 1)]})
        with patch.object(self.server.meta_ads.Graph, "request", side_effect=AssertionError("no Meta")):
            data = await self.call("ads_summary")
        self.assertEqual(data["prev"], dict(spend=120, leads=0, cost_per_lead=None,
            note="витрати без лідів", days_with_data=7, today_partial=False, sales=None))
        self.assertIsNone(data["sales"])
        self.assertEqual((data["spend"], data["leads"], data["cost_per_lead"]), (361.5, 3, 121))
        self.assertEqual(len(data["daily"]), 7)
        self.assertEqual(data["daily"][-1], dict(date=str(self.today), spend=361.5, leads=3))
        self.assertEqual(len((await self.call("ads_summary", days=30))["daily"]), 30)
        for value in (1, 7.0, True, "7", 31):
            r = await self.rpc("tools/call", {"name": "ads_summary", "arguments": {"days": value}})
            self.assertEqual(r["error"]["code"], -32602)
        await self.db.ad_card_stats.delete_many({})
        gap = await self.call("ads_summary")
        self.assertTrue(gap["today_partial"])
        self.assertEqual((gap["spend"], gap["leads"], gap["days_with_data"]), (300.25, 2, 7))
        self.assertEqual(gap["daily"][-1]["leads"], 2)

    async def test_history_gaps_and_zero_days(self):
        await self.manager()
        await self.campaign(started_at=str(self.today - timedelta(days=14)), ops=[
            self.insight("a", 2, 0, 0), self.insight("b", 2, 0, 0),
            self.insight("a", 1, 17, 2), self.insight("b", 1, 4, 0)])
        data = await self.call("ads_summary")
        self.assertEqual(data["days_with_data"], 2)
        self.assertEqual((data["spend"], data["leads"], data["cost_per_lead"]), (21, 2, 11))
        self.assertEqual(data["prev"]["days_with_data"], 0)
        self.assertIsNone(data["prev"]["spend"])
        self.assertIsNone(data["daily"][0]["spend"])
        self.assertEqual(data["daily"][-3]["spend"], 0)
        self.assertIsNone(data["daily"][-1]["spend"])
        self.assertIsNone(data["daily"][-1]["leads"])
        self.assertTrue(data["today_partial"])

    async def test_no_campaign_history(self):
        await self.manager()
        data = await self.call("ads_summary")
        self.assertEqual(data["campaigns"], [])
        for period in (data, data["prev"]):
            self.assertEqual(period["days_with_data"], 0)
            self.assertIsNone(period["spend"])
            self.assertIsNone(period["leads"])

    async def test_single_campaign_with_gaps(self):
        await self.manager()
        await self.campaign(started_at=str(self.today - timedelta(days=4)),
            ops=[self.insight("a", 1, 43, 2), self.insight("b", 1, 0, 0)])
        data = await self.call("ads_summary")
        self.assertEqual(data["campaigns"], [dict(id="c", name="сад", spend=43, leads=2,
            cost_per_lead=22, status="active", budget_share=1, meta_campaign_id=None, prev_cost_per_lead=None)])
        self.assertEqual(data["spend"], 43)

    async def test_campaign_ranking_and_share(self):
        await self.manager()
        for cid, title, spend, leads, day in [
                ("cheap", "КАДЛ", 30, 2, 0), ("high", "Body Art", 90, 1, 0),
                ("none", "Акройога", 80, 0, 0), ("zero", "Тиша", 0, 0, 0),
                ("old", "Архів", 500, 1, 8)]:
            await self.db.events.insert_one({"id": cid, "title": title})
            await self.db.ad_campaigns.insert_one(dict(id=cid, event_id=cid, dry_run=True,
                status="stopped" if cid in ("old", "high") else "active", destination="direct",
                created_at=m.now().isoformat(), meta={"campaign_id": "tech", "adset_ids": [cid]},
                ops=[self.insight(cid, day, spend, leads)]))
        data = await self.call("ads_summary")
        rows = data["campaigns"]
        self.assertEqual([x["name"] for x in rows], ["акройога", "body art", "кадл", "тиша"])
        self.assertEqual([x["cost_per_lead"] for x in rows], [None, 90, 15, None])
        self.assertEqual([x["budget_share"] for x in rows], [.4, .45, .15, 0])
        self.assertEqual(rows[1]["status"], "paused")
        self.assertEqual(sum(x["spend"] for x in rows), data["spend"])
        self.assertEqual(len((await self.call("ads_summary", days=30))["campaigns"]), 5)

    async def test_campaign_links_and_previous_cost(self):
        await self.manager()
        await self.db.events.insert_one({"id": "e", "title": "Кадл"})
        for i, (status, spend) in enumerate([("active", 0), ("active", 50), ("paused", 30),
                                               ("paused", 0), ("stopped", 0)]):
            aid = f"group{i}"
            await self.db.ad_campaigns.insert_one(dict(
                id=f"c{i}", event_id="e", dry_run=True, status=status, destination="direct",
                created_at=m.now().isoformat(), meta={"campaign_id": str(9007199254740993+i),
                    "adset_ids": [aid], "access_token": "SECRET"},
                ops=[self.insight(aid, 0, spend, int(bool(spend))),
                     self.insight(aid, 7, 301+i, 2 if i else 0)]))
        with patch.dict(os.environ, META_AD_ACCOUNT_ID="act_9007199254740999"):
            data = await self.call("ads_summary")
        self.assertEqual(data["ad_account_id"], "9007199254740999")
        self.assertNotIn("SECRET", json.dumps(data))
        rows = data["campaigns"]
        self.assertEqual([r["id"] for r in rows], ["c1", "c2", "c0"])
        self.assertEqual([r["name"] for r in rows], ["кадл"] * 3)
        self.assertEqual([r["prev_cost_per_lead"] for r in rows], [151, 152, None])
        self.assertEqual(rows[0]["meta_campaign_id"], "9007199254740994")
        self.assertEqual(rows[1]["status"], "paused")
        self.assertEqual(data["prev"]["spend"], 1515)
        self.assertEqual(data["spend"], 80)
        self.assertEqual(rows[1]["budget_share"], 30/80)

    async def test_campaign_previous_week_for_month(self):
        await self.manager()
        await self.campaign(ops=[self.insight("a", 30, 90, 1), self.insight("a", 36, 110, 1),
                                 self.insight("a", 37, 400, 1)])
        data = await self.call("ads_summary", days=30)
        self.assertEqual(data["campaigns"][0]["prev_cost_per_lead"], 100)
        self.assertEqual(data["prev"]["cost_per_lead"], 200)

    async def test_paused_empty_and_missing_ids(self):
        await self.manager()
        await self.campaign(status="paused", meta={"adset_ids": ["a"]}, ops=[self.insight("a", 0, 0, 0)])
        with patch.dict(os.environ, META_AD_ACCOUNT_ID="act_123&token=SECRET"):
            data = await self.call("ads_summary")
            self.assertEqual(data["campaigns"], [])
            self.assertIsNone(data["ad_account_id"])
        await self.db.ad_campaigns.update_one({"id": "c"}, {"$set": {"status": "active"}})
        with patch.dict(os.environ, META_AD_ACCOUNT_ID="12345"):
            data = await self.call("ads_summary")
            self.assertEqual(data["ad_account_id"], "12345")
            self.assertIsNone(data["campaigns"][0]["meta_campaign_id"])

    async def test_widget_refresh(self):
        await self.campaign(dry_run=False, meta={"campaign_id": "120253089337730458", "adset_ids": ["a", "b"]})
        await self.db.ad_campaigns.update_one({"id": "c"}, {"$set": {
            "started_at": str(self.today - timedelta(days=1)),
            "ops": [self.insight("a", 1, 999, 0), self.insight("b", 1, 999, 0)]}})
        graph = Mock(dry=False, account="act_123")
        graph.request = AsyncMock(return_value={"data": [{"date_start": str(self.today), "spend": "120",
            "actions": [{"action_type": self.server.meta_ads.CONVERSATION_STARTED, "value": "1"}]}]})
        with patch.object(self.server.meta_ads, "Graph", return_value=graph), patch.object(
                self.server, "TELEGRAM_BOT_USERNAME", "example_bot"):
            data = await m.ads_summary(self.server, 7, False, force=True)
            self.assertTrue(data["complete"] and data["refreshed"])
            self.assertEqual(data["date_from"], str(self.today - timedelta(days=6)))
            self.assertEqual(data["spend"], 240)
            self.assertEqual(data["today"]["leads"], 2)
            info = data["details"]["c"]
            self.assertEqual(info["url"], "https://t.me/example_bot?start=ads_120253089337730458")
            self.assertEqual(info["booked"], 10)
            self.assertEqual(info["groups"]["a"]["today"]["spend"], 120)
            cached = await m.ads_summary(self.server, 7, False)
            self.assertNotIn("groups", cached["details"]["c"])
            self.assertEqual(graph.request.await_count, 2)
            graph.request.side_effect = self.server.meta_ads.AdsError("offline")
            failed = await m.ads_summary(self.server, 7, False, force=True)
            self.assertFalse(failed["refreshed"])
            self.assertEqual(failed["data_as_of"], data["data_as_of"])
            self.assertEqual(graph.request.await_count, 4)
            await self.db.ad_daily_insights.delete_one({"_id": f"a:{self.today}"})
            gap = await m.ads_summary(self.server, 7, False, force=True)
            self.assertFalse(gap["complete"])
            self.assertIsNone(gap["data_as_of"])
            graph.request.side_effect = None
            graph.request.return_value = {"data": [{"date_start": str(self.today), "spend": "5"}]}
            partial = await m.ads_summary(self.server, 7, False, force=True)
            self.assertFalse(partial["refreshed"])
            self.assertFalse(partial["complete"])

    async def test_insights_backfill(self):
        dates = [str(self.today - timedelta(days=i)) for i in (2, 1, 0)]
        expected = {d: {("c", "a")} for d in dates}
        graph = Mock(dry=False)
        graph.request = AsyncMock(return_value={"data": [
            {"date_start": dates[1], "spend": "42.5", "actions": [
                {"action_type": self.server.meta_ads.CONVERSATION_STARTED, "value": "3"}]},
            {"date_start": dates[2], "spend": "5"}]})
        async def read():
            samples = {}
            with patch.object(self.server.meta_ads, "Graph", return_value=graph):
                await m.fill_insight_gaps(self.server, expected, samples, dates[-1])
            return [samples.get(("c", "a", d)) for d in dates]
        values = [(0, 0), (42.5, 3), (5, 0)]
        self.assertEqual(await read(), values)
        self.assertEqual(await read(), values)
        graph.request.assert_awaited_once()
        self.assertEqual(graph.request.call_args.args[:2], ("GET", "a/insights"))
        self.assertEqual(graph.request.call_args.args[2]["time_increment"], 1)
        await self.db.ad_daily_insights.delete_many({})
        graph.request.return_value = {"data": [], "paging": {"next": "more"}}
        self.assertEqual(await read(), [None] * 3)
        graph.request.side_effect = self.server.meta_ads.AdsError("offline")
        self.assertEqual(await read(), [None] * 3)

    async def test_decisions(self):
        await self.manager()
        pending = [{"id": key, "operation": {"op": "set_daily_budget", "daily_budget": amount,
                    "why": "PRIVATE +380500000000"}} for key, amount in (("bad", 900), ("yes", 250), ("no", 230))]
        await self.campaign(pending_ops=pending + [{"id": "broken", "operation": {}}])
        await self.db.ad_card_stats.insert_one({"_id": "c", "campaign": "camp", "dry_run": True,
            "result": {"stats": {"maximum": {"cost_per_action_type": [
                {"action_type": self.server.meta_ads.CONVERSATION_STARTED, "value": "140"}]}}}})
        rows = (await self.call("pending_decisions"))["decisions"]
        self.assertEqual(len(rows), 3)
        self.assertNotIn("PRIVATE", str(rows))
        self.assertIn("140 ₴", rows[0]["summary"])
        self.assertIn("місць — 10", rows[0]["summary"])
        self.assertEqual(set(rows[0]), {"id", "kind", "title", "summary", "url"})
        async def choose(key, approve):
            return await self.call("decide", id=key, kind="ad_operation", approve=approve)
        self.assertTrue(self.server.meta_ads.Graph().dry)
        self.assertFalse((await choose("bad", True))["ok"])
        self.assertEqual(await choose("bad", False), {"ok": True, "already": False})
        self.assertFalse((await choose("absent", True))["ok"])
        self.assertEqual(await choose("no", False), {"ok": True, "already": False})
        self.assertEqual(await choose("no", True), {"ok": True, "already": True})
        self.assertEqual(await choose("yes", True), {"ok": True, "already": False})
        self.assertEqual(await choose("yes", False), {"ok": True, "already": True})
        row = await self.db.ad_campaigns.find_one({"id": "c"})
        self.assertEqual(row["daily_budget"], 250)
        self.assertEqual(row["control_version"], 1)
        self.assertEqual((await self.call("pending_decisions"))["decisions"], [])
        r = await self.rpc("tools/call", {"name": "decide", "arguments": {
            "kind": "ad_operation", "id": "bad", "approve": 1}})
        self.assertEqual(r["error"]["code"], -32602)

    async def test_draft(self):
        await self.manager()
        await self.campaign()
        await self.db.task_runs.insert_one(dict(id="r", status="draft", column="marketing", event_id="e",
                                                task_id="copy", task_name="Текст", output="SECRET"))
        rows = (await self.call("pending_decisions"))["decisions"]
        self.assertEqual(len(rows), 1)
        self.assertNotIn("SECRET", str(rows))
        responses = await asyncio.gather(*(self.call("decide", kind="draft", id="r", approve=True) for _ in range(2)))
        self.assertEqual(sum(not r["already"] for r in responses), 1)
        self.assertEqual((await self.db.task_runs.find_one({"id": "r"}))["status"], "approved")

    async def test_launch(self):
        await self.manager()
        await self.campaign(status="paused", run_id="start", plan={"days": 1})
        await self.db.task_runs.insert_one(dict(id="start", status="draft", column="marketing", event_id="e",
                                                task_id="mktg_start_targeting", task_name="Запуск"))
        rows = (await self.call("pending_decisions"))["decisions"]
        self.assertEqual([r["kind"] for r in rows], ["ad_launch"])
        self.assertTrue((await self.call("decide", kind="ad_launch", id="c", approve=True))["ok"])
        self.assertEqual((await self.db.ad_campaigns.find_one({"id": "c"}))["status"], "active")

    async def test_link_clicks_and_conversations_are_not_direct_leads(self):
        await self.manager()
        await self.campaign(destination="link", ops=[self.insight("a", 0, 90, 9), self.insight("b", 0, 10, 1)])
        data = await self.call("ads_summary")
        self.assertEqual(data["spend"], 100)
        self.assertEqual(data["leads"], 0)
        self.assertIsNone(data["cost_per_lead"])

    async def test_current_price_and_prompts(self):
        await self.manager()
        stats = self.insight("camp", 0, 100, 2)
        stats["args"]["body"] = {"date_preset": "maximum"}
        prompt = {"version": 0, "at": m.now().isoformat()}
        await self.campaign(ops=[stats], stop_prompt=dict(prompt, id="finish"),
                            edit_preview=dict(prompt, id="edit", ops=[dict(op="pause_adset", adset_id="a")]))
        await self.db.ad_card_stats.insert_one({"_id": "c", "campaign": "camp", "dry_run": True,
            "result": {"stats": {"maximum": {"cost_per_action_type": [
                {"action_type": self.server.meta_ads.CONVERSATION_STARTED, "value": "10"}]}}}})
        rows = (await self.call("pending_decisions"))["decisions"]
        self.assertEqual({r["kind"] for r in rows}, {"ad_stop", "ad_edit"})
        self.assertTrue(all("50 ₴" in r["summary"] for r in rows))
        self.assertTrue((await self.call("decide", kind="ad_edit", id="edit", approve=False))["ok"])
        self.assertTrue((await self.call("decide", kind="ad_stop", id="finish", approve=True))["ok"])
        self.assertEqual((await self.db.ad_campaigns.find_one({"id": "c"}))["status"], "stopped")
        self.assertTrue((await self.call("decide", kind="ad_stop", id="finish", approve=False))["already"])

    async def test_expired_and_claimed(self):
        await self.manager()
        await self.campaign(stop_prompt=dict(version=0, id="old", at=(m.now()-timedelta(minutes=16)).isoformat()),
                            pending_ops=[dict(id="busy", operation={"op": "stop_campaign"})])
        await self.db.mcp_decisions.insert_one({"_id": m.receipt_key(True, "ad_operation", "busy")})
        self.assertEqual((await self.call("pending_decisions"))["decisions"], [])
        self.assertFalse((await self.call("decide", kind="ad_stop", id="old", approve=True))["ok"])
        self.assertEqual(await self.call("decide", kind="ad_operation", id="busy", approve=True),
                         {"already": True, "ok": False})
