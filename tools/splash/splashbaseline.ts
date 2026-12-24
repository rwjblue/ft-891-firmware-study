/**
 * Rebuild only the three original-size PANEL 01-01 display spans, with stock behavior.
 *
 * No external objects, patch descriptions, destinations, alternate addresses, or
 * hardware interfaces. All wrapper work takes place in the private CPU scratch.
 */

import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadStockProfile } from "../firmware-map.ts";
import { compileC, ROOT, runChecked } from "../h8cc.ts";
import * as splashcallsign from "./splashcallsign.ts";
import { type LayoutSpec } from "./splashcallsign.ts";
import { measure } from "./splashmeasure.ts";
import { digest, sections, type Section } from "./splashproof.ts";

// Original entry, exact size, and expected *relocated* baseline C. Nothing
// outside these functions may change, including their two stock callers.
export const LAYOUT: LayoutSpec = {
  ".panel_logo": [
    0x219c,
    40,
    "ab2398a57fad50a3d07935129c0cd02efcd2c36967f88f5e5f05f83f40e0f3ef",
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
};

export const UNIT = "c/panel_boot_h8.c";
export const HEADER = "c/panel_splash.h";
export const LINKER = "c/panel_boot_h8.x";
export const FILENAME = "AH065_P_V0101.SFL";
export const DECODED = "8ed905896709beaaf9071207400e406d35ef091f039203b28d6d81d7c4de962a";
export const PACKED = "454a2de8595a57842e9e68d9134e52cb7287764e13c11f18f93ff56e3d40f549";

const META_RE = /\[([^\]\r\n]+)\][ \t]+([^\r\n]*?)[ \t]+\*\*\r?$/gm;
const CHECKSUM_RE = /(\[CHECK SUM\][ \t]+)([0-9A-F]{8})(\(00000-5FFFF\))/;

function must(ok: boolean, msg: string): void {
  if (!ok) throw new Error(msg);
}

export interface PanelProfile {
  board: string;
  version: string;
  name: string;
  bytes: number;
  sha256: string;
  decoded_bytes: number;
  decoded_sha256: string;
}

export function panelProfile(profile?: Record<string, unknown>): PanelProfile {
  const source = profile ?? loadStockProfile(ROOT);
  const components = (source.component as PanelProfile[] | undefined) ?? [];
  const matches = components.filter(c => c.board === "PANEL");
  must(matches.length === 1, "wrong board/revision for bounded baseline");
  const panel = matches[0];
  must(
    panel.name === FILENAME && panel.version === "01-01",
    "wrong board/revision for bounded baseline",
  );
  return panel;
}

