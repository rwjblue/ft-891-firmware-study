/** The single fixed N1RWJ PANEL 01-01 source link. No user-supplied sections. */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { compileC, ROOT, runChecked } from "../h8cc.ts";
import { digest, sections, type Section } from "./splashproof.ts";

export type LayoutSpec = Record<string, readonly [number, number, string]>;

export const UNITS: Record<string, string> = {
  "boot.o": "c/panel_boot_h8.c",
  "legend.o": "c/panel_legend_h8.c",
  "title.o": "c/panel_title_h8.c",
  "indicator.o": "c/panel_indicator_h8.c",
  "tiles.o": "c/panel_tiles_h8.c",
};

export const HEADERS = ["c/panel_letters.h", "c/panel_splash.h"] as const;
export const LINKER = "c/panel_callsign_h8.x";

// Original objects and relocated loadable sections, not ranges to discover by
// looking for erased storage. The blank-view change is one pointer, not code.
export const OWNERS: Record<string, string> = {
  ".blank_view": "tiles.o",
  ".voltage": "tiles.o",
  ".ink": "tiles.o",
  ".panel_logo": "boot.o",
  ".panel_fill": "boot.o",
  ".panel_black": "boot.o",
  ".legend": "legend.o",
  ".volts": "legend.o",
  ".caption": "title.o",
  ".show": "indicator.o",
  ".hide": "indicator.o",
  ".phase_render": "indicator.o",
  ".phase_flush": "indicator.o",
};

export const LAYOUT: LayoutSpec = {
  ".blank_view": [
    0x1fdc,
    4,
    "bc2522a90c4998649c07d7b3c79071a79139129199688fe2d68936224bc09fdc",
  ],
  ".panel_logo": [
    0x219c,
    38,
    "b0eb508d31be6b5e9171f221ce4210130c440c8ddc89f54a982429492f0c1feb",
  ],
  ".legend": [
    0x21c4,
    130,
    "52d22ddb4855abebcd7af38c14ef5e866858203233af69d0a15d25487005f7e6",
  ],
  ".volts": [
    0x2246,
    24,
    "2c01ebc4582e813cbcd51d762d7f2c49c358dfefb9ee0d40d3b721fbf0e4e246",
  ],
  ".caption": [
    0x225e,
    66,
    "e364976d89aca4a36e52b09e41f5d52d90562804f930e26a6048cf5d9a11e20a",
  ],
  ".show": [
    0x22dc,
    20,
    "93e86f0f9054ac73bd008347d34faa06080197d7819d569a17710f4bbfc1e612",
  ],
  ".phase_render": [
    0x22f0,
    16,
    "2a8b4fb8f99a37cb1ec1de07ffaf8163941b53cee60ed6acc0d51b81de32c8e4",
  ],
  ".hide": [
    0x2300,
    28,
    "efa4af7fdb492c933f4112a9360057be360208ab2ae1b63278786978f73b8461",
  ],
  ".phase_flush": [
    0x231c,
    6,
    "dc28c16a67deb59aa00af6564fa870ed43a895758233d1bb709ad50ab9f721d3",
  ],
  ".panel_black": [
    0x5b88,
    16,
    "db5aca03533b0f23c099b8367f6fbf002c8428871168d45f126ea1a6fa7dbdde",
  ],
  ".panel_fill": [
    0x5ba6,
    20,
    "5afeea2231529fe41e4e58404990b315caa33e94f19956324921e3653f63bc9a",
  ],
  ".voltage": [
    0x9f70,
    11,
    "fd823177fc73139aead45faa2b4020bfcfdbe9f0429f69979f82b52c7c34c86e",
  ],
  ".ink": [
    0x9f7c,
    25,
    "deb45637a2167567242fc9416b1dbf0bd3af8a76f95dd6c00f91ee097272cc52",
  ],
};

