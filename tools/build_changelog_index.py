"""Build sim/web/changelog_index.json from Markdown history and dated notes.

Used by decoder.html's client-side version decoder ("What's new for me?") to match
a radio's decoded build date and mod bitmask against operator-facing changelog
entries without scraping git log or requiring a backend.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import tomllib
from pathlib import Path

if __package__:
    from . import changelog
else:  # Also support python tools/build_changelog_index.py.
    import changelog

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_STUDY_CHANGELOG = REPO_ROOT / "CHANGELOG.md"
DEFAULT_CATALOG_JS = REPO_ROOT / "sim" / "web" / "catalog.js"
DEFAULT_OUT = REPO_ROOT / "sim" / "web" / "changelog_index.json"
PATCHES_PIN = REPO_ROOT / "data" / "patches-web.toml"

CATALOG_ID_RE = re.compile(r'^\s*id:\s*"([a-z0-9_-]+)"\s*,', re.MULTILINE)
BACKTICK_RE = re.compile(r"`([^`]+)`")

GENERAL_KEYWORDS = (
    "891flash",
    "flasher",
    "fram-verify",
    "fram backup",
    "recovery",
    "reinstall",
    "readback",
    "erase",
)


def load_catalog_mod_ids(catalog_js: Path = DEFAULT_CATALOG_JS) -> list[str]:
    text = catalog_js.read_text(encoding="utf-8")
    # Limit extraction to PATCH_CATALOG array so preset IDs are not mixed in.
    start = text.find("export const PATCH_CATALOG")
    end = text.find("export const PATCH_BY_ID")
    if start < 0 or end < 0 or end <= start:
        raise ValueError(f"could not locate PATCH_CATALOG in {catalog_js}")
    return CATALOG_ID_RE.findall(text[start:end])


def _clean_markdown(text: str) -> str:
    # Collapse markdown links [label](url) -> label and normalize whitespace.
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def _summarize_bullet(raw: str, max_len: int = 240) -> str:
    cleaned = _clean_markdown(raw)
    if len(cleaned) <= max_len:
        return cleaned
    cut = cleaned.rfind(". ", 0, max_len)
    if cut >= 60:
        return cleaned[: cut + 1]
    return cleaned[: max_len - 1].rstrip() + "…"


def _detect_mods(raw: str, mod_ids: set[str]) -> list[str]:
    found: set[str] = set()
    # Prefer explicit backticked mod IDs (including patches/<id> or ft891_<id>).
    for token in BACKTICK_RE.findall(raw):
        norm = token.strip().lower()
        if norm in mod_ids:
            found.add(norm)
            continue
        if norm.startswith("patches/"):
            tail = norm.removeprefix("patches/").split("/")[0]
            if tail in mod_ids:
                found.add(tail)
                continue
        if norm.startswith("ft891_"):
            tail = norm.removeprefix("ft891_").removesuffix(".patch.json")
            if tail in mod_ids:
                found.add(tail)
                continue

    # Also match standalone hyphenated/underscored mod IDs in prose.
    lower = raw.lower()
    for mid in mod_ids:
        if re.search(rf"(?<![a-z0-9_-]){re.escape(mid)}(?![a-z0-9_-])", lower):
            found.add(mid)

    if found:
        return sorted(found)

    if any(kw in lower for kw in GENERAL_KEYWORDS):
        return ["*"]
    return []


def parse_changelog_markdown(
    text: str,
    mod_ids: set[str],
    *,
    source: str,
) -> list[dict]:
    """Parse reverse-chronological `## YYYY-MM-DD` entries tagged with mod IDs."""
    entries: list[dict] = []
    current_date: str | None = None
    current_section: str = "Changed"
    current_bullet_lines: list[str] = []

    def flush_bullet() -> None:
        nonlocal current_bullet_lines
        if not current_bullet_lines or current_date is None:
            current_bullet_lines = []
            return
        raw = " ".join(line.strip() for line in current_bullet_lines if line.strip())
        current_bullet_lines = []
        mods = _detect_mods(raw, mod_ids)
        if not mods:
            return
        entries.append(
            {
                "date": current_date,
                "section": current_section,
                "source": source,
                "mods": mods,
                "summary": _summarize_bullet(raw),
            }
        )

    for line in text.splitlines():
        m_date = changelog.DATE_HEADING_RE.match(line)
        if m_date:
            flush_bullet()
            current_date = m_date.group(1)
            current_section = "Changed"
            continue

        m_sec = changelog.SECTION_HEADING_RE.match(line)
        if m_sec:
            flush_bullet()
            current_section = m_sec.group(1)
            continue

        if current_date is None:
            continue

        if line.startswith("- "):
            flush_bullet()
            current_bullet_lines = [line[2:]]
        elif current_bullet_lines and (line.startswith("  ") or line.startswith("\t")):
            # Ignore deeply nested sub-bullets so summaries stay crisp.
            if not line.lstrip().startswith("- "):
                current_bullet_lines.append(line.strip())
        elif not line.strip():
            flush_bullet()

    flush_bullet()
    return entries


def _git_head_commit(repo_dir: Path) -> str | None:
    if not (repo_dir / ".git").exists():  # Never attribute a fixture to a parent repo.
        return None
    try:
        proc = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=repo_dir,
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError:
        return None
    if proc.returncode != 0:
        return None
    sha = proc.stdout.strip().lower()
    return sha if re.fullmatch(r"[0-9a-f]{40}", sha) else None


def published_revision(
    pin: Path = PATCHES_PIN, web_dir: Path = DEFAULT_OUT.parent
) -> str:
    """Bind the reviewed notes revision to the entire sync-web-patches --check result."""
    config = tomllib.loads(pin.read_text(encoding="utf-8"))
    revision = config.get("revision")
    if not isinstance(revision, str) or not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError(f"{pin}: expected an immutable patches commit")

    # SHA-256 of the sorted shasum listing, including each repository-relative path.
    digest = hashlib.sha256()
    for path in sorted((web_dir / "patches").glob("*.patch.json")):
        sha = hashlib.sha256(path.read_bytes()).hexdigest()
        digest.update(f"{sha}  sim/web/patches/{path.name}\n".encode())
    if config.get("bundle_sha256") != digest.hexdigest():
        raise ValueError(
            f"{pin}: web bundle changed; verify with mise run sync-web-patches --check "
            "and refresh the patches pin (see docs/build-version-spec.md)"
        )
    return revision


def published_archive(root: Path, revision: str) -> Path:
    archive = root / "CHANGELOG.md"
    if _git_head_commit(root) != revision:
        raise ValueError(f"{root}: expected patches checkout at {revision}")
    if (
        not archive.is_file()
        or archive.is_symlink()
        or not (root / "changelog").is_dir()
    ):
        raise ValueError(f"{root}: expected both CHANGELOG.md and changelog/")
    status = subprocess.run(
        ["git", "status", "--porcelain", "--", "CHANGELOG.md", "changelog"],
        cwd=root,
        capture_output=True,
        check=False,
    )
    if status.returncode or status.stdout:
        raise ValueError(f"{root}: expected clean patches notes")
    return archive


def _load_bundled_patch_versions(patches_dir: Path) -> dict[str, dict[str, str]]:
    out: dict[str, dict[str, str]] = {}
    if not patches_dir.is_dir():
        return out
    for p in sorted(patches_dir.glob("*.patch.json")):
        try:
            raw = p.read_bytes()
            doc = json.loads(raw.decode("utf-8"))
        except OSError, UnicodeDecodeError, json.JSONDecodeError:
            continue
        pid = str(doc.get("id") or p.name.removesuffix(".patch.json"))
        out[pid] = {
            "version": str(doc.get("version") or ""),
            "sha256": hashlib.sha256(raw).hexdigest(),
        }
    return out


def build_changelog_index(
    sources: list[tuple[str, Path]],
    catalog_js: Path = DEFAULT_CATALOG_JS,
) -> dict:
    mod_ids = set(load_catalog_mod_ids(catalog_js))
    all_entries: list[dict] = []
    included_sources: list[str] = []
    repo_versions: dict[str, dict[str, str]] = {}

    for label, path in sources:
        included_sources.append(label)
        commit = _git_head_commit(path.parent)
        if commit:
            repo_versions[label] = {"commit": commit, "short": commit[:8]}
        all_entries.extend(
            parse_changelog_markdown(
                path.read_text(encoding="utf-8"),
                mod_ids,
                source=label,
            )
        )

        for note in changelog.read_fragments(path.parent, mod_ids):
            if note["mods"]:
                note.pop("links", None)
                all_entries.append({"source": label, **note})

    # Stable sorts preserve source order and filename order within a section.
    order = {name: i for i, name in enumerate(changelog.SECTIONS)}
    all_entries.sort(key=lambda e: order.get(e["section"], len(order)))
    all_entries.sort(key=lambda e: e["date"], reverse=True)
    latest_date = all_entries[0]["date"] if all_entries else ""
    bundled_patches = _load_bundled_patch_versions(catalog_js.parent / "patches")
    return {
        "schemaVersion": 1,
        "latestDate": latest_date,
        "sources": included_sources,
        "repoVersions": repo_versions,
        "bundledPatches": bundled_patches,
        "entries": all_entries,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Index operator updates from Markdown history and dated notes."
    )
    parser.add_argument(
        "--study-changelog",
        type=Path,
        default=DEFAULT_STUDY_CHANGELOG,
        help="Path to ft-891-firmware-study CHANGELOG.md",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--render", action="store_true", help="Print the full study log instead of JSON"
    )
    mode.add_argument(
        "--study-only", action="store_true", help="Ignore the optional sibling"
    )
    mode.add_argument(
        "--patches-changelog",
        type=Path,
        help="Require this patches CHANGELOG.md (default: include the sibling if present)",
    )
    mode.add_argument(
        "--published-patches",
        type=Path,
        help="Require a clean patches checkout matching the reviewed web bundle pin",
    )
    parser.add_argument(
        "--catalog-js",
        type=Path,
        default=DEFAULT_CATALOG_JS,
        help="Path to sim/web/catalog.js",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=DEFAULT_OUT,
        help="Output JSON path (default: sim/web/changelog_index.json)",
    )
    args = parser.parse_args(argv)

    try:
        if args.render:
            print(
                changelog.render(
                    args.study_changelog, set(load_catalog_mod_ids(args.catalog_js))
                ),
                end="",
            )
            return 0
        sources = [("ft-891-firmware-study", args.study_changelog)]
        sibling = REPO_ROOT.parent / "ft-891-patches" / "CHANGELOG.md"
        if args.published_patches:
            revision = published_revision(web_dir=args.catalog_js.parent)
            sources.append(
                ("ft-891-patches", published_archive(args.published_patches, revision))
            )
        elif args.patches_changelog or (not args.study_only and sibling.is_file()):
            sources.append(("ft-891-patches", args.patches_changelog or sibling))
        index = build_changelog_index(sources, catalog_js=args.catalog_js)
        if args.published_patches and set(index["repoVersions"]) != set(
            index["sources"]
        ):
            raise ValueError("publication requires both repository revisions")
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(
        json.dumps(index, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(
        f"Wrote {len(index['entries'])} changelog entries (latest {index['latestDate']}) "
        f"from {', '.join(index['sources'])} -> {args.out}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
