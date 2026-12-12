"""Offline fragment contract shared with ft-891-patches (no sibling required)."""

import re
import tomllib
from collections import defaultdict
from datetime import date
from pathlib import Path

SECTIONS = ("Added", "Changed", "Fixed")
DATE_HEADING_RE = re.compile(r"^##\s+(\d{4}-\d{2}-\d{2})\s*$")
SECTION_HEADING_RE = re.compile(r"^###\s+([A-Za-z ]+?)\s*$")


def _read_note(path: Path, mod_ids: set[str]) -> dict:
    if (
        not path.is_file()
        or path.is_symlink()
        or not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*\.toml", path.name)
    ):
        raise ValueError("expected a lowercase descriptive-slug.toml file")
    note = tomllib.loads(path.read_text(encoding="utf-8"))
    if extra := note.keys() - {"section", "summary", "mods", "links"}:
        raise ValueError(f"unknown fields: {sorted(extra)}")
    if note.get("section") not in SECTIONS:
        raise ValueError(f"section must be one of {SECTIONS}")
    summary = note.get("summary")
    if (
        not isinstance(summary, str)
        or not summary.strip()
        or len(summary.splitlines()) != 1
    ):
        raise ValueError("summary must be a nonempty line")
    mods = note.get("mods")
    if not isinstance(mods, list) or not all(isinstance(m, str) for m in mods):
        raise ValueError('mods must be an array of IDs, ["*"] or []')
    if len(set(mods)) != len(mods) or ("*" in mods and mods != ["*"]):
        raise ValueError('mods must be distinct and "*" must stand alone')
    if unknown := set(mods) - mod_ids - {"*"}:
        raise ValueError(f"unknown mod IDs: {sorted(unknown)}")
    links = note.get("links", [])
    if not isinstance(links, list) or not all(
        isinstance(url, str) and re.fullmatch(r"https://[^\s/<>]+/[^\s<>]+", url)
        for url in links
    ):
        raise ValueError("links must be an array of HTTPS links")
    return note


def read_fragments(root: Path, mod_ids: set[str]) -> list[dict]:
    directory = root / "changelog"
    if directory.is_symlink():
        raise ValueError(f"{directory}: expected a real directory")
    if not directory.exists():  # Legacy-only checkout.
        return []
    notes = []
    for day in sorted(directory.iterdir(), reverse=True):
        if (
            day.is_symlink()
            or not day.is_dir()
            or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", day.name)
        ):
            raise ValueError(f"{day}: expected a YYYY-MM-DD directory")
        try:
            date.fromisoformat(day.name)
        except ValueError as exc:
            raise ValueError(f"{day}: invalid calendar date") from exc
        for path in sorted(day.iterdir()):
            try:
                notes.append({"date": day.name, **_read_note(path, mod_ids)})
            except ValueError as exc:
                raise ValueError(f"{path}: {exc}") from exc
    return notes


def render(archive: Path, mod_ids: set[str]) -> str:
    """Keep complete historical Markdown, not the decoder's abridged summaries."""
    groups = defaultdict(lambda: defaultdict(list))
    day, section = None, "Changed"
    for line in archive.read_text(encoding="utf-8").splitlines():
        if match := DATE_HEADING_RE.match(line):
            day, section = match[1], "Changed"
        elif match := SECTION_HEADING_RE.match(line):
            section = match[1]
        elif day:
            groups[day][section].append(line)
    for note in read_fragments(archive.parent, mod_ids):
        links = "".join(f" <{url}>" for url in note.get("links", []))
        groups[note["date"]][note["section"]].append(f"- {note['summary']}{links}")

    blocks = ["# Changelog"]
    for day in sorted(groups, reverse=True):
        blocks.append(f"## {day}")
        sections = groups[day]
        for section in dict.fromkeys((*SECTIONS, *sections)):
            body = "\n".join(sections.get(section, ())).strip("\n")
            if body:
                blocks.extend((f"### {section}", body))
    return "\n\n".join(blocks) + "\n"
