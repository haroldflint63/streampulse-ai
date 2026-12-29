import json
import os
import platform
import subprocess
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import psutil

from streampulse_media import ff

ROOT = Path(__file__).resolve().parents[3]
TRAILER = ROOT / "apps/web/public/media/sintel-trailer.mp4"
X264 = ("-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p")


def make(out: Path, *args: str) -> Path:
    cmd = ["ffmpeg", "-v", "error", "-nostdin", "-y", *args, str(out)]
    subprocess.run(cmd, check=True, timeout=300)
    return out


def machine() -> dict[str, Any]:
    cpu = platform.processor()
    if platform.system() == "Darwin":
        said = subprocess.run(["sysctl", "-n", "machdep.cpu.brand_string"], capture_output=True)
        cpu = said.stdout.decode().strip()
    elif Path("/proc/cpuinfo").exists():
        names = [x for x in Path("/proc/cpuinfo").read_text().splitlines() if "model name" in x]
        cpu = names[0].split(":")[1].strip() if names else cpu
    return {
        "cpu": cpu,
        "cores": os.cpu_count(),
        "memoryGb": round(psutil.virtual_memory().total / 2**30),
        "os": f"{platform.system()} {platform.release()}",
        "ffmpeg": ff.version(),
        "python": platform.python_version(),
    }


def save(name: str, result: dict[str, Any]) -> None:
    out = ROOT / "bench/results" / f"{name}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    body = {"measuredAt": datetime.now(UTC).isoformat(), "machine": machine(), **result}
    out.write_text(json.dumps(body, indent=2) + "\n")
    print(json.dumps(result, indent=2))
