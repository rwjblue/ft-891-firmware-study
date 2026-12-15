// DSP 02-05 synthetic TX baseband reset, RX dirty flag and TX IF oscillator setup.
import { bits, words } from "./words.ts";

const STACK = 0x11835d20, STORE = 0x80000000, SHIFT = 0x118320be;
const SHIFTS = [-32768, -2401, -2400, -2399, -150, -70, -1, 0, 1, 70, 150, 2399, 2400, 2401, 32767];

function access(address: number, value: number, width: 2 | 4 | 8 = 4): Buffer {
  return Buffer.concat([words(address), Buffer.of(width), words(value, 0).subarray(0, width)]);
}

function basebandReset(): Buffer {
  const events: Buffer[] = [];
  const first = 0x11832230, ring = 0x11832330;
  for (let offset = 0; offset < 256; offset += 32) {
    if (offset < 64) events.push(access(STORE | (first + offset + 16), 0, 8));
    for (const pair of [1, 2, 0, 3]) events.push(access(STORE | (ring + offset + 8 * pair), 0, 8));
    for (const pair of [1, 3]) events.push(access(STORE | (first + offset + 8 * pair), 0, 8));
    // In the pipelined groups, the next group's third pair retires before this group's first.
    if (offset >= 32 && offset < 224) events.push(access(STORE | (first + offset + 48), 0, 8));
    events.push(access(STORE | (first + offset), 0, 8));
  }
  for (const addr of [0x11835d48, 0x11835d40, 0x11835d30, 0x11835d50, 0x11835d2c]) {
    events.push(access(STORE | addr, 0));
  }
  for (const addr of [0x11835d2a, 0x11835d28]) events.push(access(STORE | addr, 0, 2));
  return Buffer.concat(events);
}

function phaseIncrement(offset: number): number {
  // Round the reciprocal before multiplying, then round the product before scaling by 2π.
  const turns = Math.fround((24000 + offset) * Math.fround(1 / 96000));
  return Math.fround((turns + turns) * Math.fround(Math.PI));
}

export function cwInit(shift: number): Buffer {
  // The signed halfword has only one zero, even when the caller negates a zero shift.
  const hz = shift === 0 ? 0 : 10 * shift;
  return Buffer.concat([
    access(SHIFT, shift, 2), access(STORE | 0x11835e8c, 0), access(STORE | 0x11835e80, shift, 2),
    access(STORE | 0x11835e84, bits(hz)), access(STORE | 0x11835e88, bits(phaseIncrement(-hz))),
  ]);
}

export function ssbInit(shift: number, side: number): Buffer {
  const events = [access(SHIFT, shift, 2)];
  if (shift) events.push(access(SHIFT, shift, 2));
  const cached = shift || -150;
  events.push(access(STORE | 0x11835df0, bits(side ? 1 : -1)), access(STORE | 0x11835ddc, cached, 2));
  // The fallback stores the carrier before clearing state, unlike an explicit -150.
  const carrier = access(STORE | 0x11835de0, bits(10 * cached));
  const clear = access(STORE | 0x118333d0, 0, 8);
  if (shift) events.push(clear, carrier);
  else events.push(carrier, clear);
  events.push(access(STORE | 0x11835dec, 0), access(STORE | 0x118333d8, 0, 8), access(STORE | 0x11835de8, 0));
  events.push(access(STORE | 0x11835de4, bits(phaseIncrement(10 * cached))));
  return Buffer.concat(events);
}

function modReset(shift: number): Buffer {
  return Buffer.concat([
    access(STORE | STACK, 0x11800000), access(STORE | 0x11835ecc, 1, 2),
    ssbInit(shift, 0), access(STACK, 0x11800000),
  ]);
}

// Both register seeds produce the same ordered accesses.
export function* modResetTrials(): Generator<[label: string, record: Buffer]> {
  yield ["baseband", basebandReset()];
  yield ["RX dirty", access(STORE | 0x11835eca, 1, 2)];
  for (const shift of SHIFTS) {
    yield [`CW ${shift}`, cwInit(shift)];
    yield [`TX reset ${shift}`, modReset(shift)];
    for (const side of [0, 1, -1, 0x10000]) yield [`SSB ${shift}, A4=${side}`, ssbInit(shift, side)];
  }
}

export function checkModResets(bytes: Uint8Array): { records: number } {
  let offset = 0;
  let records = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const [label, expected] of modResetTrials()) {
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        throw new Error(`unexpected accesses at ${label} (seed 0x${seed.toString(16)})`);
      }
      offset = end;
      records++;
    }
  }
  if (offset !== bytes.length) throw new Error("extra TX reset accesses");
  return { records };
}
