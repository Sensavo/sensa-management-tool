"""Stateless MCP Streamable HTTP, JSON response mode (2025-06-18)."""
import asyncio
import base64
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from urllib.parse import quote, urlencode
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

VERSION = "2025-06-18"
ISSUER = os.getenv("PORIADOK_MCP_ISSUER", "https://sensa-management-tool-production.up.railway.app").rstrip("/")
RESOURCE = ISSUER + "/mcp"
CALLBACKS = ("https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback")
AUTH_METHODS = ("none", "client_secret_post", "client_secret_basic")
GRANTS = ("authorization_code", "refresh_token")
NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache", "Referrer-Policy": "no-referrer"}
KYIV = ZoneInfo("Europe/Kyiv")
APP = "https://app.sensa.events"
KINDS = {"reminder": "management", "smm": "smm", "marketing": "marketing"}
SAFE_ID = re.compile(r"[\w-]{1,160}")
UUID_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.I)
PRIVATE = re.compile(
    r"(?<!\d)\+?\d(?:[\s().-]*\d){8,}|altegio|альтегіо|реклам|таргет|клієнт|телефон|"
    r"фінанс|кошт[иіауо]|депозит|грош|грошей|платіж|платеж|дохід|прибуток|оплат|виплат|витрат|бюджет|рахунок|грн|₴|pay_master|expenses|mktg_.*target|"
    r"\b(?:ads?|clients?|finance|payments?|phone)\b", re.I)


def now():
    return datetime.now(timezone.utc)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def challenge(verifier):
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")


def error(name="invalid_request", status=400):
    return JSONResponse({"error": name}, status, headers=NO_STORE)


async def ensure_indexes(db):
    for collection in (db.mcp_clients, db.mcp_grants, db.mcp_limits):
        await collection.create_index("expires", expireAfterSeconds=0)


async def limited(db, request, purpose, maximum):
    # Never trust a client-supplied X-Forwarded-For chain.
    peer = request.client.host if request and request.client else ""
    bucket = int(now().timestamp()) // 300
    key = digest(f"{purpose}:{peer}:{bucket}")
    try:
        row = await db.mcp_limits.find_one_and_update(
            {"_id": key}, {"$inc": {"count": 1}, "$setOnInsert": {"expires": now() + timedelta(minutes=10)}},
            upsert=True, return_document=ReturnDocument.AFTER)
    except DuplicateKeyError:
        return True
    return row["count"] > maximum


async def parameters(request):
    if request.method == "GET":
        items = request.query_params
    else:
        if request.headers.get("content-type", "").split(";")[0] != "application/x-www-form-urlencoded":
            return {}
        items = await request.form()
    return dict(items) if len(items.multi_items()) == len(items) else {}


async def read_json(request):
    try:
        return await request.json()
    except (ValueError, RecursionError):
        return None


def authorization_form(csrf, *, retry=False):
    # Only render the server-generated token after validating its hash on retry.
    script_nonce = secrets.token_urlsafe(24)
    message = ('<p role="alert">Код не підходить. Перевір розкладку клавіатури й регістр літер '
               'та введи чинний код Порядку ще раз.</p>' if retry else '')
    # no-referrer would make browsers send Origin: null on POST.
    headers = {**NO_STORE, "Referrer-Policy": "strict-origin",
               "Content-Security-Policy": f"default-src 'none'; script-src 'nonce-{script_nonce}'; "
                                          "frame-ancestors 'none'; base-uri 'none'"}
    return HTMLResponse(f"""<!doctype html><html lang="uk"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Порядок · Claude</title>
<h1>Підключити Порядок до Claude</h1>
<p>Claude зможе переглядати задачі й події та позначати задачі виконаними.</p>
{message}
<form method="post" action="/oauth/authorize"><input type="hidden" name="csrf" value="{csrf}">
<label>Код доступу Порядку <input id="code" name="access_code" type="password" required
autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"></label>
<label><input id="show" type="checkbox">Показати код</label>
<p><label><input type="checkbox" name="manager" value="yes">Доступ керівника</label></p>
<p>З підтвердженням у Telegram Claude також бачитиме статистику реклами, місця й запити
та зможе погоджувати витрати або відхиляти пропозиції.</p>
<button>Дозволити доступ</button></form>
<script nonce="{script_nonce}">
const field = document.getElementById("code");
document.getElementById("show").addEventListener("change", event => {{
    field.type = event.target.checked ? "text" : "password";
}});
</script></html>""", status_code=403 if retry else 200, headers=headers)


def manager_pin():
    return os.getenv("MCP_MANAGER_CHAT_SHA256", "")


async def manager_bound(srv, pin):
    # The ordinary team API can relink a Telegram account. Pin the original
    # private chat independently so relinking cannot grant spending privileges.
    if not pin or pin != manager_pin():
        return False
    setting = await srv._telegram_send_setting("marketer")
    chat = str((setting or {}).get("telegram_chat_id") or "")
    return chat.isdecimal() and digest("mcp-manager:" + chat) == pin


async def confirm_manager(srv, update, context):
    query = update.callback_query
    _, choice, nonce = query.data.split(":")
    pin = manager_pin()
    chat = update.effective_chat
    if (not await srv._telegram_is_marketer(update) or not await manager_bound(srv, pin)
            or digest("mcp-manager:" + str(chat.id)) != pin):
        await query.answer("Це підтвердження доступне лише керівнику.")
        return
    result = await srv.db.mcp_grants.update_one(
        {"type": "form", "telegram": digest(nonce), "pin": pin, "expires": {"$gt": now()},
         "confirmed": {"$exists": False}}, {"$set": {"confirmed": choice == "yes"}})
    if not result.modified_count:
        await query.answer("Запит уже закрито або час минув.")
        return
    await query.answer()
    await query.edit_message_text("Доступ підтверджено. Повернись у браузер і натисни «Продовжити»."
                                  if choice == "yes" else "Доступ відхилено.")


def waiting(csrf, number):
    return HTMLResponse(f"""<!doctype html><html lang="uk"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Порядок · Telegram</title>
<h1>Підтвердь запит №{number} у Telegram</h1>
<p>Звір номер у боті Порядку й натисни «Підтвердити». Потім повернись сюди.</p>
<form method="post" action="/oauth/authorize"><input type="hidden" name="csrf" value="{csrf}">
<button name="continue" value="yes">Продовжити</button></form></html>""",
        headers={**NO_STORE, "Referrer-Policy": "strict-origin",
                 "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"})


