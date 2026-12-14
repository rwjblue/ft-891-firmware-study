"""Send one bounded batch of in-memory reports to the restricted DSP checker."""

import json
import os
import re
import selectors
import stat
import subprocess
import sys
import time
from collections.abc import Sequence
from pathlib import Path
from typing import NamedTuple

_CODE = Path(__file__).resolve().parent / "dsp"
_MAX_BYTES = 1024 * 1024
_TIMEOUT = 5


class Slot(NamedTuple):
    source: str
    size: int
    counts: dict[str, int]


def _batch(
    slots: Sequence[Slot], selected: set[str], reports: dict[str, bytes]
) -> tuple[memoryview, bytes]:
    if not 1 <= len(slots) <= 8 or not selected or selected != reports.keys():
        raise ValueError
    registry = []
    checked = []
    packet = bytearray()
    remaining = _MAX_BYTES
    for source, size, counts in slots:
        if source in registry or not re.fullmatch(r"[a-z][a-z0-9-]*", source):
            raise ValueError
        if type(size) is not int or not 0 < size <= remaining:
            raise ValueError
        remaining -= size
        if not isinstance(counts, dict) or any(
            not re.fullmatch(r"[a-z][a-zA-Z0-9]*", key)
            or type(value) is not int
            or not 0 <= value < 2**53
            for key, value in counts.items()
        ):
            raise ValueError
        registry.append(source)
        if source not in selected:
            packet += bytes(4)
            continue
        data = reports[source]
        if type(data) is not bytes or len(data) != size:
            raise ValueError
        packet += size.to_bytes(4, "little")
        packet += data
        checked.append({"source": source, "bytes": size, "counts": counts})
    if len(checked) != len(selected):
        raise ValueError
    # Match main.ts byte for byte, including field order and the final newline.
    # Never parse, log or return arbitrary output from the child.
    response = {"version": 1, "registry": registry, "checked": checked}
    expected = json.dumps(response, separators=(",", ":")).encode("ascii") + b"\n"
    if len(expected) > 2048:
        raise ValueError
    return memoryview(packet), expected


def _exchange(
    child: subprocess.Popen, data: memoryview, expected: bytes, deadline: float
) -> None:
    # Nonblocking on all three pipes: even a child that never reads must time out.
    with selectors.DefaultSelector() as ready:
        for pipe, event in (
            (child.stdin, selectors.EVENT_WRITE),
            (child.stdout, selectors.EVENT_READ),
            (child.stderr, selectors.EVENT_READ),
        ):
            os.set_blocking(pipe.fileno(), False)
            ready.register(pipe, event)
        while ready.get_map():
            left = deadline - time.monotonic()
            if left <= 0:
                raise TimeoutError
            for key, _ in ready.select(left):
                pipe = key.fileobj
                if pipe is child.stdin:
                    data = data[os.write(key.fd, data) :]
                    if data:
                        continue
                elif pipe is child.stderr:
                    if os.read(key.fd, 1):
                        raise ValueError
                elif chunk := os.read(key.fd, len(expected) + 1):
                    if not expected.startswith(chunk):
                        raise ValueError
                    expected = expected[len(chunk) :]
                    continue
                ready.unregister(pipe)
                pipe.close()
    status = child.wait(timeout=deadline - time.monotonic())
    if status or expected or time.monotonic() >= deadline:
        raise ValueError


def check_reports(
    slots: Sequence[Slot], selected: set[str], reports: dict[str, bytes]
) -> None:
    """Require exact v1 success or raise RuntimeError without child diagnostics.

    Supply the full trusted registry and count keys in wire order. Selection is
    explicit so a missing report cannot silently become a skipped slot. Run
    with the project's mise Python and Node installed in the same mise tree.
    """
    try:
        data, expected = _batch(slots, selected, reports)
        # Use the sibling of the running mise Python, never PATH or a shim.
        python = Path(sys.base_prefix).resolve().parent
        if python.name != "python" or python.parent.name != "installs":
            raise ValueError
        node = python.parent / "node/24.24.0/bin/node"
        # Node grants reads of the entire cwd. Keep it a flat, link-free code tree.
        if _CODE.resolve(strict=True) != _CODE:
            raise ValueError
        for path in _CODE.iterdir():
            info = path.lstat()
            if (
                path.suffix != ".ts"
                or not stat.S_ISREG(info.st_mode)
                or info.st_nlink != 1
            ):
                raise ValueError
        deadline = time.monotonic() + _TIMEOUT
        with subprocess.Popen(
            [
                node,
                "--experimental-strip-types",
                "--permission",
                "--allow-fs-read=.",
                "--disable-sigusr1",
                "main.ts",
            ],
            cwd=_CODE,
            env={},
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=0,
        ) as child:
            try:
                _exchange(child, data, expected, deadline)
            finally:
                if child.returncode is None:
                    child.kill()  # Popen's context manager closes the pipes and reaps.
    except OSError, ValueError, TypeError, subprocess.SubprocessError:
        raise RuntimeError("DSP report check failed") from None
