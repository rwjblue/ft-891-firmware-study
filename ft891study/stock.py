"""Identify the input before interpreting any version-specific offsets."""

import hashlib
import tomllib
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

DECODED_BOARDS = ("MAIN", "PANEL", "DSP")


def profile():
    path = Path(__file__).resolve().parents[1] / "data" / "stock-2022-12.toml"
    with path.open("rb") as file:
        return tomllib.load(file)


def inventory(path, reference):
    """Return (matches, report) pairs. Never extract members or run the updater."""
    with path.open("rb") as file:
        digest = hashlib.file_digest(file, "sha256").hexdigest()
        exact = digest == reference["archive"]["sha256"]
        yield exact, f"ZIP    {'match' if exact else 'different'}  {digest}"
        with ZipFile(file) as archive:
            members = archive.infolist()
            for entry in reference["component"]:
                name = entry["name"]
                found = [
                    m
                    for m in members
                    if not m.is_dir() and PurePosixPath(m.filename).name == name
                ]
                prefix = f"{entry['board']:5}  {entry['version']}  {name}"
                if len(found) != 1:
                    yield False, f"{prefix}: expected one member, found {len(found)}"
                    continue
                member = found[0]
                if member.file_size != entry["bytes"]:
                    yield False, f"{prefix}: different size ({member.file_size})"
                    continue
                with archive.open(member) as stream:
                    got = hashlib.file_digest(stream, "sha256").hexdigest()
                match = got == entry["sha256"]
                yield match, f"{prefix}: {'match' if match else 'different'}  {got}"


def read_decoded(path, board):
    """Read an image only if its size and digest match the selected stock board."""
    if board not in DECODED_BOARDS:
        raise ValueError(f"no decoded stock image fingerprint for {board!r}")
    entry = next(c for c in profile()["component"] if c["board"] == board)
    with path.open("rb") as stream:
        data = stream.read(entry["decoded_bytes"] + 1)
    if (
        len(data) != entry["decoded_bytes"]
        or hashlib.sha256(data).hexdigest() != entry["decoded_sha256"]
    ):
        raise ValueError(
            f"expected decoded stock {board} (size and SHA-256 must match)"
        )
    return data


def read_main(path):
    return read_decoded(path, "MAIN")
