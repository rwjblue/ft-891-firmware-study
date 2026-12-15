function le(...values: number[]) {
  const bytes = Buffer.alloc(4 * values.length);
  values.forEach((value, i) => bytes.writeUInt32LE(value, 4 * i));
  return bytes;
}

export function syntheticAudioPipelineInitTrial(secondSeed: boolean, pending = 2) {
  const salted = (hex: string) => Buffer.from(Buffer.from(hex, "hex").map(byte => byte ^ (secondSeed ? 0x5a : 0)));
  const before = salted("f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9fa0a1a2a3a4a5a6a7");
  const atResume = Buffer.from(before).fill(0, 8, 48 - pending);
  const retired = Buffer.from(before).fill(0, 8, 48);
  const stores = [
    [0x91825c78, 8], [0x91825c80, 8], [0x91825c88, 8], [0x91825c90, 8],
    [0x91825c98, 1], [0x91825c99, 1], [0x91825c9a, 1], [0x91825c9b, 1],
    [0x91825c9c, 1], [0x91825c9d, 1], [0x91825c9e, 1], [0x91825c9f, 1],
  ].map(([tag, width]) => Buffer.concat([le(tag), Buffer.of(width), Buffer.alloc(width)]));
  return {
    // Synthetic continuation addresses, not a stock packet trace.
    save: le(0x11817380, 0x11804804, 0x11800000, 0x11835d20),
    fill: le(0x11816780, 0x11804824, 0x11835ce8, 0x11825c78, 0, 40),
    before,
    resume: le(0x11804824, 0x11825c78, 12 - pending),
    atResume,
    after: le(0x1180482c, 0x11835ce8, 12),
    retired,
    stackGuards: salted("e0e1e2e3e4e5e6e7a4a5a6a7a8a9aaab"),
    stores: Buffer.concat(stores),
  };
}

export function syntheticAudioPipelineInitReport() {
  return Buffer.concat([false, true].flatMap(secondSeed =>
    Object.values(syntheticAudioPipelineInitTrial(secondSeed))));
}
