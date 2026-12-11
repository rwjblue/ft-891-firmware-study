/**
 * Client-side firmware fingerprint checker and 891flash .patch.json applier.
 * Runs 100% locally in browser memory or Node.js — never uploads firmware.
 * Clean-room MIT implementation.
 */

export const FLASH_SIZE = 393216;

export const STOCK_FINGERPRINTS = Object.freeze({
  main: {
    version: "MAIN 01-10",
    size: FLASH_SIZE,
    sha256: "ce63d753f453a4de60cde100afaa1da607779b22af7dbd037187277e506272a3",
  },
  panel: {
    version: "PANEL 01-01",
    size: FLASH_SIZE,
    sha256: "c1235055ea169461fe3377e0a13b917198ed8f7dc459a7acbd04f66694ca1aef",
  },
});

export async function sha256Hex(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function inspectFirmwareImage(bytes, expectedBoard) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const sha256 = await sha256Hex(arr);
  const fp = STOCK_FINGERPRINTS[expectedBoard];
  const isStock = Boolean(fp && arr.length === fp.size && sha256 === fp.sha256);
  const otherBoard = expectedBoard === "main" ? "panel" : "main";
  const otherFp = STOCK_FINGERPRINTS[otherBoard];
  const isWrongBoard = Boolean(otherFp && arr.length === otherFp.size && sha256 === otherFp.sha256);
  return {
    size: arr.length,
    sha256,
    isStock,
    isWrongBoard,
    label: isStock
      ? `Stock ${fp.version} (verified)`
      : isWrongBoard
        ? `Wrong board: looks like stock ${otherFp.version}`
        : arr.length === FLASH_SIZE
          ? `Custom / patched image (${sha256.slice(0, 12)}…)`
          : `Unexpected size (${arr.length} B; expected ${FLASH_SIZE} B)`,
  };
}

export function parseHexBytes(hexStr, fieldName) {
  if (typeof hexStr !== "string") {
    throw new Error(`${fieldName}: expected hex string`);
  }
  const clean = hexStr.replace(/[\s_]+/g, "");
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error(`${fieldName}: invalid hex string`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function parseOffset(raw, fieldName) {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) {
    return raw;
  }
  if (typeof raw === "string") {
    const s = raw.trim();
    if (/^0[xX][0-9a-fA-F]+$/.test(s)) {
      return parseInt(s.slice(2), 16);
    }
    if (/^[0-9]+$/.test(s)) {
      return parseInt(s, 10);
    }
  }
  throw new Error(`${fieldName}: invalid offset ${JSON.stringify(raw)}`);
}

/**
 * Apply one or more 891flash `.patch.json` objects onto decoded stock MAIN + PANEL images.
 * Verifies base_size, base_sha256 (when provided), expect bytes (when provided),
 * and rejects overlapping writes across patches in the stack.
 */
export async function applyPatchJsonStack(stockMain, stockPanel, patchObjects) {
  const mainOut = new Uint8Array(stockMain);
  const panelOut = new Uint8Array(stockPanel);
  const baseHashes = {
    main: await sha256Hex(stockMain),
    panel: await sha256Hex(stockPanel),
  };
  const baseImages = { main: stockMain, panel: stockPanel };
  const outImages = { main: mainOut, panel: panelOut };
  const touched = { main: new Map(), panel: new Map() };
  const applied = [];

  for (let pIdx = 0; pIdx < patchObjects.length; pIdx++) {
    const patch = patchObjects[pIdx];
    if (!patch || typeof patch !== "object" || !patch.targets || typeof patch.targets !== "object") {
      throw new Error(`patch[${pIdx}]: missing "targets" object`);
    }
    const patchId = String(patch.id || patch.name || `patch-${pIdx + 1}`);

    for (const [boardKey, target] of Object.entries(patch.targets)) {
      const board = boardKey.toLowerCase();
      if (board !== "main" && board !== "panel") {
        // Ignore DSP .dat targets when simulating H8SX MAIN + PANEL
        continue;
      }
      if (target.format && target.format !== "flat") {
        continue;
      }
      const base = baseImages[board];
      const out = outImages[board];
      if (typeof target.base_size === "number" && target.base_size !== base.length) {
        throw new Error(
          `${patchId} (${board}): base_size mismatch (patch expects ${target.base_size}, got ${base.length})`
        );
      }
      if (typeof target.base_sha256 === "string" && target.base_sha256.length > 0) {
        if (target.base_sha256.toLowerCase() !== baseHashes[board]) {
          throw new Error(
            `${patchId} (${board}): base_sha256 mismatch (expected ${target.base_sha256.slice(0, 12)}…, got ${baseHashes[board].slice(0, 12)}…)`
          );
        }
      }
      if (!Array.isArray(target.regions)) {
        throw new Error(`${patchId} (${board}): missing "regions" array`);
      }

      for (let rIdx = 0; rIdx < target.regions.length; rIdx++) {
        const reg = target.regions[rIdx];
        const where = `${patchId}:${board}.regions[${rIdx}]`;
        const off = parseOffset(reg.offset, `${where}.offset`);
        const rawHex = reg.hex !== undefined ? reg.hex : reg.data;
        const data = parseHexBytes(rawHex, `${where}.hex`);
        if (off + data.length > out.length) {
          throw new Error(`${where}: write [0x${off.toString(16)}, +${data.length}) exceeds image size ${out.length}`);
        }
        if (typeof reg.expect === "string" && reg.expect.trim().length > 0) {
          const exp = parseHexBytes(reg.expect, `${where}.expect`);
          if (exp.length !== data.length) {
            throw new Error(`${where}: expect length (${exp.length}) != data length (${data.length})`);
          }
          for (let i = 0; i < exp.length; i++) {
            if (base[off + i] !== exp[i]) {
              throw new Error(
                `${where}: expect mismatch at 0x${(off + i).toString(16)} (expected 0x${exp[i].toString(16).padStart(2, "0")}, got 0x${base[off + i].toString(16).padStart(2, "0")})`
              );
            }
          }
        }
        for (let i = 0; i < data.length; i++) {
          const addr = off + i;
          const prevOwner = touched[board].get(addr);
          if (prevOwner !== undefined) {
            throw new Error(
              `${where}: byte collision at 0x${addr.toString(16)} with earlier patch ${prevOwner}`
            );
          }
          touched[board].set(addr, patchId);
          out[addr] = data[i];
        }
      }
    }

    applied.push({
      id: patchId,
      name: String(patch.name || patchId),
      version: String(patch.version || ""),
    });
  }

  return {
    mainBytes: mainOut,
    panelBytes: panelOut,
    appliedPatches: applied,
  };
}
