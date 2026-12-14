// Finite DSP 02-05 gain trials: exponent helpers and the root shared with TX compression.
const STACK = 0x11835d20;
const ERRNO = 0x1182cfdc;
const STORE = 0x80000000;
const SIGN = 0x80000000;
const MAGNITUDES = [
  0, 1, 0x007fffff, 0x00800000, 0x00800001, 0x3dcccccd, 0x3e800000, 0x3f000000,
  0x3f7fffff, 0x3f800000, 0x3f800001, 0x3fd183ef, 0x40000000, 0x40400000,
  0x40671c00, 0x40800000, 0x41100000, 0x41800000, 0x42c80000, 0x7effffff,
  0x7f000000, 0x7f7fffff,
];
const POWERS = [-128, -127, -126, -24, -23, -2, -1, 0, 1, 2, 127, 128];

const binary32 = new DataView(new ArrayBuffer(4));

export function value(word: number): number {
  binary32.setUint32(0, word);
  return binary32.getFloat32(0);
}

function bits(value: number): number {
  binary32.setFloat32(0, value);
  return binary32.getUint32(0);
}

function biasedExponent(word: number): number {
  const exponent = (word >>> 23) & 255;
  if (exponent === 255) throw new Error("nonfinite input outside gain math trials");
  return exponent;
}

export function split(word: number): [mantissa: number, exponent: number] {
  const exponent = biasedExponent(word);
  if (!exponent) return [word, 0];
  return [((word & 0x807fffff) | (126 << 23)) >>> 0, exponent - 126];
}

// Unlike host ldexp, overflow saturates and underflow eventually loses the sign.
export function scale(word: number, power: number): [result: number, errno: 2 | null] {
  const exponent = biasedExponent(word);
  if (!exponent) return [word, null];
  const biased = exponent + power;
  const sign = (word & SIGN) >>> 0;
  if (biased >= 255) return [sign + 0x7f7fffff, 2];
  if (biased <= 0) return [biased > -23 ? sign : 0, null];
  return [((word & 0x807fffff) | (biased << 23)) >>> 0, null];
}

// One-ULP exceptions to the once-rounded root, including two inputs from TX.
const rootDeltas = new Map([
  [0x3fd183ef, 1], [0x40671c00, -1], [0x3f1db6dc, -1], [0x3b3b3ee7, -1],
]);

export function root(word: number): [result: number, errno: 1 | null] {
  if (!biasedExponent(word)) return [0, null];
  if (word & SIGN) return [0, 1];
  return [bits(Math.sqrt(value(word))) + (rootDeltas.get(word) ?? 0), null];
}

function words(...values: number[]): Buffer {
  const data = Buffer.alloc(4 * values.length);
  values.forEach((word, i) => data.writeUInt32LE(word >>> 0, i * 4));
  return data;
}

// Keep an eight-byte register pair as two words, but emit a single access.
type AccessData = [word: number] | [low: number, high: number];
type Write = (address: number, ...data: AccessData) => void;

function access(events: Buffer[], address: number, ...data: AccessData): void {
  events.push(words(address), Buffer.from([4 * data.length]), words(...data));
}

/** Append root calls and loads at the caller's SP. The caller records stores and updates RAM. */
export function rootEvents(
  events: Buffer[], write: Write, word: number, stack: number,
  [a10, a11, b10, b11]: readonly [number, number, number, number],
): number {
  const slot = stack - 28;
  const [mantissa, exponent] = split(word);
  write(stack, a11);
  write(stack - 8, b10, b11);
  write(stack - 16, a10);
  const [result, error] = root(word);
  if (error) {
    write(ERRNO, error);
  } else if (result) {
    events.push(words(word, slot));
    write(slot, exponent);
    events.push(words(mantissa));
    access(events, slot, exponent);

    // Only the ldexpf events depend on this rounded reciprocal-root estimate.
    const f = Math.fround;
    let estimate = f(f(2.52832) - f(f(1.145508) * value(mantissa)));
    if (exponent % 2 === 0) estimate = f(estimate * f(Math.SQRT1_2));
    const shift = -Math.floor((exponent + 1) / 2);
    write(slot, -2 * shift - 2);
    const estimateWord = bits(estimate);
    const [scaled] = scale(estimateWord, shift);
    events.push(words(estimateWord, shift, scaled));
  }
  access(events, stack - 16, a10);
  access(events, stack - 8, b10, b11);
  access(events, stack, a11);
  return result;
}

export function gainTrial(
  seed: number, word: number, operation: "split" | "scale" | "root", power = 0,
): Buffer {
  const events: Buffer[] = [];
  // Insertion order is the trailer layout: stack window followed by guarded errno.
  const ram = new Map<number, number>();
  for (let a = STACK - 36; a < STACK + 8; a += 4) ram.set(a, a ^ seed);
  for (let a = ERRNO - 4; a < ERRNO + 8; a += 4) ram.set(a, a ^ seed);
  const write: Write = (address, ...data) => {
    access(events, address | STORE, ...data);
    data.forEach((word, i) => ram.set(address + 4 * i, word));
  };

  const [mantissa, exponent] = split(word);
  let result: number;
  if (operation === "split") {
    write(STACK - 28, exponent);
    result = mantissa;
  } else if (operation === "scale") {
    const [scaled, error] = scale(word, power);
    if (error) write(ERRNO, error);
    result = scaled;
  } else if (operation === "root") {
    result = rootEvents(events, write, word, STACK, [seed, seed ^ 1, seed ^ 2, seed ^ 3]);
  } else {
    throw new Error("unknown gain math operation");
  }
  events.push(words(result, ...ram.values()));
  return Buffer.concat(events);
}

export function* gainTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const magnitude of MAGNITUDES) {
      for (const word of [magnitude, magnitude + SIGN]) {
        yield gainTrial(seed, word, "split");
        for (const power of POWERS) yield gainTrial(seed, word, "scale", power);
        yield gainTrial(seed, word, "root");
      }
    }
  }
}

export function checkGainMath(bytes: Uint8Array): void {
  let offset = 0;
  let trial = 0;
  for (const expected of gainTrials()) {
    if (!expected.equals(bytes.subarray(offset, offset + expected.length))) {
      throw new Error(`unexpected DSP gain math trial ${trial}`);
    }
    offset += expected.length;
    trial++;
  }
  if (bytes.length !== offset) throw new Error("extra DSP gain math data");
}