async def request_manager(srv, selector, csrf):
    bot = srv.telegram_app
    pin = manager_pin()
    if not bot or not await manager_bound(srv, pin):
        return error("temporarily_unavailable", 503)
    if not any(
        getattr(handler.callback, "_mcp_manager", False) for handler in bot.handlers.get(0, [])
    ):
        async def callback(update, context):
            await confirm_manager(srv, update, context)
        callback._mcp_manager = True
        bot.add_handler(srv.CallbackQueryHandler(callback, pattern=r"^wid:(yes|no):[a-f0-9]{32}$"))
    if await limited(srv.db, None, "manager:" + pin, 4):
        return error("slow_down", 429)
    nonce = secrets.token_hex(16)
    number = nonce[:6].upper()
    result = await srv.db.mcp_grants.update_one(
        {**selector, "telegram": {"$exists": False}},
        {"$set": {"telegram": digest(nonce), "number": number, "pin": pin}})
    if not result.modified_count:
        return error("access_denied", 403)
    buttons = srv.InlineKeyboardMarkup([[
        srv.InlineKeyboardButton(label, callback_data=f"wid:{choice}:{nonce}")
        for label, choice in (("Підтвердити", "yes"), ("Відхилити", "no"))]])
    sent = await srv.send_telegram("marketer",
        f"Порядок · Claude · запит №{number}\n"
        "Дозволити перегляд статистики реклами, місць і погодження витрат у цьому сеансі? "
        "Підтвердь лише якщо ти відкрив форму й номер збігається. Інакше відхили.", reply_markup=buttons)
    return waiting(csrf, number) if sent else error("temporarily_unavailable", 503)


def install(app, srv):
    router = APIRouter(include_in_schema=False)

    @router.get("/.well-known/oauth-protected-resource")
    @router.get("/.well-known/oauth-protected-resource/mcp")
    async def resource_metadata():
        return {"resource": RESOURCE, "authorization_servers": [ISSUER],
                "bearer_methods_supported": ["header"], "scopes_supported": ["tasks"]}

    @router.get("/.well-known/oauth-authorization-server")
    async def metadata():
        return {"issuer": ISSUER, "authorization_endpoint": ISSUER + "/oauth/authorize",
                "token_endpoint": ISSUER + "/oauth/token", "registration_endpoint": ISSUER + "/oauth/register",
                "response_types_supported": ["code"], "grant_types_supported": GRANTS,
                "code_challenge_methods_supported": ["S256"], "scopes_supported": ["tasks"],
                "token_endpoint_auth_methods_supported": AUTH_METHODS}

    @router.post("/oauth/register")
    async def register(request: Request):
        if await limited(srv.db, request, "register", 60):
            return error("slow_down", 429)
        data = await read_json(request)
        if not isinstance(data, dict):
            return error()
        uris = data.get("redirect_uris")
        method = data.get("token_endpoint_auth_method", "none")
        grants = data.get("grant_types", list(GRANTS))
        if not isinstance(uris, list) or not 1 <= len(uris) <= 2 or any(u not in CALLBACKS for u in uris):
            return error("invalid_redirect_uri")
        if (method not in AUTH_METHODS or data.get("response_types", ["code"]) != ["code"]
                or not isinstance(grants, list) or "authorization_code" not in grants
                or any(g not in GRANTS for g in grants) or data.get("scope", "tasks") != "tasks"):
            return error("invalid_client_metadata")
        cid = secrets.token_urlsafe(24)
        result = {"client_id": cid, "redirect_uris": uris, "token_endpoint_auth_method": method,
                  "grant_types": grants, "response_types": ["code"], "scope": "tasks"}
        doc = {"_id": cid, "uris": uris, "method": method, "grants": grants,
               "expires": now() + timedelta(days=365)}
        if method != "none":
            result["client_secret"] = secrets.token_urlsafe(32)
            doc["secret"] = digest(result["client_secret"])
            result["client_secret_expires_at"] = int(doc["expires"].timestamp())
        await srv.db.mcp_clients.insert_one(doc)
        return JSONResponse(result, 201, headers=NO_STORE)

    @router.api_route("/oauth/authorize", methods=["GET", "POST"])
    async def authorize(request: Request):
        db = srv.db
        password = os.getenv("PORIADOK_ACCESS_CODE", "")
        if not password:
            return error("temporarily_unavailable", 503)
        p = await parameters(request)
        if request.method == "GET":
            client = await db.mcp_clients.find_one({"_id": p.get("client_id"), "expires": {"$gt": now()}})
            if (not client or p.get("redirect_uri") not in client["uris"] or p.get("redirect_uri") not in CALLBACKS
                    or p.get("response_type") != "code" or p.get("code_challenge_method") != "S256"
                    or not re.fullmatch(r"[A-Za-z0-9_-]{43}", p.get("code_challenge", ""))
                    or p.get("resource", RESOURCE) != RESOURCE or p.get("scope", "tasks") != "tasks"):
                return error()
            if await limited(db, request, "form", 90):
                return error("slow_down", 429)
            nonce = secrets.token_urlsafe(32)
            csrf = secrets.token_urlsafe(32)
            await db.mcp_grants.insert_one({
                "_id": digest(nonce), "type": "form", "csrf": digest(csrf), "client": client["_id"],
                "uri": p["redirect_uri"], "state": p.get("state", ""), "challenge": p["code_challenge"],
                "expires": now() + timedelta(minutes=10)})
            page = authorization_form(csrf)
            page.set_cookie("mcp_flow", nonce, max_age=600, httponly=True, secure=ISSUER.startswith("https:"),
                            samesite="lax", path="/oauth/authorize")
            return page
        if request.headers.get("origin", ISSUER) != ISSUER:
            return error("access_denied", 403)
        selector = {"_id": digest(request.cookies.get("mcp_flow", "")), "type": "form",
                    "csrf": digest(p.get("csrf", "")), "expires": {"$gt": now()}}
        form = await db.mcp_grants.find_one(selector)
        if not form:
            return error("access_denied", 403)
        if p.get("continue") == "yes":
            if not form.get("telegram") or form.get("confirmed") is False:
                return error("access_denied", 403)
            if not form.get("confirmed"):
                return waiting(p["csrf"], form["number"])
            if not await manager_bound(srv, form["pin"]):
                return error("access_denied", 403)
            selector["confirmed"] = True
        else:
            if await limited(db, request, "login", 12):
                return error("slow_down", 429)
            if not hmac.compare_digest(password.encode(), p.get("access_code", "").strip().encode()):
                return authorization_form(p["csrf"], retry=True)
            if p.get("manager") == "yes":
                return await request_manager(srv, selector, p["csrf"])
            selector["telegram"] = {"$exists": False}
        flow = await db.mcp_grants.find_one_and_delete(selector)
        if not flow:
            return error("access_denied", 403)
        code = secrets.token_urlsafe(32)
        await db.mcp_grants.insert_one({"_id": digest(code), "type": "code", "client": flow["client"],
            "uri": flow["uri"], "challenge": flow["challenge"], "manager_pin": flow.get("pin"), "expires": now() + timedelta(minutes=2)})
        query = urlencode({"code": code, "state": flow["state"]})
        response = RedirectResponse(flow["uri"] + "?" + query, 303, headers=NO_STORE)
        response.delete_cookie("mcp_flow", path="/oauth/authorize")
        return response

    @router.post("/oauth/token")
    async def token(request: Request):
        db = srv.db
        p = await parameters(request)
        cid, secret = p.get("client_id"), p.get("client_secret")
        method = "client_secret_post" if secret is not None else "none"
        auth = request.headers.get("authorization")
        if auth:
            try:
                scheme, payload = auth.split()
                user, value = base64.b64decode(payload, validate=True).decode().split(":", 1)
            except ValueError:
                return error("invalid_client", 401)
            if scheme.lower() != "basic" or secret is not None or cid not in (None, user):
                return error("invalid_client", 401)
            method, cid, secret = "client_secret_basic", user, value
        client = await db.mcp_clients.find_one({"_id": cid, "method": method, "expires": {"$gt": now()}})
        if not client or (method != "none" and not hmac.compare_digest(client["secret"], digest(secret))):
            return error("invalid_client", 401)
        if p.get("resource", RESOURCE) != RESOURCE:
            return error("invalid_target")
        if p.get("scope", "tasks") != "tasks":
            return error("invalid_scope")
        grant = p.get("grant_type")
        if grant not in client["grants"]:
            return error("unsupported_grant_type")
        selector = {"client": cid, "expires": {"$gt": now()}}
        if grant == "authorization_code":
            verifier = p.get("code_verifier", "")
            if not re.fullmatch(r"[A-Za-z0-9._~-]{43,128}", verifier):
                return error("invalid_grant")
            selector.update(_id=digest(p.get("code", "")), type="code", uri=p.get("redirect_uri"),
                            challenge=challenge(verifier))
            family = secrets.token_urlsafe(24)
        else:
            selector.update(_id=digest(p.get("refresh_token", "")), type="refresh")
        used = await db.mcp_grants.find_one_and_update(
            {**selector, "used": {"$ne": True}}, {"$set": {"used": True}})
        if not used:
            replay = await db.mcp_grants.find_one({**selector, "used": True})
            if replay and replay.get("family"):
                # A concurrent refresh may still be inserting tokens. Keep a tombstone
                # longer than either token, and check it on both grant and resource use.
                await db.mcp_grants.update_one(
                    {"_id": "revoked:" + replay["family"]},
                    {"$set": {"expires": now() + timedelta(days=31)}}, upsert=True)
            return error("invalid_grant")
        if grant == "refresh_token":
            family = used["family"]
            if await db.mcp_grants.find_one({"_id": "revoked:" + family}):
                return error("invalid_grant")
        result = {"token_type": "Bearer", "scope": "tasks", "expires_in": 3600}
        for kind, age in (("access", timedelta(hours=1)), ("refresh", timedelta(days=30))):
            if kind == "refresh" and "refresh_token" not in client["grants"]:
                continue
            value = secrets.token_urlsafe(32)
            await db.mcp_grants.insert_one({"_id": digest(value), "type": kind, "client": cid,
                "resource": RESOURCE, "family": family, "manager_pin": used.get("manager_pin"), "expires": now() + age})
            result[kind + "_token"] = value
        return JSONResponse(result, headers=NO_STORE)

    @router.api_route("/mcp", methods=["GET", "POST", "DELETE"])
    async def mcp(request: Request):
        if request.headers.get("origin") not in (None, ISSUER, "https://claude.ai", "https://claude.com"):
            return Response(status_code=403)
        scheme, _, value = request.headers.get("authorization", "").partition(" ")
        access = None
        if scheme.lower() == "bearer" and value and os.getenv("PORIADOK_ACCESS_CODE"):
            access = await srv.db.mcp_grants.find_one({"_id": digest(value), "type": "access",
                "resource": RESOURCE, "expires": {"$gt": now()}})
        if not access or await srv.db.mcp_grants.find_one({"_id": "revoked:" + access["family"]}):
            return Response(status_code=401, headers={**NO_STORE, "WWW-Authenticate":
                f'Bearer resource_metadata="{ISSUER}/.well-known/oauth-protected-resource"'})
        if request.method != "POST":
            return Response(status_code=405, headers={"Allow": "POST"})
        if request.headers.get("mcp-protocol-version", VERSION) != VERSION:
            return error("unsupported_protocol_version")
        if request.headers.get("content-type", "").split(";")[0] != "application/json":
            return Response(status_code=415)
        return await dispatch(srv, await read_json(request), manager=await manager_bound(srv, access.get("manager_pin")))

    app.include_router(router)


