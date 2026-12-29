"""The media service's HTTP interface. It takes requests and answers questions; workers do the work.

uvicorn streampulse_media.api:app
"""

import hmac
import mimetypes
import os
import re
import tempfile
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Any, Literal

import redis
from fastapi import Depends, FastAPI, File, HTTPException, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field, ValidationError
from starlette.concurrency import run_in_threadpool

from . import blender, color, ff, otio_io, report, speech, trace
from .ff import MediaError
from .files import Files, sha256
from .jobs import Queue, QueueFull, job_key
from .project import Project
from .render import read_cube
from .settings import Settings
from .store import Conflict, Store
from .tasks import TASKS, asset_facts

# Playlists and lists of files are left out: they point at other files.
CONTAINERS = {
    "mov", "mp4", "m4a", "matroska", "webm", "avi", "mpegts", "mpeg", "mxf", "wav", "mp3", "flac", "ogg",
    "aac", "exr_pipe", "png_pipe", "jpeg_pipe",
}  # fmt: skip

CDN = "https://cdn.jsdelivr.net 'unsafe-inline'"
DOCS_POLICY = (
    f"default-src 'none'; script-src {CDN}; style-src {CDN}; connect-src 'self'; "
    "img-src data: https://fastapi.tiangolo.com; frame-ancestors 'none'"
)


class NewJob(BaseModel):
    op: str = Field(max_length=40)
    params: dict[str, Any]
    priority: Literal["high", "normal", "low"] = "normal"
    delay: float = Field(default=0, ge=0, le=86_400)


class SaveProject(BaseModel):
    project: Project
    version: int = Field(default=0, ge=0)


class Import(BaseModel):
    text: str = Field(max_length=5_000_000)


class Service:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.files = Files(settings.media_dir)
        self.store = Store(settings.sql_url)
        self.queue = Queue(settings.redis_url, settings.prefix, settings.lease_s)

    def submit(
        self, op: str, params: dict[str, Any], priority: str = "normal", delay: float = 0
    ) -> tuple[dict[str, Any], bool]:
        task = TASKS.get(op)
        if not task:
            raise HTTPException(404, f"There is no job called {op!r}.")
        if op == "title3d" and not blender.program():
            raise HTTPException(501, "Blender is not installed on this server.")
        clean = task.params.model_validate(params)
        body = clean.model_dump(mode="json")
        seconds = 0.0
        for asset in _assets(body):
            row = self.store.asset(asset)
            if not row:
                raise HTTPException(404, f"There is no media {asset}.")
            seconds += row["info"]["duration"]
        if "start" in body and "end" in body:
            seconds = min(seconds, body["end"] - body["start"])
        if op == "render":
            seconds = float(clean.project.length / clean.project.fps.value)  # type: ignore[attr-defined]
        return self.queue.submit(
            op, body, priority=priority, run_at=time.time() + delay if delay else 0,
            limit=self.settings.max_queued, seconds=seconds,
        )  # fmt: skip

    def show(self, job: dict[str, Any]) -> dict[str, Any]:
        left = None
        if job["state"] == "running" and job["progress"] > 0.05:
            left = (time.time() - job["started"]) * (1 - job["progress"]) / job["progress"]
        elif job["state"] in ("queued", "running"):
            left = self.queue.estimate(job["op"], job["seconds"])
        title = TASKS[job["op"]].title if job["op"] in TASKS else job["op"]
        return {**job, "title": title, "seconds_left": left}

    def add(self, temporary: Path, name: str) -> dict[str, Any]:
        """Checks an upload and keeps it. What the file says it is counts, not its name."""
        info = ff.probe(temporary)
        s = self.settings
        if not set(info.container.split(",")) & CONTAINERS:
            raise MediaError("This kind of file is not supported.")
        if info.duration > s.max_duration_s:
            raise MediaError(
                f"The file is longer than the limit of {s.max_duration_s // 60} minutes."
            )
        if info.width * info.height > s.max_pixels:
            raise MediaError(f"{info.width}×{info.height} is larger than this server accepts.")
        digest = sha256(temporary)
        self.files.adopt(temporary, digest)
        clean = re.sub(r"[^\w .()\-]", "_", Path(name).name).strip()[:120] or "Untitled"
        return self.store.add_asset(digest, clean, info.as_dict())


