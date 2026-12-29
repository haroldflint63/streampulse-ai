"""Compares an encode with its source, frame by frame."""

import re
from pathlib import Path
from typing import Any

from . import ff
from .ff import SAFE_INPUT, MediaError, Progress


def compare(source: Path, encode: Path, folder: Path, progress: Progress | None = None,
            cancelled: Any = None) -> dict[str, Any]:  # fmt: skip
    """PSNR and SSIM, and VMAF where this FFmpeg has it. The encode is scaled to the source."""
    a, b = ff.probe(source), ff.probe(encode)
    if not (a.has_video and b.has_video):
        raise MediaError("Both files need a picture.")
    names = {"psnr": folder / "psnr.txt", "ssim": folder / "ssim.txt"}
    vmaf = "libvmaf" in ff.filters()
    rate = f"fps={a.fps_num}/{a.fps_den}"
    # Both start at zero, so frame 1 is compared with frame 1.
    graph = (
        f"[1:v]{rate},scale={a.width}:{a.height}:flags=bicubic,format=yuv420p,setpts=PTS-STARTPTS,"
        f"split={3 if vmaf else 2}[e1][e2]{'[e3]' if vmaf else ''};"
        f"[0:v]{rate},format=yuv420p,setpts=PTS-STARTPTS,split={3 if vmaf else 2}[s1][s2]{'[s3]' if vmaf else ''};"
        f"[e1][s1]psnr=stats_file={names['psnr']}:shortest=1[o1];"
        f"[e2][s2]ssim=stats_file={names['ssim']}:shortest=1[o2]"
        + (";[e3][s3]libvmaf=shortest=1[o3]" if vmaf else "")
    )
    outs = [
        x
        for o in ("o1", "o2", *(["o3"] if vmaf else []))
        for x in ("-map", f"[{o}]", "-f", "null", "-")
    ]
    said = ff.run(
        [*SAFE_INPUT, "-i", str(source), *SAFE_INPUT, "-i", str(encode), "-filter_complex", graph, *outs],
        a.duration, progress, cancelled,
    )  # fmt: skip
    psnr = [_num(x) for x in re.findall(r"psnr_avg:(\S+)", names["psnr"].read_text())]
    ssim = [float(x) for x in re.findall(r"All:([\d.]+)", names["ssim"].read_text())]
    for f in names.values():
        f.unlink()
    if not psnr or not ssim:
        raise MediaError("The two files have no frames in common.")
    score = re.findall(r"VMAF score: ([\d.]+)", said)
    every = max(1, len(ssim) // 400)
    low = sorted(range(len(ssim)), key=lambda i: ssim[i])[:5]
    return {
        "frames": len(ssim),
        "psnr": round(sum(psnr) / len(psnr), 3),
        "ssim": round(sum(ssim) / len(ssim), 5),
        "vmaf": float(score[0]) if score else None,
        "vmaf_note": "" if vmaf else "This FFmpeg was built without libvmaf.",
        "worst": [{"frame": i, "time": round(i / float(a.fps), 3), "ssim": ssim[i]} for i in low],
        "curve": [[round(i / float(a.fps), 2), ssim[i]] for i in range(0, len(ssim), every)],
        "size_ratio": round(b.size / a.size, 4),
    }


def _num(text: str) -> float:
    return 100.0 if text == "inf" else float(text)  # identical frames