def tool(name, description, properties, required=()):
    return {"name": name, "description": description,
            "inputSchema": {"type": "object", "properties": properties, "required": list(required),
                            "additionalProperties": False},
            "annotations": {"readOnlyHint": name not in ("complete_task", "decide"), "destructiveHint": False,
                            "idempotentHint": True, "openWorldHint": name == "decide"}}


TASK_COLUMNS = ("all", "manager", "smm", "fairy", "marketing")

TOOLS = [
    tool("list_today", "До 40 відкритих задач на сьогодні та прострочених у вибраній колонці Порядку. fairy — феєчка, marketing — во.",
         {"column": {"type": "string", "enum": list(TASK_COLUMNS), "default": "all"}}),
    tool("list_upcoming_events", "Показати події від сьогодні та кількість відкритих задач.",
         {"days": {"type": "integer", "minimum": 1, "maximum": 14, "default": 7}}),
    tool("complete_task", "Позначити задачу виконаною за id та kind зі списку list_today.",
         {"id": {"type": "string", "minLength": 1}, "kind": {"type": "string", "enum": ["standalone", *KINDS]}},
         ("id", "kind")),
]


DECISION_KINDS = ("ad_operation", "ad_launch", "ad_stop", "ad_edit", "draft")
MANAGER_TOOLS = [
    tool("ads_summary", "Показати витрати, розмови в Direct і кампанії за 7 або 30 днів. Підсумки за days_with_data днів, сьогодні дані попередні. Пропуски позначено null.",
         {"days": {"type": "integer", "enum": [7, 30], "default": 7}}),
    tool("week_events", "Показати події на 7 днів, зайняті місця й відкриті задачі.", {}),
    tool("pending_decisions", "Показати запити, які чекають рішення керівника.", {}),
    tool("decide", "Погодити чи відхилити конкретний запит за вказівкою керівника. Може запустити витрати.",
         {"id": {"type": "string", "minLength": 1, "maxLength": 160},
          "kind": {"type": "string", "enum": list(DECISION_KINDS)}, "approve": {"type": "boolean"}},
         ("id", "kind", "approve")),
]


