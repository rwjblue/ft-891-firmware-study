"""Check in-memory DSP reports offline using bounded restricted Node invocations."""

import json
import os
import re
import selectors
import stat
import subprocess
import sys
import time
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import NamedTuple

_CODE = Path(__file__).resolve().parent / "dsp"
_MAX_PAYLOAD_BYTES = 1024 * 1024
_MAX_SINGLE_REPORT_BYTES = 4 * 1024 * 1024
_MAX_RESPONSE_BYTES = 2048
_RESPONSE_START = b'{"version":3,"checked":['
_RESPONSE_END = b"]}\n"
_TIMEOUT = 5


class ExpectedReport(NamedTuple):
    source: str
    size: int
    counts: dict[str, int]


class _Batch(NamedTuple):
    frames: list[tuple[bytes, bytes]]
    response: bytes


def _prepare_batches(
    expected: Sequence[ExpectedReport], reports: Mapping[str, bytes]
) -> list[_Batch]:
    # Validate the entire selection before launching any child. Keep references
    # to reports here and only encode one packet at a time.
    names = set()
    batches = []
    frames = []
    rows = []
    payload_bytes = 0
    overhead = len(_RESPONSE_START) + len(_RESPONSE_END)
    response_bytes = overhead
    for source, size, counts in expected:
        if source in names or not re.fullmatch(r"[a-z][a-z0-9-]{0,31}", source):
            raise ValueError
        names.add(source)
        if type(size) is not int or not 0 < size <= _MAX_SINGLE_REPORT_BYTES:
            raise ValueError
        data = reports.get(source)
        if type(data) is not bytes or len(data) != size:
            raise ValueError
        if not isinstance(counts, dict) or any(
            not re.fullmatch(r"[a-z][a-zA-Z0-9]*", key)
            or type(value) is not int
            or not 0 <= value < 2**53
            for key, value in counts.items()
        ):
            raise ValueError
        # Match the child's serialization byte for byte, including count-key order.
        row = json.dumps(
            {"source": source, "bytes": size, "counts": counts}, separators=(",", ":")
        ).encode("ascii")
        if overhead + len(row) > _MAX_RESPONSE_BYTES:
            raise ValueError
        if frames and (
            payload_bytes + size > _MAX_PAYLOAD_BYTES
            or response_bytes + 1 + len(row) > _MAX_RESPONSE_BYTES
        ):
            batches.append(
                _Batch(frames, _RESPONSE_START + b",".join(rows) + _RESPONSE_END)
            )
            frames, rows = [], []
            payload_bytes, response_bytes = 0, overhead
        payload_bytes += size
        response_bytes += len(row) + bool(rows)
        frames.append((source.encode("ascii"), data))
        rows.append(row)
    if not frames or names != reports.keys():
        raise ValueError
    batches.append(_Batch(frames, _RESPONSE_START + b",".join(rows) + _RESPONSE_END))
    return batches


def _packet(frames: list[tuple[bytes, bytes]]) -> memoryview:
    packet = bytearray(len(frames).to_bytes(4, "little"))
    for name, data in frames:
        packet.append(len(name))
        packet += name
        packet += len(data).to_bytes(4, "little")
        packet += data
    return memoryview(packet)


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


def _check_batch(batch: _Batch) -> None:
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
        if path.suffix != ".ts" or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError
    data = _packet(batch.frames)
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
            _exchange(child, data, batch.response, deadline)
        finally:
            if child.returncode is None:
                child.kill()  # Popen's context manager closes the pipes and reaps.


def check_reports(
    expected: Sequence[ExpectedReport], reports: Mapping[str, bytes]
) -> None:
    """Require exact success for every selected report, or raise a sanitized RuntimeError.

    Supply trusted names, sizes and counts for the selection, in request order
    and with count keys in response order. Reports must contain exactly those
    names. The host splits the selection by payload and response bytes, not by
    registry order or size. Use the project's mise Python and Node in one tree.
    """
    try:
        for batch in _prepare_batches(expected, reports):
            _check_batch(batch)
    except OSError, ValueError, TypeError, subprocess.SubprocessError:
        raise RuntimeError("DSP report check failed") from None
