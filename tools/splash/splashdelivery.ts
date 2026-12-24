/** Private no-clobber delivery of the complete, pinned PANEL pair only. */

import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { privateOutputPath, renameDirectory } from "../localfiles.ts";
import { privateParent } from "../private-output.ts";
import * as baseline from "./splashbaseline.ts";
import * as callsign from "./splashcallsign.ts";
import { digest } from "./splashproof.ts";

export { baseline, privateParent, renameDirectory };

export const HASHES: Record<string, readonly [string, string]> = {
  baseline: [baseline.DECODED, baseline.PACKED],
  callsign: [callsign.DECODED, callsign.PACKED],
};

export function destination(path: string): string {
  return privateOutputPath(path);
}

function writeExclusivePrivate(path: string, data: Uint8Array): void {
  const fd = openSync(
    path,
    fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
    0o600,
  );
  try {
    let written = 0;
    while (written < data.length) {
      written += writeSync(fd, data, written, data.length - written);
    }
  } finally {
    closeSync(fd);
  }
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function stringifySortedJson(value: unknown): string {
  return `${JSON.stringify(sortKeysDeep(value), null, 2)}\n`;
}

function listFilesRelative(rootDir: string, currentDir = rootDir): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRelative(rootDir, full));
    } else if (entry.isFile() || statSync(full).isFile()) {
      results.push(relative(rootDir, full).replaceAll("\\", "/"));
    }
  }
  return results;
}

export interface ReceiptVariant {
  decoded_sha256: string;
  sfl_sha256: string;
  installed_event_records: number;
  [key: string]: unknown;
}

export interface ReceiptBuild {
  variants: Record<string, ReceiptVariant>;
  [key: string]: unknown;
}

export interface DeliveryReceipt {
  two_fresh_builds?: boolean;
  builds?: ReceiptBuild[];
  [key: string]: unknown;
}

export interface DeliverOptions {
  hashes?: Record<string, readonly [string, string]>;
  renameFn?: (parentDir: string, sourceRel: string, targetName: string) => void;
}

export function deliver(
  path: string,
  files: Record<string, string>,
  receipt: DeliveryReceipt,
  options: DeliverOptions = {},
): string {
  const hashes = options.hashes ?? HASHES;
  const renameFn = options.renameFn ?? ((parent, src, dst) => renameDirectory(parent, src, dst));
  const out = destination(path);
  const hashKeys = Object.keys(hashes);
  const fileKeys = Object.keys(files);
  const builds = receipt.builds;
  if (
    fileKeys.length !== hashKeys.length ||
    !fileKeys.every(k => Object.hasOwn(hashes, k)) ||
    !receipt.two_fresh_builds ||
    !Array.isArray(builds) ||
    builds.length !== 2
  ) {
    throw new Error("cannot deliver a partial or unverified pair");
  }
  for (const build of builds) {
    const variantKeys = Object.keys(build.variants ?? {});
    if (
      variantKeys.length !== hashKeys.length ||
      !variantKeys.every(k => Object.hasOwn(hashes, k))
    ) {
      throw new Error("receipt lacks one variant");
    }
    for (const [name, pair] of Object.entries(hashes)) {
      const entry = build.variants[name];
      if (
        entry.decoded_sha256 !== pair[0] ||
        entry.sfl_sha256 !== pair[1] ||
        entry.installed_event_records !== 364
      ) {
        throw new Error("receipt does not verify both installed updates");
      }
    }
  }

  // Stage on the target filesystem, with private permissions, and make the
  // populated directory visible only after hashing the copies AND the receipt.
  const parentDir = dirname(out);
  const work = mkdtempSync(join(parentDir, ".ft891-display-"));
  try {
    chmodSync(work, 0o700);
    const stage = join(work, "ready");
    mkdirSync(stage, { mode: 0o700 });
    for (const [name, [, sha]] of Object.entries(hashes)) {
      const folder = join(stage, name);
      mkdirSync(folder, { mode: 0o700 });
      const data = readFileSync(files[name]);
      if (digest(data) !== sha) {
        throw new Error(`${name} update changed before delivery`);
      }
      const dst = join(folder, baseline.FILENAME);
      writeExclusivePrivate(dst, data);
      if (digest(readFileSync(dst)) !== sha) {
        throw new Error("private output copy mismatch");
      }
    }
    const body = Buffer.from(stringifySortedJson(receipt), "utf8");
    const note = join(stage, "receipt.json");
    writeExclusivePrivate(note, body);
    const actualFiles = new Set(listFilesRelative(stage));
    const expectedFiles = new Set([
      "receipt.json",
      ...hashKeys.map(v => `${v}/${baseline.FILENAME}`),
    ]);
    if (
      !readFileSync(note).equals(body) ||
      actualFiles.size !== expectedFiles.size ||
      ![...expectedFiles].every(f => actualFiles.has(f))
    ) {
      throw new Error("incomplete staged delivery");
    }
    destination(out);
    renameFn(parentDir, relative(parentDir, stage).replaceAll("\\", "/"), basename(out));
    return digest(body);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
