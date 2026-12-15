// DSP 02-05 synthetic DVS erase trace: supplied poll results, not NOR behavior.
import { words } from "./words.ts";

const STORE = 0x80000000, STATE = 0x11833300, COMMAND = 0x1183209a;
const TABLE = 0x1181ea58, DEFAULT_LIMIT = 0x1181ea78;
const FIRST = 0x60180000, SECTOR_BYTES = 0x10000;

function access(events: Buffer[], address: number, value: number, width: 2 | 4 = 4): void {
  events.push(words(address), Buffer.of(width), words(value).subarray(0, width));
}

function store(events: Buffer[], address: number, value: number, width: 2 | 4 = 4): void {
  access(events, STORE | address, value, width);
}

// Null issues the request; a supplied halfword is the result of a poll.
export function eraseStep(base: number, index: number, limit: number, channel: number, sample: number | null): Buffer {
  const events: Buffer[] = [];
  const address = base + index * SECTOR_BYTES;
  access(events, STATE + 24, Number(sample !== null));
  access(events, STATE + 12, address);
  if (sample === null) {
    const unlock = 0x60000aaa, confirm = 0x60000555;
    for (const [target, value] of [[unlock, 0x80], [address, 0x30]]) {
      store(events, unlock, 0xaa, 2);
      store(events, confirm, 0x55, 2);
      store(events, target, value, 2);
    }
    store(events, STATE + 24, 1);
  } else {
    access(events, address, sample, 2);
    if (sample === 0xffff) {
      access(events, STATE + 28, limit);
      access(events, STATE + 20, index);
      if (index === limit) {
        access(events, STATE + 10, channel, 2);
        store(events, STATE + 16, 0, 2);
        store(events, STATE, 0, 2);
        store(events, 0x1183221e, channel + 1, 2);
        store(events, COMMAND, 0, 2);
      } else {
        access(events, STATE + 12, address);
        store(events, STATE + 20, index + 1);
        store(events, STATE + 12, address + SECTOR_BYTES);
        store(events, STATE + 24, 0);
      }
    }
  }
  return Buffer.concat(events);
}

function eraseStart(raw: number, channel: number, base: number, limit: number): Buffer {
  const events: Buffer[] = [];
  access(events, TABLE, FIRST);
  access(events, DEFAULT_LIMIT, 7);
  for (const offset of [4, 10, 20, 8, 0, 12, 28, 16, 36, 24, 32]) {
    store(events, STATE + offset, offset === 12 ? FIRST : offset === 28 ? 7 : 0,
      offset === 10 || offset === 8 || offset === 0 || offset === 16 ? 2 : 4);
  }

  // Only the fresh operation-3 command with level zero is part of this report.
  const command = 0x3000 | (raw << 8);
  access(events, COMMAND, command, 2);
  access(events, STATE, 0, 2);
  access(events, COMMAND, command, 2);
  store(events, STATE, command, 2);
  access(events, STATE, command, 2);
  access(events, STATE, command, 2);
  store(events, STATE + 2, 0x3000, 2);
  store(events, STATE + 8, raw, 2);
  if (raw !== channel) store(events, STATE + 8, channel, 2);
  access(events, STATE + 2, 0x3000, 2);
  store(events, STATE + 4, 0);
  access(events, STATE + 8, channel, 2);
  access(events, TABLE + 4 * channel, base);
  access(events, DEFAULT_LIMIT + (channel === 15 ? 24 : 0), limit);
  store(events, STATE + 10, channel, 2);
  store(events, STATE + 20, 0);
  store(events, STATE + 24, 0);
  store(events, STATE + 12, base);
  store(events, STATE + 16, 1, 2);
  store(events, STATE + 28, limit);
  access(events, STATE + 16, 1, 2);
  events.push(Buffer.of(0)); // The active query is true only in stage 2.
  return Buffer.concat(events);
}

export function* eraseTrials(): Generator<Buffer> {
  const silent = Buffer.alloc(21);
  // TX clear and TX set produce identical traces: erase never arms a repeat source.
  for (let pass = 0; pass < 2; pass++) {
    for (let raw = 0; raw < 16; raw++) {
      const channel = raw === 15 ? 15 : Math.min(raw, 4);
      const base = channel === 15 ? FIRST : FIRST + 0x80000 * channel;
      const limit = channel === 15 ? 39 : 7;
      yield Buffer.concat([eraseStart(raw, channel, base, limit), silent]);
      for (let index = 0; index <= limit; index++) {
        for (const sample of [null, 0, 0xfffe, 0xffff]) {
          const events = eraseStep(base, index, limit, channel, sample);
          // Completion is a UART task snapshot: 20 zero state bytes and two port writes.
          const reply = index === limit && sample === 0xffff
            ? Buffer.concat([silent.subarray(0, 20), Buffer.of(12, 4, 3, 0, 0xc7, 4, 1, 4, 3, 0, 0x30 | channel, 4, 1)])
            : silent;
          yield Buffer.concat([events, reply]);
        }
      }
      yield Buffer.from(silent); // The second empty service does not repeat the completion.
    }
  }
}

export function checkErase(bytes: Uint8Array): { records: number } {
  let offset = 0;
  let records = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    let record = 0;
    for (const expected of eraseTrials()) {
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        throw new Error(`unexpected DVS erase record ${record} (seed=0x${seed.toString(16)})`);
      }
      offset = end;
      record++;
    }
    records += record;
  }
  if (offset !== bytes.length) throw new Error("extra DVS erase records");
  return { records };
}
