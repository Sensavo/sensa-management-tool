"""Durable per-event outbox. No transactions or process-local ownership required."""
import asyncio
import hashlib
import logging
import os
import time
import uuid
from datetime import datetime, timezone

from fastapi import HTTPException
from pymongo import ReturnDocument

FIELDS = ("id", "title", "date", "start_time", "end_time", "spots", "price",
          "description", "event_type", "source_event_id", "booking_details_pending")
REMOVE = ("cancel", "delete")
RECHECK = "перевір запис в Altegio й повтори звірку. Не створюй другу подію."
INCOMPLETE = "Altegio повернув неповний список. Повтори звірку, коли будуть доступні всі записи."
PAYMENT = "не вдалося перевірити оплати. Перевір доступ до записів Altegio й повтори дію."
PAID = "зʼявилися бронювання. Узгодь повернення з учасниками й підтвердь скасування як менеджер."


class Action(Exception):
    """No safe automatic write."""


class Retry(Exception):
    """No write was accepted. Safe to read again."""


class Lost(Exception):
    """Another worker already advanced this exact head."""


def mode():
    return os.getenv("EVENT_SYNC_MODE", "off").lower()


def managed(event=None):
    # shadow only counts differences: events keep the existing direct path.
    return mode() == "on" or "sync_queue" in (event or {})


def aid(e):
    return str(e.get("altegio_activity_id") or e.get("altegio_id") or "")


def version_filter(e):
    return {"id": e["id"], "version": e.get("version")}


def display(e):
    """A local draft or a missing integration is not a successful sync."""
    if not e.get("id"):
        return e
    doc = dict(e)
    if not managed(e):
        # The existing path keeps no queue, so the card makes no claim.
        doc.update(sync_status="", sync_message=None, sync_retryable=False)
        return doc
    doc["sync_status"] = doc.get("sync_status") or "synced"
    if doc["sync_status"] == "action":
        doc["sync_retryable"] = bool(doc.get("sync_queue") or doc.get("sync_retryable"))
    elif doc["sync_status"] != "pending" and not (e.get("cancelled") or e.get("archived")):
        reason = None
        if e.get("booking_details_pending"):
            reason = "додай час, ціну й кількість місць у формі події."
        elif e.get("altegio_warning") or e.get("altegio_last_error"):
            reason = "перевір послугу й доступ до Altegio. Потім онови подію."
        elif not aid(e):
            reason = "перевір дані події й натисни «оновити» біля Altegio."
        if reason:
            doc.update(sync_status="action", sync_message=reason, sync_retryable=False)
    return doc


def public(e):
    return {k: v for k, v in display(e).items() if (k != "_id" and not k.startswith("sync_")) or
            k in ("sync_status", "sync_message", "sync_confirmation_required", "sync_deleting", "sync_retryable")}


def conflict(e):
    raise HTTPException(409, {"code": "event_version", "current": public(e),
                              "message": "подію вже змінили. Звір дані й збережи ще раз."})


def intent(e, kind, steps, confirmed=False):
    return dict(key=uuid.uuid4().hex, version=e["version"], kind=kind, steps=steps,
                confirmed=confirmed, data={k: e.get(k) for k in FIELDS})


def initial(e, publish):
    e["version"] = 1
    e["sync_message"] = None
    e["sync_queue"] = [intent(e, "create", ["activity", "google"])] if publish else []
    e["sync_status"] = "pending" if publish else "synced"
    return e


