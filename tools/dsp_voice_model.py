"""DSP 02-05: predict DVS commands, erase and audio transfers, not NOR behavior."""

import struct

from tools.dsp_audio_model import STORE, access, f32
from tools.dsp_output_model import notification, output_blocks
from tools.dsp_tx_input_model import bits

STATE, COMMAND = 0x11833300, 0x1183209A
TABLE, DEFAULT = 0x1181EA58, 0x1181EA78
FIRST = 0x60180000


class Voice:
    def __init__(self):
        self.events = bytearray()
        self.cached = self.stage = self.channel = 0
        self.level = 0.0
        self.sources = [0, 0]
        access(self.events, TABLE, FIRST)
        access(self.events, DEFAULT, 7)
        for offset in (4, 10, 20, 8, 0, 12, 28, 16, 36, 24, 32):
            self.write(offset, {12: FIRST, 28: 7}.get(offset, 0))

    def read(self, offset, value):
        access(self.events, STATE + offset, value, 2)

    def write(self, offset, value):
        width = 2 if offset in (0, 2, 8, 10, 16) else 4
        access(self.events, STORE | (STATE + offset), value, width)

    def parse(self, word, header):
        access(self.events, COMMAND, word, 2)
        self.read(0, self.cached)
        # Bit 15 defeats the equal-word shortcut (signed vs unsigned load).
        if word == self.cached and word < 0x8000:
            return None
        access(self.events, COMMAND, word, 2)
        self.cached = word
        self.write(0, word)
        self.read(0, word)
        self.read(0, word)
        op, channel, level = word >> 12, (word >> 8) & 15, word & 255
        self.write(2, op << 12)
        self.write(8, channel)
        if 5 <= channel <= 14:
            channel = 4
            self.write(8, channel)
        self.read(2, op << 12)
        self.channel = channel
        self.level = f32(level * f32(0.01))
        self.write(4, bits(self.level))
        if level > 100:
            self.level = 1.0
            self.write(4, bits(self.level))
        if op == 0:
            return self.stop(channel)
        if op not in (1, 2, 3):
            return None
        self.read(8, channel)
        special = channel == 15
        base = FIRST if special else FIRST + 0x80000 * channel
        access(self.events, TABLE + 4 * channel, base)
        if op == 3:
            limit = 39 if special else 7
            access(self.events, DEFAULT + (24 if special else 0), limit)
            self.write(10, channel)
            self.write(20, 0)
            self.write(24, 0)
            self.write(12, base)
            self.stage = 1
            self.write(16, self.stage)
            self.write(28, limit)
            return None
        self.write(10, channel)
        self.write(12, base)
        access(self.events, base, header, 2)
        if (op == 1) != (header == 0xFFFF):
            self.stage = self.cached = 0
            self.write(16, 0)
            self.read(8, channel)
            access(self.events, STORE | 0x11832220, channel + 1, 2)
            self.write(0, 0)
            access(self.events, STORE | COMMAND, 0, 2)
            return 0x40 | channel
        if op == 1:
            self.write(32, 0)
            self.write(36, 0)
        self.stage = 2 if op == 1 else 4
        self.write(16, self.stage)
        return None

    def stop(self, channel):
        self.read(16, self.stage)
        if self.stage == 2:
            self.read(8, channel)
            self.stage = 3
            self.write(16, 3)
            access(self.events, STORE | 0x1183221C, channel + 1, 2)
            return 0x10 | channel
        self.level = 0.0
        if self.stage == 4:
            self.read(8, channel)
            self.write(4, 0)
            self.stage = 0
            self.write(16, 0)
            access(self.events, STORE | 0x1183220E, channel + 1, 2)
            return 0x20 | channel
        self.stage = 0
        self.write(16, 0)
        self.write(4, 0)
        return None

    def query(self):
        self.read(16, self.stage)
        self.events.append(self.stage == 2)
        record, self.events = self.events, bytearray()
        return record

    def service(self, status, tx):
        if status is not None and tx and (status & 0xF0) in (0x20, 0x40):
            self.sources[status >> 6] = (status & 15) + 1
        return notification(
            0, () if status is None else (0xC7, status), sources=self.sources
        )


def voice_trials():
    for header, words in (
        (0xFFFF, (i << 8 | 100 for i in range(256))),
        (0x5252, (i << 8 | 100 for i in range(256))),
        (0x5252, range(0x2100, 0x2200)),
    ):
        for word in words:
            voice = Voice()
            voice.parse(word, header)
            yield voice.query()
            # Rejection cleared both the command register and cache.
            voice.parse(voice.cached, header)
            yield voice.query()
    for tx in (False, True):
        voice = Voice()
        for word in (
            0x1000,
            0x1000,
            0,
            0x2164,
            0x0100,
            0x1100,
            0x2064,
            0x3F00,
            0,
            0x1000,
            0x0300,
            0x2164,
            0x0200,
        ):
            header = 0x5252 if (word >> 8) & 15 == 1 else 0xFFFF
            status = voice.parse(word, header)
            yield voice.query()
            yield voice.service(status, tx)
        for i, (events, count, sources) in enumerate(output_blocks(101, voice.sources)):
            yield events
            if i >= 99:
                reply = (0xC7, 0x22, 0xC7, 0x40) if tx and i == 100 else ()
                yield notification(count, reply, sources=sources)


