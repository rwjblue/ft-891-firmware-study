const ABORT = 0x118173e0, HALT = 0x118173e4, IDLE_ANCHOR = 0x118173e8;
const SEEDS = [0x13579bdf, 0x2468ace0, 0x5a5a5a5a, 0xa5a5a5a5] as const;

function seededState(trial: number, seed: number): number[] {
  // A0–A31, B0–B31, 30 control registers, then four words around B15.
  const state = Array.from({ length: 98 }, (_, i) => (seed ^ (0x01010101 * (i + 1))) >>> 0);
  state[3] = 0x11800200 + 8 * trial;
  state[35] = 0x11800000 + 8 * trial;
  state[47] = 0x11835d20 - 0x100 * trial;
  state[65] = (state[65] & ~1) >>> 0; // CSR.GIE clear.
  state[90] = (state[90] & ~0x4000) >>> 0; // No active software loop in TSR.
  return state;
}

export function checkAbortHalt(data: Buffer) {
  let offset = 0;
  function expect(label: string, ...expected: number[]): void {
    for (const [i, word] of expected.entries()) {
      if (offset + 4 > data.length) throw new Error(`truncated abort-halt ${label}`);
      if (data.readUInt32LE(offset) !== word) throw new Error(`abort-halt ${label} word ${i} mismatch`);
      offset += 4;
    }
  }

  // Format, abort NOP advances, decoded halt target, embedded NOPs, raw NOP operations.
  expect("decode", 1, 1, HALT, 5, 0);
  let abortEntries = 0, haltEntries = 0, haltRecurrences = 0;
  for (const [trial, seed] of SEEDS.entries()) {
    const fromAbort = trial < 2;
    const label = `trial ${trial}`;
    // The only covered bytes belong to the one-word NOP and BNOP, or to
    // just the BNOP for an independent halt entry. Idle states cover no bytes.
    expect(`${label} scope`, seed, fromAbort ? ABORT : HALT, IDLE_ANCHOR,
      fromAbort ? 7 : 6, fromAbort ? 2 : 1, fromAbort ? 2 : 13);
    const state = seededState(trial, seed);
    expect(`${label} entry state`, ...state);
    if (fromAbort) {
      expect(`${label} advance 0`, 0, ABORT, ABORT);
      expect(`${label} advance 1`, 1, HALT, HALT);
      expect(`${label} endpoint`, 2, IDLE_ANCHOR);
    } else {
      for (let advance = 0; advance <= 12; advance++) {
        const phase = advance % 6;
        // All five idle advances have the same anchor address, not the same
        // pipeline-state ordinal, and none executes the neighboring word.
        expect(`${label} advance ${advance}`, phase, phase === 0 ? HALT : IDLE_ANCHOR, phase === 0 ? HALT : 0);
        if (phase === 0 && advance !== 0) haltRecurrences++;
      }
      expect(`${label} endpoint`, 1, IDLE_ANCHOR);
    }
    expect(`${label} final state`, ...state);
    if (fromAbort) abortEntries++;
    else haltEntries++;
  }
  if (offset !== data.length) throw new Error("trailing abort-halt data");
  return { abortEntries, haltEntries, haltRecurrences };
}
