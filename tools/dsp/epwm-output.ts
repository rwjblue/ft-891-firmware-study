// DSP 02-05 synthetic ePWM1 output calls. Plain halfwords stand in for hardware.
import { words } from "./words.ts";

const EPWM = 0x01f02000, STORE = 0x80000000;
const AQCTLA = 0x16, AQSFRC = 0x1a, DBCTL = 0x1e, TZSEL = 0x24, PCCTL = 0x3c;
const targets = {
  actionA: 0x118138f0, deadband: 0x118138cc, chopper: 0x11813950, trip: 0x11813774, deadbandNoop: 0x118138c8,
};
type Actions = [zro: number, prd: number, cau: number, cad: number, cbu: number, cbd: number, force: number];
type OutputCall = ["actionA", ...Actions] | ["deadband", number] | ["chopper"] | ["trip", number] | ["deadbandNoop"];

export function epwmOutputRecord(control: number, ...helper: OutputCall | []): Buffer {
  const events: Buffer[] = [];
  const image = Buffer.alloc(0x40);
  for (let off = 0x14; off < 0x40; off += 2) image.writeUInt16LE(0xa500 + off, off);
  for (const off of [AQCTLA, AQSFRC, DBCTL, TZSEL, PCCTL]) image.writeUInt16LE(control, off);

  function access(address: number, value: number): void {
    events.push(words(address), Buffer.of(2), words(value).subarray(0, 2));
  }

  function store(off: number, value: number): void {
    image.writeUInt16LE(value, off);
    access(STORE | (EPWM + off), value);
  }

  function update(off: number, mask: number, value = 0): void {
    const old = image.readUInt16LE(off);
    access(EPWM + off, old);
    store(off, (old & ~mask) | (value & mask));
  }

  function run([target, ...fields]: OutputCall, link?: number): void {
    if (link !== undefined) events.push(words(targets[target], link, EPWM, ...fields));
    switch (target) {
      case "actionA": {
        // Six two-bit actions replace the entire halfword; only force preserves other bits.
        let actions = 0;
        for (let i = 0; i < 6; i++) actions |= (fields[i] & 3) << (2 * i);
        store(AQCTLA, actions);
        update(AQSFRC, 3, fields[6]);
        break;
      }
      case "deadband":
        update(DBCTL, 3, fields[0]);
        break;
      case "chopper":
        update(PCCTL, 1);
        break;
      case "trip":
        if (fields[0] === 0) update(TZSEL, 0x100);
        if (fields[0] === 1) update(TZSEL, 1);
        break;
      case "deadbandNoop":
        break;
      default:
        throw new Error("unknown ePWM1 output helper");
    }
  }

  if (helper.length) {
    run(helper);
  } else {
    // Startup records each helper entry, including the final call with no accesses.
    run(["actionA", 0, 0, 2, 0, 1, 0, 0], 0x11814f90);
    run(["deadband", 0], 0x11814fa0);
    run(["chopper"], 0x11814fac);
    run(["trip", 0], 0x11814fbc);
    run(["trip", 1], 0x11814fcc);
    run(["deadbandNoop"], 0x11814fd8);
  }
  return Buffer.concat([...events, image.subarray(0x14)]);
}

export function* epwmOutputTrials(): Generator<Buffer> {
  for (let seed = 0; seed < 2; seed++) { // Scratch register seeds do not affect the output calls.
    for (const control of [0, 0xa4a5, 0x5b5a, 0xffff]) {
      yield epwmOutputRecord(control, "actionA", 0, 0, 0, 0, 0, 0, 0);
      for (let field = 0; field < 7; field++) {
        for (const value of [1, 2, 3, 4]) {
          const args: Actions = [0, 0, 0, 0, 0, 0, 0];
          args[field] = value;
          yield epwmOutputRecord(control, "actionA", ...args);
        }
      }
      yield epwmOutputRecord(control, "actionA", -1, 0x10000, 0xfffe, 5, 6, 7, 0x10001);
      for (const mode of [0, 1, 2, 3, 4, 0x10001, -1]) yield epwmOutputRecord(control, "deadband", mode);
      yield epwmOutputRecord(control, "chopper");
      for (const selector of [0, 1, 2, 0x10000, 0x10001, -1]) yield epwmOutputRecord(control, "trip", selector);
      yield epwmOutputRecord(control);
    }
  }
}

export function checkEpwmOutput(bytes: Uint8Array): void {
  let offset = 0, index = 0;
  for (const expected of epwmOutputTrials()) {
    if (!expected.equals(bytes.subarray(offset, offset + expected.length))) {
      throw new Error(`unexpected ePWM1 output record ${index}`);
    }
    offset += expected.length;
    index++;
  }
  if (offset !== bytes.length) throw new Error("extra ePWM1 output records");
}
