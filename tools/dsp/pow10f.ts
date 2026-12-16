// DSP 02-05: bounded, direct-entry pow10f report (default FP mode).
import { checkExponentialReport, type ExponentialCase } from "./exponential-report.ts";

// [binary32 input, rounded reduction bin (null for tiny), RN-even binary32 reference].
// The bin uses exact dyadic arithmetic with SP rounding at multiply and add.
// The reference uses exp(x * ln(10)) via separate ln(10) and Taylor intervals,
// rounded directly from 192-bit interval endpoints, not the stock reduction or tables.
const STOCK: readonly ExponentialCase[] = [
  [0x00000000, null, 0x3f800000],
  [0x80000000, null, 0x3f800000],
  [0x38000000, null, 0x3f80024d],
  [0xb8000000, null, 0x3f7ffb65],
  [0x3a800000, 0, 0x3f8049c4],
  [0xba800000, 0, 0x3f7f6ccd],
  [0x3e000000, 7, 0x3faab0d5],
  [0xbe000000, -7, 0x3f3ff911],
  [0x3f000000, 27, 0x404a62c2],
  [0xbf000000, -27, 0x3ea1e89b],
  [0x3f800000, 53, 0x41200000],
  [0xbf800000, -53, 0x3dcccccd],
  [0x3c9a209b, 1, 0x3f85aac3],
  [0xbc9a209b, -1, 0x3f75257d],
  [0x3d1a209b, 2, 0x3f8b95c2],
  [0xbd1a209b, -2, 0x3f6ac0c7],
  [0x3d6730e8, 3, 0x3f91c3d3],
  [0xbd6730e8, -3, 0x3f60ccdf],
  [0x3d9a209b, 4, 0x3f9837f0],
  [0xbd9a209b, -4, 0x3f5744fd],
  [0x3dc0a8c1, 5, 0x3f9ef532],
  [0xbdc0a8c1, -5, 0x3f4e248c],
  [0x3de730e8, 6, 0x3fa5fed7],
  [0xbde730e8, -6, 0x3f45672a],
  [0x3e06dc87, 7, 0x3fad583f],
  [0xbe06dc87, -7, 0x3f3d08a4],
  [0x3e1a209b, 8, 0x3fb504f3],
  [0xbe1a209b, -8, 0x3f3504f3],
  [0x3e2d64ae, 9, 0x3fbd08a4],
  [0xbe2d64ae, -9, 0x3f2d583f],
  [0x3e40a8c1, 10, 0x3fc5672a],
  [0xbe40a8c1, -10, 0x3f25fed7],
  [0x3e53ecd4, 11, 0x3fce248c],
  [0xbe53ecd4, -11, 0x3f1ef533],
  [0x3e6730e8, 12, 0x3fd744fd],
  [0xbe6730e8, -12, 0x3f1837f0],
  [0x3e7a74fb, 13, 0x3fe0ccdf],
  [0xbe7a74fb, -13, 0x3f11c3d3],
  [0x3e86dc87, 14, 0x3feac0c7],
  [0xbe86dc87, -14, 0x3f0b95c2],
  [0x3e907e91, 15, 0x3ff5257d],
  [0xbe907e91, -15, 0x3f05aac3],
  [0x3e9a209b, 16, 0x40000000],
  [0xbe9a209b, -16, 0x3effffff],
  // Half-bin edge k = -17.
  [0xbe9ef1a2, -17, 0x3efa83b0],
  [0xbe9ef1a0, -17, 0x3efa83b2],
  [0xbe9ef19f, -17, 0x3efa83b3],
  [0xbe9ef19e, -16, 0x3efa83b4],
  [0xbe9ef19c, -16, 0x3efa83b7],
  // Half-bin edge k = -5.
  [0xbdad64b1, -5, 0x3f52a81d],
  [0xbdad64af, -5, 0x3f52a81d],
  [0xbdad64ae, -5, 0x3f52a81e],
  [0xbdad64ad, -4, 0x3f52a81e],
  [0xbdad64ab, -4, 0x3f52a81e],
  // Half-bin edge k = -1.
  [0xbc1a209e, -1, 0x3f7a83b3],
  [0xbc1a209c, -1, 0x3f7a83b3],
  [0xbc1a209b, 0, 0x3f7a83b3],
  [0xbc1a209a, 0, 0x3f7a83b3],
  [0xbc1a2098, 0, 0x3f7a83b3],
  // Half-bin edge k = 0.
  [0x3c1a2098, 0, 0x3f82cd87],
  [0x3c1a209a, 1, 0x3f82cd87],
  [0x3c1a209b, 1, 0x3f82cd87],
  [0x3c1a209c, 1, 0x3f82cd87],
  [0x3c1a209e, 1, 0x3f82cd87],
  // Half-bin edge k = 3.
  [0x3d86dc84, 3, 0x3f94f4ef],
  [0x3d86dc86, 3, 0x3f94f4ef],
  [0x3d86dc87, 3, 0x3f94f4f0],
  [0x3d86dc88, 4, 0x3f94f4f0],
  [0x3d86dc8a, 4, 0x3f94f4f0],
  // Half-bin edge k = 15.
  [0x3e954f93, 15, 0x3ffa83b0],
  [0x3e954f95, 15, 0x3ffa83b2],
  [0x3e954f96, 16, 0x3ffa83b3],
  [0x3e954f97, 16, 0x3ffa83b4],
  [0x3e954f99, 16, 0x3ffa83b7],
];

const SYNTHETIC = [STOCK[0], STOCK[1], STOCK[2], STOCK[3], STOCK[10], STOCK[11], STOCK[4], STOCK[5]];

export function checkPow10f(bytes: Uint8Array) {
  return checkExponentialReport(bytes, {
    source: "pow10f",
    entry: 0x118151ac,
    tinyReturn: [0x11815224, 0x1181523c],
    reducedReturn: [0x118152ec, 0x118152fc],
    coefficients: {
      address: 0x1181ebb0,
      stockSha256: "743460012221a3412f6287e969181163ace278cf2fd088c5ab657ffc75a3b454",
      syntheticSha256: "9dfb44dd2cb04d510d361f21980ba2950a9a7c0d0b4016ebe369bd5a79d7393e",
    },
    lookup: {
      address: 0x1181eb60,
      stockSha256: "3a52295ff98df4314303b38219b9595cec9aaa9178ecd08b2ba42688f87f7ab7",
      syntheticSha256: "190b84f0fb81aea510c283e3de8c480cf1fff4ce1ea17f61bc42044129a7e213",
    },
    stock: STOCK,
    synthetic: SYNTHETIC,
  });
}