async def dispatch(srv, msg, *, manager=False):
    def fail(code, message):
        return JSONResponse({"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": message}},
                            400 if code in (-32700, -32600) else 200, headers=NO_STORE)

    rid = None
    if msg is None:
        return fail(-32700, "Parse error")
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0":
        return fail(-32600, "Invalid Request")
    if "id" in msg and type(msg["id"]) not in (str, int):
        return fail(-32600, "Invalid Request")
    rid = msg.get("id")
    method, params = msg.get("method"), msg.get("params", {})
    if method is None and rid is not None and ("result" in msg or "error" in msg):
        return Response(status_code=202)
    if not isinstance(method, str) or not isinstance(params, dict):
        return fail(-32600, "Invalid Request")
    if rid is None:
        return Response(status_code=202)
    if method == "initialize":
        result = {"protocolVersion": VERSION, "capabilities": {"tools": {"listChanged": False}},
                  "serverInfo": {"name": "poriadok", "version": "1.0.0"}}
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools": TOOLS + MANAGER_TOOLS if manager else TOOLS}
    elif method == "tools/call":
        name, args = params.get("name"), params.get("arguments", {})
        if not isinstance(args, dict):
            return fail(-32602, "Invalid params")
        if manager and name == "week_events" and not args:
            data = await listings(srv, 7, seats=True)
        elif manager and name == "ads_summary" and set(args) <= {"days"}:
            days = args.get("days", 7)
            if type(days) is not int or days not in (7, 30):
                return fail(-32602, "Обери 7 або 30 днів")
            data = await ads_summary(srv, days, srv.meta_ads.Graph().dry)
        elif manager and name == "pending_decisions" and not args:
            dry = srv.meta_ads.Graph().dry
            items = [item async for item, _ in decisions(srv, dry)]
            keys = [receipt_key(dry, item["kind"], item["id"]) for item in items]
            claimed = set(await srv.db.mcp_decisions.distinct("_id", {"_id": {"$in": keys}}))
            data = {"decisions": [item for item, key in zip(items, keys) if key not in claimed]}
        elif (manager and name == "decide" and set(args) == {"id", "kind", "approve"}
              and args["kind"] in DECISION_KINDS and type(args["approve"]) is bool
              and isinstance(args["id"], str) and SAFE_ID.fullmatch(args["id"])):
            data = await decide(srv, args["kind"], args["id"], args["approve"], srv.meta_ads.Graph().dry)
        elif name == "list_today" and set(args) <= {"column"}:
            column = args.get("column", "all")
            if column not in TASK_COLUMNS:
                return fail(-32602, "Невідома колонка задач")
            data = await listings(srv, task_column=column)
        elif name == "list_upcoming_events" and set(args) <= {"days"}:
            days = args.get("days", 7)
            if type(days) is not int or not 1 <= days <= 14:
                return fail(-32602, "days має бути цілим числом від 1 до 14")
            data = await listings(srv, days)
        elif (name == "complete_task" and set(args) == {"id", "kind"}
              and isinstance(args["id"], str) and isinstance(args["kind"], str)
              and args["kind"] in ("standalone", *KINDS) and args["id"]):
            data = {"ok": await complete(srv, args["kind"], args["id"]), "id": args["id"]}
        else:
            return fail(-32602, "Невідомий інструмент або хибні аргументи")
        result = {"structuredContent": data, "content": [{"type": "text", "text": json.dumps(data, ensure_ascii=False)}],
                  "isError": data.get("ok") is False}
    else:
        return fail(-32601, "Method not found")
    return JSONResponse({"jsonrpc": "2.0", "id": rid, "result": result}, headers=NO_STORE)


EVENT_FIELDS = {k: 1 for k in (
    "id", "title", "date", "start_time", "end_time", "duration_minutes", "task_overrides",
    "reminders", "smm_tasks", "marketing_tasks", "completed_tasks", "completed_smm_tasks",
    "completed_marketing_tasks")}
TASK_FIELDS = {k: 1 for k in ("id", "title", "date", "event_id", "completed",
                             "type", "assignee", "teamwork", "team_members")}
ACTIVE = {"cancelled": {"$ne": True}, "archived": {"$ne": True}}


def day(value):
    try:
        return date.fromisoformat((value or "")[:10]).isoformat()
    except (ValueError, TypeError):
        return None


def timing(event):
    dt = event["date"]
    start = event.get("start_time") or dt[11:16]
    end = event.get("end_time")
    try:
        if not start:
            return dt[:10], None
        begins = datetime.fromisoformat(dt[:10] + "T" + start).replace(tzinfo=KYIV)
        finishes = None
        if end:
            finishes = datetime.fromisoformat(dt[:10] + "T" + end).replace(tzinfo=KYIV)
            if finishes < begins:
                finishes += timedelta(days=1)
        elif event.get("duration_minutes"):
            finishes = begins + timedelta(minutes=event["duration_minutes"])
        return begins.isoformat(), finishes.isoformat() if finishes else None
    except (TypeError, ValueError):
        return dt[:10], None


def allowed_id(key):
    # Cancellation tasks can be renamed. Their system IDs remain stable.
    if key.startswith("cancel-") and key.endswith(("-participants", "-external-cleanup")):
        return False
    return bool(UUID_ID.fullmatch(key) or (SAFE_ID.fullmatch(key) and not PRIVATE.search(key) and not PRIVATE.search(key.replace("_", " "))))


def visible(row):
    return (allowed_id(row.get("id") or "") and row.get("title")
            and not PRIVATE.search(row["title"]))


async def definitions(srv):
    defs = {t["id"]: t for col in KINDS.values() for t in srv.get_tasks_for_column(col)}
    config = await srv.db.settings.find_one({"id": "global_settings"}, {"reminder_types": 1})
    reminders = {t["id"]: t["name"] for t in (config or {}).get("reminder_types", [])}
    if not config:
        # Use the same legacy defaults as the dashboard without creating settings on a read.
        reminders = {t.id: t.name for t in srv._default_reminders()}
    return {"reminder": reminders, "smm": defs, "marketing": defs}


def event_task(srv, event, defs, kind, key):
    definition = defs[kind].get(key)
    name = definition if kind == "reminder" else (definition or {}).get("name")
    if not name or not allowed_id(key) or PRIVATE.search(name):
        return None
    column = KINDS[kind]
    due = day((event.get(srv.COLUMN_TO_FIELD[column]) or {}).get(key))
    title = ((event.get("task_overrides") or {}).get(key) or {}).get("title") or name
    if not due or PRIVATE.search(title):
        return None
    return {"id": event["id"] + ":" + key, "kind": kind, "due": due, "title": title}


def event_assignee(srv, event, defs, kind, key):
    # Match App.js tasksByTeam. Moving a task leaves its completion kind intact.
    override = (event.get("task_overrides") or {}).get(key) or {}
    assigned = srv.normalize_assignee(override.get("assignee"), "")
    if assigned:
        return assigned
    if kind == "reminder" or key.startswith("mgmt_"):
        return "manager"
    if key.startswith("smm_"):
        return "smm"
    if key.startswith("mktg_"):
        return "marketer"
    color = override.get("color") or defs[kind][key].get("color")
    return "smm" if srv.normalize_assignee(color) == "smm" else "manager"


def standalone_assignees(srv, row):
    fallback = "smm" if row.get("type") == "smm" else "manager"
    if row.get("teamwork"):
        return srv._normalize_team_members(row.get("team_members"), row.get("assignee") or fallback)
    return [srv.normalize_assignee(row.get("assignee"), fallback)]


