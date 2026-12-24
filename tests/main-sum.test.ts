/** Synthetic tests for the local YFSW023 arithmetic audit. */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import * as audit from "../tools/check-main-sum.ts";

function buildZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

function sumBytes(buf: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < buf.length; i++) total += buf[i];
  return total;
}

test("issue 190 MAIN sum and compensating byte changes", () => {
  const image = Buffer.alloc(0x60000);
  image.writeUInt32BE(0x7c8, 0);
  const diff = 0x03f60950 - sumBytes(image);
  const n = Math.floor(diff / 255);
  const remainder = diff % 255;
  image.fill(255, 4, 4 + n);
  image[4 + n] = remainder;
  assert.deepEqual(
    audit.mcuSums(image, 0x60000, 0x01fe0000, "MAIN"),
    [0x03f60950, 0x05f40950],
  );
  // Neither number is proof of a byte match.
  image[4] -= 1;
  image[image.length - 1] += 1;
  assert.deepEqual(
    audit.mcuSums(image, 0x60000, 0x01fe0000, "MAIN"),
    [0x03f60950, 0x05f40950],
  );
  for (const bad of [
    image.subarray(0, image.length - 1),
    Buffer.concat([image, Buffer.alloc(0x20000)]),
    Buffer.alloc(image.length),
  ]) {
    assert.throws(() => audit.mcuSums(bad, 0x60000, 0x01fe0000, "MAIN"), /MAIN/);
  }
});

test("panel PC prediction and reset-vector separation", () => {
  // Synthetic aggregate, not a reported PANEL total.
  const image = Buffer.alloc(0x60000);
  image.writeUInt32BE(0x10f6, 0);
  const diff = 0x056805cc - sumBytes(image);
  const n = Math.floor(diff / 255);
  const remainder = diff % 255;
  image.fill(255, 4, 4 + n);
  image[4 + n] = remainder;
  assert.deepEqual(
    audit.mcuSums(image, 0x60000, 0x01fe0000, "PANEL"),
    [0x056805cc, 0x076605cc],
  );
  assert.throws(() => audit.mcuSums(image, 0x60000, 0x01fe0000, "MAIN"), /MAIN/);
  image.writeUInt32BE(0x7c8, 0);
  assert.throws(() => audit.mcuSums(image, 0x60000, 0x01fe0000, "PANEL"), /PANEL/);
});

test("offsets require both ZIP and updater fingerprints", async t => {
  // Deliberately different parameters: the result must come from the file.
  const fake = Buffer.alloc(0x90000);
  fake.writeUInt32LE(12345, 0x8e6f0);
  fake.writeUInt32LE(0x12345678, 0x8e705);
  const tmp = mkdtempSync(join(tmpdir(), "ft891-main-sum-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const path = join(tmp, "fixture.zip");
  writeFileSync(path, buildZip([{ name: "folder/YFSW023.exe", data: fake }]));

  await assert.rejects(() => audit.pcSumParameters(path), /factory ZIP/);
  const data = readFileSync(path);
  const ref = {
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
  await assert.rejects(
    () => audit.pcSumParameters(path, { profile: { archive: ref } }),
    /unrecognized updater/,
  );
  const digest = createHash("sha256").update(fake).digest("hex");
  assert.deepEqual(
    await audit.pcSumParameters(path, { profile: { archive: ref }, updaterSha256: digest }),
    [12345, 0x12345678],
  );
});