export function build(
  t: string,
  bindir: string,
  docker: string | null | undefined,
): { parts: Record<string, Section>; report: Record<string, unknown> } {
  const snapshot = join(t, "source");
  const sources: Record<string, string> = {};
  for (const relPath of [UNIT, HEADER, LINKER]) {
    const data = readFileSync(join(ROOT, relPath));
    const dest = join(snapshot, relPath);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, data);
    sources[relPath] = digest(data);
  }
  const gcc: string[] = docker
    ? [
        "docker",
        "run",
        "--pull=never",
        "--rm",
        "--network",
        "none",
        "--read-only",
        docker,
        "h8300-linux-gnu-gcc",
        "-dumpfullversion",
      ]
    : ["h8300-linux-gnu-gcc", "-dumpfullversion"];
  const version = runChecked(gcc).toString("utf8").trim();
  must(version === "16.2.1", "bounded baseline requires H8 GCC 16.2.1");

  const obj = join(t, "boot.o");
  compileC(UNIT, obj, bindir, docker, { root: snapshot, headers: [HEADER] });
  const objHash = digest(readFileSync(obj));
  const linker = join(bindir, "h8300-elf-ld");
  runChecked(
    [
      linker,
      "-m",
      "h8300sxelf",
      "--relax",
      "-Map",
      "boot.map",
      "-T",
      join(snapshot, LINKER),
      "-o",
      "boot.elf",
      "boot.o",
    ],
    { cwd: t },
  );
  must(digest(readFileSync(obj)) === objHash, "bounded object changed during link");

  const elf = join(t, "boot.elf");
  const parts = sections(bindir, elf);
  const linkMap = readFileSync(join(t, "boot.map"), "utf8");
  const mapped: Array<[string, number, number]> = [];
  const mapRe = /^[ \t]+(\.\S+)[ \t]+(0x[\da-f]+)[ \t]+(0x[\da-f]+)[ \t]+boot\.o[ \t]*$/gm;
  for (const m of linkMap.matchAll(mapRe)) {
    const [, n, a, z] = m;
    if (Object.hasOwn(LAYOUT, n)) {
      mapped.push([n, Number.parseInt(a, 16), Number.parseInt(z, 16)]);
    }
  }
  const cmpTuple = (x: [string, number, number], y: [string, number, number]) =>
    x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] - y[1] || x[2] - y[2];
  const sortedMapped = [...mapped].sort(cmpTuple);
  const expectedMapped = Object.entries(LAYOUT)
    .map(([n, [a, b]]): [string, number, number] => [n, a, b])
    .sort(cmpTuple);
  must(
    sortedMapped.length === expectedMapped.length &&
      sortedMapped.every(
        (r, i) =>
          r[0] === expectedMapped[i][0] &&
          r[1] === expectedMapped[i][1] &&
          r[2] === expectedMapped[i][2],
      ),
    "bounded C map disagrees with original function layout",
  );
  const partKeys = Object.keys(parts);
  const layoutKeys = Object.keys(LAYOUT);
  must(
    partKeys.length === layoutKeys.length && partKeys.every(k => Object.hasOwn(LAYOUT, k)),
    "unexpected loadable output in bounded C link",
  );
  for (const [name, [addr, size, sha]] of Object.entries(LAYOUT)) {
    const part = parts[name];
    must(
      part.address === addr && part.data.length === size && digest(part.data) === sha,
      `bounded baseline does not match fixed C build: ${name}`,
    );
  }
  return {
    parts,
    report: {
      sources,
      object_sha256: objHash,
      linker_script: LINKER,
      link_map_sections: mapped,
      gcc: version,
      binutils: runChecked([linker, "--version"]).toString("utf8").split(/\r?\n/)[0] ?? "",
      assembler:
        runChecked([join(bindir, "h8300-elf-as"), "--version"])
          .toString("utf8")
          .split(/\r?\n/)[0] ?? "",
    },
  };
}

export function bounds(
  layout: LayoutSpec,
  imageSize: number,
): Array<[number, number, string]> {
  const edges: Array<[number, number, string]> = Object.entries(layout)
    .map(([n, [off, size]]): [number, number, string] => [off, off + size, n])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
  let prior = 0;
  for (const [off, end] of edges) {
    must(
      prior <= off && off < end && end <= imageSize,
      "overlapping or out-of-range display extent",
    );
    prior = end;
  }
  return edges;
}

export interface InstalledRangeRecord {
  section: string;
  start: number;
  end: number;
  sha256: string;
  stock_sha256: string;
  bytes_different_from_stock: number;
}

