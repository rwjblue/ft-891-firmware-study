// DSP 02-05 RX High-Cut: signed frequency scaling, equal direct taps and two tangent folds.
import { checkCut, cutBlocks } from "./rx-cut.ts";
import type { CutPath } from "./rx-cut.ts";

const f = Math.fround;

const high: CutPath = {
  name: "High-Cut", state: 0x11833108, freq: 0x118320d6,
  run: 0x118115c8, saveLink: 0x118115cc, update: 0x118113a0, link: 0x118115d8,
  init: 0x11811588, exit: 0x118117dc, sections: [0x11811740, 0x11811764],
  boot: [[999,999], [13,0], [13,0], [14,0], [15,0], [15,1], [15,1], [0,1],
    [0,1], [0,0], [1,0], [59,1], [60,1], [61,1], [61,1]],
  seeded: [[19,0], [19,1], [19,1], [79,1], [80,1], [81,1], [81,0], [81,0],
    [0,0], [0,256], [256,256], [32767,256], [32768,256], [65535,256], [65535,1], [65535,1]],
  scale: code => Math.min(4000, Math.max(700, 50 * (code << 16 >> 16))),
  calculate({ scale, write, divide, tangent }) {
    const angle = f(f(Math.PI) * scale);
    const inverse = divide(0x11811484, 1, f(24000 + 2 * angle));
    const gain = f(inverse * (2 * angle));
    write(12, gain);
    write(16, gain);
    write(20, f(inverse * f(24000 - 2 * angle)));
    const t = tangent(0x118114bc, divide(0x118114b8, angle, 12000));
    const first = divide(0x118114cc, t, f(1 + t));
    write(48, first, first);
    write(72, divide(0x118114e8, f(t - 1), f(1 + t)), 0);
    const square = f(t * t), denom = f(f(1 + t) + square);
    const second = divide(0x11811516, 2 * square, 2 * denom);
    write(56, 0, second);
    write(64, 2 * second, second);
    const a2 = divide(0x11811550, 2 * f(1 + f(square - t)), 2 * denom);
    write(80, divide(0x1181156c, 2 * f(square - 1), denom), a2);
  },
};

export function rxHighCutBlocks(table: Buffer): Generator<Buffer> {
  return cutBlocks(high, table);
}

export function checkRxHighCut(bytes: Uint8Array): Record<string, number> {
  return checkCut(high, bytes);
}