async def listings(srv, days=None, *, seats=False, task_column="all"):
    selected = None if task_column == "all" else srv.normalize_assignee(task_column)
    today = now().astimezone(KYIV).date()
    current = today.isoformat()
    dates = {"$gte": current}
    if days:
        dates["$lt"] = (today + timedelta(days=days)).isoformat()
    defs = await definitions(srv)
    events, tasks = {}, []

    def add(task, event):
        if event:
            event["open_tasks"] += 1
        if days or task["due"] > current:
            return
        url = event["url"] if event else APP + "/?" + urlencode({"task": task["id"]})
        tasks.append({**task, "overdue": task["due"] < current, "url": url,
                      "event_title": event["title"] if event else None,
                      "event_start": event["start"] if event else None})

    fields = {**EVENT_FIELDS, "spots": 1, "altegio_booked_count": 1} if seats else EVENT_FIELDS
    async for row in srv.db.events.find({**ACTIVE, "date": dates}, fields):
        if not visible(row) or not day(row["date"]):
            continue
        start, end = timing(row)
        eid = row["id"]
        events[eid] = {"id": eid, "title": row["title"], "start": start, "end": end,
                       "url": APP + "/event/" + quote(eid, safe="") + "/view", "open_tasks": 0}
        if seats:
            events[eid].pop("end")
            events[eid].update(seats_taken=row.get("altegio_booked_count"), seats_total=row.get("spots"))
        for kind, column in KINDS.items():
            done = row.get(srv.COLUMN_TO_COMPLETED_FIELD[column]) or {}
            for key in row.get(srv.COLUMN_TO_FIELD[column]) or {}:
                if not done.get(key):
                    task = event_task(srv, row, defs, kind, key)
                    if task and (not selected or event_assignee(srv, row, defs, kind, key) == selected):
                        add(task, events[eid])

    query = {"completed": {"$ne": True}}
    if days:
        query["event_id"] = {"$in": list(events)}
    else:
        query["date"] = {"$lt": (today + timedelta(days=1)).isoformat()}
    async for row in srv.db.standalone_tasks.find(query, TASK_FIELDS):
        due = day(row.get("date"))
        if visible(row) and due and (not selected or selected in standalone_assignees(srv, row)):
            add({"id": row["id"], "kind": "standalone", "title": row["title"], "due": due},
                events.get(row.get("event_id")))
    if days:
        return {"events": sorted(events.values(), key=lambda e: (e["start"], e["id"]))}
    return {"tasks": sorted(tasks, key=lambda t: (t["due"], t["id"]))[:40]}


async def complete(srv, kind, identifier):
    if kind == "standalone":
        if not SAFE_ID.fullmatch(identifier):
            return False
        row = await srv.db.standalone_tasks.find_one({"id": identifier}, TASK_FIELDS)
        if not row or not visible(row) or not day(row.get("date")):
            return False
        if not row.get("completed"):
            await srv.update_standalone_task(identifier, True)
        return True

    eid, _, key = identifier.partition(":")
    if not SAFE_ID.fullmatch(eid) or not SAFE_ID.fullmatch(key):
        return False
    row = await srv.db.events.find_one({**ACTIVE, "id": eid}, EVENT_FIELDS)
    if not row or not visible(row) or not event_task(srv, row, await definitions(srv), kind, key):
        return False
    column = KINDS[kind]
    if not (row.get(srv.COLUMN_TO_COMPLETED_FIELD[column]) or {}).get(key):
        if kind == "reminder":
            await srv.complete_task(srv.TaskCompletionRequest(event_id=eid, reminder_id=key, completed=True))
        else:
            handler = srv.complete_smm_task if kind == "smm" else srv.complete_marketing_task
            await handler(srv.SMMTaskCompletionRequest(event_id=eid, task_id=key, completed=True))
    return True


# Only durable decisions with a yes/no action. Telegram's short-lived editing
# prompts and draft preparation wizards are not authorizations to start delivery.
AD_ACTIONS = {"set_daily_budget", "extend", "new_ad", "stop_campaign"}


def decision_text(srv, row, op, event, price):
    action = op["op"]
    if action == "set_daily_budget":
        proposal = f'Змінити бюджет до {srv._ads_amount(op["daily_budget"])} ₴ на день'
    elif action == "extend":
        end = datetime.fromisoformat(op["ends_at"]).astimezone(KYIV)
        proposal = f"Продовжити показ до {end:%d.%m.%Y %H:%M}"
    elif action == "activate":
        end = datetime.fromisoformat(row["ends_at"]).astimezone(KYIV)
        proposal = f'Запустити до {end:%d.%m.%Y} за {srv._ads_amount(row["daily_budget"])} ₴ на день'
    elif action in ("pause_ad", "pause_adset"):
        proposal = "Призупинити оголошення" if action == "pause_ad" else "Призупинити групу"
    elif action == "new_ad":
        proposal = "Додати оголошення"
    else:
        proposal = "Зупинити кампанію"
    cpl = "немає даних" if price is None else f"{srv._ads_amount(price)} ₴"
    left = ("немає даних" if event.get("spots") is None or event.get("altegio_booked_count") is None
            else srv._ads_fill_state(event)["left"])
    # Poriadok has budget caps, but no configured target cost per lead.
    return f"{proposal}. Ціна ліда — {cpl}, ціль не задано, вільних місць — {left}."


def card(event, key, kind, summary):
    return {"id": key, "kind": kind, "title": " ".join(event["title"].split()),
            "summary": " ".join(summary.split()), "url": APP + "/event/" + quote(event["id"], safe="") + "/view"}


async def decision_event(srv, eid):
    event = await srv.db.events.find_one(
        {**ACTIVE, "id": eid, "date": {"$gte": srv._today_kyiv()}},
        {"id": 1, "title": 1, "date": 1, "spots": 1, "altegio_booked_count": 1})
    return event if event and visible(event) else None


async def decisions(srv, dry, *, kind=None, key=None):
    """Re-read the same queue and eligibility checks for both listing and execution."""
    db = srv.db
    if kind in (None, "ad_operation", "ad_launch"):
        query = {"dry_run": dry, "$or": [
            {"status": "active", "pending_ops.0": {"$exists": True}},
            {"status": "paused", "activated_at": None, "activation_pending": {"$ne": True}},
        ]}
        if key:
            query["pending_ops.id" if kind == "ad_operation" else "id"] = key
        fields = {k: 1 for k in ("id", "event_id", "run_id", "status", "control_version",
                                 "last_auto_review", "ends_at", "daily_budget", "destination",
                                 "pending_ops.id", "pending_ops.operation.op", "pending_ops.operation.daily_budget",
                                 "pending_ops.operation.ends_at", "pending_ops.operation.review_id",
                                 "pending_ops.review_version", "meta.campaign_id")}
        async for row in db.ad_campaigns.find(query, fields):
            event = await decision_event(srv, row["event_id"])
            if not event or not row.get("ends_at") or datetime.fromisoformat(row["ends_at"]) <= now():
                continue
            if row["status"] == "paused":
                if kind == "ad_operation" or srv._ads_stop_reason(srv._ads_fill_state(event)):
                    continue
                if not await db.task_runs.find_one({"id": row.get("run_id"), "event_id": event["id"],
                                                    "status": "draft"}, {"_id": 1}):
                    continue
                summary = decision_text(srv, row, {"op": "activate"}, event, None)
                yield card(event, row["id"], "ad_launch", summary), row
                continue
            if kind == "ad_launch":
                continue
            price = await cached_price(srv, row, dry)
            for request in row.get("pending_ops") or []:
                op = request.get("operation") or {}
                rid = request.get("id")
                if not rid or (key and key != rid) or op.get("op") not in AD_ACTIONS:
                    continue
                try:
                    if op.get("review_id"):
                        srv.meta_ads.Executor.check_review(row, request.get("review_version", -1), op)
                    summary = decision_text(srv, row, op, event, price)
                except (KeyError, ValueError, TypeError):
                    continue
                yield card(event, rid, "ad_operation", summary), row

    for prompt, field in (("ad_stop", "stop_prompt"), ("ad_edit", "edit_preview")):
        if kind not in (None, prompt):
            continue
        query = {"dry_run": dry, "status": {"$in": ["active", "paused"]},
                 field + ".id": key or {"$exists": True}, "activation_pending": {"$ne": True}}
        async for row in db.ad_campaigns.find(query, {"ops": 0}):
            pending = row[field]
            if (not pending.get("id") or not pending.get("at") or
                    pending.get("version") != row.get("control_version", 0) or
                    (row["status"] == "paused" and not row.get("activated_at"))):
                continue
            event = await decision_event(srv, row["event_id"])
            if not event:
                continue
            try:
                if now() - datetime.fromisoformat(pending["at"]) >= timedelta(minutes=15):
                    continue
                ops = ([{"op": "stop_campaign"}] if prompt == "ad_stop"
                       else srv._ads_edit_plan(row, pending["ops"])[0])
                price = await cached_price(srv, row, dry)
                # The bot preview can include private copy. Only return operation labels.
                descriptions = [decision_text(srv, row, o, event, price) for o in ops]
                summary = ". ".join(d.split(". Ціна ліда")[0] for d in descriptions[:-1])
                summary = (summary + ". " if summary else "") + descriptions[-1]
            except (KeyError, ValueError, TypeError, IndexError):
                continue
            yield card(event, pending["id"], prompt, summary), row

    if kind in (None, "draft"):
        query = {"status": "draft", "column": "marketing", "ads_revision": {"$exists": False},
                 "task_id": {"$nin": list(srv.TARGETING_TASK_KINDS)}}
        if key:
            query["id"] = key
        async for run in db.task_runs.find(query, {"id": 1, "event_id": 1, "task_name": 1, "task_id": 1}):
            name = run.get("task_name")
            if not name or PRIVATE.search(name) or not allowed_id(run.get("task_id") or ""):
                continue
            event = await decision_event(srv, run["event_id"])
            if event:
                yield card(event, run["id"], "draft", f"Прийняти чернетку «{name}» і закрити задачу?"), run


