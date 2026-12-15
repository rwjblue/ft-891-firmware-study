// DSP 02-05 synthetic RX demodulator setup, stopping before sample processing.
import { boundary, demodExit, frameTask, SOURCES, STACK, STORE, WORK } from "./rx-frame.ts";
import { bits, words } from "./words.ts";

export const AM = 0x118333b8, AM_INDEX = 0x11835e6e;
export const SSB = 0x11833168, PHASE = 0x11835edc;
const FM = 0x11832600, FM_INDEX = 0x11835e20, NARROW = 0x11832092;

// Build the expected RAM separately from the access trace, including inactive modes and guards.
function demodImage(seed: number, mode?: number, narrow = 0): Buffer {
  function history(start: number, size: number): Buffer {
    const data = Buffer.alloc(size);
    for (let i = 0; i < size; i++) data[i] = 0x80 | (((start + i) ^ seed) & 0x7f);
    return data;
  }
  const fm = history(FM - 8, 288), ssb = history(SSB - 8, 112), am = history(AM - 8, 40);
  const fields = history(FM_INDEX - 8, 36), delay = history(AM_INDEX - 6, 16), phase = history(PHASE - 4, 16);
  if (mode === 5) {
    am.fill(0, 8, 32);
    delay.fill(0, 6, 8);
  } else if (mode === 6) {
    fm.fill(0, 8, 216);
    fields.fill(0, 8, 10); // Preserve the adjacent halfword.
    words(bits(1), 0, bits(narrow ? 4.8 : 2.4), 0).copy(fields, 12);
  } else if (mode !== undefined) {
    ssb.fill(0, 8, 68);
  }
  return Buffer.concat([fm, ssb, am, fields, delay, phase]);
}

function half(value: number): Buffer {
  return words(value).subarray(0, 2);
}

export function setupEvents(
  mode: number, narrow: number, link: number, sp: number, { isolated = false } = {},
): Buffer {
  const events: Buffer[] = [];
  const resume = boundary(link, link, sp);
  function access(address: number, data: Buffer) {
    events.push(words(address), Buffer.of(data.length), data);
  }
  function clear(base: number, index: number) {
    access(STORE | (base + 8 * index), words(0, 0));
  }

  if (mode === 5) {
    clear(AM, 2);
    // The linked AM caller resumes with three stores still pending. Isolated calls drain first.
    if (!isolated) events.push(resume);
    clear(AM, 0);
    access(STORE | AM_INDEX, half(0));
    clear(AM, 1);
  } else if (mode === 6) {
    access(STORE | (FM_INDEX + 8), words(0));
    access(STORE | (FM_INDEX + 16), words(0));
    clear(FM, 0);
    access(STORE | FM_INDEX, half(0));
    clear(FM, 1);
    access(STORE | (FM_INDEX + 4), words(bits(1)));
    for (let i = 0; i < 8; i++) {
      clear(FM, 10 + i);
      clear(FM, 2 + i);
    }
    access(NARROW, half(narrow));
    access(STORE | (FM_INDEX + 12), words(bits(narrow ? 4.8 : 2.4)));
    for (const i of [18, 19, 20, 23, 21, 24, 22, 25]) clear(FM, i);
  } else {
    for (let i = 0; i < 7; i++) clear(SSB, i);
    access(STORE | (SSB + 56), words(0));
  }
  if (mode !== 5 || isolated) events.push(resume);
  return Buffer.concat(events);
}

export function* setupWindows(seed: number): Generator<[label: string, record: Buffer]> {
  const before = demodImage(seed), source = SOURCES[1], sp = STACK - 72;
  for (let mode = 0; mode <= 10; mode++) {
    const prefix = frameTask(seed, { bank: 1, mode, last: mode ^ 1, dirty: 0x8000 });
    const [, link] = demodExit(mode, true, source);
    let stop: Buffer = Buffer.alloc(0);
    if (mode === 5 || mode === 6) {
      const [run, callLink, a4] = demodExit(mode, false, source);
      stop = boundary(run, callLink, sp, a4, WORK);
    }
    for (const narrow of mode === 6 ? [0, 1, 2, 0x100, 0x8000, 0xffff] : [0]) {
      yield [`mode=${mode} narrow=0x${narrow.toString(16)}`, Buffer.concat([
        before, prefix, setupEvents(mode, narrow, link, sp), stop,
        demodImage(seed, mode, narrow), half(mode), half(0x8001),
      ])];
    }
  }

  const sentinel = 0x11800000;
  for (const mode of [5, 6, 0]) {
    const [init] = demodExit(mode, true, source);
    const args = mode === 0 ? [0, 1, 2, 0x100, 0x8000, 0x10000, 0x80000000, 0xffffffff] : [source];
    for (const arg of args) {
      yield [`isolated init=0x${init.toString(16)} A4=0x${arg.toString(16)}`, Buffer.concat([
        before, boundary(init, sentinel, STACK, arg), setupEvents(mode, 0x100, sentinel, STACK, { isolated: true }),
        demodImage(seed, mode, 0x100),
      ])];
    }
  }
}

export function checkRxDemodSetup(bytes: Uint8Array): { records: number } {
  let offset = 0, records = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const slot of [0x32, 0xab57]) {
      for (const [label, expected] of setupWindows(seed)) {
        const end = offset + expected.length;
        if (!expected.equals(bytes.subarray(offset, end))) {
          throw new Error(`unexpected RX demod setup: seed=0x${seed.toString(16)} slot 0x52=0x${slot.toString(16)} ${label}`);
        }
        offset = end;
        records++;
      }
    }
  }
  if (offset !== bytes.length) throw new Error("extra RX demod setup data");
  return { records };
}
