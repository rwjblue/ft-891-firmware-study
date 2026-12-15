// DSP 02-05 synthetic DVS command, query and UART notification traces.
import { firstSlot, notify, secondSlot } from "./audio-output.ts";
import { bits, value, words } from "./words.ts";

export const STATE = 0x11833300, COMMAND = 0x1183209a, FIRST = 0x60180000;
export const DEFAULT = 0x1181ea78;
const TABLE = 0x1181ea58, STORE = 0x80000000;
const LEVEL_SCALE = Math.fround(0.01);

function access(events: Buffer[], address: number, data: number, width: 2 | 4 = 4): void {
  events.push(words(address), Buffer.of(width), words(data).subarray(0, width));
}

function notification(count: number, reply: readonly number[], sources: readonly [number, number]): Buffer {
  const snapshot = Buffer.alloc(21 + 6 * reply.length);
  snapshot.writeUInt16LE(sources[0], 2);
  snapshot.writeUInt16LE(count, 4);
  snapshot.writeUInt16LE(count, 8);
  snapshot.writeUInt16LE(sources[1], 12);
  snapshot[20] = 6 * reply.length;
  for (const [i, byte] of reply.entries()) snapshot.set([4, 3, 0, byte, 4, 1], 21 + 6 * i);
  return snapshot;
}

export class Voice {
  events: Buffer[] = [];
  cached = 0;
  stage = 0;
  channel = 0;
  level = 0;
  readonly sources: [number, number] = [0, 0];

  constructor() {
    access(this.events, TABLE, FIRST);
    access(this.events, DEFAULT, 7);
    for (const offset of [4, 10, 20, 8, 0, 12, 28, 16, 36, 24, 32]) {
      this.write(offset, offset === 12 ? FIRST : offset === 28 ? 7 : 0);
    }
  }

  read(offset: number, data: number): void {
    access(this.events, STATE + offset, data, 2);
  }

  write(offset: number, data: number): void {
    const width = [0, 2, 8, 10, 16].includes(offset) ? 2 : 4;
    access(this.events, STORE | (STATE + offset), data, width);
  }

  parse(word: number, header: number | null): number | null {
    access(this.events, COMMAND, word, 2);
    this.read(0, this.cached);
    // Bit 15 defeats the equal-word shortcut (signed vs unsigned load).
    if (word === this.cached && word < 0x8000) return null;
    access(this.events, COMMAND, word, 2);
    this.cached = word;
    this.write(0, word);
    this.read(0, word);
    this.read(0, word);
    const op = word >>> 12, level = word & 255;
    let channel = (word >>> 8) & 15;
    this.write(2, op << 12);
    this.write(8, channel);
    if (channel >= 5 && channel <= 14) {
      channel = 4;
      this.write(8, channel);
    }
    this.read(2, op << 12);
    this.channel = channel;
    this.level = Math.fround(level * LEVEL_SCALE);
    this.write(4, bits(this.level));
    if (level > 100) {
      this.level = 1;
      this.write(4, bits(this.level));
    }
    if (op === 0) return this.stop(channel);
    if (op !== 1 && op !== 2 && op !== 3) return null;
    this.read(8, channel);
    const special = channel === 15;
    const base = special ? FIRST : FIRST + 0x80000 * channel;
    access(this.events, TABLE + 4 * channel, base);
    if (op === 3) {
      const limit = special ? 39 : 7;
      access(this.events, DEFAULT + (special ? 24 : 0), limit);
      this.write(10, channel);
      this.write(20, 0);
      this.write(24, 0);
      this.write(12, base);
      this.stage = 1;
      this.write(16, this.stage);
      this.write(28, limit);
      return null;
    }
    this.write(10, channel);
    this.write(12, base);
    if (header === null) throw new TypeError("DVS start command requires a header");
    access(this.events, base, header, 2);
    if ((op === 1) !== (header === 0xffff)) {
      this.stage = this.cached = 0;
      this.write(16, 0);
      this.read(8, channel);
      access(this.events, STORE | 0x11832220, channel + 1, 2);
      this.write(0, 0);
      access(this.events, STORE | COMMAND, 0, 2);
      return 0x40 | channel;
    }
    if (op === 1) {
      this.write(32, 0);
      this.write(36, 0);
    }
    this.stage = op === 1 ? 2 : 4;
    this.write(16, this.stage);
    return null;
  }

  private stop(channel: number): number | null {
    this.read(16, this.stage);
    if (this.stage === 2) {
      this.read(8, channel);
      this.stage = 3;
      this.write(16, 3);
      access(this.events, STORE | 0x1183221c, channel + 1, 2);
      return 0x10 | channel;
    }
    this.level = 0;
    if (this.stage === 4) {
      this.read(8, channel);
      this.write(4, 0);
      this.stage = 0;
      this.write(16, 0);
      access(this.events, STORE | 0x1183220e, channel + 1, 2);
      return 0x20 | channel;
    }
    this.stage = 0;
    this.write(16, 0);
    this.write(4, 0);
    return null;
  }

