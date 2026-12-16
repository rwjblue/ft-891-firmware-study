const STOCK = { entry: 0x11817100, callerLink: 0x11816f4c, target: 0x11815000 };
const SYNTHETIC = { entry: 0x8100, callerLink: 0x802c, target: 0x15340 };
const SEEDS = [0x1c2d3e4f, 0xb0c1d2e3];
const A3 = 3, A4 = 4, A5 = 5, B0 = 32, B3 = 35, B4 = 36, B5 = 37, DP = 46, SP = 47;
const CSR = 65, ILC = 82, RILC = 86, TSR = 90, PC = 94;
const NEG_ONE = 0xffffffff;

const WRITE = 1, TARGET_SAMPLE = 2, LOAD_BASE = 3, PREDICATE = 4, CONSUMED = 5, REDIRECT = 6;
type Event = readonly [kind: number, registerOrSlot: number, value: number];
const write = (register: number, value: number): Event => [WRITE, register, value];

function seededState(trial: number, { entry, callerLink }: typeof STOCK): number[] {
  // A0–A31, B0–B31, the abort-halt control inventory, then the separate model PC.
  const state = Array.from({ length: 95 }, (_, i) => (SEEDS[trial] ^ (0x01010101 * (i + 1))) >>> 0);
  state[B0] = trial === 0 ? 0 : 7;
  state[B3] = trial === 0 ? callerLink : 0x76543210;
  state[B5] = trial === 0 ? 0x12345010 : 0x56782030;
  state[DP] = 0x21001800 + 0x100 * trial;
  state[SP] = 0x22003e00 - 0x100 * trial;
  state[CSR] = (state[CSR] & ~1) >>> 0;
  state[ILC] = state[RILC] = 0;
  state[TSR] = (state[TSR] & ~0x4000) >>> 0;
  state[PC] = entry - 0x100 - 0x20 * trial;
  return state;
}

export function checkArgsMain(report: Buffer) {
  const expectedBytes = 2332;
  if (report.length !== expectedBytes) {
    throw new Error(`args-main report length mismatch: expected ${expectedBytes}, got ${report.length}`);
  }
  let offset = 0;
  function word(): number {
    const value = report.readUInt32LE(offset);
    offset += 4;
    return value;
  }
  function expect(label: string, ...expected: number[]): void {
    for (const [i, value] of expected.entries()) {
      if (word() !== value) throw new Error(`args-main ${label} word ${i} mismatch`);
    }
  }

  expect("version", 1);
  const profile = word();
  if (profile !== 0 && profile !== 1) throw new Error("args-main unknown profile");
  const scope = profile === 0 ? STOCK : SYNTHETIC;
  const { entry, target } = scope;
  const branch = entry + 0x16, load = entry + 0x18, vector = entry + 0x28;
  const advances: readonly { slots: readonly (readonly [offset: number, width: number])[]; events: readonly Event[] }[] = [
    { slots: [[0x00, 4]], events: [write(A5, NEG_ONE)] },
    { slots: [[0x04, 4], [0x08, 4]], events: [write(A5, NEG_ONE), write(B5, ((target << 16) >> 16) >>> 0)] },
    { slots: [[0x0c, 4], [0x10, 2]], events: [write(B5, target), write(B4, NEG_ONE)] },
    { slots: [[0x12, 2], [0x14, 2], [0x16, 2]], events: [[TARGET_SAMPLE, branch, target], write(B0, 1), write(A3, NEG_ONE)] },
    { slots: [[0x18, 4], [0x20, 4]], events: [[LOAD_BASE, load, NEG_ONE], [PREDICATE, load, 0], write(A4, 0)] },
    { slots: [[0x24, 4]], events: [write(A3, 0)] },
    { slots: [[0x28, 4]], events: [[PREDICATE, vector, 0]] },
    { slots: [[0x2c, 4]], events: [] },
    { slots: [[0x30, 4]], events: [write(B4, 0), [CONSUMED, branch, target], write(PC, target), [REDIRECT, branch, target]] },
  ];

  expect("entry count", SEEDS.length);
  let entries = 0;
  for (const [trial] of SEEDS.entries()) {
    const label = `trial ${trial}`;
    const state = seededState(trial, scope);
    expect(`${label} entry state`, ...state);
    expect(`${label} advance count`, advances.length);
    for (const [index, { slots, events }] of advances.entries()) {
      const packet = `${label} advance ${index + 1}`;
      expect(`${packet} slots`, slots.length, ...slots.flatMap(([pc, width]) => [entry + pc, width]));
      expect(`${packet} event count`, events.length);
      for (const [i, event] of events.entries()) expect(`${packet} event ${i + 1}`, ...event);
    }
    // All executor data accesses, including MMIO, not just a stack range.
    expect(`${label} data reads and writes`, 0, 0);
    state[A3] = state[A4] = state[B4] = 0;
    state[A5] = NEG_ONE;
    state[B0] = 1;
    state[B5] = state[PC] = target;
    expect(`${label} final state`, ...state);
    entries++;
  }
  if (offset !== report.length) throw new Error("trailing args-main data");
  return { syntheticEntries: profile === 1 ? entries : 0, stockEntries: profile === 0 ? entries : 0 };
}
