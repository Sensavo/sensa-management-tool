"""Read-only Telegram view of the same figures the home-screen widget uses."""
from datetime import datetime


def figures(row, direct=True):
    spend, leads = row.get("spend"), row.get("leads")
    if spend is None or (direct and leads is None):
        return "немає даних"
    amount = f"{spend:.2f}".rstrip("0").rstrip(".").replace(".", ",") + " ₴"
    if not direct:
        return amount
    price = f" · {spend/leads:.0f} ₴ за лід" if leads else ""
    return f"{amount} · розмов {leads}{price}"


def render(data, campaign=None, monitor=None, issues=None):
    start, end = (datetime.fromisoformat(data[k]) for k in ("date_from", "date_to"))
    stamp = datetime.fromisoformat(data["data_as_of"]) if data["data_as_of"] else None
    fresh = data["complete"] and data["refreshed"] and stamp is not None
    lines = [campaign["name"][:100] if campaign else "Реклама", f"{start:%d.%m}–{end:%d.%m.%Y} · Київ",
             f"Дані Meta отримано {stamp:%d.%m} о {stamp:%H:%M}" if stamp else "Час звірки з Meta невідомий"]
    if not fresh:
        lines.append("⚠️ Дані неповні або застарілі. Спробуй оновити ще раз.")
    if not campaign:
        lines.extend(["Direct · " + figures(data["direct_totals"]), "Сьогодні · " + figures(data["direct_today"]),
                      "Оновлення на iPhone залежить від iOS. Відкрий кампанію нижче."])
        return "\n".join(lines)
    info = data["details"][campaign["id"]]
    direct = info["direct"]
    lines.append(figures(campaign, direct))
    if direct:
        lines.append("Лід — початок розмови в Direct. Ціль 100–150 ₴.")
    groups = info["groups"]
    today = [g["today"] for g in groups.values()]
    if today and all(r.get("spend") is not None and r.get("leads") is not None for r in today):
        lines.append("Сьогодні · " + figures({k: sum(r[k] for r in today) for k in ("spend", "leads")}, direct))
    else:
        lines.append("Сьогодні · немає повних даних")
    booked, capacity, paid = (info.get(k) for k in ("booked", "capacity", "paid"))
    if booked is not None and capacity:
        lines.append(f"Усі джерела · заброньовано {booked} із {capacity} · повністю оплачено {paid if paid is not None else '—'}")
        if info.get("partial_paid") is not None:
            lines.append(f"Частково оплачено {info['partial_paid']}")
    lines.append("\nГрупи за період")
    monitor = monitor or {}
    lines.append("Поточні назви. Суми включають покази до зміни налаштувань.")
    at = datetime.fromisoformat(monitor["at"]) if monitor.get("at") else None
    recent = stamp and at and at.tzinfo and abs((stamp-at).total_seconds()) <= 5400
    mature = bool(groups) and recent and monitor.get("date") == data["date_to"]
    if at:
        local = at.astimezone(stamp.tzinfo if stamp else at.tzinfo)
        lines.append(f"Статус груп перевірено {local:%d.%m} о {local:%H:%M}")
    for gid, group in groups.items():
        status = monitor.get("groups", {}).get(gid, {})
        mature = mature and status.get("mature") and not status.get("mixed")
        name = status.get("name") or gid
        label = (" · показ є" if status.get("serving") else " · без показу") if recent and "serving" in status else ""
        if status.get("live_label"):
            label = " · " + status["live_label"]
        lines.extend([name[:70] + label + (" · до і після змін" if status.get("mixed") else ""),
                      figures(group, direct) + " · сьогодні " + figures(group["today"], direct)])
        if status.get("interval"):
            lines.append(status["interval"])
    if issues:
        return "\n".join(lines + ["Перевір статус груп у Meta перед змінами."])
    if not fresh or not direct or campaign["status"] != "active":
        return "\n".join(lines)
    price = campaign["cost_per_lead"]
    if capacity and booked is not None and booked >= capacity:
        tip = "Усі місця заброньовано. Перевір оплати перед наступними витратами."
    elif not mature or (campaign["leads"] or 0) < 3:
        tip = ("За період ціна вища за ціль. " if price and price > 150 else "") + "Оцінка попередня. Звір сьогоднішні розмови з бронюваннями перед зміною бюджету."
    elif price is not None and price > 150:
        tip = ("Дорого. " if price >= 200 else "Понад ціль. ") + (
            "Перевір, що люди запитують у Direct. Якщо умови незрозумілі, уточни ціну й дату в тексті. "
            "Якщо розмов мало, перевір інший початок Reels. Змінюй щось одне.")
    else:
        tip = "Ціна в межах цілі або нижча. Перед збільшенням бюджету перевір оплати й вільні місця."
    return "\n".join(lines + ["", tip])
