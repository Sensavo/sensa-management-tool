"""Виконавець реклами. Всі суми в БД—гривні, в запитах Graph—копійки."""
import asyncio
import base64
import calendar
import hashlib
import html
import json
import logging
import os
import re
import uuid
from contextlib import asynccontextmanager
from contextvars import ContextVar
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from zoneinfo import ZoneInfo

import httpx
from pymongo.errors import DuplicateKeyError

KYIV = ZoneInfo("Europe/Kyiv")
DAY = timedelta(days=1)
MEDIA_FIELDS = "id,media_type,media_product_type,caption,permalink,timestamp,thumbnail_url"
VIDEO_COVER_FIELDS = "picture,thumbnails{uri,is_preferred}"
MEDIA_WINDOW = 90 * DAY
MEDIA_LIMIT = 8
CONVERSATION_STARTED = "onsite_conversion.messaging_conversation_started_7d"
STATS_TTL = timedelta(minutes=5)
PLACEMENTS = {"instagram_stories": ("instagram", "story"), "instagram_feed": ("instagram", "stream"),
              "facebook_feed": ("facebook", "feed"), "instagram_reels": ("instagram", "reels"),
              "facebook_reels": ("facebook", "facebook_reels")}
CTA = {"забронювати": "BOOK_NOW", "дізнатися більше": "LEARN_MORE"}
SENSA_ENGAGEMENT_WINDOWS = ("SENSA_IG_ENG_30D", "SENSA_IG_ENG_180D")
# Теплі спеціальні аудиторії кабінету. Група, що включає лише їх, вважається теплою;
# у dry-run кабінет віддає саме цей перелік.
WARM_CUSTOM_AUDIENCES = (*SENSA_ENGAGEMENT_WINDOWS, "SENSA_IG_DM_365D",
                         "SENSA_IG_SAVED_365D", "VO_IG_ENG_180D")


class AdsError(ValueError):
    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status


# Архівну кампанію Meta вже не крутить і не дає змінити навіть на паузу.
META_ARCHIVED_SUBCODE = 3858863


class GraphRejected(AdsError):
    def __init__(self, message, status, reason, *, code=None, subcode=None, http_status=400, transient=False):
        super().__init__(message, status)
        self.reason, self.code, self.http_status = reason, code, http_status
        self.subcode, self.transient = subcode, transient

    def is_access_or_temporary(self):
        return (self.transient or self.http_status >= 500 or self.http_status == 429 or self.status == 401
                or self.code in (1, 2, 4, 10, 17, 32, 190, 200, 613, 80004))


class ReelsRejected(AdsError):
    """Meta відхилила оголошення з публікації. Спробу безпечно завершено."""


# Допис із прикріпленою подією Instagram Meta не просуває, але саме відео рекламувати можна.
EVENT_REEL_REASON = re.compile(r"\bподі[яюїєй]|\bevents?\b", re.IGNORECASE)


class BudgetExceeded(AdsError):
    def __init__(self, label, total, limit):
        self.total, self.limit = total, limit
        super().__init__(f"{label}: {total:g} ₴ за межі {limit:g} ₴", 409)


def now():
    return datetime.now(timezone.utc)


def money(value):
    try:
        number = Decimal(str(value))
        if number.is_finite() and number >= 0 and number == number.quantize(Decimal(".01")):
            return number
    except (InvalidOperation, ValueError):
        pass
    raise AdsError("Сума має бути невідʼємним числом з точністю до копійки")


def validate_end(event, end, instant):
    deadline = datetime.combine(date.fromisoformat(event["date"][:10]) - DAY, time(21), KYIV)
    if not instant < end <= deadline:
        raise AdsError("Показ має завершитись у майбутньому, до 21:00 дня перед подією включно")


def plan_end(event, days, instant):
    if type(days) is not int or days < 1:
        raise AdsError("У плані потрібна додатна кількість днів")
    today = instant.astimezone(KYIV).date()
    last = date.fromisoformat(event["date"][:10]) - DAY
    if days > (last - today).days + 1:
        raise AdsError("Тривалість плану виходить за день перед подією")
    end_day = today + (days - 1) * DAY
    end = datetime.combine(end_day, time(21) if end_day == last else time(23, 59, 59), KYIV)
    validate_end(event, end, instant)
    return end


def budget_limits(campaign, rows, settings, revenue_left, daily, instant):
    daily = money(daily)
    if daily <= 0:
        raise AdsError("Денний бюджет має бути додатним")
    if daily > settings.targeting_daily_budget_max:
        raise BudgetExceeded("Денний бюджет", daily, settings.targeting_daily_budget_max)
    today = instant.astimezone(KYIV).date()
    event_total = Decimal(0)
    monthly = {}
    candidate_end = datetime.fromisoformat(campaign["ends_at"]).astimezone(KYIV).date()
    for row in rows:
        same_event = row["event_id"] == campaign["event_id"]
        if same_event:
            event_total += money(row["spent_total"])
        for month, spent in row.get("spent_by_month", {}).items():
            monthly[month] = monthly.get(month, 0) + money(spent)
        if row["status"] != "active" or row["id"] == campaign["id"]:
            continue
        end = datetime.fromisoformat(row.get("ends_at_pending") or row["ends_at"]).astimezone(KYIV)
        if end <= instant:
            continue
        rate = max(money(row["daily_budget"]), money(row.get("budget_pending", 0)))
        if same_event:
            event_total += rate * ((end.date() - today).days + 1)
        for month, count in month_days(today, end.date()):
            monthly[month] = monthly.get(month, 0) + rate * count
    event_total += daily * ((candidate_end - today).days + 1)
    divisor = money(getattr(settings, "targeting_revenue_divisor", 0) or 5)
    cap = min(money(settings.targeting_event_cap), money(revenue_left) / divisor)
    if event_total > cap:
        raise BudgetExceeded("Бюджет події", event_total, cap)
    for month, count in month_days(today, candidate_end):
        total = monthly.get(month, 0) + daily * count
        if total > settings.targeting_monthly_cap:
            raise BudgetExceeded(f"Бюджет за {month}", total, settings.targeting_monthly_cap)


def month_days(start, end):
    while start <= end:
        last = min(end, start.replace(day=calendar.monthrange(start.year, start.month)[1]))
        yield start.strftime("%Y-%m"), (last - start).days + 1
        start = last + DAY


AD_NAME_LIMIT = 100


def ad_name(text):
    """Meta відхиляє довгі назви оголошень, а гачок буває на кілька рядків."""
    name = " ".join(str(text or "").split())
    return name[:AD_NAME_LIMIT].rstrip() or "оголошення"


# Старі чернетки містять лише українські назви. Нові плани також дають
# англійську назву та доречну заміну для кожного інтересу.
INTEREST_NAMES = {
    "йога": "Yoga", "сучасний танець": "Contemporary dance",
    "сучасне мистецтво": "Contemporary art", "психологія": "Psychology",
    "стосунки": "Interpersonal relationship",
}
# Чого в каталозі кабінету немає і що там найближче (перевірено за відповідями Meta 14.12.2026).
INTEREST_SUBSTITUTES = {
    **dict.fromkeys(("усвідомленість", "mindfulness", "медитація"), "Meditation"),
    **dict.fromkeys(("контактна імпровізація", "contact improvisation"), "Contemporary dance"),
    **dict.fromkeys(("масаж", "massage"), "Stone massage"),
    **dict.fromkeys(("шибарі", "shibari", "японська культура", "japanese culture"), "Japanese art"),
    **dict.fromkeys(("тілесні практики", "somatics", "bodywork"), "Yoga"),
}
# Інтереси, які в каталозі точно є. Їх радимо моделі, щоб план збігався з тим, що піде в Meta.
CATALOG_INTERESTS = (
    "Psychology", "Self-knowledge", "Developmental psychology", "Interpersonal relationship", "Meditation",
    "Yoga", "Hatha yoga", "Yin yoga", "Kundalini yoga", "Stone massage", "Spa", "Day spa", "Dance",
    "Contemporary dance", "Social dance", "Dance studio", "Ballet", "Performance art", "Contemporary art",
    "Contemporary art gallery", "Performing arts", "Theatre", "Japanese art",
)


def viewer_hook(value, operator_note=""):
    if not isinstance(value, str) or len(value.splitlines()) != 1:
        return ""
    text = " ".join(value.split())
    if operator_note and isinstance(operator_note, str) and text.casefold() in operator_note.casefold():
        return ""
    if len(text) > 80 or len(text.split()) > 12:
        return ""
    if re.search(r"у підписі|в підписі|підпис рілса|варто уточн|уточнювати|"
                 r"модераці|таргетолог|оператор|менеджер|поясніть людям|"
                 r"(?:direct|директ).{0,30}(?:уточн|поясн|нагада|поперед)|"
                 r"(?:уточн|поясн|нагада|поперед)\w*.{0,20}(?:direct|директ)", text, re.I):
        return ""
    return text


async def resolve_interests(call, account, audience, cache):
    names = custom_audience_names(audience, "interests")
    queries = audience.get("interest_queries")
    queries = queries if isinstance(queries, dict) else {}
    resolved, missing, changes = {}, [], []
    for name in names:
        hints = queries.get(name)
        hints = hints if isinstance(hints, dict) else {}
        primary = [INTEREST_NAMES.get(name.casefold()), hints.get("english"), name]
        english = hints.get("english")
        substitute = INTEREST_SUBSTITUTES.get(name.casefold()) or (
            INTEREST_SUBSTITUTES.get(english.strip().casefold()) if isinstance(english, str) else None)
        attempted = []
        for query in [*primary, substitute, hints.get("alternative")]:
            if not isinstance(query, str) or not query.strip():
                continue
            query = query.strip()
            key = query.casefold()
            if key in attempted:
                continue
            attempted.append(key)
            if key not in cache:
                result = await call("GET", account + "/targetingsearch", {
                    "type": "adinterest", "q": query, "locale": "en_US" if query.isascii() else "uk_UA",
                    "limit": 100,
                })
                matches = [item for item in result["data"] if item.get("type") == "interests"
                           and item.get("id") and isinstance(item.get("name"), str)]
                match = next((item for item in matches if item["name"].casefold() == key), None)
                # «Yoga (fitness)» за запитом Yoga, далі множина: «Spas (personal care)» за запитом Spa.
                for wanted in (key, key + "s"):
                    if not match:
                        base_matches = [item for item in matches
                                        if re.sub(r" \([^()]+\)$", "", item["name"]).casefold() == wanted]
                        match = base_matches[0] if len(base_matches) == 1 else None
                cache[key] = {"id": match["id"], "name": match["name"]} if match else None
            match = cache[key]
            if match:
                resolved[match["id"]] = match
                if query not in primary:
                    changes.append(f"{name} → {match['name']}")
                break
        else:
            missing.append(name)
            changes.append(f"{name} · у каталозі кабінету немає однозначного інтересу за запитами "
                           + ", ".join(attempted))
    return list(resolved.values()), missing, changes


