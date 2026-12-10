"""Read and validate MAIN 01-10's CAT command and handler tables."""

import re
import struct
from dataclasses import dataclass

COMMAND_COUNT = 121
COMMAND_STRIDE = 2
HANDLER_STRIDE = 4

ERROR_HANDLER = 0x19358
TABLE_MAX_INDEX = 0x193B2
HANDLER_TABLE = 0x193B4
COMMAND_TABLE = 0x19598


@dataclass(frozen=True)
class CatCommand:
    index: int
    code: str
    handler: int
    stub: bool


def _is_error_stub(image, handler):
    if handler + 4 > len(image):
        return False
    if image[handler : handler + 2] != b"\x58\x00":
        return False
    (disp,) = struct.unpack_from(">h", image, handler + 2)
    return handler + 4 + disp == ERROR_HANDLER


def commands(image):
    """Validate the CAT command and handler tables and return every entry."""
    needed = max(
        ERROR_HANDLER + 2,
        TABLE_MAX_INDEX + 2,
        HANDLER_TABLE + COMMAND_COUNT * HANDLER_STRIDE,
        COMMAND_TABLE + COMMAND_COUNT * COMMAND_STRIDE,
    )
    if len(image) < needed:
        raise ValueError("image too small to hold CAT tables")

    (max_index,) = struct.unpack_from(">H", image, TABLE_MAX_INDEX)
    if max_index + 1 != COMMAND_COUNT:
        raise ValueError(
            f"unexpected CAT handler table count {max_index + 1} (expected {COMMAND_COUNT})"
        )

    rows = []
    seen = set()
    for index in range(COMMAND_COUNT):
        raw_code = image[
            COMMAND_TABLE + index * COMMAND_STRIDE : COMMAND_TABLE
            + (index + 1) * COMMAND_STRIDE
        ]
        try:
            code = raw_code.decode("ascii")
        except UnicodeDecodeError as error:
            raise ValueError(f"non-ASCII CAT command at index {index}") from error
        if not re.fullmatch(r"[A-Z][A-Z0-9]", code):
            raise ValueError(f"invalid CAT command code {code!r} at index {index}")
        if code in seen:
            raise ValueError(f"duplicate CAT command code {code!r}")
        seen.add(code)

        (handler,) = struct.unpack_from(
            ">I", image, HANDLER_TABLE + index * HANDLER_STRIDE
        )
        if handler == 0 or handler >= len(image) or handler % 2 != 0:
            raise ValueError(
                f"invalid handler address {handler:#x} for CAT command {code}"
            )
        rows.append(
            CatCommand(
                index=index,
                code=code,
                handler=handler,
                stub=_is_error_stub(image, handler),
            )
        )
    return rows
