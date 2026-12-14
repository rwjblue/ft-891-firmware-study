// DSP 02-05 RX Low-Cut. Reproduce the isolated report, not a live AF chain.
import { checkCut, syntheticCutReport } from "./rx-cut.ts";
import type { CutPath } from "./rx-cut.ts";

const f = Math.fround;

const low: CutPath = {
  name: "Low-Cut", state: 0x118330a8, freq: 0x118320da,
  run: 0x11810d38, saveLink: 0x11810d40, update: 0x11810b00, link: 0x11810d4c,
  init: 0x11810cf8, exit: 0x11810f48, sections: [0x11810eb0, 0x11810ed4],
  boot: [[0,0], [1,0], [1,0], [2,0], [2,1], [2,1], [0,1], [0,1], [0,0], [3,0], [3,1]],
  seeded: [[19,0], [19,1], [20,1], [21,1], [21,0], [21,0], [0,0], [0,256], [5,256], [5,1], [5,1]],
  scale: code => Math.min(1000, Math.max(100, 50 * code)),
  calculate({ scale, write, divide, tangent }) {
    const angle = f(f(Math.PI) * scale);
    const inverse = divide(0x11810be8, 1, f(24000 + 2 * angle));
    const gain = f(inverse * 24000);
    write(16, gain);
    write(12, -gain);
    write(20, f(inverse * f(24000 - 2 * angle)));
    const r = divide(0x11810c24, angle, 12000);
    const t = tangent(0x11810c28, r);
    const first = divide(0x11810c38, 1, f(1 + t));
    write(48, first, -first);
    write(72, divide(0x11810c58, f(t - 1), f(1 + t)), 0);
    const square = f(t * t), denom = f(f(1 + t) + square);
    const second = divide(0x11810c88, 2, 2 * denom);
    write(56, 0, second);
    write(64, -2 * second, second);
    const a2 = divide(0x11810cc4, 2 * f(1 + f(square - t)), 2 * denom);
    write(80, divide(0x11810ce0, 2 * f(square - 1), denom), a2);
  },
};

export function syntheticRxLowCutReport(): Buffer {
  return syntheticCutReport(low);
}

export function checkRxLowCut(bytes: Uint8Array): Record<string, number> {
  return checkCut(low, bytes);
}