export function validateImage(
  pristine: Uint8Array,
  decoded: Uint8Array,
  parts: Record<string, Section>,
  options: { callsign?: boolean; layout?: LayoutSpec } = {},
): InstalledRangeRecord[] {
  const callsign = options.callsign ?? false;
  const layout = options.layout ?? (callsign ? splashcallsign.LAYOUT : LAYOUT);
  const pristineBuf = Buffer.from(pristine.buffer, pristine.byteOffset, pristine.byteLength);
  const decodedBuf = Buffer.from(decoded.buffer, decoded.byteOffset, decoded.byteLength);
  const partKeys = Object.keys(parts);
  const layoutKeys = Object.keys(layout);
  must(
    pristineBuf.length === decodedBuf.length &&
      partKeys.length === layoutKeys.length &&
      partKeys.every(k => Object.hasOwn(layout, k)),
    "wrong bounded PANEL extent or length",
  );
  const records: InstalledRangeRecord[] = [];
  let cursor = 0;
  for (const [start, end, name] of bounds(layout, pristineBuf.length)) {
    const p = parts[name];
    must(
      pristineBuf.subarray(cursor, start).equals(decodedBuf.subarray(cursor, start)),
      "difference outside the three display spans",
    );
    const dataDigest = digest(p.data);
    must(
      p.address === start &&
        p.data.length === end - start &&
        dataDigest === layout[name][2] &&
        decodedBuf.subarray(start, end).equals(p.data),
      `finished PANEL differs from bounded C link: ${name}`,
    );
    const stockSlice = pristineBuf.subarray(start, end);
    let diffBytes = 0;
    for (let i = 0; i < p.data.length; i++) {
      if (p.data[i] !== stockSlice[i]) diffBytes++;
    }
    records.push({
      section: name,
      start,
      end,
      sha256: dataDigest,
      stock_sha256: digest(stockSlice),
      bytes_different_from_stock: diffBytes,
    });
    cursor = end;
  }
  must(
    pristineBuf.subarray(cursor).equals(decodedBuf.subarray(cursor)),
    "difference outside the three display spans",
  );
  return records;
}

const REQUIRED_HEADER_FIELDS = new Set([
  "FILENAME",
  "DATE",
  "CPU",
  "PRODUCT NAME",
  "FIRM Version",
  "R code",
  "CHECK SUM",
]);

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) >= 0x80) return false;
  }
  return true;
}

export function metadata(packed: Uint8Array): { header: Buffer; values: Record<string, string> } {
  const buf = Buffer.from(packed.buffer, packed.byteOffset, packed.byteLength);
  const prefix = buf.subarray(0, 2048);
  const sepIdx = prefix.indexOf(Buffer.from("\r\nVS", "ascii"));
  must(sepIdx !== -1, "unrecognized stock PANEL wrapper metadata");
  const header = Buffer.from(prefix.subarray(0, sepIdx));
  const headerLatin = header.toString("latin1");
  must(CHECKSUM_RE.test(headerLatin), "unrecognized stock PANEL wrapper metadata");
  const fields: Array<[string, string]> = [];
  const values: Record<string, string> = {};
  for (const m of headerLatin.matchAll(META_RE)) {
    const k = m[1];
    const v = m[2].trim();
    must(isAscii(k) && isAscii(v), "unexpected PANEL header field set");
    fields.push([k, v]);
    values[k] = v;
  }
  const valueKeys = Object.keys(values);
  must(
    fields.length === valueKeys.length &&
      valueKeys.length === REQUIRED_HEADER_FIELDS.size &&
      valueKeys.every(k => REQUIRED_HEADER_FIELDS.has(k)) &&
      values.FILENAME === FILENAME,
    "unexpected PANEL header field set",
  );
  return { header, values };
}

export interface PreparePanelOptions {
  callsign?: boolean;
  panelProfileFn?: () => PanelProfile;
  metadataFn?: (packed: Uint8Array) => { header: Buffer; values: Record<string, string> };
  buildFn?: (
    work: string,
    bindir: string,
    docker: string | null | undefined,
  ) => { parts: Record<string, Section>; report: Record<string, unknown> };
}

