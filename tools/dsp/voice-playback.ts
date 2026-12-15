// DSP 02-05 synthetic DVS RX dispatch and twelve-call AF playback traces.
import { checkVoiceReport } from "./voice-reports.ts";
import { COMMAND, FIRST, STATE, Voice } from "./voice.ts";
import { bits, words } from "./words.ts";

const RX_ROUTES = 0x1181ec20, RX_PLAY = 0x1180adf6, RX_IDLE = 0x1180ae60;
const VOICE_SAMPLES = 0x11825ea0, STORE = 0x80000000;
const SAMPLE_SCALE = Math.fround(1 / 32767);

function access(events: Buffer[], address: number, data: number, width: 2 | 4 = 4): void {
  events.push(words(address), Buffer.of(width), words(data).subarray(0, width));
}

function scaledSample(sample: number): number {
  return Math.fround(sample * SAMPLE_SCALE);
}

// Dispatch after parsing. Only a leading signed -1 is an end marker.
export function rxHook(
  voice: Voice, address: number | null, samples: readonly number[], dest: number,
): { bytes: Buffer; status: number | null } {
  const { events, stage } = voice;
  voice.read(16, stage);
  if (stage !== 0 && stage !== 2 && stage !== 4) throw new Error("unmodeled DVS route");
  const playing = stage === 4;
  access(events, RX_ROUTES + 4 * stage, playing ? RX_PLAY : RX_IDLE);
  let output = false, status: number | null = null;
  if (playing) {
    if (address === null || samples.length === 0) throw new Error("DVS playback requires an address and samples");
    access(events, STATE + 12, address);
    access(events, address, samples[0], 2);
    if (samples[0] === -1) {
      const { channel } = voice;
      voice.read(8, channel);
      voice.stage = voice.cached = 0;
      voice.write(16, 0);
      access(events, STORE | 0x1183220e, channel + 1, 2);
      access(events, STORE | COMMAND, 0, 2);
      voice.write(0, 0);
      status = 0x20 | channel;
    } else {
      output = true;
      voice.write(12, address + 8);
      const { level } = voice;
      for (const [i, sample] of samples.entries()) {
        access(events, address + 2 * i, sample, 2);
        access(events, STATE + 4, bits(level));
        access(events, STORE | (dest + 4 * i), bits(scaledSample(sample) * level));
      }
    }
  }
  events.push(Buffer.of(Number(output)));
  voice.events = [];
  return { bytes: Buffer.concat(events), status };
}

export function playbackBlock(
  voice: Voice, tx: boolean, address: number | null, samples: readonly number[], status: number | null = null,
): Buffer {
  const result = rxHook(voice, address, samples, VOICE_SAMPLES);
  return Buffer.concat([result.bytes, voice.service(status ?? result.status, tx)]);
}

// The twelve calls share a guarded output image and service UART only at the end.
export function afPlayback(blocks: number): Buffer {
  const sp = 0x11834d20, base = FIRST + 2 * 0x80000;
  const start = sp + 0xc08;
  const image = Array.from({ length: 50 }, (_, i) => 0x4f220000 + i - 1);
  const voice = new Voice();
  const { events } = voice;
  voice.events = [];
  let pending: number | null = null, command = 0x2264;
  for (let i = 0; i < 12; i++) {
    const dest = start + 16 * i;
    events.push(words(dest));
    pending = voice.parse(command, blocks === 0 ? 0xffff : -16731 & 0xffff) ?? pending;
    let samples = [-1];
    if (i < blocks) {
      samples = Array.from({ length: 4 }, (_, lane) => (4 * i + lane) * 707 - 16731);
      for (const [lane, sample] of samples.entries()) image[1 + 4 * i + lane] = bits(scaledSample(sample));
    }
    const { bytes, status } = rxHook(voice, base + 8 * i, samples, dest);
    pending = status ?? pending;
    events.push(bytes);
    command = voice.cached;
  }
  access(events, sp + 0xf08, 0x13579bdf);
  events.push(words(...image), voice.service(pending, true));
  return Buffer.concat(events);
}

// The second register seed produces the same ordered records as the first.
export function* playbackTrials(): Generator<Buffer> {
  const blocks = [[-32768, -1, 32767, 0], [1, 2835, -1, -2374], [-2, 11, -18293, -1], [-1]];
  for (const tx of [false, true]) {
    for (const channel of [0, 2, 4, 15]) {
      const base = channel === 15 ? FIRST : FIRST + 0x80000 * channel;
      for (const level of [0, 1, 37, 99, 100, 101, 255]) {
        const voice = new Voice();
        const command = 0x2000 | (channel << 8) | level;
        for (const [i, block] of blocks.entries()) {
          voice.parse(command, 0x8000);
          yield playbackBlock(voice, tx, base + 8 * i, block);
        }
        voice.parse(0, null);
        yield playbackBlock(voice, tx, null, []);
      }
      for (const op of [0x2000, 0x1000]) {
        const voice = new Voice();
        const status = voice.parse(op | (channel << 8), 0xffff);
        yield playbackBlock(voice, tx, null, [], status);
      }
    }
  }
  for (const blocks of [0, 1, 5, 11, 12]) yield afPlayback(blocks);
}

export function checkPlayback(bytes: Uint8Array): { records: number } {
  return checkVoiceReport(bytes, "DVS playback", playbackTrials);
}
