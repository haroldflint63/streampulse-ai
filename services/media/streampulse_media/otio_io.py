"""Projects to and from OpenTimelineIO, the format editors use to exchange timelines."""

from fractions import Fraction
from pathlib import Path
from typing import Any, Literal

import opentimelineio as otio

from .ff import MediaError
from .project import Clip, Marker, Project, Rate, Track
from .text import TextSpec
from .timecode import nearest_rate

KEY = "streampulse"  # our own settings travel here, where other programs leave them alone


def _time(frames: int, rate: Fraction) -> Any:
    return otio.opentime.RationalTime(frames, float(rate))


def _range(start: int, length: int, rate: Fraction) -> Any:
    return otio.opentime.TimeRange(_time(start, rate), _time(length, rate))


def to_otio(project: Project, assets: dict[str, dict[str, Any]]) -> Any:
    """`assets` gives each media id its name, url, fps (num, den) and frames."""
    fps = project.fps.value
    timeline = otio.schema.Timeline(project.name)
    timeline.global_start_time = _time(0, fps)
    timeline.metadata[KEY] = {
        "width": project.width, "height": project.height,
        "fps": [project.fps.num, project.fps.den],
    }  # fmt: skip
    for m in project.markers:
        marker = otio.schema.Marker(m.name, _range(m.frame, 1, fps))
        marker.metadata[KEY] = {"color": m.color}
        timeline.tracks.markers.append(marker)
    for track in project.tracks:
        kind = otio.schema.TrackKind.Audio if track.kind == "audio" else otio.schema.TrackKind.Video
        t = otio.schema.Track(track.name or track.id, kind=kind)
        t.enabled = not track.muted
        t.metadata[KEY] = {"id": track.id}
        at = 0
        for clip in track.clips:
            if clip.start > at:
                t.append(otio.schema.Gap(source_range=_range(0, clip.start - at, fps)))
            t.append(_clip(clip, assets, fps))
            at = clip.start + clip.length
        timeline.tracks.append(t)
    return timeline


def _clip(clip: Clip, assets: dict[str, dict[str, Any]], fps: Fraction) -> Any:
    settings = clip.model_dump(mode="json", exclude_defaults=True)
    asset = assets.get(clip.asset or "")
    if asset:
        source = Fraction(*asset["fps"])
        reference: Any = otio.schema.ExternalReference(
            target_url=asset["url"], available_range=_range(0, asset["frames"], source)
        )
        name = asset["name"]
        # Counted in frames of the source, and as long as the clip is on the timeline.
        length = otio.opentime.RationalTime(clip.length, float(fps)).rescaled_to(float(source))
        span = otio.opentime.TimeRange(_time(clip.source_in, source), length)
    else:
        reference = otio.schema.MissingReference()
        name = clip.text.text if clip.text else clip.kind
        span = _range(0, clip.length, fps)
    out = otio.schema.Clip(name, media_reference=reference, source_range=span)
    if clip.speed != 1:
        out.effects.append(otio.schema.LinearTimeWarp(time_scalar=clip.speed))
    out.metadata[KEY] = settings
    return out


def from_otio(timeline: Any, find: Any) -> tuple[Project, list[str]]:
    """Reads a timeline from any program. `find(url, name)` gives the id of matching media, or None.
    Returns the project and what could not be carried over."""
    if not isinstance(timeline, otio.schema.Timeline):
        raise MediaError("The file does not hold a timeline.")
    own = dict(timeline.metadata.get(KEY, {}))
    first = next(iter(timeline.find_clips()), None)
    if first is None:
        raise MediaError("The timeline has no clips.")
    if "fps" in own:
        rate = Fraction(*[int(v) for v in own["fps"]])
    else:
        start = timeline.global_start_time
        rate = nearest_rate(
            Fraction(
                start.rate if start else first.trimmed_range().duration.rate
            ).limit_denominator(1001)
        )
    lost: list[str] = []
    tracks = []
    for i, t in enumerate(timeline.tracks):
        if not isinstance(t, otio.schema.Track):
            lost.append(f"{t.name or 'An item'}: nested timelines")
            continue
        clips = []
        for item in t:
            if isinstance(item, otio.schema.Transition):
                lost.append(f"{t.name}: a {item.transition_type or 'transition'}")
                continue
            if not isinstance(item, otio.schema.Clip):
                if not isinstance(item, otio.schema.Gap):
                    lost.append(f"{t.name}: {item.name or type(item).__name__}")
                continue
            at = item.range_in_parent()
            start, length = _frames(at.start_time, rate), _frames(at.duration, rate)
            settings = dict(item.metadata.get(KEY, {}))
            url = getattr(item.media_reference, "target_url", "")
            asset = find(url, item.name) if url else None
            if settings.get("kind") in ("text", "color"):
                clips.append(
                    Clip.model_validate({**_plain(settings), "start": start, "length": length})
                )
                continue
            if asset is None:
                lost.append(f"{item.name}: its media is not in the library")
                continue
            speed = 1.0
            for effect in item.effects:
                if isinstance(effect, otio.schema.LinearTimeWarp):
                    speed = effect.time_scalar
                else:
                    lost.append(f"{item.name}: effect {effect.effect_name or effect.name}")
            base = {k: v for k, v in _plain(settings).items() if k not in ("asset", "source_in")}
            clips.append(
                Clip.model_validate(
                    {
                        "id": f"clip-{i}-{len(clips)}",
                        **base,
                        "kind": "media",
                        "asset": asset,
                        "start": start,
                        "length": length,
                        "speed": speed,
                        "source_in": round(item.trimmed_range().start_time.value),
                    }
                )
            )
        kind: Literal["audio", "video"] = (
            "audio" if t.kind == otio.schema.TrackKind.Audio else "video"
        )
        name = dict(t.metadata.get(KEY, {})).get("id") or f"track-{i}"
        tracks.append(Track(id=name, kind=kind, name=t.name, muted=not t.enabled, clips=clips))
    markers = [
        Marker(frame=_frames(m.marked_range.start_time, rate), name=m.name,
               **({"color": m.metadata[KEY]["color"]} if KEY in m.metadata else {}))
        for m in timeline.tracks.markers
    ]  # fmt: skip
    project = Project(
        name=timeline.name or "Imported", fps=Rate(num=rate.numerator, den=rate.denominator),
        width=int(own.get("width", 1920)), height=int(own.get("height", 1080)), tracks=tracks,
        markers=markers,
    )  # fmt: skip
    return project, lost


def _frames(t: Any, rate: Fraction) -> int:
    return round(float(t.rescaled_to(float(rate)).value))


def _plain(value: Any) -> Any:
    """OTIO's own containers, as ordinary ones."""
    if hasattr(value, "items"):
        return {str(k): _plain(v) for k, v in value.items()}
    if isinstance(value, str) or not hasattr(value, "__iter__"):
        return value
    return [_plain(v) for v in value]


def write(timeline: Any, path: Path) -> None:
    otio.adapters.write_to_file(timeline, str(path))


def read_text(text: str) -> Any:
    try:
        return otio.adapters.read_from_string(text, "otio_json")
    except Exception as exc:  # the library raises many kinds
        raise MediaError("This is not a readable .otio file.") from exc


__all__ = ["TextSpec", "from_otio", "read_text", "to_otio", "write"]
