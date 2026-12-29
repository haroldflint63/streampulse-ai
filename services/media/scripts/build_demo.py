"""Makes everything the public demonstration shows, by running the real service on a real film.

It starts the API and two workers, plants four faults in a copy of the Sintel trailer, checks both
copies, repairs the damaged one, cuts the highlight, and records the render farm while one worker is
killed. The site plays these results back and says so.

    python scripts/build_demo.py redis://127.0.0.1:6379
"""

import json
import os
import platform
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "apps" / "web" / "public" / "demo"
FILM = ROOT / "apps" / "web" / "public" / "media" / "sintel-trailer.mp4"
PORT = 8791
FAULTS = [
    {"check": "freeze", "start": 19.0, "end": 20.5, "label": "The picture freezes"},
    {"check": "silence", "start": 24.0, "end": 26.0, "label": "The sound disappears"},
    {"check": "black", "start": 29.0, "end": 29.5, "label": "Black frames"},
    {"check": "clipping", "start": 36.0, "end": 37.0, "label": "The sound clips"},
]


def damage(out: Path) -> None:
    video = (
        "[0:v]split=3[a][b][c];[a]trim=0:19,setpts=PTS-STARTPTS[a1];"
        "[b]trim=19:19.03,setpts=PTS-STARTPTS,loop=loop=35:size=1,setpts=N/24/TB[b1];"
        "[c]trim=start=20.5,setpts=PTS-STARTPTS[c1];[a1][b1][c1]concat=n=3,"
        "drawbox=c=black:t=fill:enable='between(t,29,29.49)'[v]"
    )
    audio = "volume=0:enable='between(t,24,26)',volume=30dB:enable='between(t,36,37)',aformat=s16"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-i", str(FILM), "-filter_complex", f"{video};[0:a]{audio}[s]",
         "-map", "[v]", "-map", "[s]", "-c:v", "libx264", "-preset", "slow", "-crf", "21", "-pix_fmt",
         "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", str(out)],
        check=True,
    )  # fmt: skip


class Service:
    def __init__(self, redis_url: str) -> None:
        self.dir = Path(tempfile.mkdtemp(prefix="demo-"))
        self.env = {
            **os.environ, "MEDIA_DIR": str(self.dir), "REDIS_URL": redis_url, "JOB_LEASE_S": "3",
            "QUEUE_PREFIX": f"demo-{uuid.uuid4().hex[:6]}", "MEDIA_RATE_LIMIT": "10000",
            "PYTHONPATH": str(ROOT / "services" / "media"),
        }  # fmt: skip
        self.procs: list[subprocess.Popen[bytes]] = []
        self.spawn(
            "uvicorn", "streampulse_media.api:app", "--port", str(PORT), "--log-level", "warning"
        )
        self.http = httpx.Client(base_url=f"http://127.0.0.1:{PORT}", timeout=60)
        for _ in range(100):
            try:
                self.http.get("/health").raise_for_status()
                return
            except httpx.HTTPError:
                time.sleep(0.2)
        raise SystemExit("The service did not start.")

    def spawn(self, module: str, *args: str, **env: str) -> subprocess.Popen[bytes]:
        p = subprocess.Popen(
            [sys.executable, "-m", module, *args],
            env={**self.env, **env},
            stderr=subprocess.DEVNULL,
        )
        self.procs.append(p)
        return p

    def worker(self, name: str) -> subprocess.Popen[bytes]:
        return self.spawn("streampulse_media.worker", WORKER_NAME=name)

    def upload(self, path: Path, name: str) -> str:
        with path.open("rb") as f:
            got = self.http.post("/assets", files={"file": (name, f)})
        got.raise_for_status()
        return str(got.json()["asset"]["id"])

    def submit(self, op: str, priority: str = "normal", **params: Any) -> str:
        got = self.http.post("/jobs", json={"op": op, "params": params, "priority": priority})
        assert got.status_code in (200, 202), got.text
        return str(got.json()["id"])

    def wait(self, job_id: str) -> dict[str, Any]:
        while True:
            job: dict[str, Any] = self.http.get(f"/jobs/{job_id}").json()
            if job["state"] in ("done", "failed", "cancelled"):
                assert job["state"] == "done", job["error"]
                return job
            time.sleep(0.2)

    def save(self, job: dict[str, Any], name: str, to: str) -> None:
        got = self.http.get(f"/jobs/{job['id']}/{name}")
        got.raise_for_status()
        (OUT / to).parent.mkdir(parents=True, exist_ok=True)
        (OUT / to).write_bytes(got.content)

    def close(self) -> None:
        for p in self.procs:
            p.terminate()
        for p in self.procs:
            p.wait(20)
        shutil.rmtree(self.dir, ignore_errors=True)