def erase_step(base, index, limit, channel, sample):
    """One isolated operation-3 call. None issues the request, otherwise poll."""
    events = bytearray()
    address = base + index * 0x10000
    access(events, STATE + 24, int(sample is not None))
    access(events, STATE + 12, address)
    if sample is None:
        # Expected halfword stores in the disposable address space, not a bus.
        unlock, confirm = 0x60000AAA, 0x60000555
        for target, value in ((unlock, 0x80), (address, 0x30)):
            access(events, STORE | unlock, 0xAA, 2)
            access(events, STORE | confirm, 0x55, 2)
            access(events, STORE | target, value, 2)
        access(events, STORE | (STATE + 24), 1)
        return events
    access(events, address, sample, 2)
    if sample != 0xFFFF:
        return events
    access(events, STATE + 28, limit)
    access(events, STATE + 20, index)
    if index == limit:
        access(events, STATE + 10, channel, 2)
        access(events, STORE | (STATE + 16), 0, 2)
        access(events, STORE | STATE, 0, 2)
        access(events, STORE | 0x1183221E, channel + 1, 2)
        access(events, STORE | COMMAND, 0, 2)
    else:
        access(events, STATE + 12, address)
        access(events, STORE | (STATE + 20), index + 1)
        access(events, STORE | (STATE + 12), address + 0x10000)
        access(events, STORE | (STATE + 24), 0)
    return events


def erase_trials():
    silent = notification(0, (), sources=(0, 0))
    for tx in (False, True):
        for raw in range(16):
            voice = Voice()
            voice.parse(0x3000 | raw << 8, None)
            yield voice.query() + silent
            channel = 15 if raw == 15 else min(raw, 4)
            base = FIRST if channel == 15 else FIRST + 0x80000 * channel
            limit = 39 if channel == 15 else 7
            for index in range(limit + 1):
                for sample in (None, 0, 0xFFFE, 0xFFFF):
                    events = erase_step(base, index, limit, channel, sample)
                    if index == limit and sample == 0xFFFF:
                        yield events + voice.service(0x30 | channel, tx)
                    else:
                        yield events + silent
            yield silent  # second empty service, no repeat source armed


VOICE_SAMPLES, BUFFER = 0x11825EA0, STATE + 40
GROUP_LIMIT = 15_000


class Recording:
    """Four supplied halfwords per append. No device, timing or readback."""

    def __init__(self, channel, groups=0):
        self.channel = channel
        self.address = FIRST + (0 if channel == 15 else channel * 0x80000)
        self.samples = []
        self.groups = groups

    def transfer(self, events, *, final):
        addr = self.address
        access(events, STORE | 0x60000AAA, 0xAA, 2)
        access(events, STORE | 0x60000555, 0x55, 2)
        for value in (0x25, 15):
            access(events, STATE + 12, addr)
            access(events, STORE | addr, value, 2)
        for i in range(16):
            sample = self.samples[i] if i < len(self.samples) else 0xFFFF
            access(events, BUFFER + 2 * i, sample, 2)
            access(events, STATE + 12, addr)
            access(events, STORE | (addr + 2 * i), sample, 2)
        access(events, STATE + 12, addr)
        if not final:
            access(events, DEFAULT + 4, GROUP_LIMIT)
        access(events, STORE | addr, 0x29, 2)
        if not final:
            access(events, STATE + 36, self.groups)
        access(events, STATE + 12, addr)
        if final:
            access(events, STORE | (STATE + 16), 0, 2)
        else:
            self.groups += 1
            access(events, STORE | (STATE + 36), self.groups)
        self.address += 32
        access(events, STORE | (STATE + 12), self.address)

    def append(self, block, *, source=VOICE_SAMPLES):
        events = bytearray()
        for i, sample in enumerate(block):
            access(events, source + 2 * i, sample, 2)
            pos = len(self.samples)
            access(events, STATE + 32, pos)
            self.samples.append(-2 if sample == -1 else sample)
            access(events, STORE | (BUFFER + 2 * pos), self.samples[-1], 2)
            access(events, STORE | (STATE + 32), pos + 1)
        access(events, STATE + 32, len(self.samples))
        if len(self.samples) < 16:
            return events, None
        access(events, STORE | (STATE + 32), 0)
        self.transfer(events, final=False)
        self.samples.clear()
        if self.groups < GROUP_LIMIT:
            return events, None
        access(events, STATE + 8, self.channel, 2)
        access(events, STORE | (STATE + 16), 3, 2)
        access(events, STORE | 0x1183221C, self.channel + 1, 2)
        return events, 0x10 + self.channel

    def flush(self):
        events = bytearray()
        access(events, STATE + 32, len(self.samples), 2)
        # Padding does not increment the fill counter in memory.
        for i in range(len(self.samples), 16):
            access(events, STORE | (BUFFER + 2 * i), 0xFFFF, 2)
        self.transfer(events, final=True)
        return events


