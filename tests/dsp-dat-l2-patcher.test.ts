import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DSP_DAT_MAX_SIZE,
  DSP_L2_BASE,
  applyDspPatchStack,
  parseDspBootTable,
  serializeDspBootTable,
  sha256Hex,
  validatePatchStackMetadata,
} from "../site/web/patcher.js";

function hexOf(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function makeSyntheticStockDsp(): Uint8Array {
  const sec0 = new Uint8Array(32);
  for (let i = 0; i < sec0.length; i++) sec0[i] = (0x10 + i) & 0xff;
  const sec1 = new Uint8Array(64);
  for (let i = 0; i < sec1.length; i++) sec1[i] = (0x40 + i) & 0xff;
  return serializeDspBootTable(0x11802200, [
    { address: 0x11802000, data: sec0 },
    { address: 0x11802200, data: sec1 },
  ]);
}

function decodeToL2Map(dat: Uint8Array): Map<number, number> {
  const table = parseDspBootTable(dat);
  const map = new Map<number, number>();
  for (const sec of table.sections) {
    for (let i = 0; i < sec.data.length; i++) {
      map.set(sec.address + i, sec.data[i]);
    }
  }
  return map;
}

/**
 * Construct an unmodified legacy `format: "dat"` patch (like ft891_scope.patch.json)
 * by editing raw `.dat` file offsets: hook bytes inside sec1, append a new cave section,
 * and rewrite the 12-byte `[length, checksum, entry]` header.
 */
function makeLegacyDatPatch(
  stockDsp: Uint8Array,
  {
    id = "legacy-scope",
    hookVa = 0x11802210,
    hookBytes = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]),
    caveVa = 0x11834e00,
    caveBytes = new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88]),
  } = {},
) {
  const stockTable = parseDspBootTable(stockDsp);
  const sec1 = stockTable.sections.find((s) => hookVa >= s.address && hookVa + hookBytes.length <= s.end);
  assert.ok(sec1, "hookVa must lie inside a stock section");
  const patchedSections = stockTable.sections.map((s) => ({
    address: s.address,
    data: new Uint8Array(s.data),
  }));
  const targetSec = patchedSections.find((s) => s.address === sec1.address)!;
  targetSec.data.set(hookBytes, hookVa - sec1.address);
  patchedSections.push({ address: caveVa, data: new Uint8Array(caveBytes) });

  const targetDat = serializeDspBootTable(stockTable.entryPoint, patchedSections);
  const hookFileOff = sec1.fileOffset + (hookVa - sec1.address);
  const oldTermOff = stockDsp.length - 4;
  return {
    patch: {
      id,
      name: `Legacy ${id}`,
      version: "1.0.0",
      targets: {
        dsp: {
          format: "dat",
          base_size: stockDsp.length,
          result_size: targetDat.length,
          regions: [
            // Updated length + checksum header (offsets 0..7)
            { offset: "0x0", hex: hexOf(targetDat.subarray(0, 8)), expect: hexOf(stockDsp.subarray(0, 8)) },
            // Hook inside sec1
            {
              offset: `0x${hookFileOff.toString(16)}`,
              hex: hexOf(hookBytes),
              expect: hexOf(stockDsp.subarray(hookFileOff, hookFileOff + hookBytes.length)),
            },
            // Replace old terminator with new section + trailing terminator
            {
              offset: `0x${oldTermOff.toString(16)}`,
              hex: hexOf(targetDat.subarray(oldTermOff)),
            },
          ],
        },
      },
    },
    expectedSoloDat: targetDat,
  };
}

