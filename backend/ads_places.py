"""Interactive, group-scoped Instagram controls. No model or automatic writes."""
import hashlib
import json
import re
import uuid
from datetime import datetime, timedelta

if __package__:
    from . import ads_monitor, meta_ads, widget_ads
else:
    import ads_monitor, meta_ads, widget_ads

Error = meta_ads.AdsError
LABEL = {"story": "Stories", "stream": "Стрічка", "reels": "Reels"}
POSITIONS = {"instagram_stories": "story", "feed": "stream", "instagram_reels": "reels"}
CHOICES = {str(n): [key for i, key in enumerate(LABEL) if n & (1 << i)] for n in range(1, 8)}
ACTIONS = {"places", "pickplace", "saveplace", "cancelplace"}


def names(positions):
    return " + ".join(LABEL.get(key, key) for key in positions)


def title(group):
    return " ".join(group["name"].split())[:60]


async def inventory(graph, row):
    cid = row["meta"]["campaign_id"]
    result = await graph.request("GET", cid + "/adsets", {
        "fields": "id,campaign_id,account_id,name,status,effective_status,daily_budget,end_time,targeting,updated_time",
        "limit": 100})
    groups = ads_monitor.index(result)
    if not groups or set(groups) != set(row["meta"]["adset_ids"]):
        raise Error("Склад груп у Meta змінився. Онови картку.", 409)
    for g in groups.values():
        if (g.get("campaign_id") != cid or not g.get("account_id")
                or g["account_id"] != graph.account.removeprefix("act_")
                or g.get("status") not in ("ACTIVE", "PAUSED") or not g.get("effective_status")
                or not g.get("name") or not str(g.get("daily_budget", "")).isdigit()
                or not isinstance(g.get("targeting"), dict)):
            raise Error("Meta не підтвердила дані групи.", 502)
    return groups


def supported(g):
    t = g["targeting"]
    return (t.get("publisher_platforms") == ["instagram"] and bool(t.get("instagram_positions"))
            and set(t["instagram_positions"]) <= LABEL.keys())


def complete_target(t):
    # Only the known Sensa setup is safe to round-trip via Graph.
    cities = t.get("geo_locations", {}).get("cities") or []
    if (len(cities) != 1 or cities[0].get("key") != "2378495"
            or not t.get("geo_locations", {}).get("location_types")
            or t.get("age_min") != 19 or t.get("age_max") != 37
            or t.get("targeting_automation", {}).get("advantage_audience") != 0):
        return False
    warm, excluded = t.get("custom_audiences"), t.get("excluded_custom_audiences")
    if not (warm or (excluded and t.get("flexible_spec"))):
        return False
    return all(str(a.get("id", "")).isdigit() for a in (warm or []) + (excluded or []))


def status(g):
    if g["status"] == "PAUSED":
        return "на паузі"
    return {"ACTIVE": "активна", "PENDING_REVIEW": "на перевірці",
            "IN_PROCESS": "в обробці"}.get(g["effective_status"], g["effective_status"])


def breakdown(page):
    if not isinstance(page.get("data"), list) or (page.get("paging") or {}).get("next"):
        raise ValueError("incomplete")
    result = {}
    for item in page["data"]:
        k = POSITIONS.get(item.get("platform_position"))
        metrics = ads_monitor.metrics(item, True)
        if (not k or item.get("publisher_platform") != "instagram" or k in result
                or not metrics or metrics["leads"] is None):
            raise ValueError("incomplete")
        result[k] = metrics
    return result


async def compare(graph, group, today):
    start = today - timedelta(days=6)
    page = await graph.request("GET", group["id"] + "/insights", {
        "fields": "spend,impressions,actions", "breakdowns": "publisher_platform,platform_position",
        "time_range": {"since": start.isoformat(), "until": today.isoformat()}, "limit": 100})
    stats = breakdown(page)
    lines = [f"{start:%d.%m}–{today:%d.%m} · включно з попередніми налаштуваннями"]
    for k, m in stats.items():
        lines.append(LABEL[k] + " · " + widget_ads.figures(m))
    if not stats:
        lines.append("Meta не повернула статистики за цей період.")
    good = [k for k, m in stats.items() if m["leads"] >= 3 and m["spend"] <= 150*m["leads"]]
    if group["status"] == "ACTIVE" and len(good) == 1 and any(m["spend"] >= max(300, 200*m["leads"]) for k, m in stats.items() if k not in good):
        only = group["targeting"]["instagram_positions"] == good
        lines.append(("Уже вибрано " if only else "Варто протестувати окремо ") + names(good)
                     + ". Перевір наступні 300 ₴. Ціль — щонайменше дві розмови. Автоматичної зупинки немає.")
    return lines


