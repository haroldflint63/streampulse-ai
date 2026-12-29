"""How fast the media jobs are, how much memory they take, and how fast a dead worker is replaced.

    REDIS_URL=redis://localhost:6379/5 python bench/speed.py

Run it on a machine that is doing nothing else. Every job runs three times in a process of its own,
and the middle result is kept.
"""

import json
import os
import resource
import signal
import statistics
import subprocess
import sys
import tempfile
import time
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).parents[1]))
from common import TRAILER, X264, make, save

from streampulse_media import ff, ops, qc, scenes
from streampulse_media.files import Files, sha256
from streampulse_media.jobs import Queue
from streampulse_media.project import Project
from streampulse_media.project import render as render_project
from streampulse_media.settings import Settings
from streampulse_media.store import Store

SECONDS = 10


def transcode(film: Path, folder: Path) -> None:
    ff.run(["-i", str(film), "-vf", "scale=-2:720", *ops.h264(), "-an", str(folder / "o.mp4")],
           SECONDS)  # fmt: skip


def quality_control(film: Path, folder: Path) -> None:
    qc.inspect(film, folder)


def scene_detection(film: Path, folder: Path) -> None:
    scenes.detect(film, ff.probe(film))


def render(film: Path, folder: Path) -> None:
    clip = {
        "id": "a", "kind": "media", "asset": "film", "start": 0, "length": SECONDS * 24,
        "effects": {"exposure": 0.2, "contrast": 1.1, "saturation": 1.2, "bloom": 0.5,
                    "vignette": 0.4, "grain": 0.2},
    }  # fmt: skip
    project = Project.model_validate({
        "name": "Benchmark", "fps": {"num": 24, "den": 1}, "width": 1920, "height": 1080,
        "tracks": [{"id": "v1", "kind": "video", "name": "Video", "clips": [clip]}],
    })  # fmt: skip
    render_project(project, {"film": (film, ff.probe(film))}, folder / "o.mp4")


JOBS: dict[str, tuple[str, Callable[[Path, Path], None]]] = {
    "transcode": ("Transcode 1080p to 720p H.264", transcode),
    "render": ("Render a 1080p timeline with six effects", render),
    "quality-control": ("Quality control, all checks", quality_control),
    "scenes": ("Scene detection", scene_detection),
}


def child(name: str, film: str, folder: str) -> None:
    start = time.perf_counter()
    JOBS[name][1](Path(film), Path(folder))
    took = time.perf_counter() - start
    # Linux counts in KiB, macOS in bytes.
    unit = 1 if sys.platform == "darwin" else 1024
    peak = [resource.getrusage(w).ru_maxrss * unit
            for w in (resource.RUSAGE_SELF, resource.RUSAGE_CHILDREN)]  # fmt: skip
    print(json.dumps({"seconds": took, "python": peak[0], "ffmpeg": peak[1]}))


def speeds(folder: Path) -> list[dict[str, Any]]:
    film = make(folder / "film.mp4", "-ss", "32", "-t", str(SECONDS), "-i", str(TRAILER),
                "-vf", "scale=1920:1080,setsar=1", *X264, "-c:a", "aac")  # fmt: skip
    frames = ff.probe(film).frames
    out = []
    for name, (title, _) in JOBS.items():
        runs = []
        for _ in range(3):
            with tempfile.TemporaryDirectory(dir=folder) as tmp:
                said = subprocess.run([sys.executable, __file__, name, str(film), tmp],
                                      check=True, capture_output=True, text=True)  # fmt: skip
            runs.append(json.loads(said.stdout.splitlines()[-1]))
        took = statistics.median(r["seconds"] for r in runs)
        out.append({
            "job": name, "title": title, "seconds": round(took, 2),
            "allRuns": [round(r["seconds"], 2) for r in runs],
            "framesPerSecond": round(frames / took), "timesRealTime": round(SECONDS / took, 1),
            "memoryMb": {k: round(max(r[k] for r in runs) / 2**20) for k in ("python", "ffmpeg")},
        })  # fmt: skip
    return out


