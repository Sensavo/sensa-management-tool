"""Read-only observations for existing Meta campaigns. No model or delivery controls."""
from datetime import datetime, timedelta
import hashlib
import math
import json

if __package__:
    from . import meta_ads
else:
    import meta_ads


def index(page, key="id"):
    items = page.get("data")
    if not isinstance(items, list) or (page.get("paging") or {}).get("next"):
        raise ValueError("Incomplete Meta page")
    result = {item[key]: item for item in items}
    if len(result) != len(items) or not all(isinstance(k, str) and k.isdigit() for k in result):
        raise ValueError("Ambiguous Meta IDs")
    return result


def _counter(value):
    # Graph returns whole counters as decimal strings. int(1.5) and int(True)
    # would silently change the meaning of a partially corrupted response.
    if type(value) is int and value >= 0:
        return value
    if isinstance(value, str) and value.isascii() and value.isdecimal():
        return int(value)
    raise ValueError("Invalid counter")


def _conversations(actions):
    # An explicit list without this action means zero. A missing list or
    # duplicate / incomplete metric cannot justify a no-conversations alert.
    if not isinstance(actions, list):
        return None
    count = None
    for action in actions:
        if not isinstance(action, dict) or not isinstance(action.get("action_type"), str) or not action["action_type"]:
            return None
        if action["action_type"] == meta_ads.CONVERSATION_STARTED:
            if count is not None:
                return None
            try:
                count = _counter(action.get("value"))
            except ValueError:
                return None
    return 0 if count is None else count


def metrics(item, direct):
    if not item or item.get("spend") is None or item.get("impressions") is None:
        return None
    if type(item["spend"]) not in (str, int, float):
        raise ValueError("Invalid spend")
    spend, views = float(item["spend"]), _counter(item["impressions"])
    if not math.isfinite(spend) or spend < 0 or (spend > 0 and not views):
        raise ValueError("Invalid counters")
    leads = _conversations(item.get("actions")) if direct else None
    return dict(spend=spend, views=views, leads=leads)


def band(cost):
    if cost < 100:
        return "відмінно"
    if cost <= 150:
        return "у межах цілі"
    if cost < 200:
        return "понад ціль"
    return "дорого"


def describe(data, *, mature=False):
    if data is None:
        return "статистика недоступна"
    text = f"{data['spend']:g} ₴ · показів {data['views']}"
    if data["leads"] is not None:
        text += f" · розмов {data['leads']}"
        if data["leads"]:
            cost = round(data["spend"] / data["leads"], 2)
            label = band(cost) if mature and data["leads"] >= 3 else "попередньо"
            text += f" · {cost:g} ₴ за розмову ({label})"
    return text


def fingerprint(group, ads):
    # Keep only a digest of targeting and creative identifiers.
    fields = ("status", "daily_budget", "targeting", "end_time")
    values = [{k: group.get(k) for k in fields},
              {aid: [a.get("status"), (a.get("creative") or {}).get("id")] for aid, a in ads.items()}]
    return hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()


def track(previous, fingerprint_id, totals, now):
    stamp = now.isoformat()
    old = previous.get("totals")
    if not totals or not old or previous["fingerprint"] != fingerprint_id or any(
            v is not None and (old.get(k) is None or v < old[k]) for k, v in totals.items()):
        return dict(fingerprint=fingerprint_id, totals=totals, base=totals, since=stamp, last=stamp), None
    if totals["views"] == old["views"] and totals["spend"] > old["spend"]:
        # Counters may refresh at different times. Neither idle nor cost per
        # conversation is reliable until impressions have caught up.
        state = dict(fingerprint=fingerprint_id, totals=totals, base=totals, since=stamp, last=stamp)
        return state, ("lag", "витрати зросли без нових показів. Перевір оновлення статистики Meta")
    last = stamp if totals["views"] > old["views"] else previous["last"]
    state = dict(previous, totals=totals, last=last)
    state.pop("today", None)
    if now - datetime.fromisoformat(last) >= timedelta(hours=2):
        return state, ("idle", "від двох годин без нових показів. Перевір статус і модерацію")
    if totals["leads"] is None or now - datetime.fromisoformat(state["since"]) < timedelta(hours=6):
        return state, None
    base = state["base"]
    spend = round(totals["spend"] - base["spend"], 2)
    leads = totals["leads"] - base["leads"]
    if spend >= 300 and not leads:
        return state, ("empty", f"від початку вимірювання витрачено {spend:g} ₴ без нових розмов у Direct")
    if leads >= 3 and spend / leads >= 200:
        return state, ("high", f"від початку вимірювання {leads} розмов по {spend/leads:.2f} ₴. "
                       "Ціль 100–150 ₴. Перевір аудиторію, відео й текст")
    return state, None


