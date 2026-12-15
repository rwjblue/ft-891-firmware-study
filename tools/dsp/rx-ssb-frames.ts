import { createHash } from "node:crypto";
import type { CheckerRegistrations } from "./checker-batch.ts";
import { rxSsbWindow } from "./rx-ssb.ts";

// Producer order fixes the ordinal. Names encode seed, slot, and half-open block range.
const frames = [
  ["rx-ssb-00000000-0032-00-08", 0, 0, 8],
  ["rx-ssb-00000000-0032-08-13", 0, 8, 13],
  ["rx-ssb-00000000-ab57-00-08", 0, 0, 8],
  ["rx-ssb-00000000-ab57-08-13", 0, 8, 13],
  ["rx-ssb-5a5a5a5a-0032-00-08", 0x5a5a5a5a, 0, 8],
  ["rx-ssb-5a5a5a5a-0032-08-13", 0x5a5a5a5a, 8, 13],
  ["rx-ssb-5a5a5a5a-ab57-00-08", 0x5a5a5a5a, 0, 8],
  ["rx-ssb-5a5a5a5a-ab57-08-13", 0x5a5a5a5a, 8, 13],
] as const;

// Stock-binary fingerprints for the decoded DSP 02-05 image in data/stock-2022-12.toml.
// Measured independently on #522 (25c400e9), CI run 49581781546, job 152675059288.
const coefficientLayout = [
  [0x118331a8, 16, "e92a478239009e87cf7d98eb7348a669ffa69c3598bc17ec175f5eb494867a52"],
  [0x118331b8, 16, "e45f7334b1607af74b860308bd2d1df98be06441b67a6ca0fc366ec2942c0f69"],
  [0x11833268, 48, "3a49009d44dd0fb01df7de25c0b4d94d5024ca6e5c2c38d76c89d523674a8b6b"],
  [0x11833298, 32, "b3c54745d86b2644e02726288093d95145ad0db1e6713f2b12e9dc2480307f48"],
] as const;
// Public synthetic tuple from tests/test_dsp_rx_ssb.py at 503378e0.
const syntheticSha256 = "9ed66bcd0c035114ea5e9b2df90c11ce73357a651b206702260c9b8a391a5e24";

// uint32 LE ordinal, 112 coefficient bytes, then the windows for this range.
const ordinalBytes = 4;
const prefixBytes = ordinalBytes + coefficientLayout.reduce((size, [, bytes]) => size + bytes, 0);
const windowBytes = [88347, 88347, 88347, 88347, 88234, 88234, 88234, 88234, 88347, 88347, 88347, 88347, 88347];

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export const rxSsbFrameRegistrations: CheckerRegistrations = frames.map(([source, seed, firstBlock, endBlock], ordinal) => {
  const frameBytes = prefixBytes + windowBytes.slice(firstBlock, endBlock).reduce((size, bytes) => size + bytes, 0);
  return [source, (data: Buffer) => {
    if (data.length !== frameBytes) throw new Error(`${source} length ${data.length}, expected ${frameBytes}`);
    const actualOrdinal = data.readUInt32LE();
    if (actualOrdinal !== ordinal) throw new Error(`${source} ordinal ${actualOrdinal}, expected ${ordinal}`);

    // Allow the entire synthetic tuple or require every table to be stock before replaying any window.
    const synthetic = sha256(data.subarray(ordinalBytes, prefixBytes)) === syntheticSha256;
    const tables = new Map<number, Buffer>();
    let offset = ordinalBytes;
    for (const [address, bytes, stockSha256] of coefficientLayout) {
      const end = offset + bytes;
      const table = data.subarray(offset, end);
      if (!synthetic && sha256(table) !== stockSha256) {
        throw new Error(`${source} coefficients at 0x${address.toString(16)} do not match stock`);
      }
      tables.set(address, table);
      offset = end;
    }

    let checked = 0;
    for (let block = firstBlock; block < endBlock; block++) {
      const end = offset + windowBytes[block];
      if (!rxSsbWindow(seed, block, tables).equals(data.subarray(offset, end))) {
        throw new Error(`${source} block ${block} mismatch`);
      }
      offset = end;
      checked++;
    }
    return synthetic ? { syntheticWindows: checked, stockWindows: 0 } : { syntheticWindows: 0, stockWindows: checked };
  }] as const;
});
