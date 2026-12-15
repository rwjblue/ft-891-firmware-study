// DSP 02-05 synthetic INT5 TX/RX switching and first-slot mute timing.
import { inputBlock } from "./audio-input.ts";
import { words } from "./words.ts";

const SWITCH = 0x11825c78, SYNC = 0x11825c88, MUTE = 0x11825c9e;
const STACK = 0x11835d20, STORE = 0x80000000;
const AF_RESETS = [0x11811958, 0x1181190c, 0x1181180c];
const RX_RESETS = [...AF_RESETS, 0x118061a4, 0x11813450, 0x1180b840];
const TX_RESETS = [0x11813164, ...AF_RESETS, 0x118111c4, 0x1180a044, 0x1180c100, 0x11815b80, 0x1180b840];

export function switchBlock(
  seed: number, gpio: number, previous: number, saved: number, recheck: number,
): { bytes: Buffer; tx: number; saved: number } {
  const events: Buffer[] = [];
  function access(address: number, value: number, width: 2 | 4 = 4): void {
    events.push(words(address), Buffer.of(width), words(value).subarray(0, width));
  }

  const tx = gpio & (1 << 28) ? 0 : 1;
  access(STORE | STACK, ~seed);
  access(0x01e26020, gpio);
  access(SWITCH + 6, recheck, 2);
  access(SWITCH + 8, previous, 2);
  access(STORE | (STACK - 4), seed);
  for (const [offset, value] of [[2, 0], [6, 0], [14, tx], [4, tx], [8, tx]]) {
    access(STORE | (SWITCH + offset), value, 2);
  }
  // The previous flag is compared numerically, but any nonzero saved mode means TX.
  if (previous !== tx || recheck) {
    access(SWITCH, saved, 2);
    if (Boolean(saved) !== Boolean(tx)) {
      access(STORE | SWITCH, tx, 2);
      if (tx) {
        access(STORE | (SYNC + 4), 0);
        access(STORE | (SYNC + 10), 0, 2);
        access(STORE | (SYNC + 8), 1, 2);
      } else {
        access(STORE | (SYNC + 12), 0);
      }
      // Zero-width events mark dispatch only, without running the reset helpers.
      for (const target of tx ? TX_RESETS : RX_RESETS) events.push(words(target), Buffer.of(0));
      access(SYNC - 2, tx, 2);
      saved = tx;
    }
  }
  access(STACK - 4, seed);
  if (tx) access(STORE | MUTE, 480, 2);
  access(STACK, ~seed);
  return { bytes: Buffer.concat(events), tx, saved };
}

export function* switchTrial(seed: number): Generator<Buffer> {
  for (const gpio of [0, 1 << 28, 0xefffffff, 0xffffffff]) {
    for (const previous of [0, 1, 2]) {
      for (const saved of [0, 1, 2]) {
        for (const recheck of [0, 1, 65535]) yield switchBlock(seed, gpio, previous, saved, recheck).bytes;
      }
    }
  }

  // Hold the input key high independently of the two TX blocks and return to RX.
  let previous = 0, saved = 0;
  let input = { previous: 1, mute: 0, count: 99 };
  for (let i = 0; i < 18; i++) {
    const gpio = i < 2 ? 512 : (1 << 28) | 512;
    const result = switchBlock(seed, gpio, previous, saved, 0);
    previous = result.tx;
    saved = result.saved;
    if (result.tx) input.mute = 480;
    const stage = inputBlock(input, { gpio, release: 4, block: i % 12, bank: i % 2, tx: result.tx });
    input = stage.state;
    yield Buffer.concat([result.bytes, stage.bytes]);
  }
}

export function checkSwitch(bytes: Uint8Array): { records: number } {
  let offset = 0;
  let records = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    let call = 0;
    for (const expected of switchTrial(seed)) {
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        throw new Error(`unexpected INT5 switch at call ${call} (seed ${seed})`);
      }
      offset = end;
      call++;
    }
    records += call;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing INT5 switch data");
  return { records };
}
