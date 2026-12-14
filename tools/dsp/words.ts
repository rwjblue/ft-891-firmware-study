const binary32 = new DataView(new ArrayBuffer(4));

export function value(word: number): number {
  binary32.setUint32(0, word);
  return binary32.getFloat32(0);
}

export function bits(x: number): number {
  binary32.setFloat32(0, x);
  return binary32.getUint32(0);
}

export function words(...values: number[]): Buffer {
  const data = Buffer.alloc(4 * values.length);
  values.forEach((word, i) => data.writeUInt32LE(word >>> 0, i * 4));
  return data;
}
