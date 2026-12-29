"""Motion: how much moves, how the camera moves, where the subject is, and how to follow it."""

import itertools
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from numpy.typing import NDArray

from .ff import MediaInfo, Progress
from .frames import Frame, read

Gray = NDArray[np.uint8]


@dataclass(frozen=True)
class CameraMove:
    """Camera movement between two frames, as shares of the frame per second, and degrees."""

    pan: float
    tilt: float
    zoom: float
    roll: float


def camera_move(a: Gray, b: Gray, dt: float) -> CameraMove | None:
    """Fits one movement to many tracked points. Points on moving objects disagree with the rest,
    and RANSAC leaves them out. None when there is too little to track."""
    points = cv2.goodFeaturesToTrack(a, 200, 0.01, 8)
    if points is None or len(points) < 12:
        return None
    moved, ok, _ = cv2.calcOpticalFlowPyrLK(a, b, points, None)
    good = ok.reshape(-1) == 1
    if good.sum() < 12:
        return None
    matrix, inliers = cv2.estimateAffinePartial2D(
        points[good], moved[good], method=cv2.RANSAC, ransacReprojThreshold=1.5
    )
    if matrix is None or inliers.sum() < 0.4 * good.sum():
        return None
    h, w = a.shape
    centre = matrix[:, :2] @ np.array([w / 2, h / 2]) + matrix[:, 2]
    return CameraMove(
        # The picture moves left when the camera pans right.
        pan=float(-(centre[0] - w / 2) / w / dt),
        tilt=float((centre[1] - h / 2) / h / dt),
        zoom=float((np.hypot(matrix[0, 0], matrix[1, 0]) - 1) / dt),
        roll=float(-np.degrees(np.arctan2(matrix[1, 0], matrix[0, 0])) / dt),
    )


def describe(moves: list[CameraMove]) -> str:
    """A shot's camera movement in words."""
    if not moves:
        return "unclear"
    pan, tilt, zoom = (
        float(np.median([getattr(m, f) for m in moves])) for f in ("pan", "tilt", "zoom")
    )
    words = []
    if abs(pan) > 0.03:
        words.append("pan right" if pan > 0 else "pan left")
    if abs(tilt) > 0.03:
        words.append("tilt up" if tilt > 0 else "tilt down")
    if abs(zoom) > 0.03:
        words.append("push in" if zoom > 0 else "pull out")
    if words:
        return " and ".join(words)
    shake = float(np.median([abs(m.pan) + abs(m.tilt) for m in moves]))
    return "handheld" if shake > 0.03 else "still"


def motion(
    path: Path, info: MediaInfo, shots: list[dict[str, Any]], progress: Progress | None = None
) -> dict[str, Any]:
    """Movement ten times a second, and the camera's movement in each shot."""
    from fractions import Fraction

    rate = Fraction(10)
    size = (320, max(2, round(320 * info.height / info.width / 2) * 2))
    starts = [s["start"] for s in shots]
    level: list[float] = []
    subject: list[tuple[float, float]] = []
    by_shot: dict[int, list[CameraMove]] = {}
    before: Gray | None = None
    was = -1
    total = max(1.0, info.duration * 10)
    for i, frame in enumerate(read(path, info, size=size, fps=rate, pixel="gray")):
        shot = max(0, int(np.searchsorted(starts, i / 10 + 0.05, side="right")) - 1)
        if before is None or shot != was:
            level.append(0.0)
            subject.append(interest(frame, None))
        else:
            level.append(float(np.mean(cv2.absdiff(before, frame))) / 255)
            subject.append(interest(frame, before))
            if move := camera_move(before, frame, 0.1):
                by_shot.setdefault(shot, []).append(move)
        before, was = frame, shot
        if progress and i % 20 == 0:
            progress(min(1.0, i / total))
    return {
        "rate": 10,
        "level": [round(v, 4) for v in level],
        "subject": [[round(x, 3), round(y, 3)] for x, y in subject],
        "camera": [describe(by_shot.get(s["index"], [])) for s in shots],
    }


def interest(frame: Gray, before: Gray | None) -> tuple[float, float]:
    """Where the eye is likely to go: detail and movement, with a mild pull to the centre."""
    small = cv2.resize(frame, (80, 45), interpolation=cv2.INTER_AREA).astype(np.float32)
    detail = np.abs(cv2.Laplacian(small, cv2.CV_32F))
    weight = cv2.GaussianBlur(detail, (0, 0), 3)
    if before is not None:
        old = cv2.resize(before, (80, 45), interpolation=cv2.INTER_AREA).astype(np.float32)
        weight = weight + 2 * cv2.GaussianBlur(np.abs(small - old), (0, 0), 3)
    y, x = np.mgrid[0:45, 0:80].astype(np.float32)
    pull = np.exp(-(((x - 39.5) / 48) ** 2) - ((y - 22) / 34) ** 2)
    weight = (weight * pull) ** 2 + 1e-6
    total = float(weight.sum())
    return float((weight * x).sum() / total / 79), float((weight * y).sum() / total / 44)