async def execute_decision(srv, row, item, approve, dry):
    key = item["id"]
    if item["kind"] == "draft":
        result = await srv._decide_task_run(key, "ok" if approve else "mine", decided_by="marketer")
        return result["ok"]
    executor = await srv._ads_executor()
    if executor.graph.dry != dry:
        return False
    cid = row["id"]
    if item["kind"] == "ad_edit":
        # The bot owns the atomic claim, version check, limits and operation order.
        class Reply:
            async def reply_text(self, *args, **kwargs):
                pass
        await srv._ads_edit_callback(Reply(), executor, "apply" if approve else "dismiss", key)
        return True
    if item["kind"] == "ad_stop":
        pending = await srv.db.ad_campaigns.find_one_and_update(
            {"id": cid, "dry_run": dry, "stop_prompt.id": key},
            {"$unset": {"stop_prompt": ""}}, projection={"stop_prompt": 1})
        if not pending:
            return False
        if approve:
            prompt = pending["stop_prompt"]
            current = await executor.get(cid)
            if (current.get("control_version", 0) != prompt["version"] or
                    executor.clock() - datetime.fromisoformat(prompt["at"]) >= timedelta(minutes=15)):
                return False
            await executor.operate(cid, {"op": "stop_campaign"}, by="vo", trusted=True)
        return True
    if item["kind"] == "ad_operation":
        if not approve:
            return await executor.dismiss_operation(cid, key)
        await executor.operate(cid, {}, by="vo", trusted=True, approval_id=key)
        return True

    # Prepared campaigns follow telegram_ads_callback's start/cancel branches.
    if approve:
        event = await executor.event(row["event_id"])
        state = srv._event_fill_state(event)
        if event.get("cancelled") or event.get("archived") or srv._ads_stop_reason(state):
            return False
        await srv.db.ad_campaigns.update_one({"id": cid}, {"$set": {"booked_at_start": state["booked"]}})
    await executor.operate(cid, {"op": "activate" if approve else "stop_campaign"}, by="vo", trusted=True)
    result = await srv._decide_ad_task_run(row["run_id"], "ok" if approve else "mine")
    return result["ok"]


def receipt_key(dry, kind, key):
    return f"{dry}:{kind}:{key}"


async def decide(srv, kind, key, approve, dry):
    # One durable claim per request, even when two clients choose opposite actions.
    # Never retry an uncertain external write after a crash or network failure.
    receipts = srv.db.mcp_decisions
    identifier = receipt_key(dry, kind, key)
    prior = await receipts.find_one({"_id": identifier})
    if prior:
        return {"ok": prior.get("ok", False), "already": True}
    async for item, row in decisions(srv, dry, kind=kind, key=key):
        try:
            await receipts.insert_one({"_id": identifier, "at": now(), "approve": approve})
        except DuplicateKeyError:
            prior = await receipts.find_one({"_id": identifier})
            return {"ok": bool(prior and prior.get("ok")), "already": True}
        try:
            ok = await execute_decision(srv, row, item, approve, dry)
        except srv.meta_ads.BudgetExceeded:
            # A refused budget cannot be approved, but can still be dismissed.
            if kind == "ad_operation":
                await receipts.delete_one({"_id": identifier})
            return {"ok": False, "already": False, "error": "Перевищено ліміт витрат."}
        except srv.meta_ads.AdsError:
            ok = False
        await receipts.update_one({"_id": identifier}, {"$set": {"ok": ok}})
        return {"ok": ok, "already": False}
    prior = await receipts.find_one({"_id": identifier})
    return {"ok": bool(prior and prior.get("ok")), "already": bool(prior)}


