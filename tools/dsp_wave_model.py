"""Resolve the decoded DSP image's CW cosine curve."""

import struct

from ft891study import dsp_cinit


def cosine_table_bytes(decoded):
    """Resolve the original bytes by .cinit destination, not the probe's file offset."""
    for record in dsp_cinit.parse_cinit(decoded[0x17400:0x1AA0C]):
        if record.address == 0x11831AA0 and len(record.data) == 396:
            return record.data
    raise ValueError("Missing CW cosine table")


def cosine_table(decoded):
    return struct.unpack("<99f", cosine_table_bytes(decoded))
