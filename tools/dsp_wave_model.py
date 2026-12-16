"""Decode the CW cosine curve for the Python TX input model."""

import struct

from ft891study import dsp_cinit


def cosine_table(decoded):
    """Resolve the private curve by .cinit destination, not the probe's file offset."""
    for record in dsp_cinit.parse_cinit(decoded[0x17400:0x1AA0C]):
        if record.address == 0x11831AA0 and len(record.data) == 396:
            return struct.unpack("<99f", record.data)
    raise ValueError("Missing CW cosine table")