async def save(s, e, fields, kind, steps, confirmed=False):
    """Append atomically. A worker may be finishing the previous job concurrently."""
    if e.get("sync_deleting"):
        raise HTTPException(409, "подія очікує видалення")
    merged = {**e, **fields, "version": e.get("version", 0) + 1}
    changes = {**fields, "version": merged["version"]}
    query = version_filter(e)
    if steps:
        job = intent(merged, kind, steps, confirmed)
        job["previous_day"] = e["date"][:10]
        # Aggregation update preserves an existing action and a concurrent completion.
        update = [{"$set": {
            **{k: {"$literal": v} for k, v in changes.items()},
            "sync_queue": {"$concatArrays": [{"$ifNull": ["$sync_queue", []]}, {"$literal": [job]}]},
            "sync_status": {"$cond": [{"$eq": ["$sync_status", "action"]}, "action", "pending"]},
        }}]
    else:
        update = [{"$set": {**{k: {"$literal": v} for k, v in changes.items()},
                            "sync_queue": {"$ifNull": ["$sync_queue", []]},
                            "sync_status": {"$ifNull": ["$sync_status", "synced"]}}}]
    doc = await s.db.events.find_one_and_update(query, update, return_document=ReturnDocument.AFTER)
    if not doc:
        conflict(await s.db.events.find_one({"id": e["id"]}) or {})
    return public(doc)


async def request(s, e, kind, description=False):
    s._require_complete_booking(e)
    if e.get("cancelled") or e.get("archived"):
        raise HTTPException(409, "подія скасована або в архіві")
    steps = ["google"] if kind == "export" else ["activity"]
    if description:
        steps.append("description")
    try:
        doc = await save(s, e, {}, kind, steps)
    except HTTPException as error:
        current = await s.db.events.find_one({"id": e["id"]})
        if error.status_code != 409 or not current or not any(
                j["kind"] == kind and j["steps"] == steps for j in current.get("sync_queue", [])):
            raise
        doc = public(current)
    return {"event_id": e["id"], "altegio_id": aid(doc) or None,
            "sync_status": doc["sync_status"], "sync_message": doc.get("sync_message"),
            "message": "оновлення в черзі", "success": True}


def complete(result):
    if not result.get("ok"):
        if result.get("status_code") in (401, 403):
            raise Action("перевір права доступу до Altegio й повтори звірку.")
        raise Retry()
    body = result.get("body") or {}
    meta = body.get("meta") or {}
    rows = result.get("data")
    totals = [meta[k] for k in ("total_count", "total", "count") if k in meta]
    if (not isinstance(body.get("data"), list) or not isinstance(rows, list) or not totals or any(n != len(rows) for n in totals)
            or meta.get("has_more") or meta.get("next_page") or body.get("success") is False
            or any(not isinstance(row, dict) or not row.get("id") for row in rows)):
        raise Action(INCOMPLETE)
    return rows


async def lookup(s, e, linked="", day=None):
    day = day or e["date"][:10]
    rows = complete(await s.altegio_client.get_group_events_result(date_from=day, date_to=day))
    matches = []
    expected = s.altegio_client._altegio_comment(e["title"], e.get("description") or "")
    for row in rows:
        if linked:
            if str(row["id"]) == linked:
                matches.append(row)
            continue
        title = s._altegio_event_title(row)
        start = s._altegio_activity_start_time(row)
        service = s._altegio_activity_service_id(row)
        if not title or not start or not service or not s._altegio_event_date(row):
            raise Action(INCOMPLETE)
        if s._altegio_event_date(row) != day or start != (e.get("start_time") or "14:00").zfill(5):
            continue
        same_service = str(service) == str(e.get("altegio_service_id"))
        if title.strip() in (expected, e["title"].strip()):
            if e.get("altegio_service_id") and not same_service:
                raise Action(RECHECK)
            matches.append(row)
        elif same_service or s._titles_match(e["title"], title):
            raise Action(RECHECK)
    if len(matches) > 1:
        raise Action("знайдено кілька подій в Altegio. Звір їхні ID й залиш одну правильну привʼязку.")
    if not matches:
        return None
    row = matches[0]
    key = str(row["id"])
    ids = [key, int(key)] if key.isdecimal() else [key]
    if await s.db.events.find_one({"id": {"$ne": e["id"]}, "$or": [
            {"altegio_id": {"$in": ids}}, {"altegio_activity_id": {"$in": ids}}]}, {"id": 1}):
        raise Action("цей запис Altegio вже привʼязано до іншої події. Звір обидві картки.")
    return row