async def read(request, row, groups, now):
    cid = row["meta"]["campaign_id"]
    ads = index(await request("GET", cid + "/ads", {
        "fields": "id,adset_id,status,effective_status,creative{id}", "limit": 100}))
    today = now.astimezone(meta_ads.KYIV).date().isoformat()

    async def insights(period):
        return index(await request("GET", cid + "/insights", {
            "fields": "adset_id,spend,impressions,actions", "level": "adset", "limit": 100,
            **period}), "adset_id")

    lifetime = await insights({"date_preset": "maximum"})
    daily = await insights({"time_range": {"since": today, "until": today}})
    prior = row.get("delivery_monitor") or {}
    gap = (not prior or now - datetime.fromisoformat(prior["at"]) > timedelta(minutes=90)
           or bool({"sync", "insights"}.intersection(row.get("monitor_issues", []))))
    direct = meta_ads.campaign_destination(row) == "direct"
    states, issues = {}, {}
    for gid, group in sorted(groups.items()):
        name = " ".join(str(group.get("name") or gid).split())[:55]
        def warn(code, message):
            issues[gid + "/" + code] = name + " · " + message
        children = {k: a for k, a in ads.items() if a["adset_id"] == gid}
        old = prior.get("groups", {}).get(gid, {})
        digest = fingerprint(group, children)
        changed = bool(old and digest != old["fingerprint"])
        if changed:
            warn("changed/" + digest, "змінилися налаштування групи або оголошення. Відлік почато заново")
        def counters(item):
            try:
                return metrics(item, direct)
            except (ValueError, OverflowError):
                return None

        totals = counters(lifetime.get(gid))
        # A paused campaign and ads under review can leave the configured
        # group ACTIVE. Never charge that interval to the idle clock.
        serving = (group.get("status") == "ACTIVE" and group.get("effective_status") == "ACTIVE"
                   and any(a.get("effective_status") == "ACTIVE" for a in children.values()))
        continuous = serving and old.get("serving") and not gap
        state, alert = track(old if continuous else {}, digest, totals, now)
        state["serving"] = serving
        state["name"] = name
        state["mixed"] = changed or (prior.get("date") == today and bool(old.get("mixed")))
        since = datetime.fromisoformat(state["since"])
        state["mature"] = (not state["mixed"] and totals is not None and now-since >= timedelta(hours=6)
                           and now.astimezone(meta_ads.KYIV).hour >= 6)
        state["today"] = counters(daily.get(gid))
        states[gid] = state
        if group.get("status") != "ACTIVE":
            continue
        if group.get("effective_status") != "ACTIVE":
            warn("inactive", "перевір покази групи у Meta")
        if not any(a.get("effective_status") == "ACTIVE" for a in children.values()):
            warn("none", "немає активних оголошень")
        elif any(a.get("effective_status") in ("DISAPPROVED", "WITH_ISSUES") for a in children.values()):
            warn("rejected", "є відхилене або проблемне оголошення")
        if gid in daily and state["today"] is None:
            warn("daily", "неповна або некоректна статистика Meta за сьогодні")
        if totals and direct and totals["leads"] is None:
            warn("actions", "Meta не підтвердила кількість розмов за весь час")
        if not totals:
            warn("missing", "немає повної статистики Meta за весь час")
        elif alert:
            warn(*alert)
    return dict(at=now.isoformat(), date=today, groups=states), issues


def group_changes(row, inventory):
    """Only explicit configured states are authoritative. Preserve per-ad pauses."""
    ids = row["meta"]["adset_ids"]
    if not ids or len(ids) != len(inventory) or set(ids) != set(inventory):
        return None
    statuses = {gid: inventory[gid].get("status") for gid in ids}
    if any(value not in ("ACTIVE", "PAUSED") for value in statuses.values()):
        return None
    previous = row.get("paused_targets") or []
    paused = [target for target in previous if target not in statuses]
    changed = []
    for gid, status in statuses.items():
        if status == "PAUSED":
            paused.append(gid)
        if (status == "PAUSED") != (gid in previous):
            name = " ".join(str(inventory[gid].get("name") or gid).split())[:80]
            state = "увімкнена" if status == "ACTIVE" else "на паузі"
            changed.append(f"«{name}» · {state} в Meta")
    return statuses, paused, changed
