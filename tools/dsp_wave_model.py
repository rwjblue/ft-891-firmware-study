"""Check stable and changed CW blocks against the independent sample model."""

import struct

from ft891study import cw_envelope, dsp_cinit

_BLOCK = struct.Struct("<32fH")


def cosine_table(decoded):
    """Resolve the private curve by .cinit destination, not the probe's file offset."""
    for record in dsp_cinit.parse_cinit(decoded[0x17400:0x1AA0C]):
        if record.address == 0x11831AA0 and len(record.data) == 396:
            return struct.unpack("<99f", record.data)
    raise ValueError("Missing CW cosine table")


def wave_blocks(table, shape, down, *, varied, next_shape=None):
    changed = next_shape is not None and next_shape != shape
    if changed:
        samples = cw_envelope.change_samples(
            shape, next_shape, key_down=down, table=table
        )
    else:
        gains = cw_envelope.gain_samples(shape, key_down=down, table=table)
        # One further block exercises inactive pass-through or clearing.
        samples = gains + (float(down),) * 32
    active_blocks = 2 if changed else len(samples) // 32 - 2
    for start in range(0, len(samples), 32):
        block = samples[start : start + 32]
        if varied:
            block = tuple(
                gain * ((1 + (11 * (start // 32) + i) % 31) / 32)
                for i, gain in enumerate(block)
            )
        yield _BLOCK.pack(*block, int(start // 32 < active_blocks))


def check_waves(data, table):
    offset = 0
    for varied in (False, True):
        for shape in range(1, 5):
            for next_shape in range(1, 5):
                for down in (True, False):
                    blocks = wave_blocks(
                        table, shape, down, varied=varied, next_shape=next_shape
                    )
                    for i, expected in enumerate(blocks):
                        if data[offset : offset + _BLOCK.size] != expected:
                            raise ValueError(
                                f"CW ramp mismatch: {shape=} {next_shape=} {down=} {varied=} block {i}"
                            )
                        offset += _BLOCK.size
    if offset != len(data):
        raise ValueError("Unexpected trailing CW ramp data")