async def payments(s, e, confirmed, *, resolving_delete=False):
    if e.get("altegio_id") and aid(e) != str(e["altegio_id"]):
        raise Action(RECHECK)
    if not s.ALTEGIO_USER_TOKEN:
        if aid(e) or s.ALTEGIO_PARTNER_TOKEN:
            raise Action(PAYMENT)
        if s._event_paid_count(e) and not confirmed:
            raise Action(PAID)
        return
    day = e.get("sync_activity_day") or e["date"][:10]
    row = await lookup(s, e, aid(e), day)
    if row and (s._altegio_event_date(row) != day or
                (e.get("altegio_service_id") and
                 str(s._altegio_activity_service_id(row)) != str(e["altegio_service_id"]))):
        raise Action(RECHECK)
    if not row:
        if resolving_delete and aid(e):
            # Never infer a successful DELETE from a missing search result.
            # Read the day’s records and require 2xx/404 for this exact ID.
            row = {"id": aid(e)}
        elif aid(e) or s._event_paid_count(e):
            raise Action(PAYMENT)
        else:
            return
    if not aid(e) and not any(j["kind"] in ("create", "restore", "sync", "push") for j in e.get("sync_queue", [])):
        raise Action("звір привʼязку до Altegio перед скасуванням.")
    records = complete(await s.altegio_client.get_records_result(date_from=day, date_to=day))
    seats, paid = s._records_seat_totals([r for r in records if str(r.get("activity_id")) == str(row["id"])])
    if max(seats, paid, s._altegio_booked_count(row), s._event_paid_count(e)) and not confirmed:
        raise Action(PAID)


async def guard(s, e, confirmed, kind):
    try:
        await payments(s, e, confirmed)
    except Exception as exc:
        if isinstance(exc, Action) and str(exc) == PAID:
            await s._create_cancellation_tasks(e)
            await s.db.events.update_one(version_filter(e), {"$set": {"cancellation_pending": True}})
            raise HTTPException(409, {**s._cancellation_guard_detail(e, kind), "message": PAID})
        raise HTTPException(409, {"code": "snapshot_required",
                                  "message": str(exc) if isinstance(exc, Action) else PAYMENT})


async def remove(s, events, kind, confirmed, series=False):
    for e in events:
        await guard(s, e, confirmed, kind)
    results = []
    for e in events:
        head = (e.get("sync_queue") or [None])[0]
        if head and head["kind"] in REMOVE and e.get("sync_confirmation_required"):
            if head["kind"] != kind or not confirmed:
                raise HTTPException(409, "підтвердь саме ту дію, на яку очікує подія")
            doc = await s.db.events.find_one_and_update(
                {**version_filter(e), "sync_queue.0": head, "sync_confirmation_required": True},
                {"$set": {"sync_queue.0.confirmed": True, "sync_confirmation_required": False,
                          "sync_status": "pending", "sync_next": 0, "sync_message": None,
                          "cancellation_manager_confirmed": True,
                          "cancellation_confirmed_at": datetime.now(timezone.utc).isoformat()}},
                return_document=ReturnDocument.AFTER)
            if not doc:
                raise HTTPException(409, "стан події змінився. Перевір картку ще раз.")
            results.append(public(doc))
            continue
        fields = dict(cancelled=True, cancellation_pending=False, reminders={}, smm_tasks={},
                      cancellation_manager_confirmed=confirmed, sync_deleting=kind == "delete",
                      cancellation_confirmed_at=datetime.now(timezone.utc).isoformat() if confirmed else None)
        results.append(await save(s, e, fields, kind, ["activity", "google"], confirmed))
    if events and not events[0].get("sync_confirmation_required"):
        try:
            await s._create_cancellation_tasks(events[0], series_count=len(events) if series else 0)
        except Exception:
            logging.exception("Cancellation tasks for %s", events[0]["id"])
    s.early_bird_schedule_changed.set()
    return results


