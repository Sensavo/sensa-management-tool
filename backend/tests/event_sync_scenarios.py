"""EV005_QA=1 python -m backend.tests.event_sync_scenarios [seed [count]].

Two independent ASGI processes. Only the test app exposes a deterministic clock
tick for the real worker and an injection point for an old import.
"""
import concurrent.futures
import os
import random
import signal
import subprocess
import sys
import time
from collections import Counter

import requests
from pymongo import MongoClient
from backend.tests.test_event_sync_qa import DAY, URI, Remote, configure, sample

KEY = "ev005-random"
PORTS = (18511, 18512)


def serve(port, a, g):
    import logging
    import uvicorn
    from backend import server as s

    configure(s, a, g)
    logging.getLogger("httpx").setLevel(logging.ERROR)
    os.environ["EVENT_SYNC_MODE"] = "on"

    @s.app.get("/qa/ping")
    async def ping():
        return os.getpid()

    @s.app.post("/qa/step")
    async def step():
        return await s.event_sync.step(s, KEY, force=True)

    @s.app.post("/qa/import")
    async def old(request: s.Request):
        await s._sync_altegio_events_to_local(await request.json())
        return True

    uvicorn.run(s.app, host="127.0.0.1", port=int(port), lifespan="off", log_level="error")


class Lab:
    def __init__(self):
        self.a, self.g = Remote(), Remote(True)
        self.mongo = MongoClient(URI, serverSelectionTimeoutMS=1500)
        self.db = self.mongo.poriadok_qa
        self.servers = {}
        self.pool = concurrent.futures.ThreadPoolExecutor(2)
        self.stats = Counter()

    def boot(self, i):
        self.servers[i] = subprocess.Popen([
            sys.executable, "-m", "backend.tests.event_sync_scenarios", "serve",
            str(PORTS[i]), self.a.url, self.g.url])
        for _ in range(150):
            try:
                assert self.call(i, "/qa/ping", "get") == self.servers[i].pid
                return
            except requests.ConnectionError:
                time.sleep(.08)
        raise RuntimeError("ASGI server failed to start")

    def close(self):
        for proc in self.servers.values():
            if proc.poll() is None:
                proc.terminate()
            proc.wait(timeout=10)
        self.pool.shutdown()
        self.a.close()
        self.g.close()
        self.db.events.delete_one({"id": KEY})
        self.mongo.close()

    def call(self, i, path="/qa/step", method="post", body=None, status=200):
        url = f"http://127.0.0.1:{PORTS[i]}{path}"
        res = requests.request(method, url, json=body, timeout=8)
        assert res.status_code == status, (path, res.status_code, res.text[:200])
        return res.json()

    def local(self):
        return self.db.events.find_one({"id": KEY})

    def check(self, spots, deleted=False):
        doc = self.local()
        assert len(self.a.rows) <= 1 and len(self.g.rows) <= 1
        assert len([x for x in self.a.history if x[0] == "POST"]) <= 1
        assert len([x for x in self.g.history if x[0] == "POST"]) <= 1
        if deleted:
            assert doc is None and not self.a.rows and not self.g.rows
            return
        assert doc and doc["spots"] == spots
        assert doc["sync_status"] == "synced" and not doc["sync_queue"]
        assert len(self.a.rows) == len(self.g.rows) == 1
        a = self.a.rows[doc["altegio_id"]]
        g = self.g.rows[doc["google_calendar_id"]]
        assert a["capacity"] == spots and f"місць: {spots}" in g["description"]
        assert doc["version"] == 5 and a["comment"] == doc["title"] == g["summary"]
        assert str(a["service_id"]) == str(doc["altegio_service_id"])
        assert a["date"][:10] == doc["date"] == g["start"]["dateTime"][:10]
        assert a["date"][11:16] == doc["start_time"] == g["start"]["dateTime"][11:16]
        ordered = [x[2]["capacity"] for x in self.a.history if x[0] != "DELETE"]
        assert ordered == sorted(ordered), ordered

    def flush(self, rng):
        for _ in range(24):
            doc = self.local()
            if not doc or not doc["sync_queue"]:
                return
            assert doc["sync_status"] in ("pending", "action")
            if doc["sync_status"] == "action":
                assert doc["sync_message"] and not doc.get("sync_confirmation_required")
                self.call(0, f"/api/events/{KEY}/retry-sync")
            self.call(rng.randrange(2))
        raise AssertionError("queue did not drain")

    def run(self, seed, kill=False):
        rng = random.Random(seed)
        self.a.reset()
        self.g.reset()
        self.db.events.delete_one({"id": KEY})
        self.db.events.insert_one(sample(KEY, False, False))
        ev, push = "/api/events/" + KEY, f"/api/altegio/event/{KEY}/push"
        i = rng.randrange(2)
        self.call(i, push)
        self.call(1-i, f"/api/calendar/events/{KEY}/export")
        if kill:
            self.a.faults["POST"] = [.45]
            pending = self.pool.submit(self.call, i)
            assert self.a.written.wait(4)
            proc = self.servers[i]
            os.kill(proc.pid, signal.SIGKILL)
            assert proc.wait() == -signal.SIGKILL
            self.stats["sigkill"] += 1
            self.db.job_locks.update_one({"_id": "job:event_sync:" + KEY}, {"$unset": {"expires_at": ""}})
            self.call(1-i)
            self.boot(i)
            assert pending.exception()
        else:
            fault = rng.choice(["drop", "after500", 429, 401, "partial", "slow", 503, None])
            self.stats[str(fault)] += 1
            if fault in ("partial", 503):
                self.a.faults["GET"] = [fault]
            elif fault == "slow":
                self.a.faults["POST"] = [.025]
            else:
                self.a.faults["POST"] = [fault]
            self.g.faults["POST"] = [rng.choice(["drop", 503, None, None])]
        spots = 10
        actions = ["edit", "race", "import", "push", "edit", "step"]
        rng.shuffle(actions)
        for action in actions:
            i = rng.randrange(2)
            if action == "race":
                pending = self.pool.submit(self.call, 1-i)
                self.call(i)
                pending.result()
            elif action == "edit":
                version = self.local()["version"]
                spots += rng.randint(1, 4)
                self.call(i, ev, "put", {"spots": spots, "version": version})
                conflict = self.call(1-i, ev, "put", {"spots": 2, "version": version}, 409)
                assert conflict["detail"]["current"]["spots"] == spots
            elif action == "import":
                rows = [dict(row, capacity=1) for row in self.a.rows.values()]
                self.call(i, "/qa/import", body=rows)
            elif action == "push":
                self.call(i, push)
            else:
                self.call(i)
            assert self.local()["spots"] == spots
            assert len(self.a.rows) <= 1 and len(self.g.rows) <= 1
        self.flush(random.Random(seed + 1000000))
        self.check(spots)
        view = self.call(i, ev, "get")
        assert view["sync_status"] == "synced" and view["version"] == 5 and "sync_queue" not in view
        if rng.randrange(3) == 0:
            self.a.records = [{"id": 1, "activity_id": self.local()["altegio_id"], "paid_full": 1}]
            self.call(i, ev, "delete", status=409)
            assert self.a.rows and self.g.rows and not self.local().get("cancelled")
            self.call(1-i, ev + "?manager_confirmed_cancellation=true", "delete")
            self.a.faults["DELETE"] = [rng.choice(["drop", None])]
            self.flush(random.Random(seed + 2000000))
            self.check(spots, True)
            self.stats["paid_delete"] += 1


def main():
    if os.getenv("EV005_QA") != "1" or URI != "mongodb://127.0.0.1:27505" or os.environ["DB_NAME"] != "poriadok_qa":
        raise SystemExit("dedicated local MongoDB required")
    if sys.argv[1:2] == ["serve"]:
        return serve(*sys.argv[2:])
    seed = int(sys.argv[1]) if len(sys.argv) > 1 else 5005000
    count = int(sys.argv[2]) if len(sys.argv) > 2 else 1000
    lab = Lab()
    try:
        lab.boot(0)
        lab.boot(1)
        for n in range(count):
            try:
                lab.run(seed+n, kill=n % 200 == 0)
            except Exception:
                print("FAILED seed", seed+n, flush=True)
                raise
            if (n+1) % 100 == 0 or n+1 == count:
                print("passed", n+1, "seeds", seed, seed+n, dict(lab.stats), flush=True)
    finally:
        lab.close()


if __name__ == "__main__":
    main()
