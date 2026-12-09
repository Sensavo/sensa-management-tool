import asyncio
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import httpx
import pytest


@pytest.fixture
def server(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://127.0.0.1:27017")
    monkeypatch.setenv("DB_NAME", "poriadok_qa")
    monkeypatch.setattr("dotenv.load_dotenv", lambda *args: None)
    from backend import server

    monkeypatch.setattr(server, "PORIADOK_ACCESS_CODE", "")
    monkeypatch.setattr(server, "ALTEGIO_PARTNER_TOKEN", "partner-test-secret")
    monkeypatch.setattr(server, "ALTEGIO_USER_TOKEN", "user-test-secret")
    monkeypatch.setattr(server, "ALTEGIO_PUSH_USER_TOKEN", "user-test-secret")
    monkeypatch.setattr(server, "TELEGRAM_BOT_TOKEN", "123:primary-test-secret")
    monkeypatch.setenv("META_ACCESS_TOKEN", "meta-test-secret")
    monkeypatch.setenv("META_AD_ACCOUNT_ID", "1234")
    monkeypatch.setenv("META_API_VERSION", "v25.0")
    monkeypatch.setenv("ADS_DRY_RUN", "1")
    for name in ("ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "OPENAI_API_KEY", "OPENAI_BASE_URL",
                 "EMERGENT_LLM_KEY", "TELEGRAM_ACCESS_ALERT_BOT_TOKEN", "TELEGRAM_ACCESS_ALERT_CHAT_ID"):
        monkeypatch.delenv(name, raising=False)

    async def reject_network(*args, **kwargs):
        pytest.fail("Спроба зовнішнього HTTP-запиту")

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", reject_network)
    monkeypatch.setattr(server, "HTTPSConnection", lambda *args, **kwargs: pytest.fail("Спроба звернутися до Telegram"))
    return server


@pytest.mark.parametrize(
    ("failed", "key", "reason", "message"),
    [
        (None, None, None, None),
        ("altegio_user", "altegio", "access_denied", "доступ до записів"),
        ("altegio_partner", "altegio", "access_denied", "доступ до записів"),
        ("altegio_push", "altegio_push", "access_denied", "окремий доступ для запису"),
        ("meta_token", "meta", "access_denied", "Ads Manager"),
        ("meta_billing", "meta", "billing", "погаси заборгованість"),
        ("telegram", "telegram", "access_denied", "BotFather"),
        ("anthropic", "anthropic", "access_denied", "кабінеті Anthropic"),
        ("emergent", "openai", "access_denied", "кабінеті OpenAI"),
        ("openai", "openai", "access_denied", "кабінеті OpenAI"),
    ],
)
def test_access_check_and_endpoint(server, monkeypatch, caplog, failed, key, reason, message):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "anthropic-test-secret")
    monkeypatch.setenv("OPENAI_API_KEY", "openai-test-secret")
    if failed == "emergent":
        monkeypatch.setenv("EMERGENT_LLM_KEY", "emergent-test-secret")
    monkeypatch.setattr(server, "ALTEGIO_PUSH_USER_TOKEN", "push-test-secret")
    requests = []
    telegram_methods = []

    def api(request):
        requests.append(request)
        assert request.method == "GET"
        if request.url.host == "api.alteg.io":
            auth = request.headers["Authorization"]
            assert auth.startswith("Bearer partner-test-secret, User ")
            assert request.headers["Accept"] == "application/vnd.api.v2+json"
            assert request.url.path == f"/api/v1/records/{server.ALTEGIO_COMPANY_ID}"
            assert request.url.params["count"] == "1"
            if failed == "altegio_partner" or failed == "altegio_user" and auth.endswith("User user-test-secret"):
                return httpx.Response(401, json={"message": auth})
            if failed == "altegio_push" and auth.endswith("User push-test-secret"):
                return httpx.Response(401, json={"message": auth})
            return httpx.Response(200, json={"success": True, "data": []})
        if request.url.host == "graph.facebook.com":
            assert request.url.path == "/v25.0/act_1234"
            assert request.url.params["fields"] == "account_status,disable_reason"
            assert request.headers["Authorization"] == "Bearer meta-test-secret"
            if failed == "meta_token":
                return httpx.Response(400, json={"error": {"code": 190, "message": "meta-test-secret"}})
            state = {"account_status": 3, "disable_reason": 0} if failed == "meta_billing" else {
                "account_status": 1, "disable_reason": 0,
            }
            return httpx.Response(200, json=state)
        if request.url.host == "api.anthropic.com":
            assert request.url.path == "/v1/models/claude-opus-5-5"
            assert request.headers["x-api-key"] == "anthropic-test-secret"
            return httpx.Response(401) if failed == "anthropic" else httpx.Response(200, json={"id": "claude-opus-5-5"})
        assert request.url.host == "api.openai.com"
        assert request.url.path == "/v1/models/gpt-4o"
        expected_key = "emergent-test-secret" if failed == "emergent" else "openai-test-secret"
        assert request.headers["Authorization"] == f"Bearer {expected_key}"
        return httpx.Response(401) if failed in ("emergent", "openai") else httpx.Response(200, json={"id": "gpt-4o"})

    class TelegramConnection:
        def __init__(self, host, **kwargs):
            assert host == "api.telegram.org"

        def request(self, verb, path, body=None, headers=None):
            bot, method = path.removeprefix("/bot").split("/")
            assert (verb, method) in {("GET", "getMe"), ("POST", "sendMessage")}
            telegram_methods.append((bot, method, json.loads(body) if body else None))
            self.status = 401 if failed == "telegram" and bot == server.TELEGRAM_BOT_TOKEN else 200

        def getresponse(self):
            return SimpleNamespace(status=self.status, read=lambda: b'{"ok": true}')

        def close(self):
            pass

    real_client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: real_client(transport=httpx.MockTransport(api), **kw))
    monkeypatch.setattr(server, "HTTPSConnection", TelegramConnection)
    monkeypatch.setenv("TELEGRAM_ACCESS_ALERT_BOT_TOKEN", "234:backup-test-secret")
    monkeypatch.setenv("TELEGRAM_ACCESS_ALERT_CHAT_ID", "42")
    setting = AsyncMock(return_value=None if failed == "telegram" else {"telegram_chat_id": 15})
    monkeypatch.setattr(server, "_telegram_send_setting", setting)
    health = MemoryHealth()
    monkeypatch.setattr(server, "db", SimpleNamespace(access_health=health))

    async def run():
        async with real_client(transport=httpx.ASGITransport(app=server.app), base_url="http://qa.local") as app:
            pending = await app.get("/api/health/access")
            assert pending.json() == {"status": "pending", "checked_at": None, "checks": {}}
            await server._run_access_check()
            await server._run_access_check()  # An immediate restart must not recheck or send again.
            response = await app.get("/api/health/access")
            assert response.status_code == 200
            return response.json()

    snapshot = asyncio.run(run())
    assert len(requests) == 5
    assert {item[1] for item in telegram_methods} == ({"getMe", "sendMessage"} if failed else {"getMe"})
    assert len(telegram_methods) == (2 if failed else 1)
    assert "test-secret" not in str(snapshot) + caplog.text
    if not failed:
        assert snapshot["status"] == "ok"
        return
    assert snapshot["status"] == "error"
    assert snapshot["checks"][key]["reason"] == reason
    assert snapshot["checks"][key]["alerted_at"] == snapshot["checked_at"]
    token, _, payload = telegram_methods[1]
    assert token == ("234:backup-test-secret" if failed == "telegram" else server.TELEGRAM_BOT_TOKEN)
    assert payload["chat_id"] == ("42" if failed == "telegram" else 15)
    if failed == "telegram":
        setting.assert_not_awaited()
    assert "збій помітно з" in payload["text"]
    assert message in payload["text"]
    for secret in ("test-secret", "OPS-001", "_TOKEN", "_API_KEY"):
        assert secret not in payload["text"]
    if failed == "meta_billing":
        assert snapshot["checks"]["meta"]["http_status"] == 200
        assert snapshot["checks"]["meta"]["account_status"] == 3


