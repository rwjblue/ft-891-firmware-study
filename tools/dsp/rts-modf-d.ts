// DSP 02-05: finite normal inputs at 0x11816cc0, with the probe's default FP mode.
const ENTRY = 0x11816cc0, RETURN = 0x11800000, STACK = 0x11835d20, ERRNO = 0x1182cfdc;
const STORE = 0x80000000;
const INPUTS = [
  0x3ff0_0000_0000_0000n, 0xbff0_0000_0000_0000n, 0x3fe0_0000_0000_0000n, 0xbfe0_0000_0000_0000n,
  0x3fef_ffff_ffff_ffffn, 0x3ff0_0000_0000_0001n, 0x3ff1_2345_6789_abcdn, 0xbfcf_edcb_a987_6543n,
  0x0010_0000_0000_0000n, 0x8010_0000_0000_0001n, 0x7fef_ffff_ffff_ffffn, 0xffef_ffff_ffff_ffffn,
  0x3ffc_0000_0000_0000n, 0xbffc_0000_0000_0000n, 0x3fc0_0000_0000_0000n,
  0x432f_ffff_ffff_ffffn, 0x4330_0000_0000_0000n, 0x4330_0000_0000_0001n,
  0xc32f_ffff_ffff_ffffn, 0xc330_0000_0000_0000n, 0xc330_0000_0000_0001n,
  0x412a_bcdf_8000_0000n, 0xc13a_bcdf_4000_0000n, 0x414a_bcdf_a000_0000n, 0xc1ba_bcde_96ab_cd01n,
];

export function rtsModfDWords(input: bigint): { integral: bigint; fraction: bigint } {
  const biased = Number((input >> 52n) & 0x7ffn);
  if (input < 0n || input > 0xffff_ffff_ffff_ffffn || biased === 0 || biased === 0x7ff) {
    throw new Error("expected a normal binary64 operand");
  }
  const exponent = biased - 1023;
  // The short paths clear a register pair, so these zeros are positive even for negative inputs.
  if (exponent < 0) return { integral: 0n, fraction: input };
  if (exponent >= 52) return { integral: input, fraction: 0n };

  const clearBits = BigInt(52 - exponent);
  const integral = (input >> clearBits) << clearBits;
  const binary64 = new DataView(new ArrayBuffer(8));
  binary64.setBigUint64(0, input);
  const x = binary64.getFloat64(0);
  binary64.setBigUint64(0, integral);
  // The same-sign operands are within a factor of two. SUBDP is exact here;
  // exact cancellation is +0 under the probe's round-to-nearest setting.
  binary64.setFloat64(0, x - binary64.getFloat64(0));
  return { integral, fraction: binary64.getBigUint64(0) };
}

export function checkRtsModfD(bytes: Uint8Array): { calls: number } {
  // 48 header bytes, one 13-byte event, then 40 stack and 12 errno bytes.
  const HEADER = 48, EVENT = 13, STACK_BYTES = 40, RECORD = HEADER + EVENT + STACK_BYTES + 12;
  const report = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let calls = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    const sp = seed === 0 ? STACK : STACK - 256;
    const pointer = sp - (seed === 0 ? 24 : 16);
    const stackBase = sp - 32;
    for (const [index, input] of INPUTS.entries()) {
      const base = calls * RECORD;
      if (base + RECORD > report.byteLength) throw new Error(`rts-modf-d trial ${calls} truncated record`);
      const word = (offset: number) => report.getUint32(base + offset, true);
      const pair = (offset: number) => report.getBigUint64(base + offset, true);
      const expect = (condition: boolean, field: string) => {
        if (!condition) throw new Error(`rts-modf-d trial ${calls} ${field} mismatch`);
      };
      expect(word(0) === ENTRY && word(4) === seed && word(8) === index, "entry, seed or case index");
      expect(pair(12) === input && word(20) === pointer, "entry operands");
      expect(word(24) === RETURN && word(28) === RETURN && word(32) === sp, "return PC, link or stack");
      const { integral, fraction } = rtsModfDWords(input);
      expect(pair(36) === fraction, "fraction return");
      expect(word(44) === EVENT, "event length");
      expect(word(HEADER) === (pointer | STORE) >>> 0, "store address or direction");
      expect(report.getUint8(base + HEADER + 4) === 8, "store width");
      expect(pair(HEADER + 5) === integral, "integral store payload");
      const stack = HEADER + EVENT;
      expect(pair(stack + pointer - stackBase) === integral, "integral cell readback");
      for (let i = 0; i < STACK_BYTES; i += 4) {
        const address = stackBase + i;
        if (address < pointer || address >= pointer + 8) {
          expect(word(stack + i) === (seed ^ address), "stack guard");
        }
      }
      for (let i = 0; i < 12; i += 4) {
        expect(word(stack + STACK_BYTES + i) === (seed ^ (ERRNO - 4 + i)), "errno guard");
      }
      calls++;
    }
  }
  if (calls * RECORD !== report.byteLength) throw new Error("trailing rts-modf-d data");
  return { calls };
}
