import { words } from "./words.ts";

type Binary64Words = readonly [low: number, high: number];

const ENTRY = 0x11817080;
const FRAMES = [
  { seed: 0, sp: 0x11835d20, link: 0x11800000, faucr: 0 },
  { seed: 0x5a5a5a5a, sp: 0x11835c20, link: 0x11800004, faucr: 0x00040201 },
] as const;
const INPUTS: readonly Binary64Words[] = [
  [0x00000000, 0x00000000], [0x00000000, 0x80000000], // zero
  [0x6789abcd, 0x3ff12345], [0x6789abcd, 0xbff12345], // normal with a low word
  [0x00000000, 0x00100000], [0x00000000, 0x80100000], // min normal
  [0x00000001, 0x00000000], [0x00000001, 0x80000000], // min subnormal
  [0x00000000, 0x00000001], [0x00000000, 0x80000001], // subnormal, high fraction only
  [0xffffffff, 0x000fffff], [0xffffffff, 0x800fffff], // max subnormal
  [0x00000000, 0x7ff00000], [0x00000000, 0xfff00000], // infinity
  [0x11112222, 0x7ff80000], [0x33334444, 0xfff80001], // quiet NaN
  [0x00000000, 0x7ff00001], [0x00000000, 0xfff00002], // signaling NaN, high fraction only
  [0x00000001, 0x7ff00000], [0x89abcdef, 0xfff00000], // signaling NaN, low fraction only
];
const B_CONTROLS: readonly Binary64Words[] = [[0x54442d18, 0x400921fb], [0x89abcdef, 0xfff81234]];

// The regular compiler's cycle anchors use the next fetch PC during an inserted
// idle. Count them, but do not mistake them for reissues of CMPEQDP or the last packet.
const RETURN_CYCLES = [0x11817096, 0x11817098, 0x11817098, 0x118170a0, 0x118170a4, 0x118170a4];

function isnanDRecord(frame: typeof FRAMES[number], index: number, control: number): Buffer {
  const { seed, sp, link, faucr } = frame;
  const [lo, hi] = INPUTS[index];
  const exponent = (hi >>> 20) & 0x7ff;
  const fractionPresent = (hi & 0xfffff) !== 0 || lo !== 0;
  const isnan = exponent === 0x7ff && fractionPresent ? 1 : 0;
  // Local c6000_sem_compare_dp, equality on .S2: sticky source-1/source-2
  // NaN (1|2) and unordered (0x200), or source-1/source-2 denormal (4|8).
  // The installed model does not set invalid for CMPEQDP, even for sNaN.
  const flags = isnan ? 0x203 : exponent === 0 && fractionPresent ? 0x0c : 0;
  const scratch = sp - 8;
  const accesses = Buffer.concat([scratch | 0x80000000, scratch, scratch].map(tag =>
    Buffer.concat([words(tag), Buffer.of(8), words(lo, hi)])));
  const guard = (address: number) => seed ^ address;
  return Buffer.concat([
    words(ENTRY, seed, index, control, lo, hi, ...B_CONTROLS[control], faucr),
    words(link, link, sp, isnan, hi, 1 - isnan, hi, lo, hi, faucr | (flags << 16)),
    words(RETURN_CYCLES.length, ...RETURN_CYCLES, accesses.length), accesses,
    words(guard(sp - 24), guard(sp - 20), guard(sp - 16), guard(sp - 12), lo, hi, guard(sp), guard(sp + 4)),
  ]);
}

export function checkRtsIsnanD(data: Uint8Array): { calls: number } {
  let offset = 0, calls = 0;
  for (const frame of FRAMES) {
    for (const index of INPUTS.keys()) {
      for (const control of B_CONTROLS.keys()) {
        const expected = isnanDRecord(frame, index, control);
        const actual = data.subarray(offset, offset + expected.length);
        if (!expected.equals(actual)) {
          const first = expected.findIndex((byte, i) => byte !== actual[i]);
          throw new Error(`rts-isnan-d trial ${calls} mismatch at record byte ${first}`);
        }
        offset += expected.length;
        calls++;
      }
    }
  }
  if (offset !== data.length) throw new Error("trailing rts-isnan-d data");
  return { calls };
}
