// DSP 02-05 synthetic Timer2 setup, INT4 startup and EDMA watchdog recovery.
import { words } from "./words.ts";

const STORE = 0x80000000, TIMER2 = 0x01f0c000, STATUS = TIMER2 + 0x44;
const WATCHDOG = 0x11835e48, LAST_RX = WATCHDOG + 4, LAST_TX = WATCHDOG + 8;
const COUNTDOWN = WATCHDOG + 12, HEARTBEAT = WATCHDOG + 16;
const EDMA = 0x01c00000;

function timerSetup(seed: number): Buffer {
  const tcr = TIMER2 + 0x20, tgcr = TIMER2 + 0x24, mux = 0x01800104;
  const reset = seed & ~0xf;
  return words(
    STORE | tcr, 0, STORE | (TIMER2 + 0x10), 0, STORE | (TIMER2 + 0x14), 0,
    tgcr, seed, STORE | tgcr, reset, tgcr, reset, STORE | tgcr, reset | 0x13,
    STORE | (TIMER2 + 0x18), 0x02000000, STORE | (TIMER2 + 0x1c), 0,
    mux, 0x123456f8, STORE | mux, 0x12345699, STATUS, seed, STORE | STATUS, seed | 1,
    tcr, 0, STORE | tcr, 0, tcr, 0, STORE | tcr, 0x80,
    STORE | COUNTDOWN, 10, STORE | LAST_TX, 0, STORE | HEARTBEAT, 0,
    STORE | LAST_RX, 0, STORE | WATCHDOG, 0,
  );
}

export function* timerTrial(seed: number, early: boolean): Generator<Buffer> {
  let rx = 0, tx = 0, heartbeat = 0;
  function record(events: Buffer, step: number): Buffer {
    // Ready before the command task can differ from ready after its version poll.
    const ready = step >= 10 || (early && step > 3);
    const parts = [Buffer.of(events.length), events,
      words(0, rx, tx, Math.max(10 - step, 0), heartbeat), Buffer.of(Number(ready), 0)];
    if (step <= 10) {
      const version = early && step === 3;
      const reply = version ? [5, 2] : ready ? [0x32, 0] : [];
      const ports = Buffer.from(reply.flatMap(byte => [4, 3, 0, byte, 4, 1]));
      parts.push(Buffer.of(Number(ready || version), 0, ports.length), ports);
    }
    return Buffer.concat(parts);
  }

  yield record(timerSetup(seed), 0);
  const acknowledge = [STORE | 0x01800040, 1 << 25, STATUS, 0x50703, STATUS, 0x50703, STORE | STATUS, 0x50703];
  for (let step = 1; step <= 10; step++) {
    let events = words(...acknowledge, STORE | COUNTDOWN, 10 - step);
    if (step === 10) {
      events = Buffer.concat([events, words(STORE | 0x1183220c, 1).subarray(0, 6)]); // Ready halfword store.
    }
    yield record(events, step);
  }

  for (let probe = 0; probe < 16; probe++) {
    const stalled = probe >> 2, pending = probe & 3;
    heartbeat ^= 1;
    const gpio = heartbeat ? 0x01e26090 : 0x01e26094;
    const events = [...acknowledge, STORE | HEARTBEAT, heartbeat, STORE | gpio, 1 << 24];
    let errors = 0x40;
    for (const bit of [2, 1]) { // Recover channel 1 before channel 0.
      if (stalled & bit) {
        events.push(EDMA + 0x2268, 0x80 | pending);
        if (pending & bit) events.push(STORE | (EDMA + 0x2270), bit);
        events.push(STORE | (EDMA + 0x2240), bit, EDMA + 0x0308, errors);
        errors |= bit;
        events.push(STORE | (EDMA + 0x0308), errors);
      } else if (bit === 2) {
        tx += 5;
      } else {
        rx += 3;
      }
      if (bit === 2) events.push(STORE | LAST_TX, tx);
      else events.push(STORE | LAST_RX, rx);
    }
    yield record(words(...events), 11 + probe);
  }
}

export function checkTimers(bytes: Uint8Array): { records: number } {
  let offset = 0, records = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const early of [false, true]) {
      let step = 0;
      for (const expected of timerTrial(seed, early)) {
        const end = offset + expected.length;
        if (!expected.equals(bytes.subarray(offset, end))) {
          throw new Error(`unexpected INT4 result at step ${step} (seed ${seed}, early version: ${early ? "True" : "False"})`);
        }
        offset = end;
        step++;
      }
      records += step;
    }
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing INT4 data");
  return { records };
}
