"""Keeps a copy of originals and finished jobs in S3 or anything that speaks its language, such as
Cloudflare R2 or MinIO. Optional: set S3_BUCKET.

The local disk stays the place where work happens. The bucket lets workers on other machines share
files, and brings them back when a disk is lost.
"""

import logging
import os
from functools import cached_property
from pathlib import Path
from typing import Any

log = logging.getLogger("bucket")


class Bucket:
    """Every method does nothing when no bucket is set."""

    def __init__(self, name: str | None = None) -> None:
        self.name = os.environ.get("S3_BUCKET", "") if name is None else name
        self.prefix = os.environ.get("S3_PREFIX", "streampulse").strip("/")

    @cached_property
    def client(self) -> Any:
        import boto3
        from botocore.config import Config

        # Keys come from AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or from the machine's role.
        return boto3.client(
            "s3", endpoint_url=os.environ.get("S3_ENDPOINT") or None,
            region_name=os.environ.get("S3_REGION") or "auto",
            config=Config(connect_timeout=5, read_timeout=60,
                          retries={"mode": "adaptive", "max_attempts": 4}),
        )  # fmt: skip

    def key(self, *parts: str) -> str:
        return "/".join([self.prefix, *parts])

    def put(self, path: Path, *key: str) -> None:
        if self.name:
            self.client.upload_file(str(path), self.name, self.key(*key))

    def put_folder(self, folder: Path, *key: str) -> None:
        """result.json goes last. While it is missing, the job does not count as finished."""
        if not self.name:
            return
        files = [p for p in folder.rglob("*") if p.is_file()]
        for p in sorted(files, key=lambda p: (p.name == "result.json", str(p))):
            self.put(p, *key, p.relative_to(folder).as_posix())

    def get(self, target: Path, *key: str) -> bool:
        """Brings a file back. It appears under its name only when it is complete."""
        if not self.name:
            return False
        from botocore.exceptions import ClientError

        target.parent.mkdir(parents=True, exist_ok=True)
        part = target.with_name(f"{target.name}.{os.getpid()}.part")
        try:
            self.client.download_file(self.name, self.key(*key), str(part))
        except ClientError as exc:
            part.unlink(missing_ok=True)
            if exc.response["Error"]["Code"] in ("404", "NoSuchKey"):
                return False
            raise
        os.replace(part, target)
        return True

    def get_folder(self, target: Path, *key: str) -> bool:
        if not self.name:
            return False
        start = self.key(*key) + "/"
        pages = self.client.get_paginator("list_objects_v2").paginate(
            Bucket=self.name, Prefix=start
        )
        names = [o["Key"][len(start) :] for page in pages for o in page.get("Contents", [])]
        if "result.json" not in names:
            return False
        for name in names:
            path = (target / name).resolve()
            if path.is_relative_to(target.resolve()):
                self.get(path, *key, name)
        return True

    def delete(self, *key: str) -> None:
        if self.name:
            self.client.delete_object(Bucket=self.name, Key=self.key(*key))
