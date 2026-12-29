"""Runs jobs from the queue, one at a time. Start more of these processes to do more at once.

python -m streampulse_media.worker
"""

import contextlib
import json
import logging
import os
import signal
import socket
import threading
import time
import traceback
import uuid
from pathlib import Path
from typing import Any

import psutil
import redis

from . import trace
from .ff import Cancelled, MediaError
from .files import Files
from .jobs import Lease, Queue
from .settings import Settings
from .store import Store
from .tasks import TASKS, Context

log = logging.getLogger("worker")


class Worker:
    def __init__(self, settings: Settings, name: str | None = None) -> None:
        self.settings = settings
        self.name = name or f"{socket.gethostname().split('.')[0]}-{uuid.uuid4().hex[:4]}"
        self.queue = Queue(settings.redis_url, settings.prefix, settings.lease_s)
        self.files = Files(settings.media_dir)
        self.store = Store(settings.sql_url)
        self.stopping = threading.Event()
        self.started = time.time()
        self.done = 0
        self.current: Lease | None = None
        self.progress = 0.0
        self.note = ""
        self._stop_job = threading.Event()
        self._lost = threading.Event()
        self._process = psutil.Process()
        self._gpu: str | None = None
        self._seen: dict[int, psutil.Process] = {}

    def say(self, text: str) -> None:
        log.info("%s: %s", self.name, text)
        with contextlib.suppress(redis.RedisError):
            self.queue.log(self.name, text)

    def run(self) -> None:
        self.files.sweep(2 * self.settings.job_timeout_s)
        self.say(f"started, FFmpeg {_ffmpeg()}")
        beat = threading.Thread(target=self._heartbeat, daemon=True)
        beat.start()
        while not self.stopping.is_set():
            try:
                for job, who, state in self.queue.recover():
                    self.say(f"{who or 'a worker'} stopped during {job[:6]}; it is now {state}")
                    if state == "failed":
                        self._remember(job)
                lease = self.queue.claim(self.name)
            except redis.RedisError as exc:
                log.warning("Redis is not answering: %s", exc)
                self.stopping.wait(2)
                continue
            if lease is None:
                self.stopping.wait(0.4)
                continue
            self.work(lease)
        beat.join(timeout=3)
        self.say("stopped")
        self.queue.leave(self.name)

    def work(self, lease: Lease) -> None:
        self._stop_job.clear()
        self._lost.clear()
        self.progress, self.note, self.current = 0.0, "", lease
        began = time.time()
        self.say(f"{lease.op} {lease.id[:6]} started, attempt {lease.attempts}")
        state, error, result = "done", "", None
        try:
            finished = self.files.restore(lease.key) / "result.json"
            if finished.exists():
                # An earlier worker did everything but report it.
                result = json.loads(finished.read_text())
                self.say(f"{lease.id[:6]} was already finished; using that result")
            else:
                result = self._do(lease, began)
        except Cancelled:
            state = "cancelled"
        except MediaError as exc:
            state, error = "failed", str(exc)
        except Exception as exc:
            log.error("%s", traceback.format_exc())
            state, error = "retry", f"{type(exc).__name__}: {exc}"
        self.current = None
        if self._lost.is_set():
            self.say(f"{lease.id[:6]} was given to another worker; result dropped")
            return
        for attempt in range(5):
            try:
                kept = self.queue.finish(lease, state, error, result)
                break
            except redis.RedisError:
                time.sleep(2**attempt / 2)
        else:
            return  # the lease will run out, and another worker finds the finished output
        if not kept:
            self.say(f"{lease.id[:6]} was given to another worker; result dropped")
            return
        self.done += state == "done"
        self.say(
            f"{lease.op} {lease.id[:6]} {state} in {time.time() - began:.1f} s {error}".strip()
        )
        job = self._remember(lease.id)
        if state == "done" and job:
            self.queue.learn(lease.op, time.time() - began, job["seconds"])

    def _do(self, lease: Lease, began: float) -> dict[str, Any]:
        with self.files.work(lease.key) as folder:
            task = TASKS[lease.op]
            ctx = Context(
                folder=folder, files=self.files, store=self.store, settings=self.settings,
                cancelled=self._stop_job.is_set, report=self._report,
                log=lambda text: self.say(f"{lease.id[:6]} {text}"),
            )  # fmt: skip
            facts: dict[str, str | int | float] = {
                "job.id": lease.id,
                "job.attempt": lease.attempts,
                "worker": self.name,
            }
            with trace.span(f"job {lease.op}", **facts):
                result = task.run(ctx, task.params.model_validate(lease.params))
            result = {**result, "files": sorted(_files(folder)), "seconds": time.time() - began}
            (folder / "result.json").write_text(json.dumps(result))
            if not self._lost.is_set():
                self.files.publish(folder, lease.key)
            return result

    def _remember(self, job_id: str) -> dict[str, Any] | None:
        job = self.queue.get(job_id)
        if job and job["state"] in ("done", "failed", "cancelled"):
            self.store.record_job(job)
        return job

    def _report(self, progress: float, note: str = "") -> None:
        self.progress = max(self.progress, min(1.0, progress))
        self.note = note or self.note

    def _heartbeat(self) -> None:
        """Keeps the lease and tells the farm how this worker is doing."""
        every = min(1.0, self.queue.lease_s / 4)
        last_ok = time.monotonic()
        while not self.stopping.is_set() or self.current:
            lease = self.current
            try:
                if lease:
                    answer = self.queue.renew(lease, self.progress, self.note)
                    if answer == "lost" and self.current is lease:
                        self._lost.set()
                        self._stop_job.set()
                    elif answer == "cancel":
                        self._stop_job.set()
                self.queue.beat(self.name, self._stats(lease))
                last_ok = time.monotonic()
            except redis.RedisError:
                if lease and time.monotonic() - last_ok > self.queue.lease_s:
                    self._lost.set()  # someone else has it by now
                    self._stop_job.set()
            time.sleep(every)

    def _stats(self, lease: Lease | None) -> dict[str, Any]:
        cpu = memory = 0.0
        # CPU use is measured between two readings of the same object, so they are kept.
        now = {p.pid: self._seen.get(p.pid, p) for p in self._process.children(recursive=True)}
        self._seen = now
        for p in [self._process, *now.values()]:
            try:
                memory += p.memory_info().rss
                cpu += p.cpu_percent()
            except psutil.Error:
                continue
        return {
            "host": socket.gethostname().split(".")[0],
            "job": lease.id if lease else "",
            "op": lease.op if lease else "",
            "cpu": round(cpu / (psutil.cpu_count() or 1), 1),
            "memory_mb": round(memory / 1_048_576),
            "cores": psutil.cpu_count() or 1,
            "done": self.done,
            "started": self.started,
            "gpu": self.gpu(),
        }

    def gpu(self) -> str:
        """The renderer used for effects. Asked once, in a process of its own: a broken driver must
        not take the worker down."""
        if self._gpu is None:
            import subprocess
            import sys

            code = (
                "import moderngl as m;"
                "c=m.create_context(standalone=True" + (",backend='egl'" if os.name == "posix" and
                sys.platform != "darwin" else "") + ");print(c.info['GL_RENDERER'])"
            )  # fmt: skip
            try:
                out = subprocess.run(
                    [sys.executable, "-c", code], capture_output=True, text=True, timeout=20
                )
                self._gpu = out.stdout.strip() if out.returncode == 0 else "none"
            except subprocess.TimeoutExpired:
                self._gpu = "none"
        return self._gpu or "none"


def _files(folder: Path) -> list[str]:
    return [str(p.relative_to(folder)) for p in folder.rglob("*") if p.is_file()]


def _ffmpeg() -> str:
    from .ff import version

    return version()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    trace.start("streampulse-worker")
    worker = Worker(Settings(), os.environ.get("WORKER_NAME") or None)

    def stop(*_: object) -> None:
        # Finish the current job first. Docker waits 10 s, then the lease does its work.
        worker.stopping.set()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    worker.run()


if __name__ == "__main__":
    main()