async def snapshot(ex, row, gid, choice):
    if (ex.graph.dry or row["status"] != "active" or row.get("activation_pending")
            or row.get("budget_pending") is not None or row.get("ends_at_pending")
            or meta_ads.campaign_destination(row) != "direct" or gid not in row["meta"]["adset_ids"]
            or choice not in {*CHOICES, "pause"}):
        raise Error("Ця група недоступна для зміни.")
    cid = row["meta"]["campaign_id"]
    campaign = await ex.graph.request("GET", cid, {"fields": "status,name"})
    groups = await inventory(ex.graph, row)
    g = groups[gid]
    if (campaign.get("status") != "ACTIVE" or campaign.get("id") != cid
            or not supported(g) or g["status"] != "ACTIVE" or not g.get("end_time")
            or int(g["daily_budget"]) <= 0 or not g.get("updated_time")):
        raise Error("Перевір стан кампанії та групи в Meta.")
    event = await ex.event(row["event_id"])
    if choice != "pause":
        direct = await ex.graph.request("GET", gid, {"fields": "id,targeting"})
        if direct.get("id") != gid or direct.get("targeting") != g["targeting"] or not complete_target(g["targeting"]):
            raise Error("Не вдалося повністю підтвердити аудиторію, вік і географію. Перевір групу в Meta.")
        end = re.sub(r"([+-]\d\d)(\d\d)$", r"\1:\2", g["end_time"])
        if (event.get("archived") or event.get("cancelled") or g["effective_status"] != "ACTIVE"
                or datetime.fromisoformat(end) <= ex.clock()
                or set(g["targeting"]["instagram_positions"]) == set(CHOICES[choice])):
            raise Error("Зміна недоступна або вже застосована. Онови картку.")
    ads = ads_monitor.index(await ex.graph.request("GET", cid + "/ads", {
        "fields": "id,adset_id,status,creative{id}", "limit": 100}))
    if not any(a["adset_id"] == gid and (a.get("creative") or {}).get("id") for a in ads.values()):
        raise Error("Не вдалося звірити оголошення групи.")
    facts = [campaign, groups, ads, row.get("control_version"), event.get("altegio_booked_count"), gid, choice]
    digest = hashlib.sha256(json.dumps(facts, sort_keys=True).encode()).hexdigest()
    return g, digest, str(event.get("title") or campaign["name"])[:80]


async def apply(ex, row, preview):
    async with ex.writing():
        row = await ex.get(row["id"])
        gid, choice = preview["gid"], preview["choice"]
        g, digest, _ = await snapshot(ex, row, gid, choice)
        if digest != preview["digest"] or not timedelta(0) <= ex.clock() - datetime.fromisoformat(
                preview["at"]) < timedelta(minutes=15):
            raise Error("Умови змінилися або минуло 15 хвилин. Переглянь групу ще раз.")
        await ex.renew()
        guard = {"id": row["id"], "control_version": row.get("control_version"), "status": "active",
                 "dry_run": False, "place_preview.id": preview["id"]}
        claim = await ex.rows.update_one(guard, {"$unset": {"place_preview": ""}, "$inc": {"control_version": 1}})
        if not claim.modified_count:
            raise Error("Підтвердження вже закрите. Онови картку.")
        if choice == "pause":
            await ex.change(row, {"op": "pause_adset", "adset_id": gid}, "vo", trusted=True)
        else:
            target = dict(g["targeting"], instagram_positions=CHOICES[choice])
            result = await ex.call(row["id"], "vo", "POST", gid, {"targeting": target})
            if result.get("success") is not True:
                raise Error("Немає підтвердження Meta. Звір групу перед повтором.")
        after = (await inventory(ex.graph, row))[gid]
        expected = g["targeting"] if choice == "pause" else target
        if (after["status"] != ("PAUSED" if choice == "pause" else "ACTIVE")
                or after["daily_budget"] != g["daily_budget"] or after.get("end_time") != g["end_time"]
                or after["targeting"] != expected):
            raise Error("Запит передано, але Meta ще не підтвердила всі параметри. Онови картку.")
        return after


