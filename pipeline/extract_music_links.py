#!/usr/bin/env python3
"""Extract ordered, grouped music links from an Antiochian service PDF."""

from __future__ import annotations

import re
from pathlib import Path
from typing import NamedTuple
from urllib.parse import unquote, urlparse

import pymupdf as fitz

DEFAULT_SETTING = "Default"
RUBRIC_NUMBER = re.compile(r"^\d+\.\)\s*")


class TextLine(NamedTuple):
    rect: fitz.Rect
    text: str
    prominent_text: str
    setting_chars: tuple[tuple[float, str], ...]
    rubric_text: bool


def normalize_space(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def normalized_lines(page: fitz.Page) -> list[TextLine]:
    """Extract the normalized text and geometry needed by title heuristics."""
    lines: list[TextLine] = []
    flags = fitz.TEXTFLAGS_RAWDICT & ~fitz.TEXT_PRESERVE_IMAGES
    for block in page.get_text("rawdict", flags=flags)["blocks"]:
        for line in block.get("lines", []):
            spans = line.get("spans", [])
            span_text = ["".join(char["c"] for char in span["chars"]) for span in spans]
            text = normalize_space("".join(span_text))
            if not text:
                continue
            largest_size = max(span.get("size", 0) for span in spans)
            prominent_text = normalize_space(
                "".join(
                    text
                    for span, text in zip(spans, span_text)
                    if span.get("size", 0) >= largest_size * 0.8
                )
            )
            # The redesigned PDFs use blue Segoe UI for dedicated setting rows.
            # Retain character positions to distinguish divider dots from dots
            # inside a single label such as "StAM · Second Canon".
            setting_chars = tuple(
                ((char["bbox"][0] + char["bbox"][2]) / 2, char["c"])
                for span in spans
                if span["font"].startswith("SegoeUI") and span["color"] == 0x155379
                for char in span["chars"]
            )
            rubric_text = any(
                "Italic" in span["font"] and span["color"] in {0xB11C20, 0xC00000}
                for span in spans
            )
            lines.append(
                TextLine(fitz.Rect(line["bbox"]), text, prominent_text, setting_chars, rubric_text)
            )
    return lines


def intersecting_text(words: list[tuple], rect: fitz.Rect) -> str:
    """Return words touched by a link annotation, in reading order."""
    hits: list[tuple[float, float, str]] = []
    for x0, y0, x1, y1, word, *_ in words:
        word_mid_y = (y0 + y1) / 2
        overlaps_horizontally = x1 >= rect.x0 - 1 and x0 <= rect.x1 + 1
        if rect.y0 - 0.5 <= word_mid_y <= rect.y1 + 0.5 and overlaps_horizontally:
            hits.append((y0, x0, word))
    hits.sort()
    return normalize_space(" ".join(word for _, _, word in hits))


def nearest_line(lines: list[TextLine], rect: fitz.Rect) -> TextLine | None:
    """Find the text line at the link's vertical position."""
    link_mid_y = (rect.y0 + rect.y1) / 2
    candidates = []
    for line in lines:
        vertical_distance = abs((line.rect.y0 + line.rect.y1) / 2 - link_mid_y)
        vertical_penalty = 0 if line.rect.y0 <= link_mid_y <= line.rect.y1 else 100
        link_mid_x = (rect.x0 + rect.x1) / 2
        horizontal_penalty = 0 if line.rect.x0 <= link_mid_x <= line.rect.x1 else 50
        penalty = vertical_penalty + horizontal_penalty
        candidates.append((penalty + vertical_distance, line.rect.x0, line))
    return min(candidates, key=lambda candidate: candidate[:2], default=(0, 0, None))[2]


def previous_line(lines: list[TextLine], rect: fitz.Rect) -> str:
    """Return the closest line above a settings-only line."""
    candidates: list[tuple[float, str]] = []
    for line in lines:
        gap = rect.y0 - line.rect.y1
        if gap < -0.5 or gap > 40:
            continue
        candidates.append((gap, line.text))
    return min(candidates, default=(0, "Untitled"))[1]


def parenthesized_label(link_text: str) -> str | None:
    match = re.search(r"\(([^()]+)\)", normalize_space(link_text))
    return match.group(1).strip() if match else None


def clean_setting(link_text: str) -> str:
    """Use a parenthesized link label as its setting name when available."""
    setting = parenthesized_label(link_text)
    if setting is None:
        return DEFAULT_SETTING
    # A literal **label** names the model melody for a prosomoion or
    # automelon; it is not the name of a separate musical setting.
    if setting.casefold() == "twelve times" or setting.startswith("**"):
        return DEFAULT_SETTING
    return setting or DEFAULT_SETTING


def previous_section_heading(
    lines: list[TextLine], page_width: float, rect: fitz.Rect
) -> str | None:
    """Return the most recent centered, uppercase section heading above a link."""
    candidates: list[tuple[float, str]] = []
    page_center = page_width / 2
    for line in lines:
        if line.rect.y1 > rect.y0:
            continue
        letters = [character for character in line.prominent_text if character.isalpha()]
        centered = (
            abs((line.rect.x0 + line.rect.x1) / 2 - page_center) <= page_width * 0.12
        )
        if letters and line.prominent_text.upper() == line.prominent_text and centered:
            candidates.append((line.rect.y1, line.prominent_text))
    return max(candidates, default=(0, None))[1]


def clean_title(heading: str) -> str:
    """Remove linked setting labels from the end of a heading."""
    title = normalize_space(heading)
    while True:
        cleaned = re.sub(r"\s*\([^()]*\)\s*$", "", title).strip()
        if cleaned == title:
            return title or "Untitled"
        title = cleaned


def is_pdf_url(url: str) -> bool:
    parsed = urlparse(url)
    return parsed.scheme in {"http", "https"} and unquote(parsed.path).lower().endswith(".pdf")


def setting_row_title(lines: list[TextLine], row: TextLine) -> str:
    """Read the heading or numbered rubric immediately above the settings."""
    preceding = sorted(
        (line for line in lines if 0 < row.rect.y0 - line.rect.y0 <= 65),
        key=lambda line: (round(line.rect.y0), line.rect.x0),
        reverse=True,
    )
    parts = []
    last_top = row.rect.y0
    left = None
    rubric_text = False
    for line in preceding:
        gap = last_top - line.rect.y0
        if gap > (17 if parts else 34):
            break
        if RUBRIC_NUMBER.fullmatch(line.text) and abs(gap) <= 1:
            return " ".join(reversed(parts))
        if abs(gap) <= 1:
            continue
        text = RUBRIC_NUMBER.sub("", line.text)
        numbered = text != line.text
        continues_rubric = rubric_text and line.rubric_text and abs(left - line.rect.x0) <= 4
        if parts and not numbered and not continues_rubric:
            break
        parts.append(text)
        if numbered:
            break
        last_top = line.rect.y0
        left = line.rect.x0
        rubric_text = line.rubric_text
    return " ".join(reversed(parts)) if parts else row.text


def extract_entries(pdf_path: Path) -> list[dict]:
    """Return links in the order their annotations occur in the service PDF."""
    entries: list[dict] = []
    with fitz.open(pdf_path) as document:
        for page_number, page in enumerate(document, start=1):
            links = sorted(
                page.get_links(),
                key=lambda link: (
                    fitz.Rect(link.get("from", (0, 0, 0, 0))).y0,
                    fitz.Rect(link.get("from", (0, 0, 0, 0))).x0,
                ),
            )
            links = [link for link in links if is_pdf_url(link.get("uri", ""))]
            if not links:
                continue
            words = page.get_text("words")
            lines = normalized_lines(page)
            for link in links:
                source_url = link["uri"]
                rect = fitz.Rect(link["from"])
                line = nearest_line(lines, rect)
                entry = {"sourceUrl": source_url, "page": page_number, "top": rect.y0}
                if line and line.setting_chars:
                    label = "".join(
                        char for x, char in line.setting_chars if rect.x0 <= x <= rect.x1
                    )
                    setting = normalize_space(label).strip(" ·") or DEFAULT_SETTING
                    entry.update(
                        title=setting_row_title(lines, line),
                        setting=setting,
                        rowTop=line.rect.y0,
                    )
                else:
                    link_text = intersecting_text(words, rect)
                    title = clean_title(line.text if line else "")
                    if title == "Untitled":
                        title = clean_title(previous_line(lines, rect))
                    label = parenthesized_label(link_text)
                    if label and label.casefold() == "twelve times":
                        title = previous_section_heading(lines, page.rect.width, rect) or title
                    entry.update(title=title, setting=clean_setting(link_text))
                entries.append(entry)
    return entries


def group_entries(entries: list[dict]) -> list[dict]:
    """Group settings for each printed occurrence, preserving service order."""
    grouped: list[dict] = []
    current_key: str | None = None
    current_page: int | None = None
    current_top: float | None = None
    seen_links: set[tuple[str, str]] = set()
    for entry in entries:
        title = entry["title"]
        key = normalize_space(title).casefold()
        page = entry["page"]
        top = entry["top"]
        row_top = entry.get("rowTop", top)
        same_printed_line = (
            key == current_key
            and page == current_page
            and abs(row_top - current_top) <= 2
        )
        if not same_printed_line:
            grouped.append({"title": title, "links": []})
            current_key = key
            current_page = page
            current_top = row_top
            seen_links = set()
        link_key = (entry["setting"].casefold(), entry["sourceUrl"])
        if link_key in seen_links:
            continue
        seen_links.add(link_key)
        grouped[-1]["links"].append(
            {
                "setting": entry["setting"],
                "sourceUrl": entry["sourceUrl"],
                # Retain the annotation location so the browser viewer can
                # distinguish repeated uses of the same PDF within a service.
                "sourcePage": page,
                "sourceTop": top,
            }
        )
    return grouped