def checked(s: Service, asset: str, name: str, first: bool) -> dict[str, Any]:
    job = s.wait(s.submit("qc", asset=asset, width=854, height=480, fps={"num": 24, "den": 1}))
    s.save(job, "files/qc.json", f"qc-{name}.json")
    report: dict[str, Any] = json.loads((OUT / f"qc-{name}.json").read_text())
    if first:
        for issue in report["issues"]:
            if "thumbnail" in issue:
                s.save(job, f"files/{issue['thumbnail']}", f"qc-{name}/{issue['thumbnail']}")
        for kind in ("pdf", "csv", "json", "xlsx"):
            s.save(job, f"report.{kind}", f"qc-{name}/report.{kind}")
    else:
        for issue in report["issues"]:
            issue.pop("thumbnail", None)
    report["measured"].pop("waveform", None)
    (OUT / f"qc-{name}.json").write_text(json.dumps(report, separators=(",", ":")))
    return report


def repair(
    clean: str, damaged: str, found: dict[str, Any], before: dict[str, Any]
) -> dict[str, Any]:
    """An insert edit: wherever the damaged copy has a fault that the clean one has not, the clean
    copy is used. Where to cut comes from the two quality reports, not from the list of faults."""
    known = [(i["check"], i["start"]) for i in before["issues"] if i["start"] is not None]
    new = [
        i for i in found["issues"]
        if i["start"] is not None and i["end"] is not None
        and not any(c == i["check"] and abs(t - i["start"]) < 0.3 for c, t in known)
    ]  # fmt: skip
    total = found["info"]["frames"]
    spans: list[list[int]] = []
    for i in sorted(new, key=lambda i: i["start"]):
        # A freeze is noticed late, and sound needs a little room on both sides.
        a, b = max(0, round((i["start"] - 0.75) * 24)), min(total, round((i["end"] + 0.25) * 24))
        if spans and a <= spans[-1][1]:
            spans[-1][1] = max(b, spans[-1][1])
        else:
            spans.append([a, b])
    clips, at = [], 0
    for a, b in [*spans, [total, total]]:
        for asset, x, y in ((damaged, at, a), (clean, a, b)):
            if y > x:
                clips.append({"id": f"part-{len(clips)}", "asset": asset, "start": x, "length": y - x,
                              "source_in": x})  # fmt: skip
        at = b
    return {
        "name": "Repair", "fps": {"num": 24, "den": 1}, "width": 854, "height": 480,
        "tracks": [{"id": "v1", "kind": "video", "name": "Repair", "clips": clips}],
        "markers": [{"frame": i["frame"], "name": i["title"]} for i in new],
    }  # fmt: skip


def record(s: Service, first: subprocess.Popen[bytes], clean: str, damaged: str) -> dict[str, Any]:
    """Fills the queue, kills a worker in the middle of a job, and films what the farm reports."""
    jobs = [
        s.submit("transcode", asset=clean, preset="1080p", quality="high"),
        s.submit("timecode", asset=clean, first=86_400),
        s.submit("watermark", asset=clean, text="Review copy"),
        s.submit("transcode", asset=clean, preset="720p", shape="9:16", fit="crop"),
        s.submit("hls", asset=damaged),
        s.submit("contact_sheet", "low", asset=clean, by="shot"),
        s.submit("audio", "high", asset=clean, format="mp3"),
        s.submit("flow", "low", asset=clean, start=22, end=27),
    ]
    began = time.time()
    frames: list[dict[str, Any]] = []
    killed: float | None = None
    third = False
    while time.time() - began < 90:
        farm = s.http.get("/farm").json()
        now = farm["now"] - began
        frames.append(tidy(farm, began))
        mine = next((j for j in farm["jobs"] if j["worker"] == "render-1"), None)
        if (
            killed is None
            and now > 4
            and mine
            and mine["op"] != "audio"
            and 0.15 < mine["progress"] < 0.8
        ):
            first.send_signal(signal.SIGKILL)
            killed = now
        if killed and not third and now > killed + 6:
            s.worker("render-3")  # what Docker's restart policy does
            third = True
        if all(j["state"] == "done" for j in farm["jobs"] if j["id"] in jobs):
            break
        time.sleep(0.5)
    assert killed, "The worker finished before it could be killed."
    assert farm["recovered"] >= 1, "No job was recovered."
    return {"killedAt": round(killed, 1), "frames": frames}


