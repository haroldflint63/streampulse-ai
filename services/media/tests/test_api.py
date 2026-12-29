import io
import json
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from streampulse_media.api import create
from streampulse_media.settings import Settings
from streampulse_media.worker import Worker


class Site:
    def __init__(self, settings: Settings) -> None:
        self.http = TestClient(create(settings))
        self.worker = Worker(settings, "test")

    def upload(self, path: Path, name: str | None = None) -> dict[str, Any]:
        got = self.http.post("/assets", files={"file": (name or path.name, path.read_bytes())})
        assert got.status_code == 201, got.text
        return got.json()

    def work(self) -> None:
        while lease := self.worker.queue.claim("test"):
            self.worker.work(lease)

    def job(self, op: str, **params: Any) -> dict[str, Any]:
        got = self.http.post("/jobs", json={"op": op, "params": params})
        assert got.status_code in (200, 202), got.text
        self.work()
        done = self.http.get(f"/jobs/{got.json()['id']}").json()
        assert done["state"] == "done", done["error"]
        return done


@pytest.fixture
def site(settings: Settings) -> Site:
    return Site(settings)


def test_upload_prepares_the_file(site: Site, cuts: Path) -> None:
    up = site.upload(cuts, "../../etc/My film?.mp4")
    assert up["asset"]["name"] == "My film_.mp4" and not up["asset"]["ready"]
    site.work()
    asset = site.http.get(f"/assets/{up['asset']['id']}").json()
    assert asset["ready"] and {"proxy.mp4", "strip.jpg", "analysis.json"} <= set(asset["files"])
    analysis = site.http.get(asset["files"]["analysis.json"]).json()
    assert [s["start_frame"] for s in analysis["shots"]] == [0, 48, 96, 144, 192]
    part = site.http.get(asset["url"], headers={"range": "bytes=0-99"})
    assert part.status_code == 206 and len(part.content) == 100
    assert site.upload(cuts)["asset"]["id"] == asset["id"]  # the same file is kept once


def test_uploads_are_checked(settings: Settings, clean: Path, tmp_path: Path) -> None:
    site = Site(replace(settings, max_duration_s=5))
    send = lambda name, data: site.http.post("/assets", files={"file": (name, data)})  # noqa: E731
    assert send("x.mp4", b"hello").status_code == 422
    assert send("x.mp4", b"").status_code == 422
    assert (
        send("x.mp4", b"#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n#EXT-X-ENDLIST\n").status_code
        == 422
    )
    assert "longer than" in send("x.mp4", clean.read_bytes()).json()["error"]["message"]
    small = Site(replace(settings, max_upload_mb=1))
    big = small.http.post("/assets", files={"file": ("x.mp4", b"0" * 1_100_000)})
    assert big.status_code == 413
    assert list((settings.media_dir / "work").iterdir()) == []


def test_jobs_refuse_what_they_do_not_know(site: Site, clean: Path) -> None:
    asset = site.upload(clean)["asset"]["id"]
    post = lambda op, p: site.http.post("/jobs", json={"op": op, "params": p})  # noqa: E731
    assert post("shell", {"cmd": "ls"}).status_code == 404
    assert post("trim", {"asset": asset, "start": 5, "end": 2}).status_code == 422
    assert post("trim", {"asset": asset, "start": 0, "end": 2, "extra": "-f"}).status_code == 422
    assert post("trim", {"asset": "../../etc/passwd", "start": 0, "end": 2}).status_code == 422
    assert post("trim", {"asset": "0" * 16, "start": 0, "end": 2}).status_code == 404


def test_changes_need_the_token_when_there_is_one(settings: Settings) -> None:
    http = TestClient(create(replace(settings, api_token="secret")))
    body = {"op": "trim", "params": {}}
    assert http.post("/jobs", json=body).status_code == 401
    assert (
        http.post("/jobs", json=body, headers={"authorization": "Bearer nope"}).status_code == 401
    )
    assert (
        http.post("/jobs", json=body, headers={"authorization": "Bearer secret"}).status_code == 422
    )
    assert http.get("/jobs").status_code == 200


def test_quality_reports_in_every_format(site: Site, clean: Path) -> None:
    asset = site.upload(clean, "=cmd().mp4")["asset"]["id"]
    done = site.job("qc", asset=asset, width=1920, height=1080)
    url = f"/jobs/{done['id']}/report"
    assert done["result"]["score"] == 85
    assert site.http.get(f"{url}.pdf").content.startswith(b"%PDF")
    assert "Wrong resolution" in site.http.get(f"{url}.csv").text
    assert site.http.get(f"{url}.json").json()["issues"][0]["check"] == "resolution"
    from openpyxl import load_workbook

    book = load_workbook(io.BytesIO(site.http.get(f"{url}.xlsx").content))
    assert book["Issues"]["C2"].value == "Wrong resolution"
    assert site.http.get(f"{url}.exe").status_code == 404


def test_highlight_to_timeline_to_render(site: Site, cuts: Path, clean: Path) -> None:
    """The whole path an editor takes."""
    asset = site.upload(clean)["asset"]["id"]
    site.work()
    made = site.job("highlight", asset=asset, start=2, end=4, preset="360p", captions="given",
                    cues=[{"start": 2.2, "end": 3, "text": "Look"}])  # fmt: skip
    assert {"16x9.mp4", "9x16.mp4", "1x1.mp4", "timeline.otio", "captions.srt"} <= set(
        made["result"]["files"]
    )
    otio = site.http.get(f"/jobs/{made['id']}/files/timeline.otio").text
    back = site.http.post("/otio/import", json={"text": otio}).json()
    assert back["lost"] == [] and back["project"]["tracks"][0]["clips"][0]["source_in"] == 48
    saved = site.http.post("/projects", json={"project": back["project"]}).json()
    assert site.http.delete(f"/assets/{asset}").status_code == 409
    done = site.job("render", project=saved["doc"], height=180)
    assert done["result"]["frames"] == 48
    stale = {"project": back["project"], "version": saved["version"]}
    assert site.http.put(f"/projects/{saved['id']}", json=stale).status_code == 200
    assert site.http.put(f"/projects/{saved['id']}", json=stale).status_code == 409


