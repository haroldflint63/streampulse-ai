"""The queue against a real Redis, real worker processes, and one of them killed in the middle."""

import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
from conftest import Make

from streampulse_media.files import Files, sha256
from streampulse_media.jobs import Queue, QueueFull
from streampulse_media.settings import Settings
from streampulse_media.store import Conflict, Store
from streampulse_media.worker import Worker


@pytest.fixture
def queue(settings: Settings) -> Queue:
    return Queue(settings.redis_url, settings.prefix, lease_s=0.5)


def test_same_work_is_done_once(queue: Queue) -> None:
    a, new = queue.submit("x", {"b": 1, "a": 2})
    b, again = queue.submit("x", {"a": 2, "b": 1})
    assert new and not again and a["id"] == b["id"]
    assert queue.submit("x", {"a": 3})[1]


def test_priority_then_age(queue: Queue) -> None:
    for n, p in enumerate(["low", "normal", "high", "normal", "high"]):
        queue.submit("x", {"n": n}, priority=p)
    order = []
    while lease := queue.claim("w"):
        order.append(lease.params["n"])
    assert order == [2, 4, 1, 3, 0]


def test_two_workers_never_get_the_same_job(queue: Queue) -> None:
    for n in range(200):
        queue.submit("x", {"n": n})
    got: list[str] = []

    def take() -> None:
        while lease := queue.claim("w"):
            got.append(lease.id)

    threads = [threading.Thread(target=take) for _ in range(8)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert len(got) == len(set(got)) == 200


def test_scheduled_jobs_wait(queue: Queue) -> None:
    queue.submit("x", {}, run_at=time.time() + 0.4)
    assert queue.claim("w") is None
    time.sleep(0.5)
    assert queue.claim("w")


def test_a_worker_that_froze_cannot_overwrite_its_replacement(queue: Queue) -> None:
    queue.submit("x", {})
    old = queue.claim("frozen")
    assert old and queue.recover() == []
    time.sleep(0.6)
    assert queue.recover() == [(old.id, "frozen", "queued")]
    new = queue.claim("fresh")
    assert new and new.id == old.id and new.fence > old.fence
    assert queue.renew(old, 0.9) == "lost"
    assert queue.finish(old, "done", result={"from": "old"}) is False
    assert queue.finish(new, "done", result={"from": "new"}) is True
    job = queue.get(new.id)
    assert job and job["result"] == {"from": "new"} and job["attempts"] == 2


def test_failures_wait_longer_then_go_to_the_dead_list(queue: Queue) -> None:
    job, _ = queue.submit("x", {}, max_attempts=2)
    first = queue.claim("w")
    assert first
    queue.finish(first, "retry", "broke")
    assert queue.claim("w") is None  # waiting before the second attempt
    queue.r.zadd(queue.k("delayed"), {job["id"]: 0})
    second = queue.claim("w")
    assert second
    queue.finish(second, "retry", "broke again")
    after = queue.get(job["id"])
    assert after and after["state"] == "failed" and after["error"] == "broke again"
    assert queue.farm()["queue"]["dead"] == 1
    queue.retry(job["id"])
    assert queue.farm()["queue"]["dead"] == 0 and queue.claim("w")


def test_a_job_that_kills_every_worker_is_given_up(queue: Queue) -> None:
    job, _ = queue.submit("x", {}, max_attempts=2)
    for _ in range(2):
        assert queue.claim("w")
        time.sleep(0.6)
        queue.recover()
    after = queue.get(job["id"])
    assert after and after["state"] == "failed" and "stopped every time" in after["error"]


def test_cancel_and_limit(queue: Queue) -> None:
    waiting, _ = queue.submit("x", {"n": 1})
    after = queue.cancel(waiting["id"])
    assert after and after["state"] == "cancelled" and queue.claim("w") is None
    queue.submit("x", {"n": 2})
    lease = queue.claim("w")
    assert lease
    queue.cancel(lease.id)
    assert queue.renew(lease, 0.1) == "cancel"
    queue.submit("x", {"n": 3}, limit=1)
    with pytest.raises(QueueFull):
        queue.submit("x", {"n": 4}, limit=1)


def test_estimates_need_examples(queue: Queue) -> None:
    for took in (2.0, 4.0):
        queue.learn("x", took, 10)
    assert queue.estimate("x", 20) is None
    queue.learn("x", 3.0, 10)
    assert queue.estimate("x", 20) == pytest.approx(6)


def test_projects_do_not_overwrite_each_other(settings: Settings) -> None:
    store = Store(settings.sql_url)
    a = store.save_project(None, "A", {"x": 1}, 0)
    store.save_project(a["id"], "A", {"x": 2}, a["version"])
    with pytest.raises(Conflict):
        store.save_project(a["id"], "A", {"x": 3}, a["version"])
    kept = store.project(a["id"])
    assert kept and kept["doc"] == {"x": 2} and kept["version"] == 2


# ---- real workers --------------------------------------------------------------------------------------


def add(settings: Settings, film: Path) -> str:
    from streampulse_media import ff

    copy = settings.media_dir / "work" / "in"
    files, store = Files(settings.media_dir), Store(settings.sql_url)
    copy.write_bytes(film.read_bytes())
    digest = sha256(copy)
    files.adopt(copy, digest)
    return str(store.add_asset(digest, film.name, ff.probe(film).as_dict())["id"])


def start(settings: Settings, name: str) -> subprocess.Popen[bytes]:
    env = {
        **os.environ, "MEDIA_DIR": str(settings.media_dir), "REDIS_URL": settings.redis_url,
        "QUEUE_PREFIX": settings.prefix, "JOB_LEASE_S": "2", "WORKER_NAME": name,
        "MEDIA_DATABASE_URL": settings.database_url,
    }  # fmt: skip
    return subprocess.Popen(
        [sys.executable, "-m", "streampulse_media.worker"], env=env, stderr=subprocess.DEVNULL
    )


def wait(queue: Queue, job_id: str, test: object, limit: float = 40) -> dict:
    end = time.time() + limit
    while time.time() < end:
        job = queue.get(job_id)
        if job and test(job):  # type: ignore[operator]
            return job
        time.sleep(0.05)
    raise AssertionError(f"still {queue.get(job_id)}")


def test_kill_a_worker_and_another_finishes_the_job(
    settings: Settings, make: Make, clean: Path
) -> None:
    queue = Queue(settings.redis_url, settings.prefix, 2)
    # Long enough that even a fast machine is still busy when the plug is pulled.
    long = make("long.mp4", "-stream_loop", "9", "-i", str(clean), "-c", "copy")
    asset = add(settings, long)
    # Burning in timecode goes frame by frame, so there is time to pull the plug.
    job, _ = queue.submit("timecode", {"asset": asset, "first": 0})
    first = start(settings, "first")
    second = None
    try:
        wait(queue, job["id"], lambda j: j["state"] == "running" and j["progress"] > 0.05)
        first.send_signal(signal.SIGKILL)
        first.wait()
        second = start(settings, "second")
        done = wait(queue, job["id"], lambda j: j["state"] == "done")
    finally:
        first.kill()
        if second:
            second.terminate()
            second.wait(10)
    assert done["attempts"] == 2
    assert "video.mp4" in done["result"]["files"]
    out = Files(settings.media_dir).output(done["key"])
    from streampulse_media import ff

    assert ff.probe(out / "video.mp4").frames == ff.probe(long).frames
    assert queue.farm()["recovered"] == 1
    said = " ".join(x["text"] for x in queue.farm()["logs"])
    assert "first stopped during" in said
    assert Store(settings.sql_url).job(job["id"])["state"] == "done"  # type: ignore[index]


def test_finished_work_is_not_done_again(settings: Settings, clean: Path) -> None:
    """A worker that died between publishing and reporting leaves a finished result behind."""
    worker = Worker(settings, "w")
    asset = add(settings, clean)
    job, _ = worker.queue.submit("audio", {"asset": asset, "format": "wav"})
    folder = worker.files.output(job["key"])
    folder.mkdir()
    (folder / "result.json").write_text(json.dumps({"files": ["audio.wav"], "left": "behind"}))
    lease = worker.queue.claim("w")
    assert lease
    worker.work(lease)
    after = worker.queue.get(job["id"])
    assert after and after["state"] == "done" and after["result"]["left"] == "behind"


def test_bad_media_fails_at_once_and_leaves_nothing(settings: Settings, cuts: Path) -> None:
    worker = Worker(settings, "w")
    asset = add(settings, cuts)
    job, _ = worker.queue.submit("audio", {"asset": asset, "format": "wav"})
    lease = worker.queue.claim("w")
    assert lease
    worker.work(lease)
    after = worker.queue.get(job["id"])
    assert after and after["state"] == "failed" and after["attempts"] == 1
    assert after["error"] == "This file has no sound."
    assert not worker.files.output(job["key"]).exists()
    assert list((settings.media_dir / "work").iterdir()) == []