MIN_CITY_RADIUS_KM = 17.0
# Стандарт Во для всіх груп (14.12.2026). Інший вік—лише на його пряме прохання.
AGE_MIN, AGE_MAX = 19, 37
META_AGE_MIN, META_AGE_MAX = 18, 65
MAX_GROUPS, MAX_INTERESTS = 4, 12


def geo_radius(geo, city):
    match = re.fullmatch(re.escape(city.strip()) +
                         r"(?:\s*[,+(—-]?\s*(?:радіус(?:ом)?\s*)?(\d+(?:[.,]\d+)?)\s*км\s*\)?)?",
                         str(geo).strip(), re.I)
    if not match:
        raise AdsError(f"Дозволено лише місто {city} з радіусом до 30 км")
    radius = float((match.group(1) or "0").replace(",", "."))
    if radius > 30:
        raise AdsError("Радіус перевищує 30 км")
    # Meta приймає радіус міста лише від 17 км. Менший вона відхиляє
    # на створенні групи, тому підіймаємо його тут, а не ловимо помилку потім.
    if 0 < radius < MIN_CITY_RADIUS_KM:
        radius = MIN_CITY_RADIUS_KM
    return radius


def split_budget(daily, groups):
    cents, remainder = divmod(int(money(daily) * 100), groups)
    if cents == 0:
        raise AdsError("Бюджету недостатньо для всіх груп")
    return [cents + int(i < remainder) for i in range(groups)]


def custom_audience_names(audience, field):
    names = audience.get(field, [])
    if not isinstance(names, list) or any(not isinstance(name, str) or not name.strip() for name in names):
        raise AdsError(f"{field} має бути списком непорожніх назв аудиторій")
    return [name.strip() for name in names]


def audience_age(audience):
    """Вік групи: стандарт або той, який Во назвав сам (age_custom). Вік від моделі не беремо."""
    if audience.get("age_custom") is not True:
        return AGE_MIN, AGE_MAX
    lo, hi = audience.get("age_min"), audience.get("age_max")
    if type(lo) is not int or type(hi) is not int:
        raise AdsError("Вікові межі мають бути цілими числами")
    if not META_AGE_MIN <= lo <= hi <= META_AGE_MAX:
        raise AdsError(f"Вік має бути в межах {META_AGE_MIN}–{META_AGE_MAX}")
    return lo, hi


def _edit_group(group, change, city):
    """Одна правка групи від Во. Невідоме поле чи значення—відмова, а не здогад."""
    known = {"index", "name", "age_min", "age_max", "genders", "radius_km", "interests", "interest_queries",
             "custom_audiences"}
    if not isinstance(change, dict) or set(change) - known:
        raise AdsError("у групі можна змінити вік, стать, радіус, інтереси, теплі аудиторії або назву")
    group = dict(group)
    if "name" in change:
        if not isinstance(change["name"], str) or not change["name"].strip():
            raise AdsError("Група потребує назви")
        group["name"] = " ".join(change["name"].split())[:80]
    if "age_min" in change or "age_max" in change:
        group.update({key: change[key] for key in ("age_min", "age_max") if key in change}, age_custom=True)
    if "genders" in change:
        if change["genders"] not in ("all", "men", "women"):
            raise AdsError("Невідома стать аудиторії")
        group["genders"] = change["genders"]
    if "radius_km" in change:
        radius = change["radius_km"]
        if type(radius) not in (int, float) or radius < 0:
            raise AdsError("Радіус має бути числом кілометрів")
        # Показуємо той радіус, з яким група справді піде в Meta.
        radius = geo_radius(f"{city} + {radius:g} км", city)
        group["geo"] = f"{city} + {radius:g} км" if radius else city
    if "interests" in change:
        names = list(dict.fromkeys(custom_audience_names(change, "interests")))
        if len(names) > MAX_INTERESTS or any(len(name) > 80 for name in names):
            raise AdsError(f"У групі може бути до {MAX_INTERESTS} інтересів")
        hints = {}
        for source in (group.get("interest_queries"), change.get("interest_queries")):
            hints.update(source if isinstance(source, dict) else {})
        group["interests"] = names
        group["interest_queries"] = {name: hints[name] for name in names if isinstance(hints.get(name), dict)}
    if "custom_audiences" in change:
        names = [name.upper() for name in custom_audience_names(change, "custom_audiences")]
        unknown = [name for name in names if name not in WARM_CUSTOM_AUDIENCES]
        if unknown:
            raise AdsError("Невідомі теплі аудиторії: " + ", ".join(unknown))
        group["custom_audiences"] = list(dict.fromkeys(names))
    # Пояснення моделі стосувалося попереднього складу групи.
    group.pop("why", None)
    return group


def edit_audiences(audiences, change, city):
    """Застосовує правку Во до груп плану і повертає новий список."""
    if not isinstance(change, dict) or not change or set(change) - {"update", "remove", "add"} or any(
            not isinstance(value, list) for value in change.values()):
        raise AdsError("не зрозумів, що змінити в аудиторіях")
    groups = dict(enumerate(audiences))

    def index_of(value):
        if type(value) is not int or value not in groups:
            raise AdsError("такої групи в плані немає")
        return value

    for item in change.get("update", []):
        index = index_of(item.get("index") if isinstance(item, dict) else None)
        groups[index] = _edit_group(groups[index], item, city)
    for value in change.get("remove", []):
        del groups[index_of(value)]
    result = list(groups.values())
    for item in change.get("add", []):
        if not isinstance(item, dict) or not item.get("name"):
            raise AdsError("Нова група потребує назви")
        blank = {"geo": f"{city} + {MIN_CITY_RADIUS_KM:g} км", "genders": "all", "interests": [],
                 "interest_queries": {}, "custom_audiences": [], "exclude_audiences": []}
        result.append(_edit_group(blank, item, city))
    if not 1 <= len(result) <= MAX_GROUPS:
        raise AdsError(f"У плані має бути від 1 до {MAX_GROUPS} груп")
    warm = list(dict.fromkeys(name for group in result for name in custom_audience_names(group, "custom_audiences")))
    if {name.upper() for name in warm} >= set(SENSA_ENGAGEMENT_WINDOWS):
        raise AdsError("Для взаємодії з @sensa_people можна взяти лише одне вікно: 30 або 180 днів")
    for group in result:
        if group.get("custom_audiences"):
            continue
        if not group.get("interests"):
            raise AdsError(f"У групі «{group['name']}» потрібен хоча б один інтерес або тепла аудиторія")
        # Нові люди не мають перетинатися з теплими. Без теплої групи лишаємо попередні виключення.
        if warm:
            group["exclude_audiences"] = warm
    return result


def needs_women_group(event, plan):
    """У перформансі з чоловіком холодну групу показуємо жінкам.

    Склад виконавців події головніший за рішення моделі: поле has_male_performer
    лишаємо як підказку плану для подій, де виконавців ще не внесли.
    Стать, яку Во сам назвав у правці плану, правило не перебиває.
    """
    if plan.get("genders_custom") is True:
        return False
    performers = event.get("performers") or []
    return plan.get("has_male_performer") is True or any(
        isinstance(person, dict) and person.get("gender") == "man" for person in performers
    )


def apply_audience_rules(audiences, women_required):
    """Тверді правила аудиторії поверх плану моделі: вік і жіноча холодна група."""
    if not isinstance(audiences, list) or not audiences or not all(isinstance(a, dict) for a in audiences):
        raise AdsError("План має містити групи аудиторій")
    for audience in audiences:
        audience["age_min"], audience["age_max"] = audience_age(audience)
    if women_required and not any(a.get("genders") == "women" for a in audiences):
        # Теплу групу не звужуємо: там уже є ті, хто нас знає.
        group = next((a for a in audiences if not a.get("custom_audiences")), audiences[0])
        group["genders"] = "women"


def plan_destination(plan):
    destination = plan.get("destination", "direct")
    if destination not in ("direct", "link"):
        raise AdsError("Невідомий destination у плані. Дозволено direct або link")
    return destination


def review_reason(ad):
    """Причина відмови словами Meta; структура ad_review_feedback залежить від майданчика."""
    found = []

    def collect(value):
        if isinstance(value, dict):
            for key, item in value.items():
                if isinstance(item, str):
                    found.append(item.strip() or key)
                else:
                    collect(item)
        elif isinstance(value, list):
            for item in value:
                collect(item)

    collect(ad.get("ad_review_feedback") or {})
    for issue in ad.get("issues_info") or []:
        found.append(str(issue.get("error_summary") or issue.get("error_message") or "").strip())
    return "; ".join(dict.fromkeys(item for item in found if item))[:500]


def campaign_destination(row):
    # Кампанії, створені до появи destination, вели на сторінку запису.
    return row.get("destination", "link")


def conversation_metric(insights, field):
    return next((item.get("value") for item in insights.get(field, [])
                 if item.get("action_type") == CONVERSATION_STARTED), None)


def adset_metrics(insights):
    cost = conversation_metric(insights, "cost_per_action_type")
    return {
        "spend": float(insights.get("spend", 0)),
        "impressions": int(insights.get("impressions", 0)),
        "reach": int(insights.get("reach", 0)),
        "clicks": int(insights.get("clicks", 0)),
        "conversations": int(conversation_metric(insights, "actions") or 0),
        "cost_per_conversation": (float(Decimal(str(cost)).quantize(Decimal(".01"), rounding=ROUND_HALF_UP))
                                 if cost is not None else None),
    }


def landing_url(event):
    url = urlsplit(event.get("booking_url") or "")
    if url.scheme not in ("http", "https") or not url.hostname or url.username or url.password:
        raise AdsError("Потрібне booking_url події")
    pairs = [(k, v) for k, v in parse_qsl(url.query, keep_blank_values=True)
             if k not in ("utm_source", "utm_campaign")]
    pairs.extend([("utm_source", "meta"), ("utm_campaign", event["id"])])
    return urlunsplit(url._replace(query=urlencode(pairs)))