def recording_trials():
    silent = notification(0, (), sources=(0, 0))
    cases = [(n, 0) for n in range(9)] + [(8, 14998), (4, 14999), (4, 15000)]
    for tx in (False, True):
        for channel in (0, 2, 4, 15):
            for blocks, prior in cases:
                voice = Voice()
                voice.parse(0x1000 | channel << 8, 0xFFFF)
                yield voice.query() + silent
                rec = Recording(channel, prior)
                for i in range(blocks):
                    block = [-32768, 0, 32767, 1200 + i]
                    block[i % 4] = -1
                    events, status = rec.append(block)
                    yield events + voice.service(status, tx)
                if not prior:
                    status = voice.parse(0x0300, None)
                    yield voice.query() + voice.service(status, tx)
                yield rec.flush() + silent


def check_recordings(actual):
    _check(actual, recording_trials, "DVS recording")


TX_ROUTES = 0x1181EC0C
TX_TARGETS = (0x1180AD4C, 0x1180AD48, 0x1180AD40, 0x1180AD36, 0x1180AD4C)
TX_SP = 0x11835D20 - 384
TX_FLOATS, TX_SHORTS = TX_SP + 264, TX_SP - 64


def tx_samples(block):
    """Binary32 multiply, truncate toward zero, then store the low halfword."""
    if len(block) != 4:
        raise ValueError("expected four DVS samples")
    result = []
    for sample in block:
        word = int(f32(f32(sample) * 32767))
        result.append((word + 32768) % 65536 - 32768)
    return result


def tx_hook(voice, recording, command, block, *, header=0xFFFF, poll=None):
    """One baseband call after supplying the four floats and slot 0x47."""
    events = voice.events
    # DP followed by A15:A14, B13:B12, A13:A12, B11:B10, A11:A10 and B3:B2.
    frame = [(TX_SP, 4, 0x11835D28)]
    for i, low in enumerate((0xAE, 0xBC, 0xAC, 0xBA, 0xAA, 0xB2), 1):
        high = 0x1180BA50 if i == 6 else low + 1
        frame.append((TX_SP - 8 * i, 8, high << 32 | low))
    for addr, size, value in frame:
        access(events, STORE | addr, value, size)
    voice.parse(command, header)
    samples = tx_samples(block)
    data = struct.pack("<4f", *block)
    for i, sample in enumerate(samples):
        # Two unaligned doubleword loads appear as byte reads. The second
        # follows the first halfword store, before the second store.
        if i < 2:
            for j in range(i * 8, i * 8 + 8):
                access(events, TX_FLOATS + j, data[j], 1)
        access(events, STORE | (TX_SHORTS + 2 * i), sample, 2)
    stage = voice.stage
    voice.read(16, stage)
    if stage == 5:
        voice.stage = 0
        voice.write(16, 0)
    else:
        access(events, TX_ROUTES + 4 * stage, TX_TARGETS[stage])
        if stage == 1:
            events += erase_step(recording.address, 0, 7, recording.channel, poll)
        if stage == 2:
            writes, _ = recording.append(samples, source=TX_SHORTS)
            events += writes
        if stage == 3:
            events += recording.flush()
            voice.stage = 0
    for addr, size, value in reversed(frame):
        access(events, addr, value, size)
    voice.events = bytearray()
    return events


def tx_voice_trials():
    blocks = (
        (-1, 0, 1, -1.5 / 32767),
        (0.5, -0.5, 0.25, -0.25),
        (-0.5 / 32767, -1 / 32767, -2 / 32767, 1.5 / 32767),
        (1.25, -1.25, 2, -2),
        (0.3, -0.7, -1.5 / 32767, -1),
    )
    for level in (0, 37, 100, 255):
        voice, rec = Voice(), Recording(2)
        for block in blocks:
            yield tx_hook(voice, rec, 0x1200 | level, block)
        yield tx_hook(voice, rec, 0x0300, blocks[1])
        yield tx_hook(voice, rec, 0x0300, blocks[2])
    voice, rec = Voice(), Recording(2)
    yield tx_hook(voice, rec, 0x3200, blocks[0])
    yield tx_hook(voice, rec, 0x3200, blocks[1], poll=0xFFFE)
    for command in (0x2264, 0x1100):
        yield tx_hook(Voice(), Recording(2), command, blocks[0], header=0x5252)
    voice = Voice()
    voice.stage = 5
    yield tx_hook(voice, Recording(2), 0, blocks[0])