/** Encode one fixed source link in temporary storage. Never deliver it here. */
export function prepare(
  t: string,
  bindir: string,
  docker: string | null | undefined,
  pristine: Uint8Array,
  options: PreparePanelOptions = {},
): { audit: string; report: Record<string, unknown> } {
  const callsign = options.callsign ?? false;
  const layout = callsign ? splashcallsign.LAYOUT : LAYOUT;
  const board = (options.panelProfileFn ?? panelProfile)();
  const pristineBuf = Buffer.from(pristine.buffer, pristine.byteOffset, pristine.byteLength);
  must(
    pristineBuf.length === board.decoded_bytes &&
      digest(pristineBuf) === board.decoded_sha256,
    "baseline requires the exact stock PANEL image",
  );
  const work = join(t, callsign ? "bounded-callsign" : "bounded-baseline");
  mkdirSync(work, { mode: 0o700 });
  const packed = readFileSync(join(t, "panel.SFL"));
  must(digest(packed) === board.sha256, "expected the exact stock PANEL wrapper");
  const { header, values: meta } = (options.metadataFn ?? metadata)(packed);

  let parts: Record<string, Section>;
  let report: Record<string, unknown>;
  if (callsign) {
    const assets = splashcallsign.auditAssets(pristineBuf);
    ({ parts, report } = (options.buildFn ?? splashcallsign.build)(work, bindir, docker));
    report.data_ownership = assets;
  } else {
    ({ parts, report } = (options.buildFn ?? build)(work, bindir, docker));
  }

  const objects = callsign ? Object.keys(splashcallsign.UNITS) : ["boot.o"];
  const executable = Object.keys(layout).filter(
    n => !callsign || splashcallsign.OWNERS[n] !== "tiles.o",
  );
  report.source_bytes = measure(
    work,
    bindir,
    parts,
    objects,
    join(work, "source", report.linker_script as string),
    executable,
  );

  // Compose from fixed function contributions, not a user-provided patch.
  const pieces: Buffer[] = [];
  let cursor = 0;
  for (const [start, end, name] of bounds(layout, pristineBuf.length)) {
    pieces.push(pristineBuf.subarray(cursor, start), parts[name].data);
    cursor = end;
  }
  pieces.push(pristineBuf.subarray(cursor));
  const image = Buffer.concat(pieces);
  validateImage(pristineBuf, image, parts, { callsign });

  const linkerImage = join(work, "link.bin");
  writeFileSync(linkerImage, image);
  const sfl = join(work, FILENAME);
  const decoder = join(t, "decoder");

  const codec = (...args: string[]) => {
    const proc = spawnSync(decoder, args, { timeout: 20_000 });
    must(!proc.error && proc.status === 0, `offline PANEL ${args[0]} failed`);
  };

  codec(
    "encode",
    "-in",
    linkerImage,
    "-out",
    sfl,
    "-firm",
    meta["FIRM Version"],
    "-rcode",
    meta["R code"],
    "-date",
    meta.DATE,
  );
  unlinkSync(linkerImage);
  const finished = readFileSync(sfl);
  const { header: outputHeader } = metadata(finished);
  let byteSum = 0;
  for (let i = 0; i < image.length; i++) byteSum += image[i];
  const sumHex = (byteSum >>> 0).toString(16).toUpperCase().padStart(8, "0");
  const expectedHeader = Buffer.from(
    header.toString("latin1").replace(CHECKSUM_RE, `$1${sumHex}$3`),
    "latin1",
  );
  must(
    outputHeader.equals(expectedHeader),
    "finished PANEL wrapper changed stock metadata",
  );

  const audit = join(work, "decoded");
  mkdirSync(audit, { mode: 0o700 });
  const decodedPath = join(audit, "panel.bin");
  must(
    lstatSync(decodedPath, { throwIfNoEntry: false }) === undefined,
    "unexpected preexisting decoded result",
  );
  codec("decode", "-in", sfl, "-out", decodedPath);
  const data = readFileSync(decodedPath);
  report.installed_ranges = validateImage(pristineBuf, data, parts, { callsign });
  report.decoded_sha256 = digest(data);
  report.sfl_sha256 = digest(finished);
  report.stock_panel_sha256 = board.decoded_sha256;
  report.stock_sfl_sha256 = board.sha256;
  const expectedPair = callsign
    ? [splashcallsign.DECODED, splashcallsign.PACKED]
    : [DECODED, PACKED];
  must(
    report.decoded_sha256 === expectedPair[0] && report.sfl_sha256 === expectedPair[1],
    "complete bounded display fingerprints differ",
  );
  report.metadata_preserved_except_checksum = true;
  report.wrapper_fields = meta;
  report.wrapper_name = FILENAME;
  return { audit, report };
}
