// Synthetic binary64 inputs with literal A4/B4 and compare-status classes.
const CASES = [
  [0x00000000, 0x00000000, 0, 1, "ordered"],
  [0x00000000, 0x80000000, 0, 1, "ordered"],
  [0x6789abcd, 0x3ff12345, 0, 1, "ordered"],
  [0x6789abcd, 0xbff12345, 0, 1, "ordered"],
  [0x00000000, 0x00100000, 0, 1, "ordered"],
  [0x00000000, 0x80100000, 0, 1, "ordered"],
  [0x00000001, 0x00000000, 0, 1, "denormal"],
  [0x00000001, 0x80000000, 0, 1, "denormal"],
  [0x00000000, 0x00000001, 0, 1, "denormal"],
  [0x00000000, 0x80000001, 0, 1, "denormal"],
  [0xffffffff, 0x000fffff, 0, 1, "denormal"],
  [0xffffffff, 0x800fffff, 0, 1, "denormal"],
  [0x00000000, 0x7ff00000, 0, 1, "ordered"],
  [0x00000000, 0xfff00000, 0, 1, "ordered"],
  [0x11112222, 0x7ff80000, 1, 0, "unordered"],
  [0x33334444, 0xfff80001, 1, 0, "unordered"],
  [0x00000000, 0x7ff00001, 1, 0, "unordered"],
  [0x00000000, 0xfff00002, 1, 0, "unordered"],
  [0x00000001, 0x7ff00000, 1, 0, "unordered"],
  [0x89abcdef, 0xfff00000, 1, 0, "unordered"],
] as const;

const FRAMES = [
  {
    seed: 0, sp: 0x11835d20, target: 0x11800000, scratch: 0x11835d18, before: 0,
    status: { ordered: 0, denormal: 0x000c0000, unordered: 0x02030000 },
    left: [0x11835d08, 0x11835d0c, 0x11835d10, 0x11835d14], right: [0x11835d20, 0x11835d24],
  },
  {
    seed: 0x5a5a5a5a, sp: 0x11835c20, target: 0x11800004, scratch: 0x11835c18, before: 0x00040201,
    status: { ordered: 0x00040201, denormal: 0x000c0201, unordered: 0x02070201 },
    left: [0x4bd90652, 0x4bd90656, 0x4bd9064a, 0x4bd9064e], right: [0x4bd9067a, 0x4bd9067e],
  },
] as const;
const B_CONTROLS = [[0x54442d18, 0x400921fb], [0x89abcdef, 0xfff81234]] as const;

function record(frame: typeof FRAMES[number], index: number, control: number): Buffer {
  const [lo, hi, a4, b4, status] = CASES[index];
  const [bLo, bHi] = B_CONTROLS[control];
  const row = Buffer.alloc(179);
  const header = [0x11817080, frame.seed, index, control, lo, hi, bLo, bHi, frame.before,
    frame.target, frame.target, frame.sp, a4, hi, b4, hi, lo, hi, frame.status[status],
    6, 0x11817096, 0x11817098, 0x11817098, 0x118170a0, 0x118170a4, 0x118170a4, 39];
  header.forEach((value, i) => row.writeUInt32LE(value, 4 * i));
  for (let i = 0; i < 3; i++) {
    const start = 108 + i * 13;
    row.writeUInt32LE(frame.scratch + (i === 0 ? 0x80000000 : 0), start);
    row[start + 4] = 8;
    row.writeUInt32LE(lo, start + 5);
    row.writeUInt32LE(hi, start + 9);
  }
  [...frame.left, lo, hi, ...frame.right].forEach((value, i) => row.writeUInt32LE(value, 147 + 4 * i));
  return row;
}

export function syntheticRtsIsnanDReport(): Buffer {
  return Buffer.concat(FRAMES.flatMap(frame => CASES.flatMap((_, index) =>
    B_CONTROLS.map((_, control) => record(frame, index, control)))));
}