def check_tx_voice(actual):
    _check(actual, tx_voice_trials, "DVS TX hook")


RX_ROUTES, RX_PLAY, RX_IDLE = 0x1181EC20, 0x1180ADF6, 0x1180AE60


def playback_block(voice, tx, address, samples, status=None):
    """Predict one RX dispatch after parsing, including the following empty UART call."""
    record, completion = rx_hook(voice, address, samples, VOICE_SAMPLES)
    return record + voice.service(completion if status is None else status, tx)


def rx_hook(voice, address, samples, dest):
    events = voice.events
    status = None
    voice.read(16, voice.stage)
    if voice.stage not in (0, 2, 4):
        raise ValueError("unmodeled DVS route")
    playing = voice.stage == 4
    access(events, RX_ROUTES + 4 * voice.stage, RX_PLAY if playing else RX_IDLE)
    output = False
    if playing:
        access(events, STATE + 12, address)
        access(events, address, samples[0], 2)
        if samples[0] == -1:
            channel = voice.channel
            voice.read(8, channel)
            voice.stage = voice.cached = 0
            voice.write(16, 0)
            access(events, STORE | 0x1183220E, channel + 1, 2)
            access(events, STORE | COMMAND, 0, 2)
            voice.write(0, 0)
            status = 0x20 | channel
        else:
            output = True
            voice.write(12, address + 8)
            gain = voice.level
            for i, sample in enumerate(samples):
                access(events, address + 2 * i, sample, 2)
                access(events, STATE + 4, bits(gain))
                value = f32(sample * f32(1 / 32767))
                access(events, STORE | (dest + 4 * i), bits(value * gain))
    events.append(output)
    voice.events = bytearray()
    return events, status


def af_playback(blocks):
    """One twelve-call AF window; no UART service between the calls."""
    sp, base = 0x11834D20, FIRST + 2 * 0x80000
    start = sp + 0xC08
    image = [0x4F220000 + i for i in range(-1, 49)]
    voice = Voice()
    events, voice.events = voice.events, bytearray()
    pending = None
    command = 0x2264
    for i in range(12):
        dest = start + 16 * i
        events.extend(struct.pack("<I", dest))
        status = voice.parse(command, 0xFFFF if not blocks else (-16731 & 0xFFFF))
        if status is not None:
            pending = status
        samples = (-1,)
        if i < blocks:
            samples = tuple(j * 707 - 16731 for j in range(4 * i, 4 * i + 4))
            for j, sample in enumerate(samples):
                image[1 + 4 * i + j] = bits(sample * f32(1 / 32767))
        record, status = rx_hook(voice, base + 8 * i, samples, dest)
        if status is not None:
            pending = status
        events.extend(record)
        command = voice.cached
    access(events, sp + 0xF08, 0x13579BDF)
    events.extend(struct.pack("<50I", *image))
    return events + voice.service(pending, True)


def playback_trials():
    blocks = ((-32768, -1, 32767, 0), (1, 2835, -1, -2374), (-2, 11, -18293, -1), (-1,))
    for tx in (False, True):
        for channel in (0, 2, 4, 15):
            base = FIRST if channel == 15 else FIRST + 0x80000 * channel
            for level in (0, 1, 37, 99, 100, 101, 255):
                voice = Voice()
                command = 0x2000 | channel << 8 | level
                for i, block in enumerate(blocks):
                    voice.parse(command, 0x8000)
                    yield playback_block(voice, tx, base + 8 * i, block)
                voice.parse(0, None)
                yield playback_block(voice, tx, None, ())
            for op in (0x2000, 0x1000):
                voice = Voice()
                status = voice.parse(op | channel << 8, 0xFFFF)
                yield playback_block(voice, tx, None, (), status)
    for blocks in (0, 1, 5, 11, 12):
        yield af_playback(blocks)


def check_playback(actual):
    _check(actual, playback_trials, "DVS playback")


def _check(actual, trials, name):
    pos = 0
    for seed in (0, 0x5A5A5A5A):
        for i, record in enumerate(trials()):
            if actual[pos : pos + len(record)] != record:
                raise ValueError(f"unexpected {name} record {i} (seed={seed:#x})")
            pos += len(record)
    if pos != len(actual):
        raise ValueError(f"extra {name} records")


def check_erase(actual):
    _check(actual, erase_trials, "DVS erase")


def check_voice(actual):
    _check(actual, voice_trials, "DVS")