async def retry(s, event_id):
    doc = await s.db.events.find_one_and_update(
        {"id": event_id, "sync_queue.0": {"$exists": True}, "sync_confirmation_required": {"$ne": True}},
        {"$set": {"sync_status": "pending", "sync_next": 0, "sync_confirmation_required": False, "sync_message": None}},
        return_document=ReturnDocument.AFTER)
    if not doc:
        raise HTTPException(409, "немає незавершених дій")
    return public(doc)


def links(key, day=None):
    return dict(altegio_id=key, altegio_activity_id=key, sync_activity_day=day,
                altegio_last_error=None, altegio_last_sync=datetime.now(timezone.utc).isoformat())


class Head:
    """Only the precise job and phase read by this worker may be acknowledged."""
    def __init__(self, s, doc):
        self.s, self.doc = s, doc
        self.events = s.db.events
        self.job = doc["sync_queue"][0]
        self.e = {**doc, **self.job["data"]}
        self.op = self.job["steps"][0]
        self.kind = self.job["kind"]
        self.unknown = self.job.get("flight")

    def query(self):
        return {"_id": self.doc["_id"], "sync_queue.0": self.job}

    async def arm(self, operation, **info):
        # Durable compare-and-set BEFORE sending. Expiry permits reconciliation only.
        flight = dict(op=operation, nonce=uuid.uuid4().hex, **info)
        result = await self.events.update_one(self.query(), {"$set": {"sync_queue.0.flight": flight}})
        if not result.matched_count:
            raise Lost()
        self.job["flight"] = flight

    async def finish(self, fields):
        if self.kind == "delete" and len(self.job["steps"]) == 1:
            await self.events.delete_one({**self.query(), "sync_queue.1": {"$exists": False},
                                          "sync_deleting": True})
            return
        tail = {"$slice": ["$sync_queue", 1, {"$size": "$sync_queue"}]}
        if len(self.job["steps"]) > 1:
            nxt = {**self.job, "steps": self.job["steps"][1:]}
            nxt.pop("flight", None)
            nxt.pop("attempt", None)
            tail = {"$concatArrays": [{"$literal": [nxt]}, tail]}
        await self.events.update_one(self.query(), [{"$set": {
            **{k: {"$literal": v} for k, v in fields.items()}, "sync_queue": tail,
            "sync_next": 0, "sync_confirmation_required": False, "sync_message": None}},
            {"$set": {"sync_status": {"$cond": [{"$size": "$sync_queue"}, "pending", "synced"]}}}])

    async def fail(self, message=None, clear=False):
        attempt = self.job.get("attempt", 0) + 1
        if attempt >= 6 and not message:
            message = "перевір доступ до сервісів і повтори звірку."
        confirm = message == PAID
        if confirm and self.kind == "delete":
            message = "зʼявилися бронювання. Узгодь повернення з учасниками й підтвердь остаточне видалення."
        update = {"$set": {"sync_status": "action" if message else "pending",
                           "sync_confirmation_required": confirm,
                           "sync_message": message, "sync_queue.0.attempt": attempt,
                           "sync_next": time.time() + min(300, 2 ** min(attempt, 8))}}
        if self.unknown and message and not clear:
            # Preserve the exact head for a definitive reply already in flight.
            # Only that same nonce can still acknowledge this operation.
            update["$set"].pop("sync_queue.0.attempt")
        if clear:
            update["$unset"] = {"sync_queue.0.flight": ""}
        await self.events.update_one(self.query(), update)

    async def activity(self):
        s, e, key = self.s, self.e, aid(self.e)
        if e.get("altegio_id") and str(e["altegio_id"]) != key:
            raise Action(RECHECK)
        day = e["date"][:10]
        if self.kind in REMOVE:
            if not key:
                if s.ALTEGIO_USER_TOKEN and await lookup(s, e):
                    raise Action(RECHECK)
                return links(None)
            if self.unknown:
                # A single negative search can be stale. Demand confirmation in
                # a second read and never delete an ambiguous alternative.
                when = e.get("sync_activity_day") or day
                if not await lookup(s, e, key, when):
                    if await lookup(s, e, key, when):
                        raise Action(RECHECK)
                # Recheck the payment guard even for the same activity ID.
            await payments(s, e, self.job["confirmed"], resolving_delete=bool(self.unknown))
            await self.arm("delete")
            result = await s.altegio_client.delete_activity_result(key)
            await self.check(result)
            return links(None)
        if not s.ALTEGIO_PARTNER_TOKEN:
            raise Action("підключи Altegio й повтори звірку.")
        sid = e.get("altegio_service_id")
        if self.kind == "price":
            if not sid:
                raise Action("вибери послугу Altegio для оновлення ціни.")
            await self.price(int(sid))
            return self.price_fields()
        if self.unknown:
            sid = self.unknown.get("sid") or sid
            e["altegio_service_id"] = sid
        old_day = e.get("sync_activity_day") or self.job.get("previous_day") or day
        phase = (self.unknown or {}).get("op")
        row = await lookup(s, e, key, day if phase in ("post", "put") else old_day)
        if key and not row:
            raise Action(RECHECK)
        if row:
            key = str(row["id"])
            service = s._altegio_activity_service_id(row)
            if not service or (sid and str(sid) != str(service)):
                raise Action(RECHECK)
            sid = int(service)
        if phase in ("post", "put"):
            if not row or not self.matches(row):
                raise Action(RECHECK)
            return {**links(key, day), "altegio_service_id": sid, **self.price_fields()}
        if not key and self.kind == "edit":
            # A formerly local-only event remains local until explicit publication.
            return {}
        if phase == "service":
            # A lost service creation is recovered from its private fingerprint.
            mark = s._altegio_booking_fingerprint(e["id"], e["title"], e.get("description") or "", e.get("price") or 0)
            title = f"{e['title']} · {day} · {mark}"
            found = [v for v in await s.altegio_client.get_services() if v.get("title") == title]
            if len(found) != 1 or not found[0].get("id"):
                raise Action("звір послугу в Altegio за назвою й датою та повтори перевірку.")
            sid = int(found[0]["id"])
            self.unknown = None
        elif not key and phase != "price":
            await self.arm("service")
            sid = await s._altegio_service_for_new_activity(e)
            if not sid:
                raise Action("перевір послугу Altegio й повтори звірку.")
        await self.price(int(sid))
        payload = dict(title=e["title"], date=day, start_time=e.get("start_time") or "14:00",
                       end_time=e.get("end_time") or "16:00", capacity=e.get("spots") or 10,
                       comment=e.get("description") or "", service_id=int(sid))
        if not key:
            if s.ALTEGIO_DEFAULT_STAFF_ID:
                staff = await s.altegio_client.ensure_service_staff_result(
                    int(sid), s.ALTEGIO_DEFAULT_STAFF_ID,
                    length_seconds=s.altegio_client._calc_length_seconds(payload["start_time"], payload["end_time"]))
                if not staff.get("ok"):
                    raise Action("перевір виконавця послуги в Altegio.")
            await self.arm("post", sid=sid)
            result = await s.altegio_client.create_activity_result(**payload)
            await self.check(result)
            if not result.get("activity_id"):
                raise Retry()
            key = str(result["activity_id"])
        elif not self.matches(row):
            await self.arm("put", sid=sid)
            await self.check(await s.altegio_client.update_activity_result(activity_id=key, **payload))
        state = await s._altegio_service_state(int(sid))
        warning = s._build_altegio_warning(state, int(sid), e["title"], price=e.get("price"))
        return {**links(key, day), "altegio_service_id": int(sid),
                "altegio_warning": warning, **self.price_fields()}

    def matches(self, row):
        e, s = self.e, self.s
        return (s._altegio_event_date(row) == e["date"][:10]
                and s._altegio_activity_start_time(row) == (e.get("start_time") or "14:00").zfill(5)
                and row.get("capacity") == (e.get("spots") or 10)
                and row.get("length") == s.altegio_client._calc_length_seconds(
                    e.get("start_time") or "14:00", e.get("end_time") or "16:00")
                and row.get("comment") == s.altegio_client._altegio_comment(e["title"], e.get("description") or ""))

    async def check(self, result):
        if result.get("ok"):
            return
        status = result.get("status_code") or 500
        if status == 429 or 400 <= status < 500:
            await self.fail(None if status == 429 else f"Altegio відхилив запит ({status}). Перевір права й дані.", True)
            raise Lost()
        raise Retry()

    def price_fields(self):
        return dict(altegio_price_sync_pending=False, altegio_price_sync_error=None,
                    altegio_price_synced=self.e.get("price"),
                    altegio_price_synced_at=datetime.now(timezone.utc).isoformat())

    async def price(self, sid):
        if not self.unknown:
            await self.arm("price", sid=sid)
            await self.s._ensure_altegio_service_price_matches(
                sid, self.e.get("price") or 0, self.e["id"], min_capacity=self.e.get("spots") or 10,
                expected_event_snapshot=self.query())
        if self.kind == "price" or self.unknown:
            detail = await self.s.altegio_client.get_service_detail_result(sid)
            values = detail.get("data") or {}
            if not detail.get("ok") or any(values.get(k) is None or float(values[k]) != round(self.e["price"])
                                           for k in ("price_min", "price_max")):
                raise Action("звір ціну послуги в Altegio й повтори перевірку.")

    async def description(self):
        e, s = self.e, self.s
        if not aid(e):
            raise Action(RECHECK)
        row = await lookup(s, e, aid(e))
        if not row:
            raise Action(RECHECK)
        if self.unknown:
            detail = await s.altegio_client.get_service_detail_result(int(e["altegio_service_id"]))
            if not detail.get("ok") or (detail.get("data") or {}).get("comment") != (e["description"] or ""):
                raise Action("звір опис послуги в Altegio.")
        else:
            if self.doc.get("description") != e.get("description"):
                # A later local edit invalidates permission to publish this text.
                return {}
            await self.arm("description")
            await s._publish_altegio_booking_description(e, row)
        return {}

    async def google(self):
        s, e = self.s, self.e
        key = s._google_calendar_event_id(e)
        delete = self.kind in REMOVE
        if key and e.get("google_calendar_id") and e["google_calendar_id"] != key:
            raise Action("у події дві привʼязки Google. Звір ID в календарі.")
        if not key and (delete or self.kind in ("edit", "price")):
            return {}
        service = await s.get_google_calendar_service()
        if not service:
            if not key and self.kind in ("create", "restore") and not await s.db.google_calendar.find_one(
                    {"refresh_token": {"$exists": True}}):
                return {}
            raise Action("підключи Google Календар і повтори звірку.")
        marker = self.job["key"]
        gid = key or hashlib.sha256((e["id"] + marker).encode()).hexdigest()
        args = dict(calendarId="primary", eventId=gid)
        api = service.events()
        fields = {"google_calendar_id": None if delete else gid,
                  "google_calendar_event_id": None if delete else gid}
        current = None
        if self.unknown or (key and not delete):
            try:
                current = await asyncio.to_thread(api.get(**args).execute)
                if not delete and current.get("extendedProperties", {}).get("private", {}).get("poriadok") == marker:
                    return fields
            except Exception as exc:
                if getattr(getattr(exc, "resp", None), "status", None) not in (404, 410):
                    raise
                if delete:
                    return fields
                if key:
                    raise Action("перевір привʼязку Google Календаря.")
        if delete:
            req = api.delete(**args)
        else:
            body = {**s._google_calendar_payload(e), "extendedProperties": {"private": {"poriadok": marker}}}
            req = api.update(**args, body=body) if key else api.insert(calendarId="primary", body={**body, "id": gid})
        # A late PUT cannot overwrite a newer version even after lease loss.
        if current and current.get("etag") and hasattr(req, "headers"):
            req.headers["If-Match"] = current["etag"]
        await self.arm("google")
        try:
            await asyncio.to_thread(req.execute)
        except Exception as exc:
            status = getattr(getattr(exc, "resp", None), "status", None)
            if delete and status in (404, 410):
                return fields
            if status == 412:
                raise Retry()
            if status in (401, 403, 404):
                raise Action("перевір доступ і привʼязку Google Календаря.")
            raise
        return fields


