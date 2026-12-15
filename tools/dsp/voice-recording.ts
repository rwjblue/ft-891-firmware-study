// DSP 02-05 synthetic DVS append and flush traces, not NOR device behavior.
import { checkVoiceReport } from "./voice-reports.ts";
import { DEFAULT, FIRST, STATE, Voice } from "./voice.ts";
import { words } from "./words.ts";

const STORE = 0x80000000;
const VOICE_SAMPLES = 0x11825ea0, SAMPLE_BUFFER = STATE + 40;
const GROUP_SIZE = 16, GROUP_LIMIT = 15_000;

function access(events: Buffer[], address: number, data: number, width: 2 | 4 = 4): void {
  events.push(words(address), Buffer.of(width), words(data).subarray(0, width));
}

export class Recording {
  readonly channel: number;
  readonly samples: number[] = [];
  address: number;
  groups: number;

  constructor(channel: number, groups = 0) {
    this.channel = channel;
    this.address = channel === 15 ? FIRST : FIRST + channel * 0x80000;
    this.groups = groups;
  }

  private transfer(events: Buffer[], final: boolean): void {
    const addr = this.address;
    access(events, STORE | 0x60000aaa, 0xaa, 2);
    access(events, STORE | 0x60000555, 0x55, 2);
    for (const value of [0x25, GROUP_SIZE - 1]) {
      access(events, STATE + 12, addr);
      access(events, STORE | addr, value, 2);
    }
    for (let i = 0; i < GROUP_SIZE; i++) {
      const sample = this.samples[i] ?? 0xffff;
      access(events, SAMPLE_BUFFER + 2 * i, sample, 2);
      access(events, STATE + 12, addr);
      access(events, STORE | (addr + 2 * i), sample, 2);
    }
    access(events, STATE + 12, addr);
    if (!final) access(events, DEFAULT + 4, GROUP_LIMIT);
    access(events, STORE | addr, 0x29, 2);
    if (!final) access(events, STATE + 36, this.groups);
    access(events, STATE + 12, addr);
    if (final) {
      access(events, STORE | (STATE + 16), 0, 2);
    } else {
      this.groups++;
      access(events, STORE | (STATE + 36), this.groups);
    }
    this.address += 2 * GROUP_SIZE;
    access(events, STORE | (STATE + 12), this.address);
  }

  // The TX caller can supply a different address for the same four signed halfwords.
  append(block: readonly number[], source = VOICE_SAMPLES): [events: Buffer, status: number | null] {
    if (block.length !== 4) throw new Error("expected four DVS samples");
    const events: Buffer[] = [];
    for (const [i, sample] of block.entries()) {
      access(events, source + 2 * i, sample, 2);
      const pos = this.samples.length;
      access(events, STATE + 32, pos);
      const stored = sample === -1 ? -2 : sample;
      this.samples.push(stored);
      access(events, STORE | (SAMPLE_BUFFER + 2 * pos), stored, 2);
      access(events, STORE | (STATE + 32), pos + 1);
    }
    access(events, STATE + 32, this.samples.length);
    if (this.samples.length < GROUP_SIZE) return [Buffer.concat(events), null];
    access(events, STORE | (STATE + 32), 0);
    this.transfer(events, false);
    this.samples.length = 0;
    if (this.groups < GROUP_LIMIT) return [Buffer.concat(events), null];
    access(events, STATE + 8, this.channel, 2);
    access(events, STORE | (STATE + 16), 3, 2);
    access(events, STORE | 0x1183221c, this.channel + 1, 2);
    return [Buffer.concat(events), 0x10 + this.channel];
  }

  flush(): Buffer {
    const events: Buffer[] = [];
    access(events, STATE + 32, this.samples.length, 2);
    // Padding does not increment the fill counter in memory.
    for (let i = this.samples.length; i < GROUP_SIZE; i++) {
      access(events, STORE | (SAMPLE_BUFFER + 2 * i), 0xffff, 2);
    }
    this.transfer(events, true);
    return Buffer.concat(events);
  }
}

// The report repeats these ordered records for both register seeds.
export function* recordingTrials(): Generator<Buffer> {
  const cases = Array.from({ length: 9 }, (_, blocks) => [blocks, 0]);
  cases.push([8, 14_998], [4, 14_999], [4, 15_000]);
  for (const tx of [false, true]) {
    for (const channel of [0, 2, 4, 15]) {
      for (const [blocks, prior] of cases) {
        const voice = new Voice();
        voice.parse(0x1000 | (channel << 8), 0xffff);
        yield Buffer.concat([voice.query(), voice.service(null, tx)]);
        const recording = new Recording(channel, prior);
        for (let i = 0; i < blocks; i++) {
          const block = [-32768, 0, 32767, 1200 + i];
          block[i % 4] = -1;
          const [events, status] = recording.append(block);
          yield Buffer.concat([events, voice.service(status, tx)]);
        }
        if (!prior) {
          const status = voice.parse(0x0300, null);
          yield Buffer.concat([voice.query(), voice.service(status, tx)]);
        }
        yield Buffer.concat([recording.flush(), voice.service(null, tx)]);
      }
    }
  }
}

export function checkRecordings(bytes: Uint8Array): { records: number } {
  return checkVoiceReport(bytes, "DVS recording", recordingTrials);
}
