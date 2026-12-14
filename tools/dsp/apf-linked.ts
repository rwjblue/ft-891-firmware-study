// DSP 02-05: isolated APF updates, with the stock tangent and both dividers.
import { apfAngles, tangentEvents, tangentTable } from "./rts-tangent.ts";
import { refinedDivision } from "./tx-compression.ts";
import { bits, words } from "./words.ts";

const STACK = 0x11835d20, RETURN = 0x11800000, STORE = 0x80000000;
const CONTROL = 0x1182b0a0, COMMAND = 0x118320de;
const commands = [
  0, 1, 1, 2, 11, 12, 299, 300, 301, 899, 900, 901, 1199, 1200, 1201,
  0xfff, 0xfff, 0, 1, 0x1000, 0x1000, 0x8001, 0xffff, 0,
];
const links = [0x11805d30, 0x11805d4c, 0x11805d68, 0x11805d84];
const f = Math.fround;

function access(address: number, data: Buffer): Buffer {
  return Buffer.concat([words(address), Buffer.of(data.length), data]);
}

export function* apfLinkedTrials(table: Buffer): Generator<Buffer> {
  if (table.length !== 20) throw new Error("expected linked APF tangent inputs");
  for (const seed of [0, 0x5a5a5a5a]) {
    const reg = (offset: number) => seed ? seed ^ offset : 0;
    const saved = [words(0x11835d28), ...[0x38, 0x1030, 0x30, 0x1028, 0x28].map(
      low => words(reg(low), reg(low + 4)),
    ), words(reg(0x1008), RETURN)];
    const registers = [CONTROL, reg(44), reg(48), CONTROL + 110, reg(56), reg(60),
      reg(0x1028), reg(0x102c), reg(0x1030), RETURN];
    const guards = words(seed ^ (STACK - 180), seed ^ (STACK + 4));
    const control = Buffer.alloc(120, seed ? 0x5a : 0xa5);
    for (const command of commands) {
      const events = saved.map((data, i) => access(STORE | (STACK - 8 * i), data));
      const store = (offset: number, word: number, size = 4) => {
        const data = words(word).subarray(0, size);
        events.push(access(STORE | (CONTROL + offset), data));
        control.set(data, offset + 4);
      };
      const pair = (offset: number, x: number, y: number) => {
        for (const byte of words(bits(x), bits(y))) store(offset++, byte, 1);
      };
      const read = access(COMMAND, words(command).subarray(0, 2));
      events.push(read, access(CONTROL, control.subarray(4, 6)));
      if (command !== control.readUInt16LE(4)) {
        events.push(read);
        store(0, command, 2);
        if (!command || command >= 4096) {
          store(0, 0, 2);
        } else {
          store(4, bits(10 * command));
          store(110, 0, 2);
          const angle = apfAngles.get(command);
          if (angle === undefined) throw new Error("outside linked APF commands");
          const t = tangentEvents(events, angle, table, seed, STACK - 56, 0x11805ce8, registers);
          store(8, bits(t));
          const square = f(t * t), gain = f(t * f(1000 / 30)), loss = f(t * f(1 / 30));
          const denominator = f(f(1 + loss) + square);
          const numerators = [f(f(1 + gain) + square), f(2 * (square - 1)),
            f(1 - f(square + gain)), f(f(1 - loss) + square)];
          const [a, b, c, d] = numerators.map((num, i) => {
            const result = refinedDivision(num, denominator);
            events.push(words(links[i], bits(num), bits(denominator), bits(result)));
            return result;
          });
          const scale = f(0.001);
          store(36, bits(d));
          pair(28, 1, b);
          store(20, bits(c * scale));
          pair(12, a * scale, b * scale);
          for (let i = 44; i < 108; i++) store(i, 0, 1);
          store(108, 1, 2);
        }
      }
      for (let i = saved.length - 1; i >= 0; i--) events.push(access(STACK - 8 * i, saved[i]));
      yield Buffer.concat([...events, control, guards]);
    }
  }
}

export function checkApfLinked(bytes: Uint8Array) {
  const { table, offline } = tangentTable(bytes);
  let offset = table.length, trial = 0;
  for (const expected of apfLinkedTrials(table)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`unexpected linked APF update ${trial}`);
    offset = end;
    trial++;
  }
  if (offset !== bytes.length) throw new Error("extra linked APF records");
  return offline ? { syntheticUpdates: trial, stockUpdates: 0 } : { syntheticUpdates: 0, stockUpdates: trial };
}
