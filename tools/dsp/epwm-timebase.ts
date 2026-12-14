// DSP 02-05 synthetic ePWM1 time-base calls. Plain halfwords stand in for the timer.
import { words } from "./words.ts";

const EPWM = 0x01f02000, STORE = 0x80000000;
const PINMUX = 0x01c14134, CFGCHIP1 = 0x01c14180;
const targets = {
  clock: 0x118136e8, period: 0x118137d4, sync: 0x118136e0, out: 0x118137c0, emulation: 0x118137a8,
};
type TimebaseCall =
  | ["clock", requested: number, source: number]
  | ["period", clock: number, frequency: number, mode: number, load: number]
  | ["sync"] | ["out", number] | ["emulation", number];

export function epwmTimebaseRecord(control: number, ...helper: TimebaseCall | []): Buffer {
  const events: Buffer[] = [];
  let period = 0xa50a;

  function access(address: number, value: number, width: 2 | 4 = 2): void {
    events.push(words(address), Buffer.of(width), words(value).subarray(0, width));
  }

  function update(mask: number, bits = 0): void {
    access(EPWM, control);
    control = ((control & ~mask) | bits) & 0xffff;
    access(STORE | EPWM, control);
  }

  function quotient(link: number, numerator: number, divisor: number): number {
    if ((divisor >>> 0) === 0) throw new RangeError("zero ePWM1 time-base divisor");
    const result = Math.floor((numerator >>> 0) / (divisor >>> 0));
    events.push(words(link, numerator, divisor, result));
    return result;
  }

  function run(call: TimebaseCall, link?: number): void {
    if (link !== undefined) {
      const [target, ...fields] = call;
      events.push(words(targets[target], link, EPWM, ...fields));
    }
    switch (call[0]) {
      case "clock": {
        const [, requested, source] = call;
        const ratio = quotient(0x118136f4, source, requested);
        let slow = 0, fast = ratio >>> 1;
        if (ratio > 14) {
          const scaled = quotient(0x1181370c, ratio, 14);
          slow = (31 - Math.clz32(scaled)) & 7; // Three-bit exponent wraps at 256.
          fast = 7;
        }
        update(0x1c00, slow << 10);
        update(0x0380, fast << 7);
        break;
      }
      case "period": {
        const [, clock, frequency, mode, load] = call;
        period = quotient(0x118137e4, clock, frequency) & 0xffff;
        update(8, (load & 1) << 3);
        update(3, mode & 3);
        if (mode === 2) period >>>= 1;
        access(STORE | (EPWM + 10), period);
        break;
      }
      case "sync":
        update(4);
        break;
      case "out":
        update(0x30, call[1]); // Sync-out clears its field but ORs the entire argument.
        break;
      case "emulation":
        update(0xc000, call[1] & 0xc000);
        break;
      default:
        throw new Error("unknown ePWM1 time-base helper");
    }
  }

  if (helper.length) {
    run(helper);
  } else {
    const pin = control * 0x10001, cfg = ~pin;
    const pins = (pin & ~15) | 2, sync = cfg | 0x1000;
    access(PINMUX, pin, 4);
    access(STORE | PINMUX, pins, 4);
    access(CFGCHIP1, cfg, 4);
    access(STORE | CFGCHIP1, sync, 4);
    run(["clock", 18_432_000, 184_320_000], 0x11814ee8);
    run(["period", 18_432_000, 72_282, 0, 1], 0x11814f0c);
    run(["sync"], 0x11814f18);
    run(["out", 0x30], 0x11814f28);
    run(["emulation", 0], 0x11814f36);
    events.push(words(pins, sync));
  }
  const image = Buffer.alloc(18); // -2 through +14, ending with untouched CMPCTL.
  [0xa4fe, control, 0xa502, 0xa504, 0xa506, 0xa508, period, 0xa50c, 0xa50e]
    .forEach((value, i) => image.writeUInt16LE(value, 2 * i));
  return Buffer.concat([...events, image]);
}

export function* epwmTimebaseTrials(): Generator<Buffer> {
  for (let seed = 0; seed < 2; seed++) { // Scratch register seeds do not affect these records.
    for (const control of [0, 0xa4a5, 0x5b5a, 0xffff]) {
      for (const ratio of [
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
        27, 28, 41, 42, 55, 56, 111, 112, 223, 224, 447, 448, 895, 896, 1791, 1792, 3583, 3584,
      ]) yield epwmTimebaseRecord(control, "clock", 1000, ratio * 1000 + 999);
      yield epwmTimebaseRecord(control, "clock", 18_432_000, 184_320_000);
      yield epwmTimebaseRecord(control, "clock", 0x80000000, 0xffffffff);
      for (const mode of [0, 1, 2, 3, 4, 0x10002, -1]) {
        for (const load of [0, 1, 2, 8, 0x10001]) yield epwmTimebaseRecord(control, "period", 18_432_000, 72_282, mode, load);
      }
      for (const value of [0, 1, 2, 3, 0xfffe, 0xffff, 0x10000, 0x10001, 0x10002, 0x7fffffff, 0xffffffff]) {
        for (const mode of [0, 2]) yield epwmTimebaseRecord(control, "period", value, 1, mode, 1);
      }
      yield epwmTimebaseRecord(control, "sync");
      for (const value of [0, 1, 2, 3, 4, 0x10, 0x20, 0x30, 0x40, 0x4000, 0x8000, 0xc000, 0x10000, -1]) {
        yield epwmTimebaseRecord(control, "out", value);
        yield epwmTimebaseRecord(control, "emulation", value);
      }
      yield epwmTimebaseRecord(control);
    }
  }
}

export function checkEpwmTimebase(bytes: Uint8Array): void {
  let offset = 0, index = 0;
  for (const expected of epwmTimebaseTrials()) {
    if (!expected.equals(bytes.subarray(offset, offset + expected.length))) {
      throw new Error(`unexpected ePWM1 time-base record ${index}`);
    }
    offset += expected.length;
    index++;
  }
  if (offset !== bytes.length) throw new Error("extra ePWM1 time-base records");
}
