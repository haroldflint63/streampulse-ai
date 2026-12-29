"""Quality reports as PDF, CSV, JSON and Excel."""

import csv
import io
import json
from pathlib import Path
from typing import Any

from fpdf import FPDF

from .ops import FONTS

HEAD = ("Severity", "Check", "Problem", "Timecode", "Frame", "Length (s)", "Detail", "What to do")


def _safe(value: Any) -> Any:
    """A spreadsheet runs a cell that starts with = + - or @. File names come from strangers."""
    return f"'{value}" if isinstance(value, str) and value[:1] in "=+-@\t\r" else value


def _rows(qc: dict[str, Any]) -> list[list[Any]]:
    titles = {c["id"]: c["title"] for c in qc["checks"]}
    return [
        [i["severity"], titles[i["check"]], i["title"], i.get("timecode", ""), i.get("frame", ""),
         round(i["end"] - i["start"], 3) if i.get("end") is not None and i.get("start") is not None else "",
         i["detail"], i["fix"]]
        for i in qc["issues"]
    ]  # fmt: skip


def as_json(qc: dict[str, Any], _: str, __: Path | None = None) -> bytes:
    return json.dumps(qc, indent=2).encode()


def as_csv(qc: dict[str, Any], _: str, __: Path | None = None) -> bytes:
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(HEAD)
    w.writerows([[_safe(v) for v in row] for row in _rows(qc)])
    return out.getvalue().encode("utf-8-sig")


def as_xlsx(qc: dict[str, Any], name: str, _: Path | None = None) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill

    book = Workbook()
    summary = book.active
    summary.title = "Summary"
    info = qc["info"]
    for row in [
        ["File", _safe(name)], ["Score", qc["score"]], ["Resolution", f"{info['width']}×{info['height']}"],
        ["Frames per second", round(info["fps_num"] / info["fps_den"], 3)], ["Length (s)", info["duration"]],
        ["Video", info["video_codec"]], ["Audio", info["audio_codec"]],
        ["Loudness (LUFS)", qc["measured"].get("loudness_lufs")], [],
        ["Check", "Result", "Why skipped"], *[[c["title"], c["status"], c["why"]] for c in qc["checks"]],
    ]:  # fmt: skip
        summary.append(row)
    summary.column_dimensions["A"].width = 44
    summary.column_dimensions["B"].width = 26
    summary.column_dimensions["C"].width = 44
    issues = book.create_sheet("Issues")
    issues.append(HEAD)
    colors = {"error": "F8D0D0", "warning": "FBE9C6", "info": "DCE6F8"}
    for row in _rows(qc):
        issues.append([_safe(v) for v in row])
        issues.cell(issues.max_row, 1).fill = PatternFill("solid", start_color=colors[row[0]])
    for cell in issues[1]:
        cell.font = Font(bold=True)
    for letter, width in zip("ABCDEFGH", (10, 34, 28, 14, 9, 10, 60, 60), strict=True):
        issues.column_dimensions[letter].width = width
        for cell in issues[letter]:
            cell.alignment = Alignment(wrap_text=True, vertical="top")
    issues.freeze_panes = "A2"
    issues.auto_filter.ref = issues.dimensions
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def as_pdf(qc: dict[str, Any], name: str, folder: Path | None = None) -> bytes:
    pdf = FPDF(format="A4")
    pdf.add_font("Plex", "", str(FONTS / "IBMPlexSans-Regular.ttf"))
    pdf.add_font("Plex", "B", str(FONTS / "IBMPlexSans-SemiBold.ttf"))
    pdf.set_auto_page_break(True, 18)
    pdf.set_title(f"Quality report: {name}")
    pdf.add_page()
    ink, soft = (24, 26, 34), (98, 102, 116)
    tone = {"failed": (190, 38, 48), "error": (190, 38, 48), "warning": (166, 104, 0),
            "passed": (24, 122, 74), "skipped": soft, "note": (44, 88, 176), "info": (44, 88, 176)}  # fmt: skip

    def line(
        text: str, size: float = 10, bold: bool = False, color: Any = ink, gap: float = 5
    ) -> None:
        pdf.set_font("Plex", "B" if bold else "", size)
        pdf.set_text_color(*color)
        pdf.multi_cell(0, gap, text, new_x="LMARGIN", new_y="NEXT")

    info = qc["info"]
    line("Quality report", 20, True, gap=10)
    line(name, 11, color=soft, gap=6)
    pdf.ln(3)
    errors, warnings = (sum(i["severity"] == s for i in qc["issues"]) for s in ("error", "warning"))
    line(f"Score {qc['score']} of 100", 15, True, gap=8)
    line(f"Errors: {errors}. Warnings: {warnings}. {info['width']}×{info['height']}, "
         f"{info['fps_num'] / info['fps_den']:.3f} frames per second, {info['duration']:.1f} s, "
         f"{info['video_codec']} and {info['audio_codec'] or 'no audio'}.")  # fmt: skip
    line("The score takes 15 points for each kind of error and 5 for each kind of warning. It helps to "
         "sort files and is not a broadcast standard.", 8.5, color=soft, gap=4.5)  # fmt: skip
    pdf.ln(4)
    line("Checks", 13, True, gap=8)
    for c in qc["checks"]:
        pdf.set_font("Plex", "B", 9.5)
        pdf.set_text_color(*tone[c["status"]])
        pdf.cell(20, 5.4, c["status"].capitalize())
        pdf.set_font("Plex", "", 9.5)
        pdf.set_text_color(*ink)
        text = c["title"] + (f". {c['why']}" if c["why"] else "")
        pdf.multi_cell(0, 5.4, text, new_x="LMARGIN", new_y="NEXT")
    if qc["issues"]:
        pdf.ln(4)
        line("What was found", 13, True, gap=8)
    for i in qc["issues"][:60]:
        if pdf.get_y() > 250:
            pdf.add_page()
        top = pdf.get_y()
        picture = folder / i["thumbnail"] if folder and i.get("thumbnail") else None
        left = pdf.l_margin
        if picture and picture.is_file():
            pdf.image(str(picture), left, top + 1, w=34)
            pdf.set_left_margin(left + 38)
            pdf.set_x(left + 38)
        at = f"  {i['timecode']}, frame {i['frame']}" if i.get("timecode") else ""
        line(f"{i['title']}{at}", 10, True, tone[i["severity"]], 5)
        line(i["detail"], 9, gap=4.6)
        line(i["fix"], 9, color=soft, gap=4.6)
        pdf.set_left_margin(left)
        pdf.set_xy(left, max(pdf.get_y(), top + (22 if picture else 0)) + 3)
    return bytes(pdf.output())


FORMATS = {
    "pdf": (as_pdf, "application/pdf"),
    "csv": (as_csv, "text/csv; charset=utf-8"),
    "json": (as_json, "application/json"),
    "xlsx": (as_xlsx, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
}
