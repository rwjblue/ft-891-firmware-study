import { words } from "./words.ts";

const INIT = 0x11804800, FFT_CALL = 0x118049e8;
const SAVE = 0x11817380, MEMSET = 0x11816780, RETURN = 0x11800000;
const SP = 0x11835d20, FRAME = SP - 56;
const CLEAR = 0x11825c78, SIZE = 40, GUARD = 8;
const widths = [8, 8, 8, 8, 1, 1, 1, 1, 1, 1, 1, 1];

function poison(address: number, size: number, seed: number): Buffer {
  const data = Buffer.alloc(size);
  for (let i = 0; i < size; i++) data[i] = 0x80 | ((address + i) ^ seed);
  return data;
}

// This checks the initializer's linked clear and the two caller cycles after
// resumption, not the later buffer loops or any of the staging pointer values.
export function checkAudioPipelineInit(report: Buffer): {
  initializations: number; clearStores: number; postCallStores: number;
} {
  let at = 0, trial = 0, postCallStores = 0;
  let firstFrontiers: Buffer | undefined;
  const fail = (field: string): never => { throw new Error(`audio pipeline init trial ${trial}: ${field}`); };
  function take(size: number, field: string): Buffer {
    if (at + size > report.length) fail(`truncated ${field}`);
    const data = report.subarray(at, at + size);
    at += size;
    return data;
  }
  function expect(data: Buffer, field: string) {
    if (!take(data.length, field).equals(data)) fail(field);
  }
  function frontier(after: number, field: string) {
    const pc = take(4, field).readUInt32LE();
    if (pc <= after || pc >= FFT_CALL || (pc & 1) !== 0) fail(field);
    return pc;
  }

  for (const seed of [0, 0x5a5a5a5a]) {
    expect(words(SAVE), "ABI save entry");
    const savedAt = frontier(INIT, "ABI save continuation");
    expect(words(RETURN, SP, MEMSET), "ABI entry link, stack or memset entry");
    const resume = frontier(savedAt, "memset continuation");
    expect(words(FRAME, CLEAR, 0, SIZE), "memset frame or arguments");

    const image = poison(CLEAR - GUARD, SIZE + 2 * GUARD, seed);
    expect(image, "pre-clear guarded state");
    expect(words(resume, CLEAR), "caller resumption or memset result");
    const onReturn = take(4, "resume store count").readUInt32LE();
    // At most the last two byte stores can still be in flight. Keep the
    // observed split separate from the complete ordered footprint.
    if (onReturn < widths.length - 2 || onReturn > widths.length) fail("resume store count");
    image.fill(0, GUARD, GUARD + widths.slice(0, onReturn).reduce((sum, width) => sum + width, 0));
    expect(image, "state at resumption");

    const retiredAt = frontier(resume, "post-call retirement frontier");
    expect(words(FRAME, widths.length), "post-call frame or retired store count");
    image.fill(0, GUARD, GUARD + SIZE);
    expect(image, "retired clear or neighboring RAM guard");
    expect(poison(FRAME - GUARD, GUARD, seed), "low stack guard");
    expect(poison(SP + 4, GUARD, seed), "high stack guard");

    let address = CLEAR;
    for (const width of widths) {
      expect(words(address | 0x80000000), "clear store address/order");
      expect(Buffer.of(width), "clear store width");
      expect(Buffer.alloc(width), "clear store value");
      address += width;
    }
    const frontiers = words(savedAt, resume, retiredAt, onReturn);
    if (firstFrontiers && !frontiers.equals(firstFrontiers)) fail("register seed changed the boundaries or retirement");
    firstFrontiers = frontiers;
    postCallStores += widths.length - onReturn;
    trial++;
  }
  if (at !== report.length) fail("trailing data");
  return { initializations: trial, clearStores: trial * widths.length, postCallStores };
}