def follow(
    subject: list[list[float]], rate: float, cuts: list[float], share: float, reach: float = 0.9
) -> list[float]:
    """Centre of a narrower picture that follows the subject: smooth inside a shot, free to jump on a
    cut. `share` is the part of the width that stays visible."""
    if not subject:
        return []
    x = np.array([s[0] for s in subject])
    out = np.empty_like(x)
    edges = sorted({0, len(x), *(min(len(x), max(0, round(c * rate))) for c in cuts)})
    for a, b in itertools.pairwise(edges):
        part = x[a:b]
        sigma = max(1.0, reach * rate)
        t = np.arange(len(part))
        w = np.exp(-0.5 * ((t[:, None] - t[None, :]) / sigma) ** 2)
        smooth = (w @ part) / w.sum(1)
        # A subject that hardly moves gets a camera that does not move at all.
        out[a:b] = np.median(part) if np.ptp(smooth) < share * 0.25 else smooth
    return [float(v) for v in np.clip(out, share / 2, 1 - share / 2)]


class Tracker:
    """Follows a box from frame to frame.

    Points inside the box are followed there and back. Points that do not return to where they
    started were lost, and the box moves with the median of the rest. When too few are left, it
    searches nearby for the picture it started with, and says so if it finds nothing.
    """

    def __init__(self, frame: Frame, box: tuple[float, float, float, float]) -> None:
        self.gray = cv2.cvtColor(frame, cv2.COLOR_RGB2GRAY)
        self.box = box
        x, y, w, h = (round(v) for v in box)
        self.first = self.gray[max(0, y) : y + h, max(0, x) : x + w].copy()
        self.lost = False

    def step(self, frame: Frame) -> tuple[float, float, float, float] | None:
        gray = cv2.cvtColor(frame, cv2.COLOR_RGB2GRAY)
        moved = self._flow(gray) if not self.lost else None
        if moved is not None and self._alike(gray, moved) < 0.35:
            moved = None
        if moved is None:
            moved = self._search(gray)
        self.gray = gray
        self.lost = moved is None
        if moved is not None:
            self.box = moved
        return moved

    def _flow(self, gray: Gray) -> tuple[float, float, float, float] | None:
        x, y, w, h = self.box
        gx, gy = np.meshgrid(
            np.linspace(x + w * 0.1, x + w * 0.9, 10), np.linspace(y + h * 0.1, y + h * 0.9, 10)
        )
        p = np.stack([gx.ravel(), gy.ravel()], 1).astype(np.float32).reshape(-1, 1, 2)
        there, ok1, _ = cv2.calcOpticalFlowPyrLK(self.gray, gray, p, None)
        back, ok2, _ = cv2.calcOpticalFlowPyrLK(gray, self.gray, there, None)
        error = np.linalg.norm((back - p).reshape(-1, 2), axis=1)
        good = (ok1.ravel() == 1) & (ok2.ravel() == 1) & (error < 1.0)
        if good.sum() < 10:
            return None
        a, b = p.reshape(-1, 2)[good], there.reshape(-1, 2)[good]
        dx, dy = np.median(b - a, axis=0)
        before = np.linalg.norm(a - np.median(a, 0), axis=1)
        after = np.linalg.norm(b - np.median(b, 0), axis=1)
        far = before > 2
        scale = float(np.median(after[far] / before[far])) if far.sum() > 5 else 1.0
        nw, nh = w * scale, h * scale
        return float(x + dx + (w - nw) / 2), float(y + dy + (h - nh) / 2), nw, nh

    def _alike(self, gray: Gray, box: tuple[float, float, float, float]) -> float:
        x, y, w, h = (round(v) for v in box)
        patch = gray[max(0, y) : y + h, max(0, x) : x + w]
        if patch.size == 0 or min(patch.shape) < 4:
            return -1.0
        same = cv2.resize(patch, (self.first.shape[1], self.first.shape[0]))
        return float(cv2.matchTemplate(same, self.first, cv2.TM_CCOEFF_NORMED)[0, 0])

    def _search(self, gray: Gray) -> tuple[float, float, float, float] | None:
        h, w = self.first.shape
        if gray.shape[0] < h or gray.shape[1] < w:
            return None
        found = cv2.matchTemplate(gray, self.first, cv2.TM_CCOEFF_NORMED)
        _, best, _, at = cv2.minMaxLoc(found)
        return (float(at[0]), float(at[1]), float(w), float(h)) if best > 0.75 else None


def flow_picture(a: Frame, b: Frame) -> Frame:
    """Optical flow as colour: hue is the direction, brightness the speed."""
    ga, gb = (cv2.cvtColor(f, cv2.COLOR_RGB2GRAY) for f in (a, b))
    flow = cv2.calcOpticalFlowFarneback(ga, gb, None, 0.5, 3, 21, 3, 5, 1.1, 0)
    speed, angle = cv2.cartToPolar(flow[..., 0], flow[..., 1])
    hsv = np.zeros_like(a)
    hsv[..., 0] = angle * 90 / np.pi
    hsv[..., 1] = 230
    hsv[..., 2] = np.clip(speed / max(4.0, float(np.percentile(speed, 99))) * 255, 0, 255)
    out: Frame = cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB).astype(np.uint8)
    return out
