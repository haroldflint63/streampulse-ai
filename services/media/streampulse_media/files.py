"""Where media lives on disk. Originals are written once and never changed."""

import hashlib
import os
import re
import shutil
import tempfile
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path


class Files:
    def __init__(self, root: Path) -> None:
        self.root = root.resolve()
        for d in ("originals", "outputs", "work", "luts"):
            (self.root / d).mkdir(parents=True, exist_ok=True)

    def original(self, asset_id: str) -> Path:
        if not re.fullmatch(r"[0-9a-f]{16}", asset_id):
            raise FileNotFoundError(asset_id)
        return self.root / "originals" / asset_id

    def output(self, key: str) -> Path:
        if not re.fullmatch(r"[0-9a-f]{32}", key):
            raise FileNotFoundError(key)
        return self.root / "outputs" / key

    def output_file(self, key: str, name: str) -> Path:
        """One file of a finished job. Never anything outside that job's folder."""
        folder = self.output(key).resolve()
        path = (folder / name).resolve()
        if not path.is_relative_to(folder) or not path.is_file():
            raise FileNotFoundError(name)
        return path

    def adopt(self, temporary: Path, sha256: str) -> Path:
        target = self.original(sha256[:16])
        if target.exists():
            temporary.unlink()
        else:
            os.replace(temporary, target)
            target.chmod(0o444)
        return target

    def lut(self, lut_id: str) -> Path:
        path = self.root / "luts" / f"{lut_id}.cube"
        if not re.fullmatch(r"[0-9a-f]{16}", lut_id) or not path.is_file():
            raise FileNotFoundError(lut_id)
        return path

    def adopt_lut(self, temporary: Path, sha256: str) -> str:
        os.replace(temporary, self.root / "luts" / f"{sha256[:16]}.cube")
        return sha256[:16]

    @contextmanager
    def work(self, key: str) -> Iterator[Path]:
        """A private folder for one attempt. Only a finished attempt becomes the job's output, in
        one rename, so nobody can see half a result."""
        folder = Path(tempfile.mkdtemp(prefix=f"{key[:12]}-", dir=self.root / "work"))
        try:
            yield folder
        finally:
            shutil.rmtree(folder, ignore_errors=True)

    def publish(self, folder: Path, key: str) -> Path:
        target = self.output(key)
        if (
            target.exists()
        ):  # an earlier attempt got this far, and the same work gives the same result
            shutil.rmtree(folder, ignore_errors=True)
            return target
        os.replace(folder, target)
        target.chmod(0o755)
        return target

    def sweep(self, older_than_s: float) -> None:
        """Removes what a killed worker left half done."""
        for left in (self.root / "work").iterdir():
            if time.time() - left.stat().st_mtime > older_than_s:
                if left.is_dir():
                    shutil.rmtree(left, ignore_errors=True)
                else:
                    left.unlink(missing_ok=True)

    def free_mb(self) -> int:
        return shutil.disk_usage(self.root).free // 1_048_576


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()