async def step(s, event_id, force=False):
    if mode() != "on":
        return False
    name = "event_sync:" + event_id
    owner = await s._acquire_job_lock(name, 90)
    if not owner:
        return False
    try:
        doc = await s.db.events.find_one({"id": event_id, "sync_queue.0": {"$exists": True}})
        if not doc or doc.get("sync_status") == "action" or (not force and doc.get("sync_next", 0) > time.time()):
            return False
        head = Head(s, doc)
        try:
            fields = await getattr(head, head.op)()
            await head.finish(fields)
        except Lost:
            return False
        except Action as exc:
            await head.fail(str(exc))
        except HTTPException as exc:
            if exc.status_code >= 500:
                await head.fail()
            else:
                await head.fail(str(exc.detail)[:350], clear=True)
        except Exception as exc:
            logging.warning("Event %s %s: %s", event_id, head.op, type(exc).__name__)
            await head.fail()
        return True
    finally:
        await s._release_job_lock(name, owner)


async def worker(s):
    running = {}
    next_shadow = 0
    try:
        while True:
            try:
                if mode() == "shadow" and time.time() >= next_shadow:
                    next_shadow = time.time() + 3600
                    await s._run_with_job_lock("event_shadow", 3600, lambda: shadow(s), release=False)
                if mode() == "on":
                    due = {"sync_status": "pending", "sync_queue.0": {"$exists": True},
                           "$or": [{"sync_next": {"$exists": False}}, {"sync_next": {"$lte": time.time()}}]}
                    async for doc in s.db.events.find(due, {"id": 1}):
                        key = doc["id"]
                        if key not in running and len(running) < 12:
                            running[key] = asyncio.create_task(run_one(s, key, running))
                        if len(running) >= 12:
                            break
            except Exception:
                logging.exception("Event sync poll")
            await asyncio.sleep(1)
    finally:
        tasks = list(running.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def run_one(s, key, running):
    try:
        await step(s, key)
    except Exception:
        logging.exception("Event worker %s", key)
    finally:
        running.pop(key, None)


async def shadow(s):
    """Read-only sample of all active future dates. No guesses on failed reads."""
    counts = dict(checked=0, altegio=0, google=0, unknown=0)
    today = datetime.now(timezone.utc).date().isoformat()
    calendar = None
    async for e in s.db.events.find({"date": {"$gte": today}, "cancelled": {"$ne": True},
                                     "archived": {"$ne": True}, "booking_details_pending": {"$ne": True}}):
        counts["checked"] += 1
        try:
            row = await lookup(s, e, aid(e))
            if (not row or str(row["id"]) != aid(e) or row.get("capacity") != e.get("spots")
                    or s._altegio_activity_start_time(row) != e.get("start_time")
                    or s._altegio_event_date(row) != e["date"][:10]
                    or str(s._altegio_activity_service_id(row)) != str(e.get("altegio_service_id"))
                    or row.get("comment") != s.altegio_client._altegio_comment(e["title"], e.get("description") or "")):
                counts["altegio"] += 1
        except Exception:
            counts["unknown"] += 1
        gid = s._google_calendar_event_id(e)
        if not gid:
            counts["google"] += 1
            continue
        try:
            calendar = calendar or await s.get_google_calendar_service()
            row = await asyncio.to_thread(calendar.events().get(calendarId="primary", eventId=gid).execute)
            expected = s._google_calendar_payload(e)
            if any(row.get(k) != expected[k] for k in ("summary", "description")) or any(
                    str(row.get(k, {}).get(field, ""))[:19] != value
                    for k in ("start", "end") for field, value in expected[k].items() if field != "timeZone"):
                counts["google"] += 1
        except Exception as exc:
            counts["google" if getattr(getattr(exc, "resp", None), "status", None) == 404 else "unknown"] += 1
    logging.info("Event sync shadow: %s", counts)
    return counts
