// DSP 02-05 synthetic ePWM1 compare calls. Registers are plain halfwords, not a running timer.
import { words } from "./words.ts";

const EPWM = 0x01f02000, CONTROL = EPWM + 14, CMPA = EPWM + 18, CMPB = EPWM + 20;
const STORE = 0x80000000, STACK = 0x11835d20, RETURN = 0x11800000, AGC = 0x11832fa8;
type Channel = "A" | "B";

class CompareRecord {
  readonly events: Buffer[] = [];
  control: number;
  a = 0xa503;
  b = 0xa504;

  constructor(control: number) {
    this.control = control;
  }

  access(address: number, value: number, width: 2 | 4 = 2): void {
    this.events.push(words(address), Buffer.of(width), words(value).subarray(0, width));
  }

  update(field: number, mask: number, shift: number): void {
    this.access(CONTROL, this.control);
    this.control = (this.control & ~(mask << shift)) | ((field & mask) << shift);
    this.access(STORE | CONTROL, this.control);
  }

  compare(channel: Channel, value: number, mode: number, load: number, force: number): number {
    const isA = channel === "A";
    if (!force) {
      this.access(CONTROL, this.control);
      if (this.control & (isA ? 0x100 : 0x200)) return 0;
    }
    this.update(mode, 1, isA ? 4 : 6);
    this.update(load, 3, isA ? 0 : 2);
    if (isA) this.a = value & 0xffff;
    else this.b = value & 0xffff;
    this.access(STORE | (isA ? CMPA : CMPB), value);
    return 1;
  }

  // Startup and standalone duty record the unmasked arguments and return link at helper entry.
  call(channel: Channel, value: number, load: number, link: number): number {
    this.events.push(words(EPWM, value, 1, load, 1, link));
    return this.compare(channel, value, 1, load, 1);
  }

  finish(status: number): Buffer {
    const image = Buffer.alloc(12); // +0x0c through +0x16, including both neighbors and the gap.
    [0xa500, this.control, 0xa502, this.a, this.b, 0xa505].forEach((v, i) => image.writeUInt16LE(v, 2 * i));
    return Buffer.concat([...this.events, words(status), image]);
  }
}

export function epwmCompareHelper(control: number, channel: Channel, mode: number, load: number, force: number): Buffer {
  const record = new CompareRecord(control);
  return record.finish(record.compare(channel, 0x67899abc, mode, load, force));
}

function startup(control: number): Buffer {
  const record = new CompareRecord(control);
  record.call("A", 0, 3, 0x11814f4e);
  return record.finish(record.call("B", 200, 12, 0x11814f68));
}

function duty(control: number, value: number, agc = false): Buffer {
  const record = new CompareRecord(control);
  if (agc) {
    // Limit the unsigned conversion result before extracting overlapping bits 15:8 and 13:6.
    const limited = Math.min(value >>> 0, 0xffff);
    const upper = limited >>> 8, middle = (limited >>> 6) & 0xff;
    record.access(STORE | 0x11835d90, upper);
    record.access(STORE | 0x11835d8e, middle);
    record.access(STORE | (AGC + 0x2c), middle);
    record.access(STORE | (AGC + 0x30), upper);
    value = upper;
    record.events.push(words(value)); // A4 at wrapper entry, not the helper arguments.
  }
  const stack = agc ? STACK - 8 : STACK, link = agc ? 0x1180787a : RETURN;
  record.access(STORE | stack, link, 4);
  const status = agc ? record.compare("B", value, 1, 12, 1) : record.call("B", value, 12, 0x11814e7a);
  record.access(stack, link, 4);
  if (agc) record.access(STACK, RETURN, 4);
  return record.finish(status);
}

export function* epwmCompareTrials(): Generator<Buffer> {
  for (let seed = 0; seed < 2; seed++) { // Scratch register seeds do not affect these records.
    for (const control of [0, 0xa1af, 0x5a55, 0xffff]) {
      for (const channel of ["A", "B"] as const) {
        for (const force of [0, 1, 2, 0x10000]) {
          for (let mode = 0; mode < 4; mode++) {
            for (const load of [0, 1, 2, 3, 12, 0xfffe]) yield epwmCompareHelper(control, channel, mode, load, force);
          }
        }
      }
      yield startup(control);
      for (const value of [0, 1, 255, 0x8000, 0xffff, 0x10000, 0xffffffff]) yield duty(control, value);
      for (const value of [
        0, 1, 63, 64, 255, 256, 0x3fff, 0x4000, 0x9abc, 0xfffe, 0xffff, 0x10000, 0x10001, 0x7fffffff, 0x80000000, 0xffffffff,
      ]) yield duty(control, value, true);
    }
  }
}

export function checkEpwmCompare(bytes: Uint8Array): void {
  let offset = 0, index = 0;
  for (const expected of epwmCompareTrials()) {
    if (!expected.equals(bytes.subarray(offset, offset + expected.length))) {
      throw new Error(`unexpected ePWM1 compare record ${index}`);
    }
    offset += expected.length;
    index++;
  }
  if (offset !== bytes.length) throw new Error("extra ePWM1 compare records");
}
