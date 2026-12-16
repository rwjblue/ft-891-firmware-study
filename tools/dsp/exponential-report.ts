import { createHash } from "node:crypto";

export type ExponentialCase = readonly [input: number, bin: number | null, reference: number];

type Window = { address: number; stockSha256: string; syntheticSha256: string };
type ExponentialReport = {
  source: string;
  entry: number;
  tinyReturn: readonly [branchPacket: number, finalCycle: number];
  reducedReturn: readonly [branchPacket: number, finalCycle: number];
  coefficients: Window;
  lookup: Window;
  stock: readonly ExponentialCase[];
  synthetic: readonly ExponentialCase[];
};

const SENTINEL = 0x11800000, SP = 0x11835d20, B14 = 0x11835d28, ERRNO = 0x1182cfdc;
// Each FP control register has a status byte in each functional-unit half;
// rounding controls and the remaining bits are not sticky status.
const STICKY = 0x00ff00ff, INEX_SIDE1 = 0x80, INEX_SIDE2 = 0x00800000;

export function checkExponentialReport(bytes: Uint8Array, spec: ExponentialReport) {
  const report = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (offset: number) => report.getUint32(offset, true);
  let offset = 0;
  function window({ address, stockSha256, syntheticSha256 }: Window, length: number, field: string) {
    const end = offset + 8 + length;
    if (end > bytes.length || word(offset) !== address || word(offset + 4) !== length) {
      throw new Error(`${spec.source} ${field} window location or length mismatch`);
    }
    const data = bytes.subarray(offset + 8, end);
    const sha256 = createHash("sha256").update(data).digest("hex");
    if (sha256 !== stockSha256 && sha256 !== syntheticSha256) {
      throw new Error(`${spec.source} ${field} window fingerprint mismatch`);
    }
    offset = end;
    return { data, synthetic: sha256 === syntheticSha256 };
  }
  // Both locations and fingerprints must match before inspecting any record.
  const coefficients = window(spec.coefficients, 12, "coefficients");
  const lookup = window(spec.lookup, 56, "lookup");
  const { synthetic } = coefficients;
  if (synthetic !== lookup.synthetic) throw new Error(`${spec.source} mixed window provenance`);

  let calls = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    const sp = seed === 0 ? SP : SP - 256;
    for (const [index, [input, bin, reference]] of (synthetic ? spec.synthetic : spec.stock).entries()) {
      if (offset + 168 > bytes.length) throw new Error(`${spec.source} trial ${calls} truncated record`);
      const get = (field: number) => word(offset + field);
      const expect = (condition: boolean, field: string) => {
        if (!condition) throw new Error(`${spec.source} trial ${calls} ${field} mismatch`);
      };
      const tiny = bin === null;
      expect(get(0) === spec.entry && get(4) === seed && get(8) === index && get(12) === input,
        "entry, seed, case index or input");
      expect(get(16) === SENTINEL && get(20) === SENTINEL && get(24) === sp, "return PC, B3 or B15");
      const zero = (input & 0x7fffffff) === 0;
      // The finite-domain error budget is <1.2e-7 relative. Three word steps would
      // require at least 2.5 local gaps after allowing for rounding the reference
      // (even on the narrower side of a power of two), or about 1.49e-7 relative.
      expect(zero ? get(28) === 0x3f800000 : Math.abs(get(28) - reference) <= 2, "numeric result");
      const [branchPacket, finalCycle] = tiny ? spec.tinyReturn : spec.reducedReturn;
      expect(get(32) === branchPacket && get(36) === finalCycle && get(40) === (tiny ? 0 : 1),
        "return delay or final-cycle A4 retirement");
      expect(get(44) === 0, "memory writes");
      const eventBytes = tiny ? 0 : 53;
      expect(get(48) === eventBytes, "event length");
      expect([52, 56, 60].every(field => (get(field) & ~STICKY) === 0), "FP controls");
      expect(seed === 0 || (get(52) & INEX_SIDE2) !== 0, "pre-existing FP sticky status");
      expect(!zero || (get(52) & INEX_SIDE1) !== 0, "zero-input truncation status");
      expect(get(64) === 1 && get(68) === 0, "CSR or AMR");
      for (let tag = 1; tag <= 10; tag++) expect(get(68 + 4 * tag) === (seed ^ tag), "saved register");
      expect(get(112) === B14, "B14");
      for (let i = 0; i < 40; i += 4) expect(get(116 + i) === (seed ^ (sp - 32 + i)), "stack guard");
      for (let i = 0; i < 12; i += 4) expect(get(156 + i) === (seed ^ (ERRNO - 4 + i)), "errno guard");

      let event = offset + 168;
      const read = (address: number, data: Uint8Array, start: number, width: number) => {
        if (event + 5 + width > bytes.length) throw new Error(`${spec.source} trial ${calls} truncated access`);
        // A store uses the high address bit in the InputCpu event format.
        expect(word(event) === address, "read address, order or direction");
        expect(report.getUint8(event + 4) === width, "read width");
        for (let i = 0; i < width; i++) expect(bytes[event + 5 + i] === data[start + i], "read value");
        event += 5 + width;
      };
      if (bin !== null) {
        for (const at of [0, 8, 4]) read(spec.coefficients.address + at, coefficients.data, at, 4);
        const fine = bin & 3;
        for (const row of [(bin >> 2) & 3, fine === 0 ? 0 : fine + 3]) {
          read(spec.lookup.address + 8 * row, lookup.data, 8 * row, 8);
        }
      }
      offset = event;
      calls++;
    }
  }
  if (offset !== bytes.length) throw new Error(`${spec.source} trailing report data`);
  return { syntheticCalls: synthetic ? calls : 0, stockCalls: synthetic ? 0 : calls };
}