def _assets(params: dict[str, Any]) -> list[str]:
    found = [params[k] for k in ("asset", "source", "encode") if k in params]
    found = [a for a in found if re.fullmatch(r"[0-9a-f]{16}", str(a))]
    found += params.get("assets", [])
    for track in params.get("project", {}).get("tracks", []):
        found += [c["asset"] for c in track["clips"] if c.get("asset")]
    return list(dict.fromkeys(found))


def create(settings: Settings | None = None) -> FastAPI:
    service = Service(settings or Settings())
    s, queue, store, files = service.settings, service.queue, service.store, service.files

    @asynccontextmanager
    async def life(_: FastAPI) -> AsyncIterator[None]:
        yield
        store.engine.dispose()

    app = FastAPI(title="StreamPulse media service", version="0.1.0", lifespan=life, redoc_url=None)
    app.state.service = service
    app.add_middleware(
        CORSMiddleware, allow_origins=[o.strip() for o in s.web_origin.split(",")],
        allow_methods=["GET", "POST", "PUT", "DELETE"], allow_headers=["content-type", "authorization"],
    )  # fmt: skip

    def fail(status: int, code: str, message: str, **more: Any) -> JSONResponse:
        return JSONResponse({"error": {"code": code, "message": message, **more}}, status)

    @app.exception_handler(MediaError)
    async def _media(_: Request, exc: MediaError) -> JSONResponse:
        return fail(422, "media", str(exc))

    @app.exception_handler(ValidationError)
    async def _invalid(_: Request, exc: ValidationError) -> JSONResponse:
        first = exc.errors()[0]
        return fail(422, "invalid", f"{'.'.join(str(x) for x in first['loc'])}: {first['msg']}")

    @app.exception_handler(HTTPException)
    async def _http(_: Request, exc: HTTPException) -> JSONResponse:
        return fail(exc.status_code, "request", str(exc.detail))

    @app.exception_handler(QueueFull)
    async def _full(_: Request, __: QueueFull) -> JSONResponse:
        return fail(429, "queue_full", "The queue is full. Try again when some jobs have finished.")

    @app.exception_handler(redis.RedisError)
    async def _redis(_: Request, __: redis.RedisError) -> JSONResponse:
        return fail(503, "queue_down", "The job queue is not answering.")

    @app.exception_handler(FileNotFoundError)
    async def _missing(_: Request, __: FileNotFoundError) -> JSONResponse:
        return fail(404, "missing", "There is no such file.")

    @app.middleware("http")
    async def _trace(request: Request, call: Callable[[Request], Awaitable[Response]]) -> Response:
        # The route's pattern, not the address, so that all jobs count as one kind of request.
        with trace.span(f"{request.method} request", **{"url.path": request.url.path}) as span:
            response = await call(request)
            if span:
                route = request.scope.get("route")
                span.update_name(f"{request.method} {getattr(route, 'path', 'unknown')}")
                span.set_attribute("http.response.status_code", response.status_code)
            return response

    @app.middleware("http")
    async def _headers(
        request: Request, call: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        response = await call(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        # Uploads may not run anything. The documentation page holds no uploads and needs its scripts.
        response.headers["Content-Security-Policy"] = (
            DOCS_POLICY
            if request.url.path == "/docs"
            else "default-src 'none'; frame-ancestors 'none'"
        )
        response.headers["Cross-Origin-Resource-Policy"] = "cross-origin"
        return response

    def change(request: Request) -> None:
        """Guards everything that changes something or costs work."""
        if s.api_token:
            given = request.headers.get("authorization", "").removeprefix("Bearer ")
            if not hmac.compare_digest(given.encode(), s.api_token.encode()):
                raise HTTPException(401, "This server needs a token.")
        who = request.client.host if request.client else "?"
        key = queue.k("rate", who, str(int(time.time() // 60)))
        with queue.r.pipeline() as t:
            t.incr(key)
            t.expire(key, 120)
            count = t.execute()[0]
        if count > int(os.environ.get("MEDIA_RATE_LIMIT") or 120):
            raise HTTPException(429, "Too many requests. Wait a minute.")

    guard = [Depends(change)]

    @app.get("/health")
    def health() -> Response:
        parts = {"queue": True, "database": True, "disk_free_mb": files.free_mb()}
        try:
            queue.r.ping()
        except redis.RedisError:
            parts["queue"] = False
        try:
            store.list_projects()
        except Exception:
            parts["database"] = False
        ok = bool(parts["queue"] and parts["database"])
        return JSONResponse({"ok": ok, **parts}, 200 if ok else 503)

    @app.get("/capabilities")
    def capabilities() -> dict[str, Any]:
        """What this installation can do, so the site offers only what works."""
        return {
            "ffmpeg": ff.version(),
            "vmaf": "libvmaf" in ff.filters(),
            "speech": speech.available(),
            "storage": "s3" if files.bucket.name else "disk",
            "blender": blender.program() is not None,
            "token": bool(s.api_token),
            "limits": {
                "upload_mb": s.max_upload_mb,
                "seconds": s.max_duration_s,
                "pixels": s.max_pixels,
            },
            "jobs": {k: t.title for k, t in TASKS.items() if k != "title3d" or blender.program()},
            "color": color.spaces(),
        }

    # ---- media -----------------------------------------------------------------------------------------

    def shown(row: dict[str, Any]) -> dict[str, Any]:
        done = files.restore(job_key("prepare", {"asset": row["id"]}))
        ready = (
            {p.name: f"/assets/{row['id']}/files/{p.name}" for p in done.iterdir()}
            if done.exists()
            else {}
        )
        return {**row, "url": f"/assets/{row['id']}/media", "ready": bool(ready), "files": ready}

    @app.post("/assets", dependencies=guard, status_code=201)
    async def upload(file: Annotated[UploadFile, File()]) -> dict[str, Any]:
        limit = s.max_upload_mb * 1_048_576
        if files.free_mb() < s.max_upload_mb * 2:
            raise HTTPException(507, "The server is short of disk space.")
        fd, raw = tempfile.mkstemp(dir=files.root / "work")
        temporary = Path(raw)
        try:
            size = 0
            with os.fdopen(fd, "wb") as out:
                while chunk := await file.read(1 << 20):
                    size += len(chunk)
                    if size > limit:
                        raise HTTPException(
                            413, f"The file is over the limit of {s.max_upload_mb} MB."
                        )
                    await run_in_threadpool(out.write, chunk)
            if not size:
                raise HTTPException(422, "The file is empty.")
            row = await run_in_threadpool(service.add, temporary, file.filename or "Untitled")
        finally:
            temporary.unlink(missing_ok=True)
        job, _ = await run_in_threadpool(service.submit, "prepare", {"asset": row["id"]}, "high")
        return {"asset": shown(row), "job": service.show(job)}

    @app.get("/assets")
    def assets() -> list[dict[str, Any]]:
        return [shown(r) for r in store.list_assets()]

    def need(asset_id: str) -> dict[str, Any]:
        row = store.asset(asset_id)
        if not row:
            raise HTTPException(404, "There is no such media.")
        return row

    @app.get("/assets/{asset_id}")
    def asset(asset_id: str) -> dict[str, Any]:
        return shown(need(asset_id))

    @app.delete("/assets/{asset_id}", dependencies=guard, status_code=204)
    def remove(asset_id: str) -> None:
        need(asset_id)
        used = [p["name"] for p in store.list_projects()
                if asset_id in Project.model_validate((store.project(p["id"]) or {})["doc"]).assets()]  # fmt: skip
        if used:
            raise HTTPException(409, f"The project {used[0]!r} uses this media.")
        store.delete_asset(asset_id)
        files.forget(asset_id)

    @app.get("/assets/{asset_id}/media")
    def media(asset_id: str) -> FileResponse:
        row = need(asset_id)
        kind = mimetypes.guess_type(row["name"])[0] or "application/octet-stream"
        if not kind.startswith(("video/", "audio/", "image/")) or "svg" in kind:
            kind = "application/octet-stream"
        return FileResponse(files.fetch(asset_id), media_type=kind)

    @app.get("/assets/{asset_id}/files/{name}")
    def prepared(asset_id: str, name: str) -> FileResponse:
        return FileResponse(files.output_file(job_key("prepare", {"asset": asset_id}), name))

    @app.post("/luts", dependencies=guard, status_code=201)
    async def lut(file: Annotated[UploadFile, File()]) -> dict[str, str]:
        text = await file.read(20_000_001)
        if len(text) > 20_000_000:
            raise HTTPException(413, "A LUT may be 20 MB at most.")
        fd, raw = tempfile.mkstemp(dir=files.root / "work", suffix=".cube")
        path = Path(raw)
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(text)
            await run_in_threadpool(read_cube, path)
            return {"id": files.adopt_lut(path, sha256(path))}
        finally:
            path.unlink(missing_ok=True)

    # ---- jobs ------------------------------------------------------------------------------------------

    def find(job_id: str) -> dict[str, Any]:
        job = queue.get(job_id) or store.job(job_id)
        if not job:
            raise HTTPException(404, "There is no such job.")
        return job

    @app.post("/jobs", dependencies=guard, status_code=202)
    def new_job(body: NewJob, response: Response) -> dict[str, Any]:
        job, fresh = service.submit(body.op, body.params, body.priority, body.delay)
        if not fresh:
            response.status_code = 200  # the same work was already asked for
        return service.show(job)

    @app.get("/jobs")
    def jobs(limit: int = 50) -> list[dict[str, Any]]:
        return [service.show(j) for j in queue.recent(min(200, max(1, limit)))]

    @app.get("/jobs/{job_id}")
    def one_job(job_id: str) -> dict[str, Any]:
        return service.show(find(job_id))

    @app.post("/jobs/{job_id}/cancel", dependencies=guard)
    def cancel(job_id: str) -> dict[str, Any]:
        find(job_id)
        return service.show(queue.cancel(job_id) or find(job_id))

    @app.post("/jobs/{job_id}/retry", dependencies=guard)
    def retry(job_id: str) -> dict[str, Any]:
        find(job_id)
        return service.show(queue.retry(job_id) or find(job_id))

    @app.get("/jobs/{job_id}/files/{name:path}")
    def job_file(job_id: str, name: str, download: bool = False) -> FileResponse:
        path = files.output_file(find(job_id)["key"], name)
        kinds = {".m3u8": "application/vnd.apple.mpegurl", ".ts": "video/mp2t", ".otio": "application/json",
                 ".srt": "application/x-subrip"}  # fmt: skip
        return FileResponse(
            path, media_type=kinds.get(path.suffix), filename=path.name if download else None
        )

    @app.get("/jobs/{job_id}/report.{kind}")
    def job_report(job_id: str, kind: str) -> Response:
        import json

        job = find(job_id)
        if job["op"] != "qc" or kind not in report.FORMATS:
            raise HTTPException(404, "There is no such report.")
        path = files.output_file(job["key"], "qc.json")
        row = store.asset(job["params"]["asset"])
        make, media_type = report.FORMATS[kind]
        body = make(
            json.loads(path.read_text()), row["name"] if row else "Deleted file", path.parent
        )
        return Response(body, media_type=media_type,
                        headers={"content-disposition": f'attachment; filename="quality-report.{kind}"'})  # fmt: skip

    @app.get("/farm")
    def farm() -> dict[str, Any]:
        return {**queue.farm(), "jobs": [service.show(j) for j in queue.recent(60)]}

    # ---- projects ----------------------------------------------------------------------------------------

    @app.get("/projects")
    def projects() -> list[dict[str, Any]]:
        return store.list_projects()

    @app.get("/projects/{project_id}")
    def project(project_id: str) -> dict[str, Any]:
        row = store.project(project_id)
        if not row:
            raise HTTPException(404, "There is no such project.")
        return row

    @app.post("/projects", dependencies=guard, status_code=201)
    def create_project(body: SaveProject) -> dict[str, Any]:
        return store.save_project(None, body.project.name, body.project.model_dump(mode="json"), 0)

    @app.put("/projects/{project_id}", dependencies=guard)
    def save_project(project_id: str, body: SaveProject) -> dict[str, Any]:
        doc = body.project.model_dump(mode="json")
        try:
            return store.save_project(project_id, body.project.name, doc, body.version)
        except Conflict:
            raise HTTPException(
                409, "This project was changed somewhere else. Load it again."
            ) from None

    @app.post("/otio/export")
    def otio_export(body: Project) -> Response:
        import opentimelineio as otio

        timeline = otio_io.to_otio(body, asset_facts(store, body))
        text = otio.adapters.write_to_string(timeline, "otio_json")
        return Response(text, media_type="application/json")

    @app.post("/otio/import", dependencies=guard)
    def otio_import(body: Import) -> dict[str, Any]:
        rows = store.list_assets()

        def match(url: str, name: str) -> str | None:
            if own := re.match(r"streampulse:([0-9a-f]{16})/", url):
                return own[1] if store.asset(own[1]) else None
            wanted = {Path(url).name, name}
            return next((r["id"] for r in rows if r["name"] in wanted), None)

        done, lost = otio_io.from_otio(otio_io.read_text(body.text), match)
        return {"project": done.model_dump(mode="json"), "lost": lost}

    return app


def __getattr__(name: str) -> Any:
    """`app` is made when a server asks for it, so importing this module has no side effects."""
    if name == "app":
        trace.start("streampulse-media-api")
        return create()
    raise AttributeError(name)