async def callback(srv, message, action, target):
    nav = srv._ads_nav
    ex = await srv._ads_executor()
    buttons = []
    if action in ("saveplace", "cancelplace"):
        guard = {"dry_run": False, "place_preview.id": target, "place_preview.chat": message.chat_id}
        row = await ex.rows.find_one(guard, {"ops": 0})
        if not row or ex.graph.dry:
            raise Error("Цей перегляд уже закрито. Відкрий картку знову.")
        if action == "cancelplace":
            result = await ex.rows.update_one(guard, {"$unset": {"place_preview": ""}})
            text = "Скасовано." if result.modified_count else "Цей перегляд уже закрито."
        else:
            g = await apply(ex, row, row["place_preview"])
            text = f"Звірено з Meta · {title(g)} · {status(g)}"
            if g["status"] == "ACTIVE":
                text += " · " + names(g["targeting"]["instagram_positions"])
    else:
        gid, _, choice = target.partition(".")
        if not re.fullmatch("[1-9][0-9]{0,28}", gid) or ex.graph.dry:
            raise Error("Група недоступна.")
        row = await ex.rows.find_one({"meta.adset_ids": gid, "dry_run": False, "status": "active"}, {"ops": 0})
        if not row or meta_ads.campaign_destination(row) != "direct":
            raise Error("Група недоступна.")
        if action == "places":
            g = (await inventory(ex.graph, row))[gid]
            if not supported(g):
                raise Error("Цю групу потрібно перевірити в Meta.")
            lines = [title(g) + " · " + status(g), "Зараз · " + names(g["targeting"]["instagram_positions"])]
            compared = False
            try:
                lines.extend(await compare(ex.graph, g, ex.clock().astimezone(meta_ads.KYIV).date()))
                compared = True
            except (Error, KeyError, ValueError, TypeError, AttributeError):
                lines.append("Meta не повернула повного порівняння. Перевір статистику в кабінеті.")
            if not compared:
                buttons.append([nav("Повторити звірку", "places", gid)])
            if g["status"] == "ACTIVE" and compared and complete_target(g["targeting"]):
                lines.append("Вибери місця показу для попереднього перегляду.")
                for key, selected in CHOICES.items():
                    if set(selected) != set(g["targeting"]["instagram_positions"]):
                        buttons.append([nav(names(selected), "pickplace", gid + "." + key)])
            elif compared and g["status"] == "ACTIVE":
                lines.append("Аудиторію потрібно перевірити в Meta. Зміна місць недоступна.")
            if g["status"] == "ACTIVE":
                buttons.append([nav("Поставити групу на паузу", "pickplace", gid + ".pause")])
            text = "\n".join(lines)
        else:
            g, digest, event = await snapshot(ex, row, gid, choice)
            if choice != "pause":
                await compare(ex.graph, g, ex.clock().astimezone(meta_ads.KYIV).date())
            key = uuid.uuid4().hex
            preview = dict(id=key, chat=message.chat_id, gid=gid, choice=choice, digest=digest,
                           at=ex.clock().isoformat())
            saved = await ex.rows.update_one({"id": row["id"], "control_version": row.get("control_version"),
                "status": "active", "dry_run": False}, {"$set": {"place_preview": preview}, "$unset": {"edit_prompt": ""}})
            if not saved.matched_count:
                raise Error("Онови картку.")
            new = "пауза без перенесення бюджету" if choice == "pause" else names(CHOICES[choice])
            text = (f"{event} · {title(g)}\n{names(g['targeting']['instagram_positions'])} → {new}\n"
                    f"Бюджет групи {int(g['daily_budget'])/100:g} ₴ на день. Аудиторію й оголошення не змінюю.\n"
                    "Підтвердження діє 15 хвилин. Meta може повторно перевірити оголошення.")
            buttons.append([nav("Застосувати", "saveplace", key), nav("Скасувати", "cancelplace", key)])
    buttons.append([nav("До кампанії", "widget", row["meta"]["campaign_id"])])
    await message.reply_text(text, reply_markup=srv.InlineKeyboardMarkup(buttons))


def live_monitor(groups, now, previous=None):
    previous = previous or {}
    states = {}
    for gid, g in groups.items():
        label = status(g)
        if supported(g):
            label += " · " + names(g["targeting"]["instagram_positions"])
        if g["status"] == "ACTIVE":
            label += f" · {int(g['daily_budget'])/100:g} ₴/день"
        state = {"name": title(g), "live_label": label}
        old = previous.get("groups", {}).get(gid, {})
        if previous.get("at") and g.get("updated_time"):
            at = datetime.fromisoformat(previous["at"])
            try:
                updated = datetime.strptime(g["updated_time"], "%Y-%m-%dT%H:%M:%S%z")
            except ValueError:
                states[gid] = state
                continue
            if updated <= at and timedelta(0) <= now-at <= timedelta(minutes=90):
                state["mature"] = old.get("mature") and previous.get("date") == now.date().isoformat()
                state["mixed"] = old.get("mixed") and previous.get("date") == now.date().isoformat()
                base, last = old.get("base") or {}, old.get("totals") or {}
                if old.get("since") and all(type(d.get(k)) in (float, int) for d in (base, last) for k in ("leads", "spend")):
                    since = datetime.fromisoformat(old["since"]).astimezone(meta_ads.KYIV)
                    diff = {key: last[key] - base[key] for key in ("spend", "leads")}
                    if min(diff.values()) >= 0 and since < at:
                        state["interval"] = (f"Звірки {since:%d.%m %H:%M}–{at.astimezone(meta_ads.KYIV):%d.%m %H:%M} · "
                                             + widget_ads.figures(diff))
            else:
                state["mixed"] = updated > at
        states[gid] = state
    return {"at": now.isoformat(), "date": now.date().isoformat(), "groups": states}
