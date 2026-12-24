"""Read text off a schedule screenshot using macOS Vision.

Runs on-device: no API key, no network, no per-image cost, and typically under a second
for a full-page screenshot. Vision returns individual text observations with bounding
boxes rather than rows, so `group_rows` rebuilds the table before parsing.

Import is deferred and guarded — Vision only exists on macOS, and the rest of the
schedule pipeline is pure Python that must stay importable (and testable) without it.
"""

from __future__ import annotations

import sys
from typing import Any


class OcrUnavailable(RuntimeError):
    """Raised when the macOS Vision framework cannot be loaded."""


def _load_vision():
    try:
        import Quartz
        import Vision
        from Foundation import NSURL
    except ImportError as error:  # pragma: no cover - platform dependent
        raise OcrUnavailable(
            "The part of AATA that reads pictures is missing. Double-click the Start AATA file again to add it."
            if sys.platform == "darwin"
            else "Reading pictures works only on a Mac for now. You can add your classes in the calendar."
        ) from error
    return Quartz, Vision, NSURL


def read_lines(image_path: str, accurate: bool = True) -> list[dict[str, Any]]:
    """Recognise text, returning one entry per observation in reading order."""
    Quartz, Vision, NSURL = _load_vision()

    source = Quartz.CGImageSourceCreateWithURL(NSURL.fileURLWithPath_(image_path), None)
    if source is None:
        raise ValueError(f"Not a readable image: {image_path}")
    image = Quartz.CGImageSourceCreateImageAtIndex(source, 0, None)
    if image is None:
        raise ValueError(f"Image has no decodable frame: {image_path}")

    request = Vision.VNRecognizeTextRequest.alloc().init()
    request.setRecognitionLevel_(0 if accurate else 1)
    request.setUsesLanguageCorrection_(True)

    handler = Vision.VNImageRequestHandler.alloc().initWithCGImage_options_(image, None)
    succeeded, error = handler.performRequests_error_([request], None)
    if not succeeded:
        raise RuntimeError(f"Vision could not process the image: {error}")

    lines: list[dict[str, Any]] = []
    for observation in request.results() or []:
        candidates = observation.topCandidates_(1)
        if not candidates:
            continue
        best = candidates[0]
        box = observation.boundingBox()
        lines.append({
            "text": str(best.string()),
            "confidence": round(float(best.confidence()), 3),
            "x": round(float(box.origin.x), 4),
            # Vision's origin is bottom-left; flip so y grows downward like the page.
            "y": round(1.0 - float(box.origin.y) - float(box.size.height), 4),
            "w": round(float(box.size.width), 4),
            "h": round(float(box.size.height), 4),
        })
    lines.sort(key=lambda line: (round(line["y"], 2), line["x"]))
    return lines


def group_rows(lines: list[dict[str, Any]], tolerance: float = 0.012) -> list[list[str]]:
    """Cluster observations sharing a baseline back into table rows.

    Vision emits each cell separately, so a six-column schedule arrives as six
    observations whose reading order interleaves with neighbouring rows. Clustering on
    the vertical centre restores the row, and sorting by x restores column order.
    """
    rows: list[dict[str, Any]] = []
    for line in sorted(lines, key=lambda item: item["y"] + item["h"] / 2):
        centre = line["y"] + line["h"] / 2
        for row in rows:
            if abs(row["centre"] - centre) <= tolerance:
                row["cells"].append(line)
                row["centre"] = sum(
                    cell["y"] + cell["h"] / 2 for cell in row["cells"]
                ) / len(row["cells"])
                break
        else:
            rows.append({"centre": centre, "cells": [line]})

    ordered: list[list[str]] = []
    for row in rows:
        cells = sorted(row["cells"], key=lambda cell: cell["x"])
        ordered.append([cell["text"] for cell in cells])
    return ordered


def read_table(image_path: str) -> list[list[str]]:
    """Screenshot -> table rows, ready for `schedule_ingest.parse_rows`."""
    return group_rows(read_lines(image_path))