describe("DSP dat-l2 patcher and legacy dat lifting", () => {
  it("applies a solo dat-l2 patch with sections, L2-VA regions, fresh header, and round-trip check", async () => {
    const stockDsp = makeSyntheticStockDsp();
    const baseSha = await sha256Hex(stockDsp);
    const datL2Patch = {
      id: "dsp-idle-test",
      name: "DSP Idle Test",
      version: "0.1.0",
      hardware_guard: { codec: "CS4270", compatible_versions: ["02-05"] },
      allocations: {
        dsp_l2_cave: [{ start: "0x11834d24", size: 16 }],
        dsp_l2_ram: [{ start: "0x11834f00", size: 8 }],
      },
      targets: {
        dsp: {
          format: "dat-l2",
          base_size: stockDsp.length,
          base_sha256: baseSha,
          sections: [{ address: "0x11834d24", hex: "00e0010000000000e200180000a00000" }],
          regions: [{ offset: "0x11802204", hex: "deadbeef", expect: "44454647" }],
        },
      },
    };

    const res = await applyDspPatchStack(stockDsp, [datL2Patch]);
    assert.equal(res.modified, true);
    assert.deepEqual(
      res.appliedPatches.map((p) => p.id),
      ["dsp-idle-test"],
    );
    const parsed = parseDspBootTable(res.dspBytes);
    assert.equal(parsed.sections.length, 3);
    assert.equal(parsed.entryPoint, 0x11802200);
    const l2 = decodeToL2Map(res.dspBytes);
    assert.equal(l2.get(0x11802204), 0xde);
    assert.equal(l2.get(0x11802207), 0xef);
    assert.equal(l2.get(0x11834d24), 0x00);
    assert.equal(l2.get(0x11834d25), 0xe0);
  });

  it("stacks dat-l2 with unmodified legacy format:dat in BOTH orders with identical L2 output", async () => {
    const stockDsp = makeSyntheticStockDsp();
    const { patch: legacyPatch, expectedSoloDat } = makeLegacyDatPatch(stockDsp);

    // Solo legacy patch round-trips byte-for-byte identically to original legacy output
    const soloLegacy = await applyDspPatchStack(stockDsp, [legacyPatch]);
    assert.deepEqual(soloLegacy.dspBytes, expectedSoloDat);

    const datL2Patch = {
      id: "dsp-idle-test",
      name: "DSP Idle Test",
      version: "0.1.0",
      hardware_guard: { codec: "CS4270", compatible_versions: ["02-05"] },
      targets: {
        dsp: {
          format: "dat-l2",
          base_size: stockDsp.length,
          sections: [{ address: "0x11834d24", hex: "0102030405060708" }],
          regions: [{ offset: "0x11802204", hex: "cafebabe" }],
        },
      },
    };

    const orderA = await applyDspPatchStack(stockDsp, [datL2Patch, legacyPatch]);
    const orderB = await applyDspPatchStack(stockDsp, [legacyPatch, datL2Patch]);

    const l2A = decodeToL2Map(orderA.dspBytes);
    const l2B = decodeToL2Map(orderB.dspBytes);
    assert.deepEqual(l2A, l2B);
    // Both hooks and both caves are present
    assert.equal(l2A.get(0x11802204), 0xca);
    assert.equal(l2A.get(0x11802210), 0xaa);
    assert.equal(l2A.get(0x11834d24), 0x01);
    assert.equal(l2A.get(0x11834e00), 0x11);
    // Both re-serialized images pass strict boot-table validation
    assert.equal(parseDspBootTable(orderA.dspBytes).sections.length, 4);
    assert.equal(parseDspBootTable(orderB.dspBytes).sections.length, 4);
  });

  it("rejects L2 hook overlaps and L2 cave section overlaps across dat-l2 and legacy dat patches", async () => {
    const stockDsp = makeSyntheticStockDsp();
    const { patch: legacyPatch } = makeLegacyDatPatch(stockDsp, {
      hookVa: 0x11802210,
      caveVa: 0x11834e00,
    });

    // Overlapping hook byte in L2 (0x11802212 overlaps legacy 0x11802210..0x11802213)
    const hookClash = {
      id: "hook-clash",
      targets: {
        dsp: {
          format: "dat-l2",
          regions: [{ offset: "0x11802212", hex: "11223344" }],
        },
      },
    };
    await assert.rejects(() => applyDspPatchStack(stockDsp, [legacyPatch, hookClash]), /L2 byte collision/);
    await assert.rejects(() => applyDspPatchStack(stockDsp, [hookClash, legacyPatch]), /L2 byte collision/);

    // Overlapping cave section in L2 (0x11834e04 overlaps legacy 0x11834e00..0x11834e07)
    const caveClash = {
      id: "cave-clash",
      targets: {
        dsp: {
          format: "dat-l2",
          sections: [{ address: "0x11834e04", hex: "99887766" }],
        },
      },
    };
    await assert.rejects(() => applyDspPatchStack(stockDsp, [legacyPatch, caveClash]), /L2 byte collision/);
    await assert.rejects(() => applyDspPatchStack(stockDsp, [caveClash, legacyPatch]), /L2 byte collision/);

    // Overlapping new section with existing loaded stock section
    const stockOverlap = {
      id: "stock-overlap",
      targets: {
        dsp: {
          format: "dat-l2",
          sections: [{ address: "0x11802200", hex: "01020304" }],
        },
      },
    };
    await assert.rejects(() => applyDspPatchStack(stockDsp, [stockOverlap]), /overlaps loaded stock L2 section/);
  });

  it("enforces the 192 KiB (0x30000) 3-sector flash ceiling", async () => {
    const stockDsp = makeSyntheticStockDsp();
    // Exact ceiling passes: stockDsp is 128 B; adding a section of (DSP_DAT_MAX_SIZE - stockDsp.length - 8) B hits 0x30000 exactly
    const maxPayloadBytes = DSP_DAT_MAX_SIZE - stockDsp.length - 8;
    const exactFit = {
      id: "exact-192k",
      targets: {
        dsp: {
          format: "dat-l2",
          sections: [{ address: `0x${(DSP_L2_BASE + 0x10000).toString(16)}`, hex: "aa".repeat(maxPayloadBytes) }],
        },
      },
    };
    const ok = await applyDspPatchStack(stockDsp, [exactFit]);
    assert.equal(ok.dspBytes.length, DSP_DAT_MAX_SIZE);

    // 4 bytes over ceiling MUST fail
    const tooBig = {
      id: "over-192k",
      targets: {
        dsp: {
          format: "dat-l2",
          sections: [{ address: `0x${(DSP_L2_BASE + 0x10000).toString(16)}`, hex: "aa".repeat(maxPayloadBytes + 4) }],
        },
      },
    };
    await assert.rejects(() => applyDspPatchStack(stockDsp, [tooBig]), /192 KiB.*ceiling/);
  });

  it("detects dsp_l2_ram and dsp_l2_cave allocation bucket overlaps in metadata validation", () => {
    assert.throws(
      () =>
        validatePatchStackMetadata([
          { id: "p1", allocations: { dsp_l2_cave: [{ start: "0x11834d24", size: 64 }] } },
          { id: "p2", allocations: { dsp_l2_cave: [{ start: "0x11834d50", size: 32 }] } },
        ]),
      /allocations\.dsp_l2_cave .* overlaps p1/,
    );
    assert.throws(
      () =>
        validatePatchStackMetadata([
          { id: "p1", allocations: { dsp_l2_ram: [{ start: "0x11835f00", size: 16 }] } },
          { id: "p2", allocations: { dsp_l2_ram: [{ start: "0x11835f08", size: 16 }] } },
        ]),
      /allocations\.dsp_l2_ram .* overlaps p1/,
    );
    // Cross-bucket dsp_l2_ram vs dsp_l2_cave overlap in physical L2 RAM must also fail
    assert.throws(
      () =>
        validatePatchStackMetadata([
          { id: "p1", allocations: { dsp_l2_ram: [{ start: "0x11834000", size: 64 }] } },
          { id: "p2", allocations: { dsp_l2_cave: [{ start: "0x11834000", size: 16 }] } },
        ]),
      /allocations\.dsp_l2_cave .* overlaps p1 \(dsp_l2_ram\)/,
    );
    // Non-overlapping dsp_l2_ram and dsp_l2_cave claims pass
    validatePatchStackMetadata([
      { id: "p1", allocations: { dsp_l2_cave: [{ start: "0x11834d24", size: 64 }], dsp_l2_ram: [{ start: "0x11835f00", size: 16 }] } },
      { id: "p2", allocations: { dsp_l2_cave: [{ start: "0x11834d64", size: 64 }], dsp_l2_ram: [{ start: "0x11835f10", size: 16 }] } },
    ]);
  });

  it("identifies unlabelled bandupdown v2.0 and v3.0 without misidentifying keyhook-chain v1.2", () => {
    const keyhookV12 = {
      id: "keyhook-chain",
      name: "FT-891 Front-Panel Key-Hook Chain",
      targets: { main: { regions: [{ offset: "0xce82", hex: "5a02f480" }, { offset: "0x2f480", hex: "5e00d014" }] } },
    };
    const bandKey = { id: "band-key", conflicts: ["bandupdown"], targets: { main: { regions: [] } } };
    const bandupdownV2 = {
      name: "Custom bandupdown v2 build",
      requires: ["keyhook-chain"],
      targets: { main: { regions: [{ offset: "0x2f7f0", hex: "0002f480" }, { offset: "0x2f480", hex: "5470" }] } },
    };
    const bandupdownV3 = {
      name: "Custom bandupdown v3 build",
      requires: ["keyhook-chain"],
      targets: { main: { regions: [{ offset: "0x2f7f0", hex: "0002f380" }, { offset: "0x2f380", hex: "5470" }] } },
    };

    // Both v2.0 (0x2f480) and v3.0 (0x2f380) are recognized as bandupdown and rejected alongside band-key.
    assert.throws(() => validatePatchStackMetadata([keyhookV12, bandupdownV2, bandKey]), /conflict/i);
    assert.throws(() => validatePatchStackMetadata([keyhookV12, bandupdownV3, bandKey]), /conflict/i);

    // keyhook-chain v1.2 (0x2f480 + 0xce82, no 0x2f7f0) is NOT misidentified as bandupdown.
    validatePatchStackMetadata([keyhookV12, bandKey]);
    validatePatchStackMetadata([keyhookV12, bandupdownV2]);
    validatePatchStackMetadata([keyhookV12, bandupdownV3]);
  });

  it("claims unchanged bytes within explicit legacy write spans when checking L2 collisions", async () => {
    const stockDsp = makeSyntheticStockDsp();
    const stockL2 = decodeToL2Map(stockDsp);
    // Legacy region writes 4 bytes at 0x11802210 where byte +1 equals stock
    const hookBytes = new Uint8Array([
      (stockL2.get(0x11802210)! ^ 0x01) & 0xff,
      stockL2.get(0x11802211)!,
      stockL2.get(0x11802212)!,
      stockL2.get(0x11802213)!,
    ]);
    const { patch: legacyPatch } = makeLegacyDatPatch(stockDsp, {
      hookVa: 0x11802210,
      hookBytes,
      caveVa: 0x11834e00,
    });
    const datL2Overlap = {
      id: "overlap-unchanged-byte",
      targets: {
        dsp: {
          format: "dat-l2",
          regions: [{ offset: "0x11802211", hex: "ff" }],
        },
      },
    };
    await assert.rejects(() => applyDspPatchStack(stockDsp, [legacyPatch, datL2Overlap]), /L2 byte collision/);
    await assert.rejects(() => applyDspPatchStack(stockDsp, [datL2Overlap, legacyPatch]), /L2 byte collision/);

    // Overlapping regions within a single legacy dat patch must also be rejected when stacked with dat-l2
    const overlappingLegacy = structuredClone(legacyPatch);
    overlappingLegacy.targets.dsp.regions.push({
      offset: overlappingLegacy.targets.dsp.regions[1].offset,
      hex: "ffffffff",
    });
    const disjointDatL2 = {
      id: "disjoint-l2",
      targets: {
        dsp: {
          format: "dat-l2",
          sections: [{ address: "0x11834d24", hex: "01020304" }],
        },
      },
    };
    await assert.rejects(
      () => applyDspPatchStack(stockDsp, [overlappingLegacy, disjointDatL2]),
      /byte collision/,
    );
  });

  it("rejects l2_unloaded_low [0x11800000, 0x11802000) writes for dat-l2 sections and regions", async () => {
    const stockDsp = makeSyntheticStockDsp();

    const lowSection = {
      id: "low-section",
      targets: {
        dsp: {
          format: "dat-l2",
          sections: [{ address: "0x11801000", hex: "01020304" }],
        },
      },
    };
    await assert.rejects(() => applyDspPatchStack(stockDsp, [lowSection]), /l2_unloaded_low/);

    const lowRegion = {
      id: "low-region",
      targets: {
        dsp: {
          format: "dat-l2",
          regions: [{ offset: "0x11801ffc", hex: "deadbeef" }],
        },
      },
    };
    await assert.rejects(() => applyDspPatchStack(stockDsp, [lowRegion]), /l2_unloaded_low/);
  });

  it("forbids dat-l2 patches from mutating entry_point and enforces canonical section/region keys", async () => {
    const stockDsp = makeSyntheticStockDsp();

    const mutateEntry = {
      id: "mutate-entry",
      targets: {
        dsp: {
          format: "dat-l2",
          entry_point: "0x11802204",
          sections: [{ address: "0x11834d24", hex: "01020304" }],
        },
      },
    };
    await assert.rejects(() => applyDspPatchStack(stockDsp, [mutateEntry]), /may not mutate entry_point/);

    // Matching stock entry_point is a no-op and allowed
    const matchingEntry = {
      id: "matching-entry",
      targets: {
        dsp: {
          format: "dat-l2",
          entry_point: "0x11802200",
          sections: [{ address: "0x11834d24", hex: "01020304" }],
        },
      },
    };
    const ok = await applyDspPatchStack(stockDsp, [matchingEntry]);
    assert.equal(parseDspBootTable(ok.dspBytes).entryPoint, 0x11802200);

    // Loose aliases (offset/data on sections, address/data on regions) must be rejected
    await assert.rejects(
      () =>
        applyDspPatchStack(stockDsp, [
          {
            id: "bad-sec-offset",
            targets: { dsp: { format: "dat-l2", sections: [{ offset: "0x11834d24", hex: "01020304" }] } },
          },
        ]),
      /sections\[0\]\.address: invalid offset/,
    );
    await assert.rejects(
      () =>
        applyDspPatchStack(stockDsp, [
          {
            id: "bad-sec-data",
            targets: { dsp: { format: "dat-l2", sections: [{ address: "0x11834d24", data: "01020304" }] } },
          },
        ]),
      /sections\[0\]\.hex: expected hex string/,
    );
    await assert.rejects(
      () =>
        applyDspPatchStack(stockDsp, [
          {
            id: "bad-reg-address",
            targets: { dsp: { format: "dat-l2", regions: [{ address: "0x11802204", hex: "deadbeef" }] } },
          },
        ]),
      /regions\[0\]\.offset: invalid offset/,
    );
    await assert.rejects(
      () =>
        applyDspPatchStack(stockDsp, [
          {
            id: "bad-reg-data",
            targets: { dsp: { format: "dat-l2", regions: [{ offset: "0x11802204", data: "deadbeef" }] } },
          },
        ]),
      /regions\[0\]\.hex: expected hex string/,
    );
  });

  it("supports audited trim_sections (prefix/interior) and rejects overlaps or entry_point trims", async () => {
    const stockDsp = makeSyntheticStockDsp();
    const stockTable = parseDspBootTable(stockDsp);
    const sec1 = stockTable.sections.find(
      (s) => !(s.address <= stockTable.entryPoint && stockTable.entryPoint < s.end) && s.size >= 16,
    )!;
    assert.ok(sec1);

    // 1. Prefix trim shrinks .dat by exact trimmed size without adding section headers.
    const prefixTrim = {
      id: "prefix-trim",
      targets: {
        dsp: {
          format: "dat-l2",
          trim_sections: [{ address: `0x${sec1.address.toString(16)}`, size: 8 }],
          sections: [{ address: "0x11834d24", hex: "11223344" }],
        },
      },
    };
    const res = await applyDspPatchStack(stockDsp, [prefixTrim]);
    assert.equal(res.dspBytes.length, stockDsp.length - 8 + 12);
    const outTable = parseDspBootTable(res.dspBytes);
    assert.ok(outTable.sections.some((s) => s.address === sec1.address + 8 && s.size === sec1.size - 8));

    // 2. Rejects trim overlapping an in-place region edit from another patch.
    const editInTrim = {
      id: "edit-in-trim",
      targets: {
        dsp: {
          format: "dat-l2",
          regions: [{ offset: `0x${sec1.address.toString(16)}`, hex: "aabbccdd" }],
        },
      },
    };
    await assert.rejects(
      () => applyDspPatchStack(stockDsp, [prefixTrim, editInTrim]),
      /overlaps edit/,
    );

    // 3. Rejects overlapping trim_sections across patches.
    const overlapTrim = {
      id: "overlap-trim",
      targets: {
        dsp: {
          format: "dat-l2",
          trim_sections: [{ address: `0x${(sec1.address + 4).toString(16)}`, size: 8 }],
        },
      },
    };
    await assert.rejects(
      () => applyDspPatchStack(stockDsp, [prefixTrim, overlapTrim]),
      /trimmed span overlaps/,
    );

    // 4. Rejects trimming a span that covers entry_point.
    const entryTrim = {
      id: "entry-trim",
      targets: {
        dsp: {
          format: "dat-l2",
          trim_sections: [{ address: `0x${stockTable.entryPoint.toString(16)}`, size: 4 }],
        },
      },
    };
    await assert.rejects(
      () => applyDspPatchStack(stockDsp, [entryTrim]),
      /covers entry_point/,
    );
  });

  it("accounts for dat-l2 trim_sections in dspPatchDatOverhead and computeDspDatBudget", async () => {
    const { dspPatchDatOverhead, computeDspDatBudget } = await import("../site/web/catalog.js");
    // Prefix trim on stock DSP 02-05 section [0x1181d090, 0x1181eb58): -6,144 B + (8 + 3,264) = -2,872 B
    const prefixTrimDoc = {
      targets: {
        dsp: {
          format: "dat-l2",
          trim_sections: [{ address: "0x1181d090", size: 6144 }],
          sections: [{ address: "0x11836e00", hex: "00".repeat(3264) }],
        },
      },
    };
    assert.equal(dspPatchDatOverhead(prefixTrimDoc), -2872);

    // Interior trim splits the section into two (+8 B header cost): -1024 + 8 = -1016 B
    const interiorTrimDoc = {
      targets: {
        dsp: {
          format: "dat-l2",
          trim_sections: [{ address: "0x1181d100", size: 1024 }],
          sections: [],
        },
      },
    };
    assert.equal(dspPatchDatOverhead(interiorTrimDoc), -1016);

    // Full-section trim removes both the payload and its 8-byte header: -(0x1181ebe4 - 0x1181eb60 + 8) = -140 B
    const fullSecTrimDoc = {
      targets: {
        dsp: {
          format: "dat-l2",
          trim_sections: [{ address: "0x1181eb60", size: 0x84 }],
          sections: [],
        },
      },
    };
    assert.equal(dspPatchDatOverhead(fullSecTrimDoc), -(0x84 + 8));

    // Trimmed custom patch reduces computeDspDatBudget below the ceiling instead of falsely blocking
    const customTrim = {
      name: "trimmed-custom.patch.json",
      doc: {
        targets: {
          dsp: {
            format: "dat-l2",
            trim_sections: [{ address: "0x1181d090", size: 6144 }],
            sections: [{ address: "0x1183b000", hex: "aa".repeat(68000) }], // -6144 + 8 + 68000 = +61,864 B
          },
        },
      },
    };
    const budget = computeDspDatBudget(["scope", "dsp-idle", "cat-dvs-upload", "cessb"], [customTrim]);
    assert.equal(budget.usedBytes, 131020 + 61864);
    assert.equal(budget.exceeded, false);
  });
});