def creative_data(creative, url, image):
    if not isinstance(creative, dict):
        raise AdsError("Некоректний креатив")
    hook, body, title = (creative.get(k) for k in ("hook", "primary_text", "headline"))
    if not all(isinstance(v, str) and v.strip() for v in (hook, body, title)):
        raise AdsError("У креативі потрібні hook, primary_text і headline")
    message = hook + "\n\n" + body
    if len(title) > 40 or len(message) > 2200:
        raise AdsError("Перевірте довжину тексту й заголовок до 40 символів")
    data = {"image_hash": image, "message": message, "name": title}
    if url is None:
        return {**data, "call_to_action": {
            "type": "INSTAGRAM_MESSAGE", "value": {"app_destination": "INSTAGRAM_DIRECT"},
        }}
    if creative.get("cta") not in CTA:
        raise AdsError("Для посилання потрібна кнопка «забронювати» або «дізнатися більше»")
    return {**data, "link": url, "call_to_action": {"type": CTA[creative["cta"]], "value": {"link": url}}}


def instagram_permalink(value):
    return isinstance(value, str) and bool(re.fullmatch(
        r"https://(?:www\.)?instagram\.com/(?:reel|p|tv)/[A-Za-z0-9_-]+/?", value,
    ))


def reel_from_url(value):
    match = re.fullmatch(r"https://(?:www\.)?instagram\.com/reel/([A-Za-z0-9_-]+)/?(?:[?#]\S*)?", value)
    if not match:
        return None
    shortcode = match[1]
    return {
        "media_id": shortcode,
        "permalink": f"https://www.instagram.com/reel/{shortcode}/",
        "why": "беремо Reels за твоїм посиланням.",
        "source": "reel_url",
    }


def reel_shortcode(permalink):
    return str(permalink or "").rstrip("/").rsplit("/", 1)[-1]


def reel_ad_name(base, permalink):
    """Два оголошення з різних Reels мусять різнитися назвою в кабінеті."""
    suffix = " · " + reel_shortcode(permalink)
    return ad_name(ad_name(base)[:max(AD_NAME_LIMIT - len(suffix), 1)].rstrip() + suffix)


def reels_creative(plan, graph, url, profile=""):
    media = plan["creative_media"]
    if (not isinstance(media, dict) or not instagram_permalink(media.get("permalink"))
            or not isinstance(media.get("why"), str) or not media["why"].strip()):
        raise AdsError("Некоректний Reels у плані")
    media_id = media.get("media_id")
    if media.get("source") == "reel_url":
        linked = reel_from_url(media["permalink"])
        if not linked or linked["media_id"] != media_id:
            raise AdsError("Некоректний Reels у плані")
        # Shortcode з адреси та числовий ID Graph мають різні формати.
        source = {"instagram_permalink_url": linked["permalink"]}
    else:
        if not isinstance(media_id, str) or not re.fullmatch(
            r"(?:[0-9]+|dry_[a-z0-9_]+)" if graph.dry else r"[0-9]+", media_id,
        ):
            raise AdsError("Некоректний Reels у плані")
        source = {"source_instagram_media_id": media_id}
    if not url:
        # Meta вимагає link навіть у креативі, що веде в Direct: він показує,
        # чий це профіль. Беремо адресу самого профілю.
        if not profile:
            raise AdsError("Невідоме імʼя профілю Instagram")
        action = {"type": "INSTAGRAM_MESSAGE", "value": {
            "app_destination": "INSTAGRAM_DIRECT",
            "link": f"https://www.instagram.com/{profile}/",
        }}
    else:
        action = {"type": "BOOK_NOW", "value": {"link": url}}
    return {"object_id": graph.page, "instagram_user_id": graph.instagram, **source, "call_to_action": action}


def placement_names(names, destination):
    if not isinstance(names, list) or not names:
        raise AdsError("Не вказано місця показу")
    selected = []
    for name in names:
        if not isinstance(name, str):
            raise AdsError("Некоректне місце показу")
        for key in ("instagram_reels", "facebook_reels") if name == "reels" else (name,):
            if key not in PLACEMENTS:
                raise AdsError(f"Невідоме місце показу: {key}")
            if key not in selected and (destination == "link" or PLACEMENTS[key][0] == "instagram"):
                selected.append(key)
    if not selected:
        raise AdsError("Для Instagram Direct потрібне місце показу в Instagram")
    return selected


def placements(names, destination):
    result = {"publisher_platforms": []}
    for name in placement_names(names, destination):
        platform, position = PLACEMENTS[name]
        if platform not in result["publisher_platforms"]:
            result["publisher_platforms"].append(platform)
        result.setdefault(platform + "_positions", []).append(position)
    return result


class Graph:
    def __init__(self):
        self.token = os.getenv("META_ACCESS_TOKEN", "").strip()
        self.dry = not self.token or os.getenv("ADS_DRY_RUN", "1").strip() != "0"
        self.account = os.getenv("META_AD_ACCOUNT_ID", "").strip()
        self.page = os.getenv("META_PAGE_ID") or "261958723675100"
        self.instagram = os.getenv("META_INSTAGRAM_ID", "").strip()
        self.username = ""
        version = os.getenv("META_API_VERSION") or "v25.0"
        if not re.fullmatch(r"v\d+\.\d+", version):
            raise AdsError("Некоректна версія Meta API")
        self.base = f"https://graph.facebook.com/{version}/"

    async def check_access(self, client: httpx.AsyncClient) -> dict:
        """Read the real account even when ad mutations are in dry-run mode."""
        if not self.token or not re.fullmatch(r"(?:act_)?[0-9]+", self.account):
            return {"status": "error", "reason": "missing_config", "http_status": None}
        account = "act_" + self.account.removeprefix("act_")
        try:
            response = await client.get(
                self.base + account,
                params={"fields": "account_status,disable_reason"},
                headers={"Authorization": "Bearer " + self.token},
            )
        except (httpx.HTTPError, ValueError):
            return {"status": "error", "reason": "unavailable", "http_status": None}

        result = {"status": "error", "reason": "unavailable", "http_status": response.status_code}
        try:
            data = response.json()
        except ValueError:
            data = {}
        if response.status_code in (401, 403):
            result["reason"] = "access_denied"
        if not isinstance(data, dict):
            return result
        error = data.get("error")
        if isinstance(error, dict):
            code = error.get("code")
            if type(code) is int:
                result["provider_code"] = code
                if code in (10, 190, 200):
                    result["reason"] = "access_denied"
            return result
        if not response.is_success or "error" in data:
            return result
        status, reason = data.get("account_status"), data.get("disable_reason")
        if type(status) is int:
            result["account_status"] = status
        if type(reason) is int:
            result["disable_reason"] = reason
        if status == 3 or reason == 3:  # UNSETTLED or RISK_PAYMENT
            result["reason"] = "billing"
        elif type(status) is int and status != 1:
            result["reason"] = "account_restricted"
        elif status == 1 and type(reason) is int and reason == 0:
            result.update(status="ok", reason=None)
        elif type(reason) is int and reason != 0:
            result["reason"] = "account_restricted"
        return result

    async def request(self, method, path, args):
        if self.dry:
            return self.simulate(method, path, args)
        try:
            async with httpx.AsyncClient(timeout=20) as client:
                url = self.base + path
                payload = {k: json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else str(v)
                           for k, v in args.items()}
                kwargs = {"params": payload} if method == "GET" else {"data": payload}
                response = await client.request(method, url, headers={"Authorization": "Bearer " + self.token}, **kwargs)
                data = response.json()
                if not isinstance(data, dict) or response.is_error or "error" in data:
                    error = data.get("error", {}) if isinstance(data, dict) else {}
                    status = 401 if error.get("code") == 190 or response.status_code == 401 else 502
                    reason = error.get("error_user_msg") or error.get("message") or ""
                    if not isinstance(reason, str):
                        reason = ""
                    # Відповідь Meta може повторити параметри запиту, зокрема токен.
                    reason = reason.replace(self.token, "[приховано]")[:500]
                    raise GraphRejected(
                        f"Meta відхилила запит (HTTP {response.status_code}, код {error.get('code', '—')})",
                        status, reason, code=error.get("code"), http_status=response.status_code,
                        subcode=error.get("error_subcode"), transient=error.get("is_transient") is True,
                    )
                return data
        except (httpx.HTTPError, ValueError) as exc:
            if isinstance(exc, AdsError):
                raise
            raise AdsError("Не вдалося підтвердити відповідь Meta", 502) from None

    def simulate(self, method, path, args):
        key = "dry_" + hashlib.sha256(json.dumps([path, args], sort_keys=True).encode()).hexdigest()[:18]
        if path == "me/adaccounts":
            return {"data": [{"id": self.account or "dry_account", "name": "dry-run", "currency": "UAH"}]}
        if method == "GET" and args.get("fields") == VIDEO_COVER_FIELDS:
            return {"thumbnails": {"data": [{"uri": "https://example.com/cover.jpg", "is_preferred": True}]}}
        if method == "GET" and args.get("fields") == "status":
            return {"status": {"video_status": "ready"}}
        if args.get("fields") == "username":
            return {"username": "dry_profile"}
        if args.get("fields") == "instagram_business_account":
            return {"instagram_business_account": {"id": self.instagram or "dry_instagram"}}
        if path.endswith("/targetingsearch"):
            return {"data": [{"id": key, "name": args["q"], "type": "interests"}]}
        if path == "search":
            if args["type"] == "adgeolocation":
                return {"data": [{"key": key, "name": args["q"], "country_code": "UA", "type": "city"}]}
            return {"data": [{"id": key, "name": args["q"]}]}
        if method == "GET" and path.endswith("/customaudiences"):
            return {"data": [
                {"id": "dry_" + hashlib.sha256(f"{path}/{name}".encode()).hexdigest()[:18], "name": name}
                for name in WARM_CUSTOM_AUDIENCES
            ]}
        if path.endswith("/media"):
            return {"data": [
                {"id": f"dry_reel_{index}", "media_type": "VIDEO", "media_product_type": "REELS",
                 "caption": caption, "permalink": f"https://www.instagram.com/reel/dry_run_{index}/",
                 "timestamp": (now() - index * DAY).isoformat()}
                for index, caption in enumerate(("Медитація в саду", "Практика уваги і руху"), 1)
            ]}
        if path.endswith("/insights"):
            return {"data": []}
        if path.endswith("/adimages"):
            return {"images": {"image": {"hash": key}}}
        if method == "GET":
            return {"id": self.account or "dry_account", "name": "dry-run", "currency": "UAH"}
        return {"id": "dry_" + uuid.uuid4().hex} if "/" in path else {"success": True}

    async def media_id_for_reel_url(self, call, permalink):
        shortcode = reel_from_url(permalink)["media_id"]
        args = {"fields": "id,shortcode", "limit": 100}
        seen = set()
        # Після 500 дописів пробуємо постійне посилання, не затримуючи інші кампанії.
        for _ in range(5):
            try:
                page = await call("GET", self.instagram + "/media", args)
            except GraphRejected as exc:
                if exc.code in (10, 200) and not exc.transient:
                    return None  # Залишається шлях за посиланням без доступу до стрічки.
                raise
            for item in page.get("data") or []:
                if item.get("shortcode") == shortcode:
                    return item["id"]
            paging = page.get("paging") or {}
            after = (paging.get("cursors") or {}).get("after")
            if not paging.get("next") or not after or after in seen:
                return None
            seen.add(after)
            args = {**args, "after": after}
        return None

    async def video_ready(self, call, video_id):
        for attempt in range(16):
            video = await call("GET", video_id, {"fields": "status"})
            state = (video.get("status") or {}).get("video_status")
            if state == "ready":
                return True
            if state == "error":
                return False
            if state != "processing":
                raise AdsError("Meta не підтвердила готовність рекламного відео", 502)
            if attempt < 15:
                await asyncio.sleep(2)
        raise AdsError("Meta ще обробляє відео. Повторіть створення пізніше", 503)

    async def instagram_basic(self):
        if self.dry:
            return None
        try:
            data = (await self.request("GET", "me/permissions", {})).get("data")
        except AdsError:
            data = None
        if isinstance(data, list):
            return any(isinstance(item, dict) and item.get("permission") == "instagram_basic"
                       and item.get("status") == "granted" for item in data)

        # Деякі типи токенів не підтримують me/permissions. Перевіряємо сам доступ до медіа.
        try:
            profile = await self.instagram_id(self.request)
        except AdsError:
            return None
        try:
            result = await self.request("GET", profile + "/media", {"fields": "id", "limit": 1})
        except GraphRejected as exc:
            return False if exc.code in (10, 200) or "instagram_basic" in exc.reason else None
        except AdsError:
            return None
        return True if isinstance(result.get("data"), list) else None

    async def instagram_id(self, call):
        if not self.instagram:
            page = await call("GET", self.page, {"fields": "instagram_business_account"})
            self.instagram = (page.get("instagram_business_account") or {}).get("id")
            if not self.instagram:
                raise AdsError("До сторінки не підʼєднано Instagram")
        return self.instagram

    async def instagram_username(self, call):
        if not self.username:
            profile = await self.instagram_id(call)
            self.username = (await call("GET", profile, {"fields": "username"})).get("username")
            if not self.username:
                raise AdsError("Не вдалося прочитати імʼя профілю Instagram")
        return self.username

    async def recent_videos(self):
        profile = await self.instagram_id(self.request)
        path = profile + "/media"
        args = {"fields": MEDIA_FIELDS, "limit": 25}
        cutoff = now() - MEDIA_WINDOW
        videos = {}
        for _ in range(3):
            response = await self.request("GET", path, args)
            for item in response.get("data") or []:
                if not isinstance(item, dict):
                    continue
                if item.get("media_type") != "VIDEO" and item.get("media_product_type") != "REELS":
                    continue
                media_id, permalink = item.get("id"), item.get("permalink")
                if not isinstance(media_id, str) or not media_id or not instagram_permalink(permalink):
                    continue
                try:
                    timestamp = datetime.fromisoformat(item["timestamp"].replace("Z", "+00:00"))
                    if timestamp < cutoff:
                        continue
                except (KeyError, AttributeError, TypeError, ValueError):
                    continue
                videos[media_id] = (
                    timestamp,
                    {"media_id": media_id, "permalink": permalink, "timestamp": timestamp.isoformat(),
                     "caption": str(item.get("caption") or "")[:500],
                     "thumbnail_url": item.get("thumbnail_url") or ""},
                )
            paging = response.get("paging") or {}
            after = (paging.get("cursors") or {}).get("after")
            if len(videos) >= MEDIA_LIMIT or not paging.get("next") or not after or after == args.get("after"):
                break
            args = {**args, "after": after}
        return [item for _, item in sorted(videos.values(), key=lambda entry: entry[0], reverse=True)[:MEDIA_LIMIT]]

    async def identity(self, call):
        if self.account:
            account = await call("GET", self.account, {"fields": "id,name,currency"})
        else:
            accounts = (await call("GET", "me/adaccounts", {"fields": "id,name,currency"}))["data"]
            account = next((a for a in accounts if a["id"] == "act_1703124564809951"), None)
            if not account and len(accounts) != 1:
                raise AdsError("Укажіть META_AD_ACCOUNT_ID")
            account = account or accounts[0]
            self.account = account["id"]
        if account.get("currency") != "UAH":
            raise AdsError("Валюта рекламного кабінету має бути UAH")
        await self.instagram_id(call)
        return account

    async def custom_audience_ids(self, call, names):
        ids = {}
        path = self.account + "/customaudiences"
        args = {"fields": "id,name", "limit": 100}
        seen_cursors = set()
        while names - ids.keys():
            page = await call("GET", path, args)
            for audience in page["data"]:
                key = audience["name"].casefold()
                if key in names:
                    ids.setdefault(key, audience["id"])
            paging = page.get("paging") or {}
            if not paging.get("next") or names <= ids.keys():
                break
            cursor = (paging.get("cursors") or {}).get("after")
            if not cursor or cursor in seen_cursors:
                raise AdsError("Не вдалося прочитати всі сторінки спеціальних аудиторій Meta", 502)
            seen_cursors.add(cursor)
            args = {**args, "after": cursor}
        return ids