def test_every_other_job_runs(site: Site, clean: Path, cuts: Path) -> None:
    a, b = site.upload(clean)["asset"]["id"], site.upload(cuts)["asset"]["id"]
    site.work()
    for op, params, file in [
        ("transcode", {"asset": b, "preset": "360p", "shape": "1:1", "fit": "crop"}, "video.mp4"),
        ("concat", {"assets": [b, a]}, "video.mp4"),
        ("watermark", {"asset": b, "text": "Draft"}, "video.mp4"),
        ("audio", {"asset": a, "format": "mp3"}, "audio.mp3"),
        ("hls", {"asset": b}, "master.m3u8"),
        ("contact_sheet", {"asset": b, "by": "shot"}, "sheet.jpg"),
        ("frames", {"asset": b, "frames": [0, 239]}, "frame-0000239.png"),
        ("track", {"asset": a, "start": 1, "end": 2, "box": [0.4, 0.4, 0.2, 0.2]}, "track.json"),
        ("flow", {"asset": a, "start": 1, "end": 2}, "video.mp4"),
    ]:  # fmt: skip
        done = site.job(op, **params)
        assert file in done["result"]["files"], op
    small = site.http.get(
        f"/jobs/{site.job('transcode', asset=a, preset='360p', quality='small')['id']}"
    ).json()
    up = site.http.get(f"/jobs/{small['id']}/files/video.mp4").content
    encode = site.http.post("/assets", files={"file": ("s.mp4", up)}).json()["asset"]["id"]
    site.work()
    scores = site.job("compare", source=a, encode=encode)["result"]
    assert 0.8 < scores["ssim"] < 1 and 25 < scores["psnr"] < 60


def test_a_lut_changes_the_picture(site: Site, clean: Path) -> None:
    grid = ["LUT_3D_SIZE 2"] + [
        f"{1 - r} {1 - g} {1 - b}" for b in (0, 1) for g in (0, 1) for r in (0, 1)
    ]
    lut = site.http.post("/luts", files={"file": ("x.cube", "\n".join(grid))})
    assert lut.status_code == 201
    assert site.http.post("/luts", files={"file": ("x.cube", "nonsense")}).status_code == 422
    asset = site.upload(clean)["asset"]["id"]
    clip = {"id": "c", "asset": asset, "start": 0, "length": 3, "placement": {"cover": True}}

    def middle(effects: dict[str, Any]) -> Any:
        import numpy as np
        from PIL import Image

        project = {"fps": {"num": 24, "den": 1}, "width": 640, "height": 360,
                   "tracks": [{"id": "v", "kind": "video", "clips": [{**clip, "effects": effects}]}]}  # fmt: skip
        done = site.job("render", project=project)
        up = site.http.get(f"/jobs/{done['id']}/files/video.mp4").content
        new = site.http.post("/assets", files={"file": ("o.mp4", up)}).json()["asset"]["id"]
        png = site.job("frames", asset=new, frames=[1])
        data = site.http.get(f"/jobs/{png['id']}/files/frame-0000001.png").content
        return np.asarray(Image.open(io.BytesIO(data))).astype(int)

    plain, inverted = middle({}), middle({"lut": lut.json()["id"], "lut_amount": 1})
    assert abs(plain + inverted - 255).mean() < 6


def test_files_stay_inside_their_job(site: Site, clean: Path) -> None:
    asset = site.upload(clean)["asset"]["id"]
    done = site.job("audio", asset=asset)
    for name in ("..%2f..%2fmedia.db", "%2e%2e/%2e%2e/media.db", "nope.wav"):
        assert site.http.get(f"/jobs/{done['id']}/files/{name}").status_code == 404


def test_the_farm_page_has_what_it_needs(site: Site, clean: Path) -> None:
    asset = site.upload(clean)["asset"]["id"]
    site.worker.queue.beat("test", site.worker._stats(None))
    site.job("audio", asset=asset)
    farm = site.http.get("/farm").json()
    assert farm["workers"][0]["alive"] and farm["totals"]["done"] == 2
    assert farm["jobs"][0]["title"] == "Extract audio"
    assert site.http.get("/health").json()["ok"]
    assert "ACEScg" in json.dumps(site.http.get("/capabilities").json()["color"])


def test_requests_are_traced_by_route(site: Site, monkeypatch: pytest.MonkeyPatch) -> None:
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

    from streampulse_media import trace

    kept = InMemorySpanExporter()
    monkeypatch.setattr(trace, "_tracer", None)
    trace.start("test", kept)
    assert site.http.get("/jobs/nothing").status_code == 404
    (seen,) = kept.get_finished_spans()
    assert seen.name == "GET /jobs/{job_id}"
    assert seen.attributes and seen.attributes["http.response.status_code"] == 404


def test_only_the_documentation_may_load_scripts(site: Site) -> None:
    policy = {
        path: site.http.get(path).headers["content-security-policy"]
        for path in ("/docs", "/health")
    }
    assert "script-src https://cdn.jsdelivr.net" in policy["/docs"]
    assert policy["/health"] == "default-src 'none'; frame-ancestors 'none'"