export const DECODED = "2fe8713a0da94c18aa50aad01cb1eb2396bb5cc30394131a91f407ad62973a03";
export const PACKED = "ede9d8293547aebe79f3599bb0e92ffab922e6ed6e22817a17f9e836e42e7872";
export const FONT_VIEW = 0x6510;
export const OFF_TILE = 0x9f70;
export const OFF_END = 0x9f99;

function requireOk(ok: boolean, reason: string): void {
  if (!ok) throw new Error(reason);
}

function sameKeySet(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => Object.hasOwn(b, k));
}

export type MappedRow = [string, number, number, string];

function compareMapped(a: MappedRow, b: MappedRow): number {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
  if (a[1] !== b[1]) return a[1] - b[1];
  if (a[2] !== b[2]) return a[2] - b[2];
  return a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0;
}

export interface CheckMapOptions {
  owners?: Record<string, string>;
  layout?: LayoutSpec;
}

export function checkMap(
  parts: Record<string, Section>,
  linkMap: string,
  options: CheckMapOptions = {},
): MappedRow[] {
  const owners = options.owners ?? OWNERS;
  const layout = options.layout ?? LAYOUT;
  requireOk(
    sameKeySet(parts, owners) && sameKeySet(owners, layout),
    "unexpected callsign loadable section",
  );
  const mapped: MappedRow[] = [];
  const re = /^[ \t]+(\.\S+)[ \t]+(0x[\da-f]+)[ \t]+(0x[\da-f]+)[ \t]+(\S+\.o)[ \t]*$/gm;
  for (const m of linkMap.matchAll(re)) {
    const [, name, rawAddr, rawSize, obj] = m;
    if (Object.hasOwn(layout, name)) {
      mapped.push([name, Number.parseInt(rawAddr, 16), Number.parseInt(rawSize, 16), obj]);
    }
  }
  const expected: MappedRow[] = Object.entries(layout).map(([n, [a, z]]) => [
    n,
    a,
    z,
    owners[n],
  ]);
  const sortedMapped = [...mapped].sort(compareMapped);
  const sortedExpected = [...expected].sort(compareMapped);
  requireOk(
    sortedMapped.length === sortedExpected.length &&
      sortedMapped.every(
        (row, i) =>
          row[0] === sortedExpected[i][0] &&
          row[1] === sortedExpected[i][1] &&
          row[2] === sortedExpected[i][2] &&
          row[3] === sortedExpected[i][3],
      ),
    "wrong callsign object map contribution",
  );
  for (const [name, section] of Object.entries(parts)) {
    const [addr, size, sha] = layout[name];
    requireOk(
      section.address === addr &&
        section.data.length === size &&
        digest(section.data) === sha,
      `wrong fixed linked bytes: ${name}`,
    );
    const isData = owners[name] === "tiles.o";
    requireOk(
      section.flags.has("READONLY") &&
        section.flags.has("CODE") !== isData &&
        section.flags.has("DATA") === isData,
      "wrong display section type",
    );
  }
  return mapped;
}

export function build(
  t: string,
  bindir: string,
  docker: string | null | undefined,
): { parts: Record<string, Section>; report: Record<string, unknown> } {
  const root = join(t, "source");
  const hashes: Record<string, string> = {};
  for (const relPath of [...Object.values(UNITS), ...HEADERS, LINKER]) {
    const data = readFileSync(join(ROOT, relPath));
    const dest = join(root, relPath);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, data);
    hashes[relPath] = digest(data);
  }
  const objects: Record<string, string> = {};
  for (const [obj, relPath] of Object.entries(UNITS)) {
    compileC(relPath, join(t, obj), bindir, docker, {
      root,
      headers: HEADERS,
      defines: ["PANEL_SPLASH_CALLSIGN"],
    });
    objects[obj] = digest(readFileSync(join(t, obj)));
  }
  runChecked(
    [
      join(bindir, "h8300-elf-ld"),
      "-m",
      "h8300sxelf",
      "--relax",
      "-Map",
      "callsign.map",
      "-T",
      join(root, LINKER),
      "-o",
      "callsign.elf",
      ...Object.keys(UNITS),
    ],
    { cwd: t },
  );
  const parts = sections(bindir, join(t, "callsign.elf"));
  const mapped = checkMap(parts, readFileSync(join(t, "callsign.map"), "utf8"));
  requireOk(
    Object.entries(hashes).every(([k, v]) => digest(readFileSync(join(root, k))) === v) &&
      Object.entries(objects).every(([k, v]) => digest(readFileSync(join(t, k))) === v),
    "callsign input changed during link",
  );
  return {
    parts,
    report: {
      sources: hashes,
      objects,
      defines: ["PANEL_SPLASH_CALLSIGN"],
      linker_script: LINKER,
      link_map_sections: mapped,
    },
  };
}

