"""DSP 02-05 stack-frame helpers shared by the TX FM and TX SSB models."""

from tools.dsp_audio_model import STACK, STORE, access

SP = STACK - 24


def frame(events, saved, *, push):
    for i in range(48, -1, -8) if push else range(0, 52, 8):
        word = saved[i : i + 8]
        address = SP - 48 + i
        access(
            events,
            address | (STORE if push else 0),
            int.from_bytes(word, "little"),
            len(word),
        )