# Во читає запит у телеграмі, тому питаємо людською мовою, а не назвою операції.
APPROVAL_ASKS = {
    "stop_campaign": "зупинити показ реклами для «{title}»?",
    "new_ad": "додати ще одне оголошення в рекламу «{title}»?",
    "set_daily_budget": "підняти денний бюджет реклами «{title}»?",
}
APPROVAL_BUTTONS = {
    "stop_campaign": "зупинити показ",
    "new_ad": "додати оголошення",
    "set_daily_budget": "підняти бюджет",
}


class Executor:
    def __init__(self, db, settings, notify, fill_state, clock=None, approval=None, edit_snapshot=None):
        self.db, self.settings, self.notify = db, settings, notify
        self.approval = approval
        self.edit_snapshot = edit_snapshot
        self.fill_state, self.clock = fill_state, clock or now
        self.graph = Graph()
        self.rows = db.ad_campaigns
        self.writer = ContextVar("ad_writer", default=None)

    @asynccontextmanager
    async def writing(self):
        # Спільна для всіх процесів: два одночасні запуски не можуть зайняти один залишок.
        key = "meta_ads_writer_" + ("dry" if self.graph.dry else "live")
        owner = uuid.uuid4().hex
        stamp = now()
        try:
            await self.db.ad_locks.update_one({"_id": key, "expires_at": {"$lte": stamp}},
                {"$set": {"owner": owner, "expires_at": stamp + timedelta(minutes=2)}}, upsert=True)
        except DuplicateKeyError:
            raise AdsError("Інша зміна кампанії ще не завершена", 409)
        token = self.writer.set({"_id": key, "owner": owner})
        try:
            yield
        finally:
            self.writer.reset(token)
            await self.db.ad_locks.delete_one({"_id": key, "owner": owner})

    async def renew(self):
        owner = self.writer.get()
        if owner:
            stamp = now()
            result = await self.db.ad_locks.update_one({**owner, "expires_at": {"$gt": stamp}},
                {"$set": {"expires_at": stamp + timedelta(minutes=2)}})
            if not result.matched_count:
                raise AdsError("Строк блокування минув, повторіть операцію", 409)

    async def get(self, cid):
        row = await self.rows.find_one({"id": cid, "dry_run": self.graph.dry}, {"_id": 0})
        if not row:
            raise AdsError("Кампанію не знайдено в цьому режимі", 404)
        return row

    async def record(self, cid, by, op, args, result=None, error=None):
        stamp = self.clock().isoformat()
        entry = dict(at=stamp, by=by, op=op, args=args, result=result, error=error)
        await self.rows.update_one({"id": cid}, {"$push": {"ops": entry}, "$set": {"updated_at": stamp}})

    async def call(self, cid, by, method, path, args):
        logged = {k: v for k, v in args.items() if k != "bytes"}
        if "bytes" in args:
            logged["image_content_sha256"] = hashlib.sha256(args["bytes"].encode()).hexdigest()
        audit = {"method": method, "path": path, "body": logged}
        if self.graph.dry:
            logging.info("Meta dry-run %s", audit)
        await self.renew()
        try:
            result = await asyncio.wait_for(self.graph.request(method, path, args), timeout=30)
        except asyncio.TimeoutError:
            await self.record(cid, by, "graph", audit, error="Час очікування відповіді Meta минув")
            raise AdsError("Час очікування відповіді Meta минув", 502) from None
        except GraphRejected as exc:
            await self.record(cid, by, "graph", audit, {"error": {
                "code": exc.code, "error_subcode": exc.subcode, "reason": exc.reason,
            }}, error=str(exc))
            raise
        except AdsError as exc:
            await self.record(cid, by, "graph", audit, error=str(exc))
            raise
        # paging.next може містити токен. Записуємо дані, потрібні для історії.
        await self.record(cid, by, "graph", audit, {k: v for k, v in result.items() if k != "paging"})
        return result

    async def event(self, eid):
        event = await self.db.events.find_one({"id": eid}, {"_id": 0})
        if not event:
            raise AdsError("Подію не знайдено", 404)
        return event

    async def stats(self, row):
        if not row["meta"]["campaign_id"]:
            return {}
        path = row["meta"]["campaign_id"] + "/insights"
        stats = {}
        month = self.clock().astimezone(KYIV).strftime("%Y-%m")
        route_fields = ("actions,cost_per_action_type" if campaign_destination(row) == "direct"
                        else "inline_link_clicks,cost_per_inline_link_click")
        for preset in ("maximum", "this_month"):
            data = await self.call(row["id"], "auto", "GET", path,
                                   {"fields": "spend,clicks,cpc,impressions," + route_fields, "date_preset": preset})
            stats[preset] = next(iter(data["data"]), {})
        if not self.graph.dry:
            # Неповна або запізніла статистика не звільняє вже витрачені гроші.
            amounts = {}
            for period, field in (("maximum", "spent_total"), ("this_month", "spent_by_month." + month)):
                value = stats[period].get("spend")
                if value not in (None, ""):
                    amounts[field] = float(money(value))
            if amounts:
                await self.rows.update_one({"id": row["id"]}, {"$max": amounts})
        return stats

    async def delivery(self, row):
        """Чи пішли покази й що Meta каже про оголошення. Без журналу ops: опитуємо часто."""
        campaign = row["meta"]["campaign_id"]

        async def get(path, args):
            try:
                return await asyncio.wait_for(self.graph.request("GET", path, args), timeout=30)
            except asyncio.TimeoutError:
                raise AdsError("Час очікування відповіді Meta минув", 502) from None

        total = next(iter((await get(campaign + "/insights", {
            "fields": "impressions", "date_preset": "maximum"})).get("data", [])), {})
        ads = (await get(campaign + "/ads", {
            "fields": "id,effective_status,ad_review_feedback,issues_info,adset{name}", "limit": 100})).get("data", [])
        return {"impressions": int(total.get("impressions", 0)), "ads": [
            {"id": ad["id"], "group": (ad.get("adset") or {}).get("name") or "",
             "status": ad.get("effective_status") or "", "reason": review_reason(ad)} for ad in ads]}

    async def account_status(self):
        data = await asyncio.wait_for(
            self.graph.request("GET", self.graph.account, {"fields": "account_status"}), timeout=30)
        return data.get("account_status")

    async def card_stats(self, row, report_date=None):
        stamp = self.clock()
        today = stamp.astimezone(KYIV).date()
        day = (report_date or today).isoformat()
        meta = row.get("meta") or {}
        if not meta.get("campaign_id"):
            return {"stats": {}, "adset_stats_date": day, "adset_stats": []}
        ids = meta.get("adset_ids") or []
        audiences = row.get("prepared_audiences") or []
        names = [(audiences[i].get("name") if i < len(audiences) else None) or aid
                 for i, aid in enumerate(ids)]
        key = {"_id": row["id"], "campaign": meta["campaign_id"], "dry_run": self.graph.dry,
               "ids": ids, "names": names, "today": today.isoformat(), "day": day,
               "ads": [item.get("id") for item in meta.get("ads") or []]}
        cache = self.db.ad_card_stats
        cached = await cache.find_one({**key, "expires_at": {"$gt": stamp}}, {"result": 1})
        if cached:
            return cached["result"]

        stats = await self.stats(row)
        groups = []
        ttl = STATS_TTL

        async def insights(target, missing):
            nonlocal ttl
            try:
                response = await self.call(row["id"], "auto", "GET", target + "/insights", {
                    "fields": "spend,impressions,reach,clicks,actions,cost_per_action_type",
                    "time_range": {"since": day, "until": day},
                })
                return adset_metrics(next(iter(response["data"]), {}))
            except AdsError:
                metrics = dict.fromkeys(("spend", "impressions", "reach", "clicks", "conversations", "cost_per_conversation"))
                metrics["error"] = missing
                ttl = timedelta(seconds=30)
                return metrics

        for aid, name in zip(ids, names):
            group = {"adset_id": aid, "name": name,
                     **await insights(aid, "Статистика групи тимчасово недоступна.")}
            # Два оголошення в одній групі порівнюються лише окремо по кожному.
            inside = [item for item in (meta.get("ads") or []) if item.get("adset_id") == aid]
            if len(inside) > 1:
                group["ads"] = [
                    {"ad_id": item["id"], "name": item.get("name") or item["id"],
                     "permalink": item.get("permalink") or "",
                     **await insights(item["id"], "Статистика оголошення тимчасово недоступна.")}
                    for item in inside
                ]
            groups.append(group)
        result = {"stats": stats, "adset_stats_date": day, "adset_stats": groups}
        await cache.replace_one({"_id": row["id"]}, {**key, "expires_at": stamp + ttl, "result": result},
                                upsert=True)
        return result

    async def check_budget(self, row, event, daily, instant):
        validate_end(event, datetime.fromisoformat(row["ends_at"]), instant)
        revenue_left = self.fill_state(event)["revenue_left"]
        query = {"dry_run": self.graph.dry}
        fields = {"ops": 0, "plan": 0}

        async def check():
            rows = await self.rows.find(query, fields).to_list(None)
            budget_limits(row, rows, self.settings, revenue_left, daily, instant)
            return rows

        rows = await check()
        if not self.graph.dry:
            for other in rows:
                if other.get("meta", {}).get("campaign_id"):
                    await self.stats(other)
            await check()

    async def limits(self, row, event, daily, by):
        try:
            await self.check_budget(row, event, daily, self.clock())
        except BudgetExceeded as exc:
            title = html.escape(str(event.get("title") or event["id"]))
            reason = html.escape(str(exc))
            messages = {"marketer": f"план для «{title}» перевищує ліміт. {reason}. як змінити план?",
                        "manager": f"операцію для «{title}» зупинено. {reason}. відповідальному за рекламу потрібне рішення."}
            await self.record(row["id"], by, "budget_refused", {"daily_budget": float(money(daily))},
                              error=str(exc))
            for role, message in messages.items():
                delivered = False if self.graph.dry else await self.notify(role, message)
                await self.record(row["id"], "auto", "notify", {"recipient": role, "message": message},
                                  {"dry_run": self.graph.dry, "delivered": delivered})
            raise

    async def validate_draft_budget(self, event, plan):
        instant = self.clock()
        candidate = {"id": None, "event_id": event["id"],
                     "ends_at": plan_end(event, plan.get("days"), instant).isoformat()}
        await self.check_budget(candidate, event, plan.get("daily_budget"), instant)

    async def create(self, run_id, image_bytes=None, *, revision=None):
        async with self.writing():
            run = await self.db.task_runs.find_one({"id": run_id}, {"_id": 0})
            if not run or not isinstance(run.get("plan"), dict):
                raise AdsError("У task_runs не знайдено план", 404)
            if revision is not None and (run.get("ads_revision") != revision or run.get("status") != "draft"):
                raise AdsError("план змінився. скористайся кнопками під останнім планом", 409)
            plan = run["plan"]
            destination = plan_destination(plan)
            event = await self.event(run["event_id"])
            existing = await self.rows.find_one({"run_id": run_id, "dry_run": self.graph.dry,
                                                 "status": {"$ne": "failed"}}, {"_id": 0})
            if existing:
                return existing
            if await self.rows.find_one({"run_id": run_id, "dry_run": self.graph.dry, "creation_started": True}):
                raise AdsError("Створення вже починалося. Звірте ідентифікатори й останню операцію в журналі", 409)
            if plan.get("kind", "start") != "start":
                raise AdsError("Нову кампанію можна створити лише з плану запуску")
            instant = self.clock()
            cid = uuid.uuid4().hex
            row = {"id": cid, "event_id": event["id"], "run_id": run_id, "kind": "start", "status": "failed",
                   "dry_run": self.graph.dry, "daily_budget": 0, "ends_at": None, "spent_total": 0,
                   "spent_by_month": {}, "meta": {"campaign_id": None, "adset_ids": [], "ad_ids": [], "ads": [],
                                                  "image_hash": None},
                   "plan": plan, "destination": destination, "ops": [], "pending_ops": [], "unmatched_interests": [],
                   "unmatched_custom_audiences": [],
                   "fill_at_start": self.fill_state(event)["fill_percent"], "created_at": instant.isoformat(),
                   "updated_at": instant.isoformat()}
            await self.rows.insert_one(dict(row))
            try:
                daily = money(plan.get("daily_budget"))
                end = plan_end(event, plan.get("days"), instant)
                row.update(daily_budget=float(daily), ends_at=end.isoformat())
                await self.rows.update_one({"id": cid}, {"$set": {"daily_budget": float(daily), "ends_at": row["ends_at"]}})
                await self.limits(row, event, daily, "vo")
                await self.build(row, event, image_bytes)
            except (AdsError, KeyError, TypeError, ValueError) as exc:
                error = exc if isinstance(exc, AdsError) else AdsError("Некоректна структура плану чи відповіді Meta")
                await self.record(cid, "vo", "create", {"run_id": run_id}, error=str(error))
                raise error
            await self.rows.update_one({"id": cid}, {"$set": {"status": "paused"}})
            await self.record(cid, "vo", "create", {"run_id": run_id}, {"status": "paused"})
            return await self.get(cid)

    async def prepare_reel_video(self, call, reel):
        if "instagram_permalink_url" in reel:
            media_id = await self.graph.media_id_for_reel_url(call, reel["instagram_permalink_url"])
            if not media_id:
                return
            del reel["instagram_permalink_url"]
            reel["source_instagram_media_id"] = media_id

        path = self.graph.account + "/advideos"
        body = {"source_instagram_media_id": reel["source_instagram_media_id"]}
        # Імпорт належить бібліотеці кабінету й переживає видалення кампанії.
        match = {"args.method": "POST", "args.path": path, "args.body": body, "result.id": {"$exists": True}}
        previous = await self.rows.find_one(
            {"dry_run": self.graph.dry, "ops": {"$elemMatch": match}},
            {"ops": {"$elemMatch": match}}, sort=[("created_at", -1)],
        )
        if previous:
            video_id = previous["ops"][0]["result"]["id"]
            try:
                if await self.graph.video_ready(call, video_id):
                    reel["video_id"] = video_id
                    return
            except GraphRejected as exc:
                if (exc.code, exc.subcode) != (100, 33):
                    raise

        try:
            video_id = (await call("POST", path, body)).get("id")
        except GraphRejected as exc:
            if exc.is_access_or_temporary() or exc.subcode == 1885183:
                raise
            raise ReelsRejected(f"Meta відхилила імпорт публікації. {exc.reason or str(exc)}", exc.status) from exc
        if not video_id:
            raise AdsError("Meta не повернула ID рекламного відео", 502)
        if not await self.graph.video_ready(call, video_id):
            raise ReelsRejected("Meta не змогла обробити відео для реклами", 502)
        reel["video_id"] = video_id

    async def post_reel_ad(self, call, args, reel, text):
        """Оголошення з допису. Якщо заважає прикріплена подія—те саме відео окремим оголошенням."""
        path = self.graph.account + "/ads"
        try:
            return await call("POST", path, {**args, "creative": reel})
        except GraphRejected as exc:
            if (exc.is_access_or_temporary() or not reel.get("video_id")
                    or not EVENT_REEL_REASON.search(exc.reason or "")):
                raise
        caption = (await call("GET", reel["source_instagram_media_id"], {"fields": "caption"})).get("caption")
        video = await call("GET", reel["video_id"], {"fields": VIDEO_COVER_FIELDS})
        covers = (video.get("thumbnails") or {}).get("data") or []
        cover = next((item for item in covers if item.get("is_preferred")), covers[0] if covers else {})
        cover = cover.get("uri") or video.get("picture")
        if not cover:
            raise GraphRejected("Meta не віддала обкладинку відео", 502, "Meta не віддала обкладинку відео")
        separate = {"object_story_spec": {
            "page_id": reel["object_id"], "instagram_user_id": reel["instagram_user_id"],
            "video_data": {"video_id": reel["video_id"], "image_url": cover, "message": (caption or text)[:2200],
                           "call_to_action": reel["call_to_action"]},
        }}
        result = await call("POST", path, {**args, "creative": separate})
        # Решта груп кампанії одразу беруть цей самий варіант.
        reel.clear()
        reel.update(separate)
        return result

    async def build(self, row, event, image_bytes):
        cid, plan, graph = row["id"], row["plan"], self.graph
        async def call(method, path, args):
            return await self.call(cid, "vo", method, path, args)
        audiences, creatives = plan.get("audiences"), plan.get("creatives")
        uses_reels = "creative_media" in plan
        women_required = needs_women_group(event, plan)
        apply_audience_rules(audiences, women_required)
        if not uses_reels and plan.get("creative_reel_reason"):
            raise AdsError("Потрібне посилання на Reels")
        if not uses_reels and (not isinstance(creatives, list) or not creatives):
            raise AdsError("План має містити креативи")
        destination = campaign_destination(row)
        direct = destination == "direct"
        url = None if direct else landing_url(event)
        profile = await graph.instagram_username(call) if uses_reels and not url else ""
        objective = "OUTCOME_ENGAGEMENT" if direct else "OUTCOME_TRAFFIC"
        positions = placements(plan.get("placements"), destination)
        amounts = split_budget(row["daily_budget"], len(audiences))
        city = self.settings.targeting_city
        radii = [geo_radius(a.get("geo"), city) for a in audiences]
        custom_specs = [(custom_audience_names(a, "custom_audiences"),
                         custom_audience_names(a, "exclude_audiences")) for a in audiences]
        requested_names = {}
        for includes, excludes in custom_specs:
            for name in includes + excludes:
                requested_names.setdefault(name.casefold(), name)
        if all(name.casefold() in requested_names for name in SENSA_ENGAGEMENT_WINDOWS):
            raise AdsError("Для взаємодії з Instagram Sensa виберіть одне вікно: 30 або 180 днів")
        image_field = "ad_image_hash_dry" if graph.dry else "ad_image_hash"
        image = None
        if not uses_reels:
            if not plan.get("creative_photo_reason"):
                image = event.get(image_field) or (event.get("ad_image_hash") if graph.dry else None)
            if not image and not image_bytes:
                raise AdsError("Потрібне фото події")
            for creative in creatives:
                creative_data(creative, url, image)
        await graph.identity(call)
        reel = reels_creative(plan, graph, url, profile) if uses_reels else None
        custom_ids = await graph.custom_audience_ids(call, requested_names.keys())
        unmatched_custom = [name for key, name in requested_names.items() if key not in custom_ids]
        if unmatched_custom:
            await self.rows.update_one({"id": cid}, {"$set": {"unmatched_custom_audiences": unmatched_custom}})

        def resolve_audiences(names):
            keys = (name.casefold() for name in names)
            return {custom_ids[key]: requested_names[key] for key in keys if key in custom_ids}

        includes_by_group = [resolve_audiences(includes) for includes, _ in custom_specs]
        warm = {aid: name for included in includes_by_group for aid, name in included.items()}
        cities = (await call("GET", "search", {"type": "adgeolocation", "location_types": ["city"],
                                               "q": city, "locale": "uk_UA"}))["data"]
        city_key = next((c["key"] for c in cities if c.get("country_code") == "UA" and
                         c.get("type") == "city" and c["name"].casefold() == city.casefold()), None)
        if not city_key:
            raise AdsError(f"Місто {city} не знайдене в Meta")
        groups, skipped, unmatched = [], [], []
        interest_cache, interest_report = {}, []
        for a, radius, (includes, excludes), included, cents in zip(
            audiences, radii, custom_specs, includes_by_group, amounts
        ):
            if includes and not included:
                skipped.append(a["name"])
                continue
            location = {"key": city_key}
            if radius:
                location.update(radius=radius, distance_unit="kilometer")
            # Вік уже зведений до стандарту або прохання Во в apply_audience_rules.
            lo, hi = a["age_min"], a["age_max"]
            # Meta вимагає явного рішення щодо Advantage audience. Вимикаємо:
            # інакше вона розширює набір поза теплі аудиторії та виключення.
            target = dict(positions, age_min=lo, age_max=hi, geo_locations={"cities": [location]},
                          targeting_automation={"advantage_audience": 0})
            gender = a.get("genders")
            if gender not in ("all", "men", "women"):
                raise AdsError("Невідома стать аудиторії")
            if gender != "all":
                target["genders"] = [1 if gender == "men" else 2]
            if not isinstance(a.get("interests"), list):
                raise AdsError("Інтереси аудиторії мають бути списком")
            interests, missing, report = await resolve_interests(call, graph.account, a, interest_cache)
            unmatched.extend(missing)
            interest_report.extend(f"{a['name']}: {line}" for line in report)
            if interests:
                target["flexible_spec"] = [{"interests": interests}]
            elif not included and (a["interests"] or "interest_queries" in a):
                await self.rows.update_one({"id": cid}, {"$set": {
                    "unmatched_interests": unmatched, "interest_report": interest_report}})
                raise AdsError("Для холодної групи «" + a["name"] + "» потрібні доступні інтереси. "
                               + " / ".join(report))
            excluded = resolve_audiences(excludes)
            if included:
                target["custom_audiences"] = [{"id": aid} for aid in included]
            else:
                excluded.update(warm)
            if excluded:
                target["excluded_custom_audiences"] = [{"id": aid} for aid in excluded]
            prepared = dict(a, interests=[item["name"] for item in interests], custom_audiences=list(included.values()), exclude_audiences=list(excluded.values()))
            groups.append((prepared, target, cents))
        if not groups:
            raise AdsError("У Meta не знайдено жодної теплої аудиторії з плану: " + ", ".join(unmatched_custom))
        if women_required and not any(target.get("genders") == [2] for _, target, _ in groups):
            raise AdsError("Серед виконавців є чоловік, а групи для жінок у кампанії не залишилось")
        if reel:
            await self.prepare_reel_video(call, reel)
        if not uses_reels and not image:
            encoded = base64.b64encode(image_bytes).decode()
            result = await call("POST", graph.account + "/adimages", {"bytes": encoded})
            image = next(iter(result["images"].values()))["hash"]
            await self.db.events.update_one({"id": event["id"]}, {"$set": {image_field: image}})
        fields = {"meta.image_hash": image, "unmatched_interests": list(dict.fromkeys(unmatched)),
                  "prepared_audiences": [audience for audience, _, _ in groups],
                  "adset_cents": [amount for _, _, amount in groups],
                  "interest_report": interest_report}
        if skipped:
            fields["skipped_audiences"] = skipped
            fields["daily_budget"] = sum(cents for _, _, cents in groups) / 100
        await self.rows.update_one({"id": cid}, {"$set": fields})
        title = event.get("title") or event["id"]
        await self.renew()
        await self.rows.update_one({"id": cid}, {"$set": {"creation_started": True}})
        campaign = await call("POST", graph.account + "/campaigns",
                              {"name": title, "objective": objective, "status": "PAUSED",
                               "special_ad_categories": [], "is_adset_budget_sharing_enabled": False})
        await self.rows.update_one({"id": cid}, {"$set": {"meta.campaign_id": campaign["id"]}})
        for a, target, cents in groups:
            args = {"name": a["name"], "campaign_id": campaign["id"], "daily_budget": cents,
                    "end_time": row["ends_at"], "billing_event": "IMPRESSIONS", "bid_strategy": "LOWEST_COST_WITHOUT_CAP",
                    "optimization_goal": "CONVERSATIONS" if direct else "LINK_CLICKS",
                    "targeting": target, "status": "PAUSED"}
            if direct:
                args.update(destination_type="INSTAGRAM_DIRECT", promoted_object={"page_id": graph.page})
            try:
                adset = (await call("POST", graph.account + "/adsets", args))["id"]
            except GraphRejected as exc:
                if not direct:
                    raise
                reason = exc.reason or str(exc)
                raise AdsError(
                    f"Meta відхилила групу Instagram Direct з оптимізацією на розпочаті розмови. {reason}",
                    exc.status,
                ) from exc
            await self.rows.update_one({"id": cid}, {"$push": {"meta.adset_ids": adset}})
            if uses_reels:
                ad_title = ad_name(viewer_hook(plan.get("hook"), plan.get("operator_note")) or title)
                try:
                    result = await self.post_reel_ad(call, {
                        "name": ad_title, "adset_id": adset, "status": "PAUSED",
                    }, reel, plan.get("hook") or title)
                except GraphRejected as exc:
                    if exc.is_access_or_temporary():
                        raise
                    # Уся спроба на паузі. Повтор можливий лише після підтвердженого видалення.
                    removed = await call("DELETE", campaign["id"], {})
                    if removed.get("success") is not True:
                        raise AdsError("Meta не підтвердила видалення пробної кампанії", 502) from exc
                    await self.rows.update_one({"id": cid}, {"$set": {"creation_started": False, "meta.campaign_id": None}})
                    if exc.subcode == 1885183:
                        reason = exc.reason or "Для створення оголошення застосунок Meta має бути в режимі Live"
                        raise AdsError(reason, exc.status) from exc
                    raise ReelsRejected(
                        f"Meta відхилила публікацію. {exc.reason or str(exc)}", exc.status,
                    ) from exc
                await self.rows.update_one({"id": cid}, {"$push": {
                    "meta.ad_ids": result["id"],
                    "meta.ads": {"id": result["id"], "adset_id": adset, "name": ad_title,
                                 "media_id": plan["creative_media"].get("media_id"),
                                 "permalink": plan["creative_media"].get("permalink")},
                }})
            else:
                for creative in creatives:
                    await self.add_ad(row, adset, creative, url, image, "vo", "PAUSED")

    async def extra_ad(self, row, info, by, submit, identity, prepare=None):
        # Стабільна позначка в назві Meta відрізняє спробу від однойменних оголошень.
        group, cid = info["adset_id"], row["id"]
        raw = json.dumps([cid, group, identity], sort_keys=True, ensure_ascii=False)
        key = hashlib.sha256(raw.encode()).hexdigest()[:20]
        field = "ad_attempts." + key
        if any(item.get("attempt") == key for item in row["meta"].get("ads") or []):
            return
        name = (row.get("ad_attempts") or {}).get(key)
        if name:
            # Навіть після перезапуску не дублюємо POST із невідомим результатом.
            args = {"fields": "id,name,adset_id", "limit": 100}
            seen = set()
            while True:
                page = await self.call(cid, by, "GET", group + "/ads", args)
                matches = [item["id"] for item in page.get("data") or []
                           if item.get("id") and item.get("name") == name and item.get("adset_id", group) == group]
                if len(matches) == 1:
                    aid = matches[0]
                    break
                paging = page.get("paging") or {}
                after = (paging.get("cursors") or {}).get("after")
                if matches or not paging.get("next") or not after or after in seen:
                    raise AdsError("Результат додавання невідомий. Перевір оголошення в Ads Manager", 409)
                seen.add(after)
                args["after"] = after
        else:
            if prepare:
                await prepare()
            suffix = " · " + key
            name = info["name"][:AD_NAME_LIMIT - len(suffix)] + suffix
            await self.renew()
            await self.rows.update_one({"id": cid}, {"$set": {field: name}})
            try:
                result = await submit(name)
            except GraphRejected as exc:
                if exc.http_status < 500 and not exc.transient:
                    await self.rows.update_one({"id": cid}, {"$unset": {field: ""}})
                raise
            aid = result.get("id")
            if not aid:
                raise AdsError("Meta не підтвердила додавання оголошення", 502)
        await self.rows.update_one({"id": cid, "meta.ad_ids": {"$ne": aid}}, {
            "$push": {"meta.ad_ids": aid, "meta.ads": {**info, "id": aid, "attempt": key}},
            "$unset": {field: ""}, "$inc": {"control_version": 1},
        })

    async def add_ad(self, row, group, creative, url, image, by, status, *, extra=False):
        data = creative_data(creative, url, image)
        story = {"page_id": self.graph.page, "instagram_user_id": self.graph.instagram, "link_data": data}
        name = ad_name(creative["headline"])
        async def submit(label):
            return await self.call(row["id"], by, "POST", self.graph.account + "/ads",
                                   {"name": label, "adset_id": group, "status": status,
                                    "creative": {"object_story_spec": story}})
        if extra:
            return await self.extra_ad(row, {"adset_id": group, "name": name}, by, submit, creative)
        result = await submit(name)
        await self.rows.update_one({"id": row["id"]}, {"$push": {
            "meta.ad_ids": result["id"],
            "meta.ads": {"id": result["id"], "adset_id": group, "name": name},
        }})

    async def add_reel_ad(self, row, group, media, creative, by, status, title):
        """Оголошення з Reels: текст Meta бере з опублікованого допису."""
        cid = row["id"]
        async def call(method, path, args):
            return await self.call(cid, by, method, path, args)
        name = reel_ad_name(viewer_hook(row["plan"].get("hook"), row["plan"].get("operator_note")) or title,
                            media["permalink"])
        info = {"adset_id": group, "name": name, "media_id": media.get("media_id"), "permalink": media["permalink"]}
        async def submit(label):
            return await self.post_reel_ad(
                call, {"name": label, "adset_id": group, "status": status}, creative, title)
        try:
            await self.extra_ad(row, info, by, submit, media["permalink"],
                                prepare=lambda: self.prepare_reel_video(call, creative))
        except GraphRejected as exc:
            if exc.is_access_or_temporary():
                raise
            raise ReelsRejected(f"Meta відхилила публікацію. {exc.reason or str(exc)}", exc.status) from exc

    async def backfill_ads(self, row):
        """Кампанії до AD-011 не знають, у якій групі стоїть оголошення.

        При створенні з Reels у кожну групу йде рівно одне оголошення й у тому
        самому порядку, тому перелік відновлюється однозначно.
        """
        meta = row["meta"]
        if meta.get("ads") or len(meta.get("ad_ids") or []) != len(meta.get("adset_ids") or []):
            return
        plan, media = row["plan"], row["plan"].get("creative_media") or {}
        name = ad_name(viewer_hook(plan.get("hook"), plan.get("operator_note")) or "оголошення")
        restored = [{"id": aid, "adset_id": adset, "name": name,
                     "media_id": media.get("media_id"), "permalink": media.get("permalink")}
                    for adset, aid in zip(meta["adset_ids"], meta["ad_ids"])]
        await self.rows.update_one({"id": row["id"], "meta.ads": {"$in": [None, []]}},
                                   {"$set": {"meta.ads": restored}})

    async def second_reel(self, row, operation, url, by):
        """Другий Reels для нового оголошення: посиланням або media_id, як в AD-007."""
        cid, graph, plan = row["id"], self.graph, row["plan"]
        async def call(method, path, args):
            return await self.call(cid, by, method, path, args)
        media = operation.get("creative_media")
        if not isinstance(media, dict):
            link, media_id = operation.get("reel_url"), operation.get("media_id")
            if isinstance(link, str) and link.strip():
                media = reel_from_url(link.strip())
                if not media:
                    raise AdsError("Некоректне посилання на Reels")
                media = {**media, "why": "цей Reels обрано для другого оголошення."}
            elif isinstance(media_id, str) and media_id.strip():
                media_id = media_id.strip()
                candidate = next((item for item in await graph.recent_videos()
                                  if item["media_id"] == media_id), None)
                if not candidate:
                    raise AdsError("Такого Reels немає серед останніх відео профілю")
                media = {"media_id": media_id, "permalink": candidate["permalink"],
                         "why": "цей Reels обрано для другого оголошення."}
            else:
                raise AdsError("Для другого оголошення потрібен інший Reels: reel_url або media_id")
        used = [plan.get("creative_media") or {}] + list(row["meta"].get("ads") or [])
        if any(item.get("media_id") == media["media_id"] or item.get("permalink") == media["permalink"]
               for item in used):
            raise AdsError("Цей Reels уже стоїть у кампанії: для порівняння потрібен інший кадр")
        await graph.identity(call)
        profile = await graph.instagram_username(call) if not url else ""
        return media, reels_creative({"creative_media": media}, graph, url, profile)

    async def dismiss_operation(self, cid, request_id):
        async with self.writing():
            result = await self.rows.update_one(
                {"id": cid, "dry_run": self.graph.dry, "pending_ops.id": request_id},
                {"$pull": {"pending_ops": {"id": request_id}}},
            )
            return bool(result.modified_count)

    @staticmethod
    def check_review(row, version, operation):
        if version is None:
            return
        day = str(operation.get("review_id") or "").split(":")[0]
        if (row["status"] != "active" or row.get("control_version", 0) != version
                or row.get("last_auto_review", "") > day):
            raise AdsError("кампанію змінено після початку перевірки", 409)

    async def operate(self, cid, operation, *, by="claude", trusted=False, approval_id=None, review_version=None):
        """Бот після перевірки ролі передає approval_id або trusted для керування кампанією."""
        async with self.writing():
            row = await self.get(cid)
            if approval_id:
                if not trusted:
                    raise AdsError("Потрібне підтвердження маркетолога", 403)
                pending = next((x for x in row.get("pending_ops") or [] if x.get("id") == approval_id), None)
                if not pending:
                    raise AdsError("Запит на погодження не знайдено", 404)
                if row["status"] in ("paused", "stopped"):
                    await self.rows.update_one({"id": cid}, {"$pull": {"pending_ops": {"id": approval_id}}})
                    raise AdsError("Кампанія більше не потребує цього погодження", 409)
                operation = pending.get("operation")
                if not isinstance(operation, dict):
                    raise AdsError("Недозволена операція")
                if operation.get("review_id"):
                    # У давніх погоджень немає доказу, що стан кампанії досі той самий.
                    self.check_review(row, pending.get("review_version", -1), operation)
                if not self.graph.dry and operation.get("op") in ("extend", "set_daily_budget", "new_ad"):
                    stale = AdsError("Погодження застаріло. Підготуй правку заново.", 409)
                    if (not self.edit_snapshot or not pending.get("snapshot") or not pending.get("prepared_at")
                            or pending.get("control_version") != row.get("control_version", 0)):
                        raise stale
                    prepared_at = datetime.fromisoformat(pending["prepared_at"])
                    if not timedelta(0) <= self.clock() - prepared_at < timedelta(minutes=15):
                        raise stale
                    current = await self.edit_snapshot(self, row, [operation])
                    await self.renew()
                    if (pending["snapshot"] != current or self.clock() - prepared_at >= timedelta(minutes=15)
                            or (await self.get(cid)).get("control_version", 0) != pending["control_version"]):
                        raise stale
            op = operation.get("op")
            try:
                result = await self.change(row, operation, by, trusted, review_version=review_version)
            except AdsError as exc:
                await self.record(cid, by, str(op), operation, error=str(exc))
                raise
            if approval_id:
                await self.rows.update_one({"id": cid}, {"$pull": {"pending_ops": {"id": approval_id}}})
                if operation.get("review_id"):
                    # Погоджений крок огляду не закриває решту запитів того самого огляду.
                    current = await self.get(cid)
                    await self.rows.update_one(
                        {"id": cid}, {"$set": {"pending_ops.$[same].review_version": current.get("control_version", 0)}},
                        array_filters=[{"same.review_version": pending["review_version"],
                                        "same.operation.review_id": {
                                            "$regex": "^" + operation["review_id"].split(":")[0] + ":"}}])
            await self.record(cid, by, op, operation, result)
            return result

    async def set_status(self, call, target, status):
        try:
            result = await call("POST", target, {"status": status})
        except GraphRejected:
            raise
        except AdsError as exc:
            if exc.status != 502:
                raise
        else:
            if result.get("success") is True:
                return
        current = await call("GET", target, {"fields": "status"})
        if current.get("status") != status:
            raise AdsError("Meta не підтвердила зміну статусу", 502)

    async def check_launch_plan(self, row):
        if not row.get("activated_at") and not await self.db.task_runs.find_one(
            {"id": row.get("run_id"), "event_id": row["event_id"], "status": "draft"}, {"_id": 1}
        ):
            raise AdsError("план уже закрито або замінено", 409)

    async def change(self, row, operation, by, trusted, *, review_version=None, adset_cents=None):
        self.check_review(row, review_version, operation)
        op, cid, meta = operation.get("op"), row["id"], row["meta"]
        allowed = {"pause_ad", "pause_adset", "set_daily_budget", "extend", "new_ad", "stop_campaign", "nothing"}
        if trusted:
            allowed.update({"activate", "pause_campaign"})
        if not isinstance(op, str) or op not in allowed:
            raise AdsError("Недозволена операція")
        if row["status"] not in ("active", "paused"):
            raise AdsError("Кампанія недоступна для змін", 409)
        stopping = op in ("pause_campaign", "stop_campaign")
        event = None if stopping and trusted else await self.event(row["event_id"])
        if op == "activate" and event.get("cancelled"):
            raise AdsError("подію скасовано", 409)
        if op == "activate":
            await self.check_launch_plan(row)
        if op == "nothing":
            return {"status": row["status"]}
        if row.get("budget_pending") is not None:
            repair = trusted and op == "set_daily_budget" and money(operation.get("daily_budget")) == money(row["budget_pending"])
            if repair and row.get("budget_pending_cents") != adset_cents:
                raise AdsError("Потрібен повтор погодженого розподілу бюджету", 409)
            if not repair and op not in ("pause_campaign", "stop_campaign"):
                raise AdsError("Зміна бюджету не завершена: потрібен повтор погодженої суми", 409)
        if op == "extend":
            requested_end = operation.get("ends_at")
            try:
                end = datetime.fromisoformat(requested_end)
                if end.utcoffset() is None:
                    raise ValueError
                ends_at = end.astimezone(KYIV).isoformat()
            except (TypeError, ValueError, OverflowError):
                raise AdsError("Укажіть ends_at у форматі ISO 8601 з часовим поясом") from None
        if row.get("ends_at_pending") and op not in ("extend", "pause_campaign", "stop_campaign"):
            raise AdsError("Продовження не завершене: погодьте дату завершення", 409)
        increasing = False
        if op == "set_daily_budget":
            daily = money(operation.get("daily_budget"))
            if not daily:
                raise AdsError("Денний бюджет має бути додатним")
            increasing = daily > money(row["daily_budget"])
            if increasing:
                await self.limits(row, event, daily, by)
        if op == "extend":
            if end <= datetime.fromisoformat(row["ends_at"]):
                raise AdsError("Нова дата завершення має бути пізнішою за поточну")
            if not meta["adset_ids"]:
                raise AdsError("У кампанії немає груп оголошень для продовження", 409)
            await self.limits({**row, "ends_at": ends_at}, event, row["daily_budget"], by)
        reel = None
        if op == "new_ad":
            if operation.get("adset_id") not in meta["adset_ids"]:
                raise AdsError("Група не належить кампанії")
            url = landing_url(event) if campaign_destination(row) == "link" else None
            if "creative_media" in row["plan"]:
                # Текст лишається з допису, тому для другого оголошення потрібен інший Reels.
                media, reel = await self.second_reel(row, operation, url, by)
                operation = {**operation, "creative_media": media}
            else:
                creative_data(operation.get("creative"), url, meta["image_hash"])
        safe_stop = False
        if op == "stop_campaign" and not trusted:
            state = self.fill_state(event)
            safe_stop = state["fill_percent"] >= 80 or state["days_left"] == 1
        if not trusted and (increasing or op in ("extend", "new_ad") or (op == "stop_campaign" and not safe_stop)):
            if row["status"] != "active":
                raise AdsError("Погодження можна запитати лише для активної кампанії", 409)
            if op == "extend":
                operation = {**operation, "ends_at": ends_at}
            # op пройшов перевірку на початку change, зберігаємо його явно.
            pending = {"id": uuid.uuid4().hex, "operation": {**operation, "op": op}}
            if not self.graph.dry and op in ("extend", "set_daily_budget", "new_ad"):
                if not self.edit_snapshot:
                    raise AdsError("Не вдалося звірити групи перед погодженням.", 409)
                pending.update(snapshot=await self.edit_snapshot(self, row, [operation]),
                               control_version=row.get("control_version", 0), prepared_at=self.clock().isoformat())
            if review_version is not None:
                pending["review_version"] = review_version
            await self.rows.update_one({"id": cid}, {"$push": {"pending_ops": pending}})
            result = {"status": "pending", "request_id": pending["id"]}
            if op == "extend":
                return {**result, "ends_at": ends_at}
            title = html.escape(event.get("title") or event["id"])
            ask = APPROVAL_ASKS.get(op, "погодити правку реклами для «{title}»?").format(title=title)
            if op == "set_daily_budget":
                ask = f"підняти денний бюджет реклами «{title}» з {row['daily_budget']:g} до {daily:g} ₴?"
            why = html.escape(str(operation.get("why", "")))
            message = ask + ("\n" + why if why else "")
            if not self.graph.dry:
                markup = self.approval(pending["id"], APPROVAL_BUTTONS.get(op, "погодити")) if self.approval else None
                await self.notify("marketer", message, markup)
            return result
        async def call(method, path, args):
            return await self.call(cid, by, method, path, args)
        # Ручна зміна скасовує весь огляд. Автоматична скасовує лише старші огляди,
        # щоб усі кроки одного дня могли завершитися під тим самим погодженням.
        revision = {"$inc": {"control_version": 1}} if review_version is None else {}
        auto_day = ({"last_auto_review": operation["review_id"].split(":")[0]}
                    if review_version is not None else {})
        status = row["status"]
        if op == "activate":
            retry = row.get("activation_pending")
            if status != "active" or retry:
                current = "PAUSED"
                if retry:
                    current = (await call("GET", meta["campaign_id"], {"fields": "status"})).get("status")
                    if current not in ("ACTIVE", "PAUSED"):
                        raise AdsError("Meta не підтвердила стан кампанії. Запуск не повторюю", 502)
                watch = row.get("delivery_watch") or {}
                activation = {"status": "active", "activation_pending": True}
                if not retry:
                    activation["pending_ops"] = []
                if not watch or (not retry and not watch.get("done")):
                    activation["delivery_watch"] = {"since": self.clock().isoformat(),
                                                    "rejected": watch.get("rejected", [])}
                if current == "PAUSED":
                    await self.limits(row, event, row["daily_budget"], by)
                    if not retry and not row.get("activated_at"):
                        for target in meta["adset_ids"] + meta["ad_ids"]:
                            if target not in row.get("paused_targets", []):
                                await self.set_status(call, target, "ACTIVE")
                    await self.renew()
                    if (await self.event(row["event_id"])).get("cancelled"):
                        raise AdsError("подію скасовано", 409)
                    await self.check_launch_plan(row)
                    # До останнього запиту зберігаємо і резерв, і нагляд на випадок обриву.
                    await self.rows.update_one({"id": cid}, {"$set": activation, **revision})
                    await self.set_status(call, meta["campaign_id"], "ACTIVE")
                else:
                    # Відновлюємо нагляд і для незавершених запусків зі старої версії.
                    if not watch:
                        await self.rows.update_one({"id": cid}, {"$set": activation})
                await self.rows.update_one({"id": cid}, {"$set": {
                    "started_at": row.get("started_at") or row.get("activated_at") or self.clock().isoformat(),
                    "activated_at": self.clock().isoformat(), "activation_pending": False}})
                status = "active"
        elif op in ("stop_campaign", "pause_campaign"):
            status = "stopped" if op == "stop_campaign" else "paused"
            try:
                await self.set_status(call, meta["campaign_id"], "PAUSED")
            except GraphRejected as exc:
                if exc.subcode != META_ARCHIVED_SUBCODE:
                    raise
                status = "stopped"
            fields = {"status": status, "activation_pending": False, "pending_ops": [], **auto_day}
            if status == "stopped" and (by == "auto" or (row.get("auto_stop") or {}).get("warned")):
                fields["auto_stop.confirmed"] = True
            await self.rows.update_one({"id": cid}, {"$set": fields, **revision})
        elif op in ("pause_ad", "pause_adset"):
            key = "ad_id" if op == "pause_ad" else "adset_id"
            target = operation.get(key)
            if target not in meta[key + "s"]:
                raise AdsError("Оголошення або група не належить кампанії")
            await self.set_status(call, target, "PAUSED")
            await self.rows.update_one({"id": cid}, {
                "$addToSet": {"paused_targets": target}, **({"$set": auto_day} if auto_day else revision),
            })
        elif op == "set_daily_budget":
            amounts = split_budget(daily, len(meta["adset_ids"]))
            if adset_cents is not None:
                if (not trusted or len(adset_cents) != len(amounts) or sum(adset_cents) != sum(amounts)
                        or any(type(n) is not int or n <= 0 for n in adset_cents)):
                    raise AdsError("Некоректний розподіл бюджету груп")
                amounts = adset_cents
            update = {"daily_budget": float(daily), "adset_cents": amounts, **auto_day}
            await self.renew()
            await self.rows.update_one({"id": cid}, {"$set": {"budget_pending": float(daily),
                                                                  "budget_pending_cents": adset_cents}})
            previous = row.get("adset_cents") or split_budget(row["daily_budget"], len(amounts))
            # Спочатку зменшення, щоб під час перерозподілу не перевищити резерв.
            changes = sorted(zip(meta["adset_ids"], amounts, previous), key=lambda item: item[1] > item[2])
            for target, amount, old in changes:
                if adset_cents is not None and amount == old:
                    continue
                result = await call("POST", target, {"daily_budget": amount})
                if result.get("success") is not True:
                    actual = await call("GET", target, {"fields": "daily_budget"})
                    if str(actual.get("daily_budget")) != str(amount):
                        raise AdsError("Meta не підтвердила бюджет групи", 502)
            await self.rows.update_one({"id": cid}, {
                "$set": update, "$unset": {"budget_pending": "", "budget_pending_cents": ""}, **revision,
                "$pull": {"pending_ops": {"operation.op": "set_daily_budget"}},
            })
        elif op == "extend":
            # До підтвердження всіх груп зберігаємо найдальшу дату, яку Meta могла прийняти.
            reserved_end = max(end, datetime.fromisoformat(row.get("ends_at_pending") or row["ends_at"]))
            await self.renew()
            await self.rows.update_one({"id": cid}, {"$set": {"ends_at_pending": reserved_end.astimezone(KYIV).isoformat()}})
            for target in meta["adset_ids"]:
                result = await call("POST", target, {"end_time": ends_at})
                if result.get("success") is not True:
                    raise AdsError("Meta не підтвердила зміну дати завершення", 502)
            await self.rows.update_one({"id": cid}, {
                "$set": {"ends_at": ends_at},
                "$unset": {"ends_at_pending": ""}, **revision,
                "$pull": {"pending_ops": {"operation.op": "extend", "operation.ends_at": ends_at}},
            })
            return {"status": status, "op": op, "ends_at": ends_at}
        elif op == "new_ad":
            await self.graph.identity(call)
            ad_status = "ACTIVE" if row.get("activated_at") else "PAUSED"
            if reel is not None:
                await self.backfill_ads(row)
                await self.add_reel_ad(row, operation["adset_id"], operation["creative_media"], reel,
                                       by, ad_status, event.get("title") or event["id"])
            else:
                await self.add_ad(row, operation["adset_id"], operation["creative"], url,
                                  meta["image_hash"], by, ad_status, extra=True)
        if op in ("pause_ad", "pause_adset") and not trusted:
            message = f"реклама для «{html.escape(event.get('title') or event['id'])}»: {op}. " + html.escape(str(operation.get("why", "")))
            delivered = False if self.graph.dry else await self.notify("marketer", message)
            await self.record(cid, "auto", "notify", {"recipient": "marketer", "message": message},
                              {"dry_run": self.graph.dry, "delivered": delivered})
        return {"status": status, "op": op}
