// DSP 02-05 RX IF dispatcher, ending at switch selection before the arm runs.
import { words } from "./words.ts";

const STATE = 0x1182db8c, COMMAND = 0x1183206e, WIDTH_GATE = 0x11835e0a;
const MODE_CHANGE = 0x11802f04, RESUME = 0x11803820, SWITCH_TABLE = 0x1181ebe4;
const SP = 0x11835d20, RETURN = 0x11800000, INVALID_WIDTH = 999;
const COMMANDS = [999, 7, 7, 0, 0, 7, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 0x0105, 0x8000, 0xffff, 9];

function route(active: number): number {
  switch (active) {
    case 0: return 0x118039ac; // USB
    case 1: return 0x11803984; // LSB
    case 2: case 7: return 0x118038ac; // CW
    case 3: case 8: return 0x11803880; // RTTY
    case 4: case 9: return 0x1180384c; // DATA
    case 5: return 0x11803932; // AM
    case 6: return 0x118038d6; // FM
    default: return 0x118039d8;
  }
}

function halfwords(...values: number[]): Buffer {
  const data = Buffer.alloc(2 * values.length);
  values.forEach((value, i) => data.writeUInt16LE(value, 2 * i));
  return data;
}

function read(address: number, value: Buffer): Buffer {
  return Buffer.concat([words(address), Buffer.of(value.length), value]);
}

export function* rxIfDispatchTrials() {
  for (const seed of [0, 0x5a5a5a5a]) {
    let active = 999;
    const widths = Array.from({ length: 10 }, (_, i) => 10 + i);
    const saved = words(...[0x28, 0x1028, 0x102c, 0x2c].map(reg => seed ? seed ^ reg : 0));
    const input = seed ? 0x11830100 : 0x11830000;
    for (const command of COMMANDS) {
      const reads = [read(STATE, halfwords(active)), read(COMMAND, halfwords(command))];
      // The dispatcher compares signed 0x31 against the unsigned latch; the
      // helper rereads 0x31 unsigned and bounds it before changing the latch.
      const changed = ((command << 16) >> 16) !== active;
      if (changed) {
        reads.push(Buffer.concat([words(MODE_CHANGE), Buffer.of(0), words(RESUME, SP - 24)]),
          read(COMMAND, halfwords(command)));
        active = Math.min(command, 9);
        widths[active] = INVALID_WIDTH;
        reads.push(read(STATE, halfwords(active)));
      }
      const target = route(active), tableRead = active < 10;
      if (tableRead) reads.push(read(SWITCH_TABLE + 4 * active, words(target)));
      reads.push(read(WIDTH_GATE, halfwords(seed ? 0x0100 : 0)));
      // Three phase words and three 384-byte history banks in address order.
      const histories = Buffer.alloc(1164, changed ? 0 : seed ? 0xa5 : 0x5a);
      const data = Buffer.concat([...reads, words(target, SP - 24, input, STATE, RETURN, active), saved,
        halfwords(active, ...widths), histories]);
      yield { data, changed, tableRead };
    }
  }
}

export function checkRxIfDispatch(bytes: Uint8Array) {
  let offset = 0, dispatches = 0, modeChanges = 0, tableReads = 0;
  for (const { data, changed, tableRead } of rxIfDispatchTrials()) {
    const end = offset + data.length;
    const actual = bytes.subarray(offset, end);
    if (!data.equals(actual)) {
      const first = data.findIndex((byte, i) => byte !== actual[i]);
      throw new Error(`RX IF dispatch trial ${dispatches} mismatch at record byte ${first}`);
    }
    offset = end;
    dispatches++;
    modeChanges += Number(changed);
    tableReads += Number(tableRead);
  }
  if (offset !== bytes.length) throw new Error("trailing RX IF dispatch data");
  return { dispatches, modeChanges, tableReads };
}
