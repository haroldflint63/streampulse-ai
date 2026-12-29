"""The render queue, in Redis.

A worker does not own a job, it rents it. The lease lasts a few seconds and the worker keeps renewing
it. If the worker dies, the lease runs out and another worker takes the job. Every step that moves a
job is one Lua script, so two workers can never both win.

Each lease has a new number. A worker that froze and came back still has the old number, so its
result is refused. Without that, a slow worker could overwrite the work of the one that replaced it.
"""

import hashlib
import json
import random
import time
import uuid
from dataclasses import dataclass
from typing import Any, cast

import redis

PRIORITIES = {"high": 0, "normal": 1, "low": 2}
FINAL = ("done", "failed", "cancelled")
KEEP_JOBS_S = 7 * 24 * 3600

# KEYS: ready delayed leases. ARGV: now lease worker prefix
CLAIM = """
for _, id in ipairs(redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1], 'LIMIT', 0, 100)) do
  redis.call('ZREM', KEYS[2], id)
  local rank = redis.call('HGET', ARGV[4] .. ':job:' .. id, 'rank')
  if rank then redis.call('ZADD', KEYS[1], rank, id) end
end
while true do
  local popped = redis.call('ZPOPMIN', KEYS[1])
  if #popped == 0 then return false end
  local key = ARGV[4] .. ':job:' .. popped[1]
  if redis.call('HGET', key, 'state') == 'queued' then
    local fence = redis.call('HINCRBY', key, 'fence', 1)
    redis.call('HINCRBY', key, 'attempts', 1)
    redis.call('HSET', key, 'state', 'running', 'worker', ARGV[3], 'started', ARGV[1],
               'progress', '0', 'error', '')
    redis.call('ZADD', KEYS[3], ARGV[1] + ARGV[2], popped[1])
    return {popped[1], fence}
  end
end
"""

# KEYS: job leases. ARGV: fence until id progress note
RENEW = """
if redis.call('HGET', KEYS[1], 'fence') ~= ARGV[1]
   or redis.call('HGET', KEYS[1], 'state') ~= 'running' then return 'lost' end
redis.call('ZADD', KEYS[2], ARGV[2], ARGV[3])
redis.call('HSET', KEYS[1], 'progress', ARGV[4], 'note', ARGV[5])
return redis.call('HGET', KEYS[1], 'cancel') == '1' and 'cancel' or 'ok'
"""

# KEYS: job leases delayed dead. ARGV: fence id state now error result retry_at ttl
FINISH = """
if redis.call('HGET', KEYS[1], 'fence') ~= ARGV[1]
   or redis.call('HGET', KEYS[1], 'state') ~= 'running' then return 0 end
redis.call('ZREM', KEYS[2], ARGV[2])
redis.call('HSET', KEYS[1], 'state', ARGV[3], 'error', ARGV[5], 'worker', '')
if ARGV[3] == 'queued' then
  redis.call('ZADD', KEYS[3], ARGV[7], ARGV[2])
else
  redis.call('HSET', KEYS[1], 'finished', ARGV[4], 'result', ARGV[6])
  if ARGV[3] == 'done' then redis.call('HSET', KEYS[1], 'progress', '1') end
  if ARGV[3] == 'failed' then redis.call('LPUSH', KEYS[4], ARGV[2]) redis.call('LTRIM', KEYS[4], 0, 499) end
  redis.call('EXPIRE', KEYS[1], ARGV[8])
end
return 1
"""