@pytest.mark.parametrize("primary_chat_id", [None, 15])
def test_uses_dedicated_backup_when_primary_cannot_send(server, monkeypatch, primary_chat_id):
    backup_token = "234:backup-test-secret"
    monkeypatch.setenv("TELEGRAM_ACCESS_ALERT_BOT_TOKEN", backup_token)
    monkeypatch.setenv("TELEGRAM_ACCESS_ALERT_CHAT_ID", "42")
    monkeypatch.setattr(
        server, "_telegram_send_setting", AsyncMock(return_value={"telegram_chat_id": primary_chat_id}),
    )
    calls = []

    def send(token, method, payload):
        calls.append((token, method, payload))
        return server._access_result(403) if token == server.TELEGRAM_BOT_TOKEN else server._access_result(200, ok=True)

    monkeypatch.setattr(server, "_telegram_access_request", send)
    assert asyncio.run(server._send_access_alert("Сповіщення", primary_ok=True))
    expected = [(backup_token, "sendMessage", {"chat_id": "42", "text": "Сповіщення"})]
    if primary_chat_id:
        expected.insert(0, (server.TELEGRAM_BOT_TOKEN, "sendMessage", {"chat_id": primary_chat_id, "text": "Сповіщення"}))
    assert calls == expected


def test_does_not_reuse_failed_primary_token_as_backup(server, monkeypatch):
    monkeypatch.setenv("TELEGRAM_ACCESS_ALERT_BOT_TOKEN", server.TELEGRAM_BOT_TOKEN)
    monkeypatch.setenv("TELEGRAM_ACCESS_ALERT_CHAT_ID", "42")
    send = Mock()
    monkeypatch.setattr(server, "_telegram_access_request", send)
    assert not asyncio.run(server._send_access_alert("Сповіщення", primary_ok=False))
    send.assert_not_called()


