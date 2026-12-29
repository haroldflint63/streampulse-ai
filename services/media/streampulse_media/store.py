"""What must outlive Redis: media, projects, and the history of finished jobs.

PostgreSQL in Docker Compose, or a SQLite file when no database is configured.
"""

import time
import uuid
from typing import Any

from sqlalchemy import (
    JSON,
    Column,
    Float,
    Integer,
    MetaData,
    String,
    Table,
    create_engine,
    delete,
    insert,
    select,
    update,
)
from sqlalchemy.engine import Row

meta = MetaData()
assets = Table(
    "media_assets", meta,
    Column("id", String(16), primary_key=True),
    Column("sha256", String(64), nullable=False, unique=True),
    Column("name", String(200), nullable=False),
    Column("info", JSON, nullable=False),
    Column("created", Float, nullable=False),
)  # fmt: skip
projects = Table(
    "studio_projects", meta,
    Column("id", String(16), primary_key=True),
    Column("name", String(200), nullable=False),
    Column("doc", JSON, nullable=False),
    Column("version", Integer, nullable=False),
    Column("updated", Float, nullable=False),
)  # fmt: skip
history = Table(
    "render_history", meta,
    Column("id", String(16), primary_key=True),
    Column("op", String(40), nullable=False),
    Column("state", String(12), nullable=False),
    Column("job", JSON, nullable=False),
    Column("finished", Float, nullable=False, index=True),
)  # fmt: skip


class Conflict(Exception):
    """Somebody else saved the project first."""


class Store:
    def __init__(self, url: str) -> None:
        self.engine = create_engine(url, pool_pre_ping=True)
        meta.create_all(self.engine)

    @staticmethod
    def _dict(row: Row[Any] | None) -> dict[str, Any] | None:
        return dict(row._mapping) if row else None

    def add_asset(self, sha256: str, name: str, info: dict[str, Any]) -> dict[str, Any]:
        with self.engine.begin() as c:
            known = self._dict(c.execute(select(assets).where(assets.c.sha256 == sha256)).first())
            if known:
                return known
            row = {
                "id": sha256[:16], "sha256": sha256, "name": name[:200], "info": info,
                "created": time.time(),
            }  # fmt: skip
            c.execute(insert(assets).values(row))
            return row

    def asset(self, asset_id: str) -> dict[str, Any] | None:
        with self.engine.connect() as c:
            return self._dict(c.execute(select(assets).where(assets.c.id == asset_id)).first())

    def list_assets(self) -> list[dict[str, Any]]:
        with self.engine.connect() as c:
            rows = c.execute(select(assets).order_by(assets.c.created.desc()).limit(200))
            return [dict(r._mapping) for r in rows]

    def delete_asset(self, asset_id: str) -> None:
        with self.engine.begin() as c:
            c.execute(delete(assets).where(assets.c.id == asset_id))

    def save_project(
        self, project_id: str | None, name: str, doc: dict[str, Any], version: int
    ) -> dict[str, Any]:
        """Saves if nobody else saved since `version` was read. Otherwise raises Conflict."""
        now = time.time()
        with self.engine.begin() as c:
            if project_id is None:
                row = {
                    "id": uuid.uuid4().hex[:16], "name": name[:200], "doc": doc, "version": 1,
                    "updated": now,
                }  # fmt: skip
                c.execute(insert(projects).values(row))
                return row
            done = c.execute(
                update(projects)
                .where(projects.c.id == project_id, projects.c.version == version)
                .values(name=name[:200], doc=doc, version=version + 1, updated=now)
            )
            if done.rowcount == 0:
                raise Conflict
        return {
            "id": project_id, "name": name, "doc": doc, "version": version + 1, "updated": now
        }  # fmt: skip

    def project(self, project_id: str) -> dict[str, Any] | None:
        with self.engine.connect() as c:
            row = c.execute(select(projects).where(projects.c.id == project_id)).first()
            return self._dict(row)

    def list_projects(self) -> list[dict[str, Any]]:
        columns = (projects.c.id, projects.c.name, projects.c.version, projects.c.updated)
        with self.engine.connect() as c:
            rows = c.execute(select(*columns).order_by(projects.c.updated.desc()).limit(200))
            return [dict(r._mapping) for r in rows]

    def record_job(self, job: dict[str, Any]) -> None:
        row = {
            "op": job["op"], "state": job["state"], "job": job,
            "finished": job["finished"] or time.time(),
        }  # fmt: skip
        with self.engine.begin() as c:
            if (
                c.execute(update(history).where(history.c.id == job["id"]).values(row)).rowcount
                == 0
            ):
                c.execute(insert(history).values(id=job["id"], **row))

    def job(self, job_id: str) -> dict[str, Any] | None:
        with self.engine.connect() as c:
            row = c.execute(select(history.c.job).where(history.c.id == job_id)).first()
            return dict(row[0]) if row else None