def kyiv_day(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(KYIV).date().isoformat()


async def cached_price(srv, row, dry):
    # Same Meta metric as the Telegram report. Do not trigger a live stats refresh.
    if srv.meta_ads.campaign_destination(row) != "direct":
        return None
    path = row["meta"]["campaign_id"] + "/insights"
    pipeline = [{"$match": {"id": row["id"], "dry_run": dry}},
                {"$project": {"_id": 0, "last": {"$arrayElemAt": [{"$filter": {
                    "input": "$ops", "as": "op", "cond": {"$and": [
                        {"$eq": ["$$op.op", "graph"]}, {"$eq": ["$$op.args.path", path]},
                        {"$eq": ["$$op.args.body.date_preset", "maximum"]},
                        {"$isArray": "$$op.result.data"}]}}}, -1]}}},
                {"$project": {"last.result.data.actions": 1, "last.result.data.spend": 1,
                              "last.result.data.cost_per_action_type": 1}}]
    stats = None
    async for result in srv.db.ad_campaigns.aggregate(pipeline):
        if result.get("last"):
            stats = next(iter(result["last"]["result"]["data"]), {})
    if stats is None:
        cache = await srv.db.ad_card_stats.find_one(
            {"_id": row["id"], "dry_run": dry, "campaign": row["meta"]["campaign_id"]},
            {"result.stats.maximum": 1})
        stats = ((cache or {}).get("result") or {}).get("stats", {}).get("maximum", {})
    metrics = srv.meta_ads.adset_metrics(stats)
    price = metrics["cost_per_conversation"]
    if price is None and metrics["conversations"]:
        price = metrics["spend"] / metrics["conversations"]
    return price


def period_totals(rows, today_partial=False):
    known = [r for r in rows if r["spend"] is not None and r["leads"] is not None]
    spend = sum((Decimal(str(r["spend"])) for r in known), Decimal(0))
    leads = sum(r["leads"] for r in known)
    result = {"days_with_data": len(known), "today_partial": today_partial,
              "spend": float(spend) if known else None, "leads": leads if known else None,
              "cost_per_lead": int((spend / leads).quantize(Decimal(1), rounding=ROUND_HALF_UP)) if leads else None,
              "sales": None}
    if spend > 0 and not leads:
        result["note"] = "витрати без лідів"
    return result


async def fill_insight_gaps(srv, expected, samples, today, *, force=False, direct=None):
    checked = {}
    # The nightly review only sees campaigns still active at review time.
    # Keep closed dates separately from the rolling AD-010 card and its audit log.
    graph = srv.meta_ads.Graph()
    if graph.dry:
        return
    cache = srv.db.ad_daily_insights
    pending = {}
    for day, groups in expected.items():
        for cid, aid in groups:
            key = (cid, aid, day)
            if day == today or None in samples.get(key, (None, None)):
                pending[f"{aid}:{day}"] = key
    stamp = now()
    async for row in cache.find({"_id": {"$in": list(pending)}}):
        cid, aid, day = key = pending[row["_id"]]
        if direct and cid in direct and not row.get("verified_actions"):
            continue
        if day == today or not row["partial"]:
            samples[key] = (row["spend"], row["leads"])
            if day == today and row["partial"]:
                checked[cid, aid] = row["refresh_at"] - 300
            if row["refresh_at"] > stamp.timestamp() and not (force and day == today):
                del pending[row["_id"]]
    by_group = {}
    for cid, aid, day in pending.values():
        by_group.setdefault((cid, aid), []).append(day)
    limit = asyncio.Semaphore(4)

    async def fetch(cid, aid, days):
        async with limit:
            try:
                response = await graph.request("GET", aid + "/insights", {
                    "fields": "date_start,spend,actions", "time_increment": 1, "limit": 100,
                    "time_range": {"since": min(days), "until": max(days)}})
                # Never interpret errors, malformed data or truncated pages as no delivery.
                if not isinstance(response.get("data"), list) or response.get("paging", {}).get("next"):
                    return
                rows = {r["date_start"]: r for r in response["data"]}
                if len(rows) != len(response["data"]) or any(not min(days) <= d <= max(days) for d in rows):
                    return
                for day in days:
                    if day in rows and rows[day].get("spend") is None:
                        continue
                    metrics = srv.meta_ads.adset_metrics(rows.get(day, {}))
                    spend, leads = metrics["spend"], metrics["conversations"]
                    partial = day == today
                    if direct and cid in direct and day in rows:
                        leads = srv.ads_monitor._conversations(rows[day].get("actions"))
                        if leads is None:
                            continue
                    if not 0 <= spend < float("inf") or leads < 0:
                        continue
                    if partial:
                        checked[cid, aid] = stamp.timestamp()
                    samples[cid, aid, day] = (spend, leads)
                    await cache.update_one({"_id": f"{aid}:{day}"}, {"$set": {
                        "spend": spend, "leads": leads, "partial": partial,
                        "verified_actions": bool(direct and cid in direct),
                        "refresh_at": stamp.timestamp() + (300 if partial else 86400)}}, upsert=True)
                    logging.info("WID-003 insights day=%s partial=%s delivery=%s", day, partial, day in rows)
            except (srv.meta_ads.AdsError, KeyError, TypeError, ValueError, AttributeError):
                logging.warning("WID-003 insights unavailable for %s..%s", min(days), max(days))

    try:
        await asyncio.wait_for(asyncio.gather(*(fetch(*group, days) for group, days in by_group.items())), 8)
    except asyncio.TimeoutError:
        logging.warning("WID-003 insights timeout")
    return checked


def group_day(values, partial):
    if partial:
        values = [v for v in values if None not in v]
    spend = leads = None
    if values and all(v[0] is not None for v in values):
        spend = float(sum(Decimal(str(v[0])) for v in values))
    if values and all(v[1] is not None for v in values):
        leads = sum(v[1] for v in values)
    return {"spend": spend, "leads": leads}


def campaign_order(row):
    price = row["cost_per_lead"]
    if row["spend"] and row["leads"] == 0:
        rank = 0
    elif price is not None:
        rank = 1
    else:
        rank = 2
    return rank, -(price or 0), -(row["spend"] or 0), row["id"]


def meta_numeric_id(value):
    # Keep long Graph IDs exact when consumed by JavaScript.
    text = str(value)
    return text if re.fullmatch(r"[1-9][0-9]*", text) else None


async def campaign_breakdown(db, history, previous, events, statuses, meta_ids, total):
    # Use the original event title, never the provider's campaign/ad labels.
    ids = list({events[c] for c in history if events[c]})
    titles = {}
    async for event in db.events.find({"id": {"$in": ids}}, {"id": 1, "title": 1}):
        if visible(event):
            titles[event["id"]] = " ".join(event["title"].lower().split())
    rows = []
    for cid, days in history.items():
        stats = period_totals(days)
        amount = stats["spend"]
        if statuses[cid] != "active" and not (amount is not None and amount > 0):
            continue
        share = None if amount is None else (amount / total if total else 0.0)
        rows.append({"id": cid, "name": titles.get(events[cid], "подія"),
                     "meta_campaign_id": meta_ids[cid],
                     "prev_cost_per_lead": period_totals(previous.get(cid, []))["cost_per_lead"],
                     "status": "active" if statuses[cid] == "active" else "paused",
                     "spend": amount, "leads": stats["leads"], "cost_per_lead": stats["cost_per_lead"],
                     "budget_share": share})
    return sorted(rows, key=campaign_order)


async def ads_summary(srv, days, dry, *, force=False):
    # AD-010 overwrites its single card per campaign. The audit trail preserves
    # successful daily ad-set snapshots. Never sum repeated snapshots or ad rows.
    stamp_start = now().timestamp()
    today = datetime.fromtimestamp(stamp_start, KYIV).date()
    dates = [(today - timedelta(days=i)).isoformat() for i in reversed(range(2 * days))]
    direct = set()
    statuses = {}
    meta_ids = {}
    events = {}
    failed = set()
    samples, expected = {}, {d: set() for d in dates}
    query = {"dry_run": dry, "meta.adset_ids.0": {"$exists": True}}
    fields = {"id": 1, "event_id": 1, "destination": 1, "meta.adset_ids": 1, "meta.campaign_id": 1, "activated_at": 1,
              "started_at": 1, "ends_at": 1, "created_at": 1, "status": 1, "updated_at": 1}
    async for row in srv.db.ad_campaigns.find(query, fields):
        ids = set(row["meta"]["adset_ids"])
        cid = row["id"]
        statuses[cid] = row["status"]
        meta_ids[cid] = meta_numeric_id(row["meta"].get("campaign_id"))
        events[cid] = row.get("event_id")
        if srv.meta_ads.campaign_destination(row) == "direct":
            direct.add(cid)
        first = row.get("started_at") or row.get("activated_at")
        if not first and row["status"] == "active":
            first = row.get("created_at") or dates[0]
        if first:
            first = kyiv_day(first)
            last = kyiv_day(row["ends_at"]) if row.get("ends_at") else dates[-1]
            if row["status"] == "stopped" and row.get("updated_at"):
                last = min(last, kyiv_day(row["updated_at"]))
            for d in dates:
                if first <= d <= last:
                    expected[d].update((cid, group) for group in ids)
        cached = await srv.db.ad_card_stats.find_one(
            {"_id": cid, "dry_run": dry, "campaign": row["meta"].get("campaign_id"), "day": {"$in": dates}},
            {"day": 1, "result.adset_stats.adset_id": 1, "result.adset_stats.spend": 1,
             "result.adset_stats.conversations": 1})
        for group in (cached or {}).get("result", {}).get("adset_stats", []):
            aid = group["adset_id"]
            if aid in ids and group.get("spend") is not None:
                samples[cid, aid, cached["day"]] = (group["spend"], group.get("conversations"))

    # Project only the daily fields needed for adset_metrics, never ad text or audience data.
    pipeline = [{"$match": query}, {"$project": {
        "id": 1, "meta.adset_ids": 1, "ops": {"$filter": {
            "input": "$ops", "as": "op", "cond": {"$and": [
                {"$eq": ["$$op.op", "graph"]}, {"$eq": ["$$op.args.method", "GET"]},
                {"$in": ["$$op.args.body.time_range.since", dates]},
                {"$eq": ["$$op.args.body.time_range.since", "$$op.args.body.time_range.until"]},
            ]}}}}},
        {"$project": {"id": 1, "meta.adset_ids": 1, "ops.args.path": 1, "ops.args.body.time_range": 1,
                      "ops.args.body.fields": 1, "ops.result.data.spend": 1, "ops.result.data.actions": 1}}]
    async for row in srv.db.ad_campaigns.aggregate(pipeline):
        cid = row["id"]
        for op in row.get("ops") or []:
            args = op["args"]
            aid, sep, suffix = args["path"].partition("/")
            if not sep or suffix != "insights" or aid not in row["meta"]["adset_ids"]:
                continue
            d = args["body"]["time_range"]["since"]
            data = (op.get("result") or {}).get("data")
            if not isinstance(data, list):
                failed.add((cid, aid, d))
                continue
            metrics = srv.meta_ads.adset_metrics(data[0] if data else {})
            counts = "actions" in args["body"].get("fields", "").split(",")
            samples[cid, aid, d] = (metrics["spend"], metrics["conversations"] if counts else None)
    for cid, aid, d in samples:
        if cid in statuses:
            expected[d].add((cid, aid))
    checked = {}
    if not dry:
        # Legacy cards and audit snapshots cannot distinguish missing actions
        # from zero conversations. Only trust validated daily rows for Direct.
        samples = {key: value for key, value in samples.items() if key[0] not in direct}
        for day, groups in expected.items():
            missing = [(cid, aid) for cid, aid in groups if (cid, aid, day) not in samples]
            if missing:
                logging.info("WID-003 day=%s expected=%d missing=%d failed=%d statuses=%s",
                             day, len(groups), len(missing), sum((c, a, day) in failed for c, a in missing),
                             sorted({statuses.get(c, "unknown") for c, _ in missing}))
        checked = await fill_insight_gaps(srv, expected, samples, dates[-1], force=force, direct=direct) or {}
    daily = []
    direct_days = []
    history = {cid: [] for cid, status in statuses.items() if status == "active"}
    previous = {}
    for d in dates:
        by_campaign = {}
        for cid, aid in expected[d]:
            spend, leads = samples.get((cid, aid, d), (None, None))
            if spend is not None and cid not in direct:
                leads = 0
            by_campaign.setdefault(cid, []).append((spend, leads))
        values = [v for groups in by_campaign.values() for v in groups]
        if not values and statuses:
            values = [(0, 0)]
        partial = d == dates[-1]
        day = group_day(values, partial)
        daily.append({"date": d, **day})
        direct_days.append(group_day([v for c, groups in by_campaign.items() if c in direct for v in groups], partial))
        # Per-campaign comparison is always the seven days before the window.
        # The overall prev object retains its original full-length period.
        if d < dates[days - 7]:
            continue
        bucket = history if d >= dates[days] else previous
        if None not in day.values():
            for cid, groups in by_campaign.items():
                bucket.setdefault(cid, []).append(group_day(groups, partial))
    current = period_totals(daily[days:], today_partial=True)
    campaigns = await campaign_breakdown(srv.db, history, previous, events, statuses, meta_ids, current["spend"])
    account = meta_numeric_id(srv.meta_ads.Graph().account.removeprefix("act_"))
    window = dates[days:]
    required = expected[dates[-1]]
    complete = all(None not in samples.get((cid, aid, day), (None,))
                   for day in window for cid, aid in expected[day])
    earliest = min((checked.get(key, 0) for key in required), default=0)
    username = getattr(srv, "TELEGRAM_BOT_USERNAME", "").lstrip("@")
    link = f"https://t.me/{username}?start=ads_" if re.fullmatch(r"[A-Za-z0-9_]{5,32}", username) else None
    event_info = {}
    async for event in srv.db.events.find({"id": {"$in": list(filter(None, events.values()))}},
            {"id": 1, "title": 1, "spots": 1, "altegio_booked_count": 1, "altegio_paid_count": 1, "altegio_partial_paid_count": 1}):
        if visible(event):
            event_info[event["id"]] = dict(booked=event.get("altegio_booked_count"),
                capacity=event.get("spots"), paid=event.get("altegio_paid_count"),
                partial_paid=event.get("altegio_partial_paid_count"))
    details = {}
    for campaign in campaigns:
        cid = campaign["id"]
        groups = {}
        for day in window:
            for owner, aid in expected[day]:
                if owner == cid:
                    groups.setdefault(aid, []).append(dict(date=day, **group_day(
                        [samples.get((cid, aid, day), (None, None))], False)))
        info = dict(event_info.get(events[cid], {}), direct=cid in direct,
                    url=link + meta_ids[cid] if link and meta_ids[cid] else None)
        if force:  # Only the authenticated Telegram handler needs group-level detail.
            info["groups"] = {aid: dict(**period_totals(rows), today=rows[-1] if rows[-1]["date"] == window[-1] else {})
                              for aid, rows in groups.items()}
        details[cid] = info
    return {**current, "direct_totals": period_totals(direct_days[days:], today_partial=True),
            "direct_today": direct_days[-1], "date_from": window[0], "date_to": window[-1], "today": daily[-1],
            "data_as_of": datetime.fromtimestamp(earliest, KYIV).isoformat() if earliest else None,
            "complete": complete and bool(required) and bool(earliest),
            "refreshed": bool(required) and all(checked.get(k, 0) >= stamp_start for k in required),
            "details": details, "refresh_url": link + "refresh" if link else None,
            "daily": daily[days:], "campaigns": campaigns, "ad_account_id": account,
            "prev": period_totals(daily[:days])}
