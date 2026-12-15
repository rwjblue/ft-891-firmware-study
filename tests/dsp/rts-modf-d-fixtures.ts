// Synthetic dyadic splits, pinned as [input, stored integral, returned fraction].
// No model or report output is used to construct these expected words.
const SPLITS = [
  [0x3ff0_0000_0000_0000n, 0x3ff0_0000_0000_0000n, 0n],
  [0xbff0_0000_0000_0000n, 0xbff0_0000_0000_0000n, 0n],
  [0x3fe0_0000_0000_0000n, 0n, 0x3fe0_0000_0000_0000n],
  [0xbfe0_0000_0000_0000n, 0n, 0xbfe0_0000_0000_0000n],
  [0x3fef_ffff_ffff_ffffn, 0n, 0x3fef_ffff_ffff_ffffn],
  [0x3ff0_0000_0000_0001n, 0x3ff0_0000_0000_0000n, 0x3cb0_0000_0000_0000n], // 2^-52 remainder
  [0x3ff1_2345_6789_abcdn, 0x3ff0_0000_0000_0000n, 0x3fb2_3456_789a_bcd0n], // 0x123456789abcd / 2^52
  [0xbfcf_edcb_a987_6543n, 0n, 0xbfcf_edcb_a987_6543n],
  [0x0010_0000_0000_0000n, 0n, 0x0010_0000_0000_0000n],
  [0x8010_0000_0000_0001n, 0n, 0x8010_0000_0000_0001n],
  [0x7fef_ffff_ffff_ffffn, 0x7fef_ffff_ffff_ffffn, 0n],
  [0xffef_ffff_ffff_ffffn, 0xffef_ffff_ffff_ffffn, 0n],
  [0x3ffc_0000_0000_0000n, 0x3ff0_0000_0000_0000n, 0x3fe8_0000_0000_0000n], // +1.75 = 1 + 3/4
  [0xbffc_0000_0000_0000n, 0xbff0_0000_0000_0000n, 0xbfe8_0000_0000_0000n], // -1.75 = -1 - 3/4
  [0x3fc0_0000_0000_0000n, 0n, 0x3fc0_0000_0000_0000n], // 1/8, returned unnormalized
  [0x432f_ffff_ffff_ffffn, 0x432f_ffff_ffff_fffen, 0x3fe0_0000_0000_0000n], // 2^52 - 1/2
  [0x4330_0000_0000_0000n, 0x4330_0000_0000_0000n, 0n], // 2^52
  [0x4330_0000_0000_0001n, 0x4330_0000_0000_0001n, 0n], // 2^52 + 1
  [0xc32f_ffff_ffff_ffffn, 0xc32f_ffff_ffff_fffen, 0xbfe0_0000_0000_0000n],
  [0xc330_0000_0000_0000n, 0xc330_0000_0000_0000n, 0n],
  [0xc330_0000_0000_0001n, 0xc330_0000_0000_0001n, 0n],
  [0x412a_bcdf_8000_0000n, 0x412a_bcde_0000_0000n, 0x3fe8_0000_0000_0000n], // 3/4 across the word seam
  [0xc13a_bcdf_4000_0000n, 0xc13a_bcdf_0000_0000n, 0xbfd0_0000_0000_0000n], // -1/4, clear exactly the low word
  [0x414a_bcdf_a000_0000n, 0x414a_bcdf_8000_0000n, 0x3fd0_0000_0000_0000n], // 1/4, keep low-word bit 31
  [0xc1ba_bcde_96ab_cd01n, 0xc1ba_bcde_9600_0000n, 0xbfe5_79a0_2000_0000n], // -0xabcd01 / 2^24
] as const;

export function syntheticRtsModfDReport(): Buffer {
  const frames = [[0, 0x11835d20, 0x11835d08], [0x5a5a5a5a, 0x11835c20, 0x11835c10]] as const;
  return Buffer.concat(frames.flatMap(([seed, sp, pointer]) => SPLITS.map(([input, integral, fraction], index) => {
    const trial = Buffer.alloc(113);
    trial.writeUInt32LE(0x11816cc0, 0);
    trial.writeUInt32LE(seed, 4);
    trial.writeUInt32LE(index, 8);
    trial.writeBigUInt64LE(input, 12);
    trial.writeUInt32LE(pointer, 20);
    trial.writeUInt32LE(0x11800000, 24);
    trial.writeUInt32LE(0x11800000, 28);
    trial.writeUInt32LE(sp, 32);
    trial.writeBigUInt64LE(fraction, 36);
    trial.writeUInt32LE(13, 44);
    trial.writeUInt32LE(pointer + 0x80000000, 48);
    trial[52] = 8;
    trial.writeBigUInt64LE(integral, 53);
    for (let i = 0; i < 40; i += 4) trial.writeUInt32LE(seed ^ (sp - 32 + i), 61 + i);
    trial.writeBigUInt64LE(integral, 61 + pointer - (sp - 32));
    for (let i = 0; i < 12; i += 4) trial.writeUInt32LE(seed ^ (0x1182cfd8 + i), 101 + i);
    return trial;
  })));
}