# KEYS: leases ready dead. ARGV: now prefix limit
RECOVER = """
local moved = {}
for _, id in ipairs(redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 50)) do
  redis.call('ZREM', KEYS[1], id)
  local key = ARGV[2] .. ':job:' .. id
  local job = redis.call('HMGET', key, 'state', 'attempts', 'rank', 'worker', 'max_attempts')
  if job[1] == 'running' then
    redis.call('HINCRBY', key, 'fence', 1)
    if tonumber(job[2]) >= tonumber(job[5]) then
      redis.call('HSET', key, 'state', 'failed', 'finished', ARGV[1], 'worker', '',
                 'error', 'The worker stopped every time it tried this job.')
      redis.call('LPUSH', KEYS[3], id)
      table.insert(moved, {id, job[4] or '', 'failed'})
    else
      redis.call('HSET', key, 'state', 'queued', 'worker', '', 'progress', '0',
                 'error', 'The worker stopped. Waiting for another.')
      redis.call('ZADD', KEYS[2], job[3], id)
      table.insert(moved, {id, job[4] or '', 'queued'})
    end
  end
end
return moved
"""


class QueueFull(Exception):
    pass


@dataclass(frozen=True)
class Lease:
    id: str
    fence: int
    op: str
    params: dict[str, Any]
    attempts: int
    max_attempts: int
    key: str


