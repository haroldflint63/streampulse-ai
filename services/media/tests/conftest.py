"""Test films, made by FFmpeg so that the right answer is known exactly."""

import os
import shutil
import subprocess
import uuid
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
import redis

from streampulse_media.settings import Settings

Make = Callable[..., Path]


@pytest.fixture(scope="session")
def make(tmp_path_factory: pytest.TempPathFactory) -> Make:
    folder = tmp_path_factory.mktemp("films")

    def run(name: str, *args: str) -> Path:
        out = folder / name
        if not out.exists():
            subprocess.run(
                ["ffmpeg", "-v", "error", "-nostdin", "-y", *args, str(out)],
                check=True,
                timeout=120,
            )
        return out

    return run


X264 = ("-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p")


def moving(seconds: float, rate: str = "24", size: str = "640x360") -> str:
    """A moving picture with fine detail. testsrc2 stands still between its seconds, this does not."""
    return f"mandelbrot=s={size}:r={rate}:end_pts=400,trim=duration={seconds},format=yuv420p"


@pytest.fixture(scope="session")
def clean(make: Make) -> Path:
    """Ten seconds with nothing wrong: a moving picture and a tone that rises and falls."""
    return make(
        "clean.mp4", "-f", "lavfi", "-i", moving(10), "-f", "lavfi", "-i",
        "sine=440:r=48000:d=10,volume='0.5+0.3*sin(2*PI*t)':eval=frame,aformat=channel_layouts=stereo",
        *X264, "-c:a", "aac", "-shortest",
    )  # fmt: skip


@pytest.fixture(scope="session")
def cuts(make: Make) -> Path:
    """Five shots of 48 frames, so the cuts are at frames 48, 96, 144 and 192."""
    sources = [
        "mandelbrot=s=320x180:r=24", "smptebars=s=320x180:r=24", "life=s=320x180:r=24:mold=10:ratio=0.3",
        "color=c=0x305080:s=320x180:r=24", "testsrc2=s=320x180:r=24",
    ]  # fmt: skip
    inputs = [x for s in sources for x in ("-f", "lavfi", "-i", s)]
    trims = ";".join(
        f"[{i}:v]trim=end_frame=48,setsar=1,format=yuv420p,setpts=PTS-STARTPTS[v{i}]"
        for i in range(5)
    )
    joined = "".join(f"[v{i}]" for i in range(5))
    return make(
        "cuts.mp4",
        *inputs,
        "-filter_complex",
        f"{trims};{joined}concat=n=5[v]",
        "-map",
        "[v]",
        *X264,
    )


REDIS = os.environ.get("TEST_REDIS_URL", "")


@pytest.fixture
def settings(tmp_path: Path) -> Iterator[Settings]:
    if not REDIS:
        pytest.skip("Set TEST_REDIS_URL to run the queue tests.")
    prefix = f"test-{uuid.uuid4().hex[:8]}"
    yield Settings(media_dir=tmp_path, redis_url=REDIS, prefix=prefix, lease_s=2,
                   database_url=os.environ.get("TEST_DATABASE_URL", ""), api_token="")  # fmt: skip
    r = redis.Redis.from_url(REDIS)
    for key in r.scan_iter(f"{prefix}:*"):
        r.delete(key)
    shutil.rmtree(tmp_path, ignore_errors=True)