function encodeBigEndian(value: number, width: number): Buffer {
  const buf = Buffer.alloc(width);
  for (let i = width - 1; i >= 0; i--) {
    buf[i] = value & 0xff;
    value >>>= 8;
  }
  return buf;
}

/**
 * Check the known consumers and extent of the data being represented.
 *
 * The only 24/32-bit literal anywhere in stock pointing inside the old tile
 * is the off descriptor. The other 16-bit sequence straddles instructions.
 * This isn't a proof about every possible computed pointer on a radio.
 */
export function auditAssets(image: Uint8Array): Record<string, unknown> {
  const buf = Buffer.from(image.buffer, image.byteOffset, image.byteLength);
  const descriptors = [0x1fca, 0x1fd6].map(a => [
    buf.readUInt8(a),
    buf.readUInt8(a + 1),
    buf.readUInt32BE(a + 2),
    buf.readUInt32BE(a + 6),
    buf.readUInt8(a + 10),
    buf.readUInt8(a + 11),
  ]);
  const expectedDescriptors = [0x9f46, OFF_TILE].map(s => [2, 6, 0xff2776, s, 41, 8]);
  requireOk(
    descriptors.length === expectedDescriptors.length &&
      descriptors.every((d, i) => d.every((v, j) => v === expectedDescriptors[i][j])),
    "wrong registered indicator descriptor",
  );
  const blank = buf.subarray(OFF_TILE, OFF_END);
  const allZero = (slice: Buffer): boolean => slice.every(b => b === 0);
  const range98to103 = Buffer.from([98, 99, 100, 101, 102, 103]);
  requireOk(
    blank.length === 41 &&
      allZero(blank) &&
      buf.subarray(0x9f46, 0x9f46 + 41).every(b => b !== 0) &&
      buf.subarray(0x5c42 + 0x82, 0x5c42 + 0x88).equals(range98to103) &&
      FONT_VIEW === 0x6262 + 7 * 98 &&
      allZero(buf.subarray(FONT_VIEW, FONT_VIEW + 42)),
    "blank indicator is not represented inside the mapped wide font",
  );
  const checks: Array<[number, Array<[number, number]>]> = [
    [2, [[0x1fde, OFF_TILE], [0x4c49, 0x9f73]]],
    [3, [[0x1fdd, OFF_TILE]]],
    [4, [[0x1fdc, OFF_TILE]]],
  ];
  for (const [width, wanted] of checks) {
    const hits: Array<[number, number]> = [];
    for (let value = OFF_TILE; value < OFF_END; value++) {
      const needle = encodeBigEndian(value, width);
      let pos = 0;
      while (pos <= buf.length - width) {
        const idx = buf.indexOf(needle, pos);
        if (idx === -1) break;
        hits.push([idx, value]);
        pos = idx + width;
      }
    }
    hits.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    requireOk(
      hits.length === wanted.length &&
        hits.every(([pos, val], i) => pos === wanted[i][0] && val === wanted[i][1]),
      "unexpected reference to the indicator data",
    );
  }
  return {
    off_tile_columns: 41,
    font_view: [FONT_VIEW, FONT_VIEW + 41],
    font_indices: [98, 103],
    off_referenced_by: 0x1fdc,
    off_and_view_sha256: digest(blank),
  };
}
