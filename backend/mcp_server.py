"""Stateless MCP Streamable HTTP, JSON response mode (2025-06-18)."""
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
from datetime import date, datetime, timedelta, timezone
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
    peer = request.client.host if request.client else ""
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
<button>Дозволити доступ</button></form>
<script nonce="{script_nonce}">
const field = document.getElementById("code");
document.getElementById("show").addEventListener("change", event => {{
    field.type = event.target.checked ? "text" : "password";
}});
</script></html>""", status_code=403 if retry else 200, headers=headers)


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
        if not await db.mcp_grants.find_one(selector, {"_id": 1}):
            return error("access_denied", 403)
        if await limited(db, request, "login", 12):
            return error("slow_down", 429)
        if not hmac.compare_digest(password.encode(), p.get("access_code", "").strip().encode()):
            return authorization_form(p["csrf"], retry=True)
        flow = await db.mcp_grants.find_one_and_delete(selector)
        if not flow:
            return error("access_denied", 403)
        code = secrets.token_urlsafe(32)
        await db.mcp_grants.insert_one({"_id": digest(code), "type": "code", "client": flow["client"],
            "uri": flow["uri"], "challenge": flow["challenge"], "expires": now() + timedelta(minutes=2)})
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
                "resource": RESOURCE, "family": family, "expires": now() + age})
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
        return await dispatch(srv, await read_json(request))

    app.include_router(router)


def tool(name, description, properties, required=()):
    return {"name": name, "description": description,
            "inputSchema": {"type": "object", "properties": properties, "required": list(required),
                            "additionalProperties": False},
            "annotations": {"readOnlyHint": name != "complete_task", "destructiveHint": False,
                            "idempotentHint": True, "openWorldHint": False}}


TOOLS = [
    tool("list_today", "Показати до 40 відкритих задач на сьогодні та прострочених задач.", {}),
    tool("list_upcoming_events", "Показати події від сьогодні та кількість відкритих задач.",
         {"days": {"type": "integer", "minimum": 1, "maximum": 14, "default": 7}}),
    tool("complete_task", "Позначити задачу виконаною за id та kind зі списку list_today.",
         {"id": {"type": "string", "minLength": 1}, "kind": {"type": "string", "enum": ["standalone", *KINDS]}},
         ("id", "kind")),
]


async def dispatch(srv, msg):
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
        result = {"tools": TOOLS}
    elif method == "tools/call":
        name, args = params.get("name"), params.get("arguments", {})
        if not isinstance(args, dict):
            return fail(-32602, "Invalid params")
        if name == "list_today" and not args:
            data = await listings(srv)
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
TASK_FIELDS = {k: 1 for k in ("id", "title", "date", "event_id", "completed")}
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
    defs = {t["id"]: t["name"] for col in KINDS.values() for t in srv.get_tasks_for_column(col)}
    config = await srv.db.settings.find_one({"id": "global_settings"}, {"reminder_types": 1})
    reminders = {t["id"]: t["name"] for t in (config or {}).get("reminder_types", [])}
    if not config:
        # Use the same legacy defaults as the dashboard without creating settings on a read.
        reminders = {t.id: t.name for t in srv._default_reminders()}
    return {"reminder": reminders, "smm": defs, "marketing": defs}


def event_task(srv, event, defs, kind, key):
    name = defs[kind].get(key)
    if not name or not allowed_id(key) or PRIVATE.search(name):
        return None
    column = KINDS[kind]
    due = day((event.get(srv.COLUMN_TO_FIELD[column]) or {}).get(key))
    title = ((event.get("task_overrides") or {}).get(key) or {}).get("title") or name
    if not due or PRIVATE.search(title):
        return None
    return {"id": event["id"] + ":" + key, "kind": kind, "due": due, "title": title}


async def listings(srv, days=None):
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

    async for row in srv.db.events.find({**ACTIVE, "date": dates}, EVENT_FIELDS):
        if not visible(row) or not day(row["date"]):
            continue
        start, end = timing(row)
        eid = row["id"]
        events[eid] = {"id": eid, "title": row["title"], "start": start, "end": end,
                       "url": APP + "/event/" + quote(eid, safe="") + "/view", "open_tasks": 0}
        for kind, column in KINDS.items():
            done = row.get(srv.COLUMN_TO_COMPLETED_FIELD[column]) or {}
            for key in row.get(srv.COLUMN_TO_FIELD[column]) or {}:
                if not done.get(key):
                    task = event_task(srv, row, defs, kind, key)
                    if task:
                        add(task, events[eid])

    query = {"completed": {"$ne": True}}
    if days:
        query["event_id"] = {"$in": list(events)}
    else:
        query["date"] = {"$lt": (today + timedelta(days=1)).isoformat()}
    async for row in srv.db.standalone_tasks.find(query, TASK_FIELDS):
        due = day(row.get("date"))
        if visible(row) and due:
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
