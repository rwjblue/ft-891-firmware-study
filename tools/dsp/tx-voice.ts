// DSP 02-05 synthetic DVS TX hook, with supplied floats and command state.
import { eraseStep } from "./voice-erase.ts";
import { Recording } from "./voice-recording.ts";
import { checkVoiceReport } from "./voice-reports.ts";
import { Voice } from "./voice.ts";
import { bits, words } from "./words.ts";

const STORE = 0x80000000;
const TX_ROUTES = 0x1181ec0c;
const TX_TARGETS = [0x1180ad4c, 0x1180ad48, 0x1180ad40, 0x1180ad36, 0x1180ad4c];
const TX_SP = 0x11835d20 - 384, TX_FLOATS = TX_SP + 264, TX_SHORTS = TX_SP - 64;

// DP followed by A15:A14, B13:B12, A13:A12, B11:B10, A11:A10 and B3:B2.
const TX_FRAME = [
  [TX_SP, words(0x11835d28)],
  [TX_SP - 8, words(0xae, 0xaf)],
  [TX_SP - 16, words(0xbc, 0xbd)],
  [TX_SP - 24, words(0xac, 0xad)],
  [TX_SP - 32, words(0xba, 0xbb)],
  [TX_SP - 40, words(0xaa, 0xab)],
  [TX_SP - 48, words(0xb2, 0x1180ba50)],
] as const;

function access(events: Buffer[], address: number, data: Buffer): void {
  events.push(words(address), Buffer.of(data.length), data);
}

export function txSamples(block: readonly number[]): number[] {
  if (block.length !== 4) throw new Error("expected four DVS samples");
  return Array.from(block, sample => {
    // Round the input and product to binary32, then truncate before narrowing.
    const word = Math.trunc(Math.fround(Math.fround(sample) * 32767));
    if (!Number.isFinite(word)) throw new RangeError("DVS sample conversion requires a finite binary32 product");
    return (word << 16) >> 16;
  });
}

export function txHook(voice: Voice, recording: Recording, command: number, block: readonly number[],
  { header = 0xffff, poll = null }: { header?: number | null; poll?: number | null } = {}): Buffer {
  const events = voice.events;
  for (const [address, data] of TX_FRAME) access(events, STORE | address, data);
  voice.parse(command, header);
  const samples = txSamples(block), data = words(...block.map(bits));
  for (const [i, sample] of samples.entries()) {
    // The second unaligned doubleword load follows the first halfword store.
    if (i < 2) {
      for (let j = 8 * i; j < 8 * (i + 1); j++) access(events, TX_FLOATS + j, Buffer.of(data[j]));
    }
    access(events, STORE | (TX_SHORTS + 2 * i), words(sample).subarray(0, 2));
  }
  const stage = voice.stage;
  voice.read(16, stage);
  if (stage === 5) {
    voice.stage = 0;
    voice.write(16, 0);
  } else {
    const target = TX_TARGETS[stage];
    if (target === undefined) throw new RangeError(`unmodeled DVS TX stage ${stage}`);
    access(events, TX_ROUTES + 4 * stage, words(target));
    if (stage === 1) {
      events.push(eraseStep(recording.address, 0, 7, recording.channel, poll));
    } else if (stage === 2) {
      const [writes] = recording.append(samples, TX_SHORTS);
      events.push(writes);
    } else if (stage === 3) {
      events.push(recording.flush());
      voice.stage = 0;
    }
  }
  for (const [address, data] of TX_FRAME.toReversed()) access(events, address, data);
  voice.events = [];
  return Buffer.concat(events);
}

// One seed's ordered records; the report repeats this sequence for the second seed.
export function* txVoiceTrials(): Generator<Buffer> {
  const blocks = [
    [-1, 0, 1, -1.5 / 32767],
    [0.5, -0.5, 0.25, -0.25],
    [-0.5 / 32767, -1 / 32767, -2 / 32767, 1.5 / 32767],
    [1.25, -1.25, 2, -2],
    [0.3, -0.7, -1.5 / 32767, -1],
  ];
  for (const level of [0, 37, 100, 255]) {
    const voice = new Voice(), recording = new Recording(2);
    for (const block of blocks) yield txHook(voice, recording, 0x1200 | level, block);
    yield txHook(voice, recording, 0x0300, blocks[1]);
    yield txHook(voice, recording, 0x0300, blocks[2]);
  }
  const voice = new Voice(), recording = new Recording(2);
  yield txHook(voice, recording, 0x3200, blocks[0]);
  yield txHook(voice, recording, 0x3200, blocks[1], { poll: 0xfffe });
  for (const command of [0x2264, 0x1100]) {
    yield txHook(new Voice(), new Recording(2), command, blocks[0], { header: 0x5252 });
  }
  const invalid = new Voice();
  invalid.stage = 5;
  yield txHook(invalid, new Recording(2), 0, blocks[0]);
}

export function checkTxVoice(bytes: Uint8Array): { records: number } {
  return checkVoiceReport(bytes, "DVS TX hook", txVoiceTrials);
}