def recovery(folder: Path, redis_url: str, runs: int = 4) -> dict[str, Any]:
    """Kills a worker in the middle of a job while another stands by, and waits for the takeover."""
    lease = 15
    film = make(folder / "long.mp4", "-t", "40", "-i", str(TRAILER), "-vf", "scale=1280:720,setsar=1",
                *X264, "-c:a", "aac")  # fmt: skip

    def worker(settings: Settings, name: str) -> subprocess.Popen[bytes]:
        env = {**os.environ, "MEDIA_DIR": str(settings.media_dir), "REDIS_URL": redis_url,
               "QUEUE_PREFIX": settings.prefix, "JOB_LEASE_S": str(lease), "WORKER_NAME": name}  # fmt: skip
        return subprocess.Popen(
            [sys.executable, "-m", "streampulse_media.worker"], env=env, stderr=subprocess.DEVNULL,
            cwd=Path(__file__).parents[1],
        )  # fmt: skip

    def one(n: int) -> tuple[float, float, bool]:
        settings = Settings(media_dir=folder / f"r{n}", redis_url=redis_url,
                            prefix=f"bench-{uuid.uuid4().hex[:8]}", lease_s=lease)  # fmt: skip
        settings.media_dir.mkdir()
        files, store = Files(settings.media_dir), Store(settings.sql_url)
        copy = settings.media_dir / "work" / "in"
        copy.write_bytes(film.read_bytes())
        digest = sha256(copy)
        files.adopt(copy, digest)
        asset = str(store.add_asset(digest, film.name, ff.probe(film).as_dict())["id"])
        queue = Queue(redis_url, settings.prefix, lease)
        job, _ = queue.submit("timecode", {"asset": asset, "first": 0})

        def until(test: Callable[[dict[str, Any]], bool]) -> dict[str, Any]:
            end = time.time() + 90
            while time.time() < end:
                now = queue.get(job["id"])
                if now and test(now):
                    return now
                time.sleep(0.02)
            raise SystemExit(f"The job is stuck: {queue.get(job['id'])}")

        first = worker(settings, "first")
        second = None
        try:
            until(lambda j: j["state"] == "running" and j["progress"] > 0.02)
            second = worker(settings, "second")
            time.sleep(1.5)
            if (queue.get(job["id"]) or {}).get("state") != "running":
                raise SystemExit("The job ended before the worker could be killed.")
            first.send_signal(signal.SIGKILL)
            killed = time.time()
            until(lambda j: j["attempts"] == 2 and j["state"] == "running")
            took = time.time() - killed
            done = until(lambda j: j["state"] == "done")
            total = time.time() - killed
            made = files.output(done["key"]) / "video.mp4"
            whole = ff.probe(made).frames == ff.probe(film).frames
        finally:
            first.kill()
            if second:
                second.terminate()
                second.wait(15)
            for key in queue.r.scan_iter(f"{settings.prefix}:*"):
                queue.r.delete(key)
        return took, total, whole

    with ThreadPoolExecutor(2) as pool:
        got = list(pool.map(one, range(runs)))
    return {
        "leaseSeconds": lease, "kills": runs,
        "takeoverSeconds": [round(t, 2) for t, _, _ in got],
        "medianTakeoverSeconds": round(statistics.median(t for t, _, _ in got), 2),
        "finishedAfterSeconds": [round(t, 2) for _, t, _ in got],
        "completeFiles": sum(w for _, _, w in got),
    }  # fmt: skip


if __name__ == "__main__":
    if len(sys.argv) == 4:
        child(*sys.argv[1:])
    else:
        with tempfile.TemporaryDirectory() as tmp:
            film = {"seconds": SECONDS, "size": "1920x1080", "fps": float(Fraction(24))}
            result: dict[str, Any] = {"film": film, "jobs": speeds(Path(tmp))}
            if url := os.environ.get("REDIS_URL"):
                result["recovery"] = recovery(Path(tmp), url)
            save("speed", result)