def tidy(farm: dict[str, Any], began: float) -> dict[str, Any]:
    keep = (
        "id",
        "op",
        "title",
        "state",
        "progress",
        "worker",
        "attempts",
        "priority",
        "error",
        "seconds",
    )
    return {
        "t": round(farm["now"] - began, 2),
        "queue": farm["queue"], "recovered": farm["recovered"], "totals": farm["totals"],
        "workers": [
            {**{k: w[k] for k in ("id", "alive", "op", "job", "cpu", "memory_mb", "done", "gpu")},
             "seen": round(farm["now"] - w["seen"], 1)} for w in farm["workers"]
        ],
        "jobs": [
            {**{k: j[k] for k in keep}, "progress": round(j["progress"], 3),
             "took": round((j["finished"] or farm["now"]) - j["started"], 1) if j["started"] else None}
            for j in farm["jobs"] if j["created"] >= began - 5
        ],
        "logs": [{"t": round(x["at"] - began, 1), "worker": x["worker"], "text": x["text"][:110]}
                 for x in farm["logs"] if x["at"] >= began - 1][:14],
    }  # fmt: skip


def main() -> None:
    shutil.rmtree(OUT, ignore_errors=True)
    OUT.mkdir(parents=True)
    s = Service(sys.argv[1])
    try:
        first = s.worker("render-1")
        s.worker("render-2")
        damage(OUT / "damaged.mp4")
        clean, damaged = (
            s.upload(FILM, "sintel-trailer.mp4"),
            s.upload(OUT / "damaged.mp4", "damaged-master.mp4"),
        )
        for asset in (clean, damaged):
            s.wait(s.submit("prepare", asset=asset))
        files = s.http.get(f"/assets/{clean}").json()["files"]
        for name in (
            "analysis.json",
            "waveform.json",
            "strip.jpg",
            *(n for n in files if n.startswith("shot-")),
        ):
            (OUT / name).write_bytes(s.http.get(files[name]).content)
        before, found = checked(s, clean, "clean", False), checked(s, damaged, "damaged", True)
        project = repair(clean, damaged, found, before)
        done = s.wait(s.submit("render", project=project, quality="standard"))
        s.save(done, "files/video.mp4", "repaired.mp4")
        s.save(done, "files/timeline.otio", "repair.otio")
        repaired = s.upload(OUT / "repaired.mp4", "repaired.mp4")
        s.wait(s.submit("prepare", asset=repaired))
        after = checked(s, repaired, "repaired", False)
        plan = json.loads(
            subprocess.run(["node", "scripts/demo-plan.mjs", str(OUT / "analysis.json")], cwd=ROOT,
                           capture_output=True, text=True, check=True).stdout
        )  # fmt: skip
        said = s.wait(s.submit("captions", asset=clean))
        s.save(said, "files/captions.srt", "captions.srt")
        captions = "speech" if s.http.get("/capabilities").json()["speech"] else "none"
        cut = s.wait(s.submit("highlight", asset=clean, start=plan["start"], end=plan["end"],
                              captions=captions, name="The dragon"))  # fmt: skip
        for name in cut["result"]["files"]:
            if name not in ("words.json", "result.json"):
                s.save(cut, f"files/{name}", f"highlight/{name}")
        scores = s.wait(s.submit("compare", source=clean, encode=repaired))["result"]
        farm = record(s, first, clean, damaged)
        (OUT / "farm.json").write_text(json.dumps(farm, separators=(",", ":")))
        summary = {
            "madeAt": time.strftime("%Y-%m-%d"),
            "machine": f"{chip()}, {os.cpu_count()} cores, {platform.system()} {platform.machine()}",
            "ffmpeg": s.http.get("/capabilities").json()["ffmpeg"],
            "faults": FAULTS,
            "scores": {"clean": before["score"], "damaged": found["score"], "repaired": after["score"]},
            "repair": {"project": project, "seconds": done["result"]["seconds"], "renderer": done["result"]["renderer"]},
            "highlight": {**{k: cut["result"][k] for k in ("versions", "cues", "start", "end", "seconds")}, "plan": plan},
            "captions": said["result"]["cues"],
            "compare": {k: scores[k] for k in ("psnr", "ssim", "vmaf", "vmaf_note", "frames")},
            "farm": {"killedAt": farm["killedAt"], "recovered": farm["frames"][-1]["recovered"]},
        }  # fmt: skip
        (OUT / "summary.json").write_text(json.dumps(summary, separators=(",", ":")))
        print(
            json.dumps({k: summary[k] for k in ("scores", "farm", "compare", "machine")}, indent=1)
        )
    finally:
        s.close()


def chip() -> str:
    if sys.platform == "darwin":
        got = subprocess.run(
            ["sysctl", "-n", "machdep.cpu.brand_string"], capture_output=True, text=True
        )
        return got.stdout.strip()
    return platform.processor() or platform.machine()


if __name__ == "__main__":
    main()