def job_key(op: str, params: dict[str, Any]) -> str:
    """The same work always has the same key, so asking twice does it once."""
    body = json.dumps([op, params], sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(body.encode()).hexdigest()[:32]


class Queue:
    def __init__(self, url: str, prefix: str = "media", lease_s: float = 15) -> None:
        self.r: redis.Redis = redis.Redis.from_url(
            url,
            decode_responses=True,
            health_check_interval=15,
            socket_timeout=10,
            retry_on_timeout=True,
        )
        self.p, self.lease_s = prefix, lease_s
        self._claim = self.r.register_script(CLAIM)
        self._renew = self.r.register_script(RENEW)
        self._finish = self.r.register_script(FINISH)
        self._recover = self.r.register_script(RECOVER)

    def k(self, *parts: str) -> str:
        return ":".join((self.p, *parts))

    # ---- asking for work -------------------------------------------------------------------------

    def submit(
        self,
        op: str,
        params: dict[str, Any],
        *,
        priority: str = "normal",
        run_at: float = 0,
        max_attempts: int = 3,
        limit: int = 0,
        seconds: float = 0,
    ) -> tuple[dict[str, Any], bool]:
        """Adds a job. Returns it, and whether it is new or was already there."""
        key = job_key(op, params)
        known = cast(str | None, self.r.get(self.k("key", key)))
        if known:
            job = self.get(known)
            if job and job["state"] not in ("failed", "cancelled"):
                return job, False
        if limit and self.depth() >= limit:
            raise QueueFull
        job_id, now = uuid.uuid4().hex[:16], time.time()
        rank = PRIORITIES[priority] * 1e12 + now
        fields = {
            "id": job_id, "op": op, "params": json.dumps(params), "key": key, "priority": priority,
            "rank": repr(rank), "state": "queued", "attempts": 0, "max_attempts": max_attempts,
            "fence": 0, "progress": "0", "note": "", "worker": "", "error": "", "result": "",
            "created": now, "started": 0, "finished": 0, "run_at": run_at, "seconds": seconds,
        }  # fmt: skip
        with self.r.pipeline() as t:
            t.hset(self.k("job", job_id), mapping=fields)  # type: ignore[arg-type]
            t.set(self.k("key", key), job_id, ex=KEEP_JOBS_S)
            t.zadd(self.k("all"), {job_id: now})
            t.zremrangebyscore(self.k("all"), 0, now - KEEP_JOBS_S)
            if run_at > now:
                t.zadd(self.k("delayed"), {job_id: run_at})
            else:
                t.zadd(self.k("ready"), {job_id: rank})
            t.execute()
        job = self.get(job_id)
        assert job
        return job, True

    def cancel(self, job_id: str) -> dict[str, Any] | None:
        """Removes a waiting job now. A running one stops at its worker's next renewal."""
        job = self.get(job_id)
        if not job or job["state"] in FINAL:
            return job
        key = self.k("job", job_id)
        self.r.hset(key, "cancel", "1")
        if self.r.zrem(self.k("ready"), job_id) or self.r.zrem(self.k("delayed"), job_id):
            self.r.hset(key, mapping={"state": "cancelled", "finished": time.time()})
            self.r.expire(key, KEEP_JOBS_S)
        return self.get(job_id)

    def retry(self, job_id: str) -> dict[str, Any] | None:
        """Runs a failed or cancelled job again, with its attempts reset."""
        job = self.get(job_id)
        if not job or job["state"] not in ("failed", "cancelled"):
            return job
        rank = PRIORITIES[job["priority"]] * 1e12 + time.time()
        with self.r.pipeline() as t:
            t.hset(
                self.k("job", job_id),
                mapping={"state": "queued", "attempts": 0, "error": "", "cancel": "0",
                         "progress": "0", "finished": 0, "rank": repr(rank)},
            )  # fmt: skip
            t.persist(self.k("job", job_id))
            t.lrem(self.k("dead"), 0, job_id)
            t.zadd(self.k("ready"), {job_id: rank})
            t.execute()
        return self.get(job_id)

    # ---- doing work ------------------------------------------------------------------------------

    def claim(self, worker: str) -> Lease | None:
        got = self._claim(
            keys=[self.k("ready"), self.k("delayed"), self.k("leases")],
            args=[time.time(), self.lease_s, worker, self.p],
        )
        if not got:
            return None
        job = self.get(got[0])
        if not job:
            return None
        return Lease(
            job["id"], int(got[1]), job["op"], job["params"], job["attempts"],
            job["max_attempts"], job["key"],
        )  # fmt: skip

    def renew(self, lease: Lease, progress: float, note: str = "") -> str:
        """'ok', 'cancel' if somebody cancelled it, or 'lost' if it is no longer ours."""
        return str(
            self._renew(
                keys=[self.k("job", lease.id), self.k("leases")],
                args=[
                    lease.fence,
                    time.time() + self.lease_s,
                    lease.id,
                    f"{progress:.4f}",
                    note[:200],
                ],
            )
        )

    def finish(
        self, lease: Lease, state: str, error: str = "", result: dict[str, Any] | None = None
    ) -> bool:
        """Ends the job. False means the lease was lost, and nothing was changed."""
        now, retry_at = time.time(), 0.0
        if state == "retry":
            if lease.attempts < lease.max_attempts:
                state = "queued"
                retry_at = now + min(60, 2**lease.attempts) * random.uniform(0.5, 1)
            else:
                state = "failed"
        return bool(
            self._finish(
                keys=[self.k("job", lease.id), self.k("leases"), self.k("delayed"), self.k("dead")],
                args=[
                    lease.fence,
                    lease.id,
                    state,
                    now,
                    error[:500],
                    json.dumps(result or {}),
                    retry_at,
                    KEEP_JOBS_S,
                ],
            )
        )

    def recover(self) -> list[tuple[str, str, str]]:
        """Requeues jobs whose worker stopped. Any worker may call this at any time."""
        moved = self._recover(
            keys=[self.k("leases"), self.k("ready"), self.k("dead")], args=[time.time(), self.p]
        )
        out = [(str(a), str(b), str(c)) for a, b, c in moved or []]
        if out:
            self.r.incrby(self.k("recovered"), len(out))
        return out

    # ---- looking ---------------------------------------------------------------------------------

    def get(self, job_id: str) -> dict[str, Any] | None:
        raw = cast(dict[str, str], self.r.hgetall(self.k("job", job_id)))
        return _job(raw) if raw.get("id") else None

    def recent(self, limit: int = 50) -> list[dict[str, Any]]:
        ids = cast(list[str], self.r.zrevrange(self.k("all"), 0, limit - 1))
        with self.r.pipeline(transaction=False) as t:
            for i in ids:
                t.hgetall(self.k("job", i))
            rows = t.execute()
        return [_job(r) for r in rows if r.get("id")]

    def depth(self) -> int:
        return sum(int(self.r.zcard(self.k(name))) for name in ("ready", "delayed"))

    # ---- workers ---------------------------------------------------------------------------------

    def beat(self, worker: str, stats: dict[str, Any]) -> None:
        with self.r.pipeline() as t:
            t.hset(self.k("worker", worker), mapping=cast(Any, {**stats, "seen": time.time()}))
            t.expire(self.k("worker", worker), 3600)
            t.zadd(self.k("workers"), {worker: time.time()})
            t.zremrangebyscore(self.k("workers"), 0, time.time() - 3600)
            t.execute()

    def leave(self, worker: str) -> None:
        self.r.zrem(self.k("workers"), worker)
        self.r.delete(self.k("worker", worker))

    def log(self, worker: str, text: str) -> None:
        with self.r.pipeline() as t:
            entry = json.dumps({"at": time.time(), "worker": worker, "text": text[:500]})
            t.lpush(self.k("logs"), entry)
            t.ltrim(self.k("logs"), 0, 299)
            t.execute()

    def learn(self, op: str, took: float, media_seconds: float) -> None:
        """Remembers how long work takes, to estimate the next job of its kind."""
        self.r.lpush(self.k("took", op), json.dumps([took, media_seconds]))
        self.r.ltrim(self.k("took", op), 0, 49)

    def estimate(self, op: str, media_seconds: float) -> float | None:
        """The median time for similar work, or None with fewer than 3 examples."""
        rows = [json.loads(x) for x in cast(list[str], self.r.lrange(self.k("took", op), 0, 49))]
        if len(rows) < 3:
            return None
        if media_seconds > 0 and all(r[1] > 0 for r in rows):
            rates = sorted(r[0] / r[1] for r in rows)
            return float(rates[len(rates) // 2] * media_seconds)
        times = sorted(r[0] for r in rows)
        return float(times[len(times) // 2])

    def farm(self) -> dict[str, Any]:
        names = cast(list[str], self.r.zrevrange(self.k("workers"), 0, 49))
        now = time.time()
        with self.r.pipeline(transaction=False) as t:
            for n in names:
                t.hgetall(self.k("worker", n))
            t.zcard(self.k("ready"))
            t.zcard(self.k("delayed"))
            t.zcard(self.k("leases"))
            t.llen(self.k("dead"))
            t.get(self.k("recovered"))
            t.lrange(self.k("logs"), 0, 99)
            *workers, ready, delayed, running, dead, recovered, logs = t.execute()
        jobs = self.recent(200)
        done = [j for j in jobs if j["state"] == "done" and j["started"]]
        took = [j["finished"] - j["started"] for j in done]
        hour = [j for j in done if now - j["finished"] < 3600]
        return {
            "now": now,
            "workers": [
                {
                    **w,
                    "id": n,
                    "alive": now - float(w.get("seen", 0)) < 6,
                    **{f: float(w.get(f) or 0) for f in ("cpu", "memory_mb", "seen", "started")},
                    "done": int(w.get("done") or 0),
                }
                for n, w in zip(names, workers, strict=True)
                if w
            ],
            "queue": {"ready": ready, "delayed": delayed, "running": running, "dead": dead},
            "recovered": int(recovered or 0),
            "totals": {
                s: sum(j["state"] == s for j in jobs) for s in (*FINAL, "queued", "running")
            },
            "average_seconds": sum(took) / len(took) if took else None,
            "media_seconds_last_hour": sum(j["seconds"] for j in hour),
            "jobs_last_hour": len(hour),
            "logs": [json.loads(x) for x in logs],
        }


def _job(raw: dict[str, str]) -> dict[str, Any]:
    out: dict[str, Any] = {
        f: raw.get(f, "")
        for f in ("id", "op", "key", "priority", "state", "note", "worker", "error")
    }
    for f in ("created", "started", "finished", "run_at", "progress", "seconds"):
        out[f] = float(raw.get(f) or 0)
    for f in ("attempts", "max_attempts"):
        out[f] = int(raw.get(f) or 0)
    out["params"] = json.loads(raw.get("params") or "{}")
    out["result"] = json.loads(raw.get("result") or "null")
    return out
