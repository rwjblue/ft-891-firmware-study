// DSP 02-05: bounded, direct-entry expf report (default FP mode).
import { checkExponentialReport, type ExponentialCase } from "./exponential-report.ts";

// [binary32 input, rounded reduction bin (null for tiny), RN-even binary32 reference].
// The bin uses exact dyadic arithmetic with SP rounding at multiply and add.
// The reference uses exp(x) evaluated directly by a Taylor interval,
// rounded directly from 192-bit interval endpoints, not the stock reduction or tables.
const STOCK: readonly ExponentialCase[] = [
  [0x00000000, null, 0x3f800000],
  [0x80000000, null, 0x3f800000],
  [0x38000000, null, 0x3f800100],
  [0xb8000000, null, 0x3f7ffe00],
  [0x3a800000, 0, 0x3f802004],
  [0xba800000, 0, 0x3f7fc008],
  [0x3e000000, 3, 0x3f910b02],
  [0xbe000000, -3, 0x3f61eb51],
  [0x3f000000, 12, 0x3fd3094c],
  [0xbf000000, -12, 0x3f1b4598],
  [0x3f800000, 23, 0x402df854],
  [0xbf800000, -23, 0x3ebc5ab2],
  [0x3d317218, 1, 0x3f85aac3],
  [0xbd317218, -1, 0x3f75257d],
  [0x3db17218, 2, 0x3f8b95c2],
  [0xbdb17218, -2, 0x3f6ac0c7],
  [0x3e051592, 3, 0x3f91c3d3],
  [0xbe051592, -3, 0x3f60ccdf],
  [0x3e317218, 4, 0x3f9837f0],
  [0xbe317218, -4, 0x3f5744fd],
  [0x3e5dce9e, 5, 0x3f9ef532],
  [0xbe5dce9e, -5, 0x3f4e248c],
  [0x3e851592, 6, 0x3fa5fed7],
  [0xbe851592, -6, 0x3f45672a],
  [0x3e9b43d5, 7, 0x3fad583f],
  [0xbe9b43d5, -7, 0x3f3d08a4],
  [0x3eb17218, 8, 0x3fb504f3],
  [0xbeb17218, -8, 0x3f3504f3],
  [0x3ec7a05b, 9, 0x3fbd08a4],
  [0xbec7a05b, -9, 0x3f2d583f],
  [0x3eddce9e, 10, 0x3fc5672a],
  [0xbeddce9e, -10, 0x3f25fed7],
  [0x3ef3fce1, 11, 0x3fce248c],
  [0xbef3fce1, -11, 0x3f1ef532],
  [0x3f051592, 12, 0x3fd744fd],
  [0xbf051592, -12, 0x3f1837f0],
  [0x3f102cb3, 13, 0x3fe0ccdf],
  [0xbf102cb3, -13, 0x3f11c3d4],
  [0x3f1b43d5, 14, 0x3feac0c7],
  [0xbf1b43d5, -14, 0x3f0b95c2],
  [0x3f265af6, 15, 0x3ff5257d],
  [0xbf265af6, -15, 0x3f05aac4],
  [0x3f317218, 16, 0x40000000],
  [0xbf317218, -16, 0x3f000000],
  // Half-bin edge k = -17.
  [0xbf36fdac, -17, 0x3efa83b0],
  [0xbf36fdaa, -17, 0x3efa83b2],
  [0xbf36fda9, -17, 0x3efa83b3],
  [0xbf36fda8, -16, 0x3efa83b4],
  [0xbf36fda6, -16, 0x3efa83b6],
  // Half-bin edge k = -5.
  [0xbe47a05e, -5, 0x3f52a81d],
  [0xbe47a05c, -5, 0x3f52a81d],
  [0xbe47a05b, -5, 0x3f52a81e],
  [0xbe47a05a, -4, 0x3f52a81e],
  [0xbe47a058, -4, 0x3f52a81e],
  // Half-bin edge k = -1.
  [0xbcb1721b, -1, 0x3f7a83b3],
  [0xbcb17219, -1, 0x3f7a83b3],
  [0xbcb17218, 0, 0x3f7a83b3],
  [0xbcb17217, 0, 0x3f7a83b3],
  [0xbcb17215, 0, 0x3f7a83b3],
  // Half-bin edge k = 0.
  [0x3cb17215, 0, 0x3f82cd87],
  [0x3cb17217, 0, 0x3f82cd87],
  [0x3cb17218, 1, 0x3f82cd87],
  [0x3cb17219, 1, 0x3f82cd87],
  [0x3cb1721b, 1, 0x3f82cd87],
  // Half-bin edge k = 3.
  [0x3e1b43d2, 3, 0x3f94f4ef],
  [0x3e1b43d4, 3, 0x3f94f4f0],
  [0x3e1b43d5, 4, 0x3f94f4f0],
  [0x3e1b43d6, 4, 0x3f94f4f0],
  [0x3e1b43d8, 4, 0x3f94f4f0],
  // Half-bin edge k = 15.
  [0x3f2be684, 15, 0x3ffa83b0],
  [0x3f2be686, 15, 0x3ffa83b2],
  [0x3f2be687, 15, 0x3ffa83b3],
  [0x3f2be688, 16, 0x3ffa83b4],
  [0x3f2be68a, 16, 0x3ffa83b6],
];

const SYNTHETIC = [STOCK[0], STOCK[1], STOCK[2], STOCK[3], STOCK[10], STOCK[11], STOCK[4], STOCK[5]];

export function checkExpf(bytes: Uint8Array) {
  return checkExponentialReport(bytes, {
    source: "expf",
    entry: 0x11815360,
    tinyReturn: [0x118153a8, 0x118153c0],
    reducedReturn: [0x1181546e, 0x11815480],
    coefficients: {
      address: 0x1181ebc0,
      stockSha256: "018cc68c343094793203e2f220458dc0398f3e7a99469e4cee23dce97c3774ca",
      syntheticSha256: "0af367ad8d0c2371b2aab8921fc033c0e23cf2e508b43eb46317026847c3dab9",
    },
    lookup: {
      address: 0x118172c0,
      stockSha256: "3a52295ff98df4314303b38219b9595cec9aaa9178ecd08b2ba42688f87f7ab7",
      syntheticSha256: "40f0847e73018cc5f5ac79801561f9ea4def0b8b05e6d4f361b8d26d228e2fa6",
    },
    stock: STOCK,
    synthetic: SYNTHETIC,
  });
}
