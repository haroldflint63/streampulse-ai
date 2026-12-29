"""Settings, read once from environment variables."""

import os
from dataclasses import dataclass, field
from pathlib import Path


def _int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    try:
        value = int(raw) if raw else default
    except ValueError as exc:
        raise SystemExit(f"{name} must be a whole number, not {raw!r}") from exc
    if value <= 0:
        raise SystemExit(f"{name} must be more than 0")
    return value


@dataclass(frozen=True)
class Settings:
    media_dir: Path = field(default_factory=lambda: Path(os.environ.get("MEDIA_DIR") or "data"))
    redis_url: str = field(
        default_factory=lambda: os.environ.get("REDIS_URL") or "redis://127.0.0.1:6379"
    )
    database_url: str = field(default_factory=lambda: os.environ.get("MEDIA_DATABASE_URL") or "")
    web_origin: str = field(
        default_factory=lambda: os.environ.get("WEB_ORIGIN") or "http://localhost:3000"
    )
    # Needed for every change when set. Leave empty only on a private machine.
    api_token: str = field(default_factory=lambda: os.environ.get("MEDIA_API_TOKEN") or "")
    max_upload_mb: int = field(default_factory=lambda: _int("MAX_UPLOAD_MB", 500))
    max_duration_s: int = field(default_factory=lambda: _int("MAX_DURATION_S", 1_800))
    max_pixels: int = field(default_factory=lambda: _int("MAX_PIXELS", 4096 * 2304))
    max_queued: int = field(default_factory=lambda: _int("MAX_QUEUED_JOBS", 200))
    job_timeout_s: int = field(default_factory=lambda: _int("JOB_TIMEOUT_S", 1_800))
    lease_s: int = field(default_factory=lambda: _int("JOB_LEASE_S", 15))
    prefix: str = field(default_factory=lambda: os.environ.get("QUEUE_PREFIX") or "media")

    @property
    def sql_url(self) -> str:
        if self.database_url:
            return self.database_url.replace("postgres://", "postgresql://", 1).replace(
                "postgresql://", "postgresql+psycopg://", 1
            )
        return f"sqlite:///{self.media_dir / 'media.db'}"