class MemoryHealth:
    def __init__(self):
        self.snapshot = {}

    async def find_one(self, *_args):
        return deepcopy(self.snapshot)

    async def update_one(self, _filter, update, **_kwargs):
        for field, value in update["$set"].items():
            target = self.snapshot
            *parents, key = field.split(".")
            for key_part in parents:
                target = target[key_part]
            target[key] = deepcopy(value)


def test_daily_schedule_weekly_reminder_and_recurrence(server, monkeypatch):
    class Clock(datetime):
        value = datetime(2026, 12, 9, 10, tzinfo=timezone.utc)

        @classmethod
        def now(cls, tz):
            return cls.value.astimezone(tz)

    monkeypatch.setattr(server, "datetime", Clock)
    health = MemoryHealth()
    monkeypatch.setattr(server, "db", SimpleNamespace(access_health=health))
    result = server._access_result(401)

    async def check():
        return {"altegio": dict(result), "telegram": server._access_result(200, ok=True)}

    collect = AsyncMock(side_effect=check)
    deliver = AsyncMock(return_value=True)
    monkeypatch.setattr(server, "_collect_access_checks", collect)
    monkeypatch.setattr(server, "_send_access_alert", deliver)

    async def run():
        start = Clock.value
        assert await server._run_access_check() == 86400
        Clock.value = start + timedelta(hours=23)
        assert await server._run_access_check() == 3600
        assert collect.await_count == 1
        for day in range(1, 8):
            Clock.value = start + timedelta(days=day)
            await server._run_access_check()
            assert deliver.await_count == (1 if day < 7 else 2)
        assert collect.await_count == 8
        assert health.snapshot["checks"]["altegio"]["failed_since"] == start.isoformat()
        result.update(server._access_result(200, ok=True))
        Clock.value += timedelta(days=1)
        await server._run_access_check()
        assert health.snapshot["status"] == "ok"
        assert "failed_since" not in health.snapshot["checks"]["altegio"]
        assert deliver.await_count == 2
        result.update(server._access_result(401))
        Clock.value += timedelta(days=1)
        await server._run_access_check()
        assert deliver.await_count == 3
        assert health.snapshot["checks"]["altegio"]["failed_since"] == Clock.value.isoformat()

    asyncio.run(run())


def test_retries_undelivered_alert_without_running_the_daily_check_again(server, monkeypatch):
    health = MemoryHealth()
    monkeypatch.setattr(server, "db", SimpleNamespace(access_health=health))
    monkeypatch.setattr(server, "_telegram_send_setting", AsyncMock(return_value={"telegram_chat_id": 15}))
    collect = AsyncMock(return_value={"telegram": server._access_result(401)})
    monkeypatch.setattr(server, "_collect_access_checks", collect)

    async def run():
        delay = await server._run_access_check()
        assert delay == 15 * 60
        assert health.snapshot["status"] == "error"
        assert health.snapshot["checks"]["telegram"]["alerted_at"] is None
        detected = health.snapshot["checked_at"]

        monkeypatch.setenv("TELEGRAM_ACCESS_ALERT_BOT_TOKEN", "234:backup-test-secret")
        deliveries = []

        def send(token, method, payload):
            deliveries.append((token, method))
            return server._access_result(200, ok=True)

        monkeypatch.setattr(server, "_telegram_access_request", send)
        await server._run_access_check()
        await server._run_access_check()
        assert collect.await_count == 1
        assert deliveries == [("234:backup-test-secret", "sendMessage")]
        assert health.snapshot["checks"]["telegram"]["failed_since"] == detected
        assert health.snapshot["checks"]["telegram"]["alerted_at"]

    asyncio.run(run())


def test_telegram_http_uses_getme_without_exposing_bot_url(server, monkeypatch, caplog):
    token = server.TELEGRAM_BOT_TOKEN
    request = []

    class Connection:
        def __init__(self, host, **kwargs):
            assert host == "api.telegram.org"

        def request(self, *args, **kwargs):
            request.append(args)

        def getresponse(self):
            return SimpleNamespace(status=200, read=lambda: json.dumps({"ok": True, "result": {"id": 123}}).encode())

        def close(self):
            pass

    monkeypatch.setattr(server, "HTTPSConnection", Connection)
    assert server._telegram_access_request(token, "getMe") == server._access_result(200, ok=True)
    assert request == [("GET", f"/bot{token}/getMe")]
    with caplog.at_level("INFO", logger="httpx"):
        server.logging.getLogger("httpx").info("HTTP Request: GET https://api.telegram.org/bot%s/getMe", token)
    assert token not in caplog.text
    assert "[приховано]" in caplog.text
