"""DSP 02-05: predict DVS commands, erase and recording accesses, not NOR behavior."""

from tools.dsp_audio_model import STORE, access, f32
from tools.dsp_output_model import notification, output_blocks
from tools.dsp_tx_input_model import bits

STATE, COMMAND = 0x11833300, 0x1183209A
TABLE, DEFAULT = 0x1181EA58, 0x1181EA78
FIRST = 0x60180000


class Voice:
    def __init__(self):
        self.events = bytearray()
        self.cached = self.stage = 0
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
        self.write(4, bits(level * f32(0.01)))
        if level > 100:
            self.write(4, bits(1))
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


VOICE_INPUT, BUFFER = 0x11825EA0, STATE + 40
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

    def append(self, block):
        events = bytearray()
        for i, sample in enumerate(block):
            access(events, VOICE_INPUT + 2 * i, sample, 2)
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