  query(): Buffer {
    this.read(16, this.stage);
    this.events.push(Buffer.of(Number(this.stage === 2)));
    const record = Buffer.concat(this.events);
    this.events = [];
    return record;
  }

  service(status: number | null, tx: boolean): Buffer {
    if (status !== null && tx) {
      const kind = status & 0xf0;
      if (kind === 0x20 || kind === 0x40) this.sources[status >>> 6] = (status & 15) + 1;
    }
    return notification(0, status === null ? [] : [0xc7, status], this.sources);
  }
}

const INDEX = 0x11825c98, BANK = INDEX + 2, READY = INDEX + 4;
const RX_BASE = [0x118264a0, 0x11826aa0], TX_BASE = [0x11827ca0, 0x118282a0];
const TX_DMA = [0x11825ca0, 0x11825da0], GAIN = value(0x404a62c2);

function handoff(events: Buffer[], index: number, bank: number): void {
  access(events, INDEX, index, 2);
  if (index < 11) {
    access(events, STORE | INDEX, index + 1, 2);
    return;
  }
  access(events, BANK, bank, 2);
  const next = bank ^ 1;
  access(events, STORE | INDEX, 0, 2);
  access(events, STORE | BANK, next, 2);
  access(events, STORE | 0x11835d64, RX_BASE[next]);
  access(events, STORE | 0x11835d70, TX_BASE[next]);
  access(events, STORE | 0x11835d60, RX_BASE[bank]);
  access(events, STORE | 0x11835d5c, RX_BASE[bank]);
  access(events, STORE | 0x11835d68, TX_BASE[bank]);
  access(events, STORE | 0x11835d6c, TX_BASE[bank]);
  access(events, STORE | READY, 1, 2);
}

function* repeatNotifications(tx: boolean, sources: readonly [number, number]): Generator<Buffer> {
  let left = 0, right = 0;
  for (let block = 0; block < 101; block++) {
    const events: Buffer[] = [];
    const index = block % 12, bank = 1 ^ (Math.floor(block / 12) & 1);
    const base = TX_DMA[block % 2], stage = TX_BASE[1 - bank] + 128 * index;
    const audio = Array.from({ length: 32 }, (_, i) => Math.fround((i - 15 + block % 3) / 19));
    const staged = Array.from({ length: 32 }, (_, i) => Math.fround((16 - i - block % 5) / 21));
    secondSlot(events, base, audio, [GAIN, 1, 0][block % 3]);
    firstSlot(events, base, stage, staged, block & 4 ? 0x8000 : 0, (block >>> 1) & 1, block & 1 ? -0x7edd : 0x1234);
    handoff(events, index, bank);
    left = notify(events, 0x11832210, 0x11832212, 0x11832214, sources[0], left);
    right = notify(events, 0x1183221a, 0x11832216, 0x11832218, sources[1], right);
    yield Buffer.concat(events);
    if (block >= 99) {
      yield notification(left, tx && block === 100 ? [0xc7, 0x22, 0xc7, 0x40] : [], sources);
    }
  }
}

// One seed's ordered records; the report repeats this sequence for the second seed.
export function* voiceTrials(): Generator<Buffer> {
  const sampledWord = (i: number) => (i << 8) | 100;
  const sweeps = [[0xffff, sampledWord], [0x5252, sampledWord], [0x5252, (i: number) => 0x2100 + i]] as const;
  for (const [header, wordAt] of sweeps) {
    for (let i = 0; i < 256; i++) {
      const voice = new Voice();
      voice.parse(wordAt(i), header);
      yield voice.query();
      // Rejection cleared both the command register and cache.
      voice.parse(voice.cached, header);
      yield voice.query();
    }
  }
  for (const tx of [false, true]) {
    const voice = new Voice();
    const commands = [0x1000, 0x1000, 0, 0x2164, 0x0100, 0x1100, 0x2064, 0x3f00, 0, 0x1000, 0x0300, 0x2164, 0x0200];
    for (const word of commands) {
      const header = ((word >>> 8) & 15) === 1 ? 0x5252 : 0xffff;
      const status = voice.parse(word, header);
      yield voice.query();
      yield voice.service(status, tx);
    }
    yield* repeatNotifications(tx, voice.sources);
  }
}

export function checkVoice(bytes: Uint8Array): { records: number } {
  let offset = 0, records = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    let record = 0;
    for (const expected of voiceTrials()) {
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        throw new Error(`unexpected DVS record ${record} (seed=0x${seed.toString(16)})`);
      }
      offset = end;
      record++;
    }
    records += record;
  }
  if (offset !== bytes.length) throw new Error("extra DVS records");
  return { records };
}
