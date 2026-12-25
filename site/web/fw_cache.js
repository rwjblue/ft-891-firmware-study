/**
 * Optional browser-local IndexedDB cache for user-supplied FT-891 stock firmware
 * (MAIN + PANEL + optional DSP .dat) and verified FRAM backups.
 *
 * Everything stays strictly on the user's own device. Re-verifies SHA-256 digests
 * on every load and degrades gracefully when IndexedDB is unavailable (e.g. private
 * browsing).
 *
 * Clean-room MIT implementation.
 */

import { FLASH_SIZE, STOCK_FINGERPRINTS, sha256Hex } from "./patcher.js";
import { verifyFramDump } from "./fram_backup.js";

const DB_NAME = "ft891-open-firmware-local-cache";
const DB_VERSION = 3;
const STORE_NAME = "firmware";
const FRAM_STORE_NAME = "fram-backups";
const BOOT_SNAPSHOT_STORE_NAME = "boot-snapshots";
const MAX_BOOT_SNAPSHOTS = 4;
let bootSnapshotEpoch = 0;
const pendingBootSnapshotSaves = new Set();
const RECORD_KEY = "stock-2022-12";
const FRAM_SIZE = 0x8000;

function openDb(idb) {
  return new Promise((resolve) => {
    try {
      // Accessing the property itself can throw when site storage is blocked.
      if (idb === undefined) idb = globalThis.indexedDB;
      if (!idb) return resolve(null);
      const req = idb.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
        if (!db.objectStoreNames.contains(FRAM_STORE_NAME)) {
          db.createObjectStore(FRAM_STORE_NAME, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(BOOT_SNAPSHOT_STORE_NAME)) {
          db.createObjectStore(BOOT_SNAPSHOT_STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function runTx(db, storeName, mode, fn) {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const req = fn(store);
      let result = null;
      if (req) {
        req.onsuccess = () => {
          result = req.result;
        };
      }
      tx.oncomplete = () => resolve({ ok: true, result });
      tx.onerror = () => resolve({ ok: false, result: null });
      tx.onabort = () => resolve({ ok: false, result: null });
    } catch {
      resolve({ ok: false, result: null });
    }
  });
}

// Queue the write in the read callback, while the transaction is still active.
// A separate read and write could lose a DSP image or resurrect a deleted backup.
async function updateRecord(db, storeName, key, update) {
  let changed = false;
  const { ok } = await runTx(db, storeName, "readwrite", (store) => {
    const req = store.get(key);
    req.onsuccess = () => {
      changed = update(store, req.result);
    };
  });
  return ok && changed;
}

function toUint8Array(val) {
  if (val instanceof Uint8Array) return new Uint8Array(val);
  if (val instanceof ArrayBuffer) return new Uint8Array(val.slice(0));
  if (ArrayBuffer.isView(val)) {
    return new Uint8Array(val.buffer.slice(val.byteOffset, val.byteOffset + val.byteLength));
  }
  return null;
}

/**
 * Save verified stock MAIN + PANEL (+ optional DSP .dat) images locally in IndexedDB.
 * Returns true if cached successfully, false otherwise.
 */
export async function saveCachedFirmware(
  {
    mainBytes,
    panelBytes,
    mainName = "MAIN 01-10",
    panelName = "PANEL 01-01",
    dspBytes = null,
    dspName = null,
  },
  idb
) {
  const db = await openDb(idb);
  if (!db) return false;
  try {
    const record = {
      mainBytes: new Uint8Array(mainBytes),
      panelBytes: new Uint8Array(panelBytes),
      mainName: String(mainName),
      panelName: String(panelName),
      dspBytes: dspBytes ? new Uint8Array(dspBytes) : null,
      dspName: dspBytes && dspName ? String(dspName) : null,
      savedAt: Date.now(),
    };
    return await updateRecord(db, STORE_NAME, RECORD_KEY, (store, previous) => {
      // A simulator reimport may supply only MAIN and PANEL. DSP is optional
      // and is checked against the stock fingerprint again before use.
      if (!record.dspBytes && previous?.dspBytes?.byteLength === STOCK_FINGERPRINTS.dsp.size) {
        record.dspBytes = previous.dspBytes;
        record.dspName = previous.dspName;
      }
      store.put(record, RECORD_KEY);
      return true;
    });
  } finally {
    db.close();
  }
}

/**
 * Load and SHA-256-verify cached stock MAIN + PANEL (+ optional DSP) images from IndexedDB.
 * Automatically clears corrupt/mismatched MAIN/PANEL records and returns null.
 * Backwards-compatible with v1 records that lack dspBytes.
 */
export async function loadCachedFirmware(idb) {
  const db = await openDb(idb);
  if (!db) return null;
  try {
    // Earlier versions optionally kept one download. Retire only that key on
    // each visit, including after an old tab saves it again. Don't tie the stock
    // read to a successful cleanup transaction.
    await runTx(db, STORE_NAME, "readwrite", (store) => store.delete("private-firmware-zip"));
    const { ok, result } = await runTx(db, STORE_NAME, "readonly", (store) => store.get(RECORD_KEY));
    if (!ok || !result || typeof result !== "object") return null;

    const mainBytes = toUint8Array(result.mainBytes);
    const panelBytes = toUint8Array(result.panelBytes);
    const complete = mainBytes?.length === FLASH_SIZE && panelBytes?.length === FLASH_SIZE;
    const [mHash, pHash] = complete ? await Promise.all([sha256Hex(mainBytes), sha256Hex(panelBytes)]) : [];
    if (mHash !== STOCK_FINGERPRINTS.main.sha256 || pHash !== STOCK_FINGERPRINTS.panel.sha256) {
      // Another tab may have replaced the entry while we checked the hashes.
      await updateRecord(db, STORE_NAME, RECORD_KEY, (store, current) => {
        if (!current || current.savedAt !== result.savedAt) return false;
        store.delete(RECORD_KEY);
        return true;
      });
      return null;
    }

    let dspBytes = null;
    let dspName = null;
    const rawDsp = toUint8Array(result.dspBytes);
    if (rawDsp && rawDsp.length === STOCK_FINGERPRINTS.dsp.size) {
      const dHash = await sha256Hex(rawDsp);
      if (dHash === STOCK_FINGERPRINTS.dsp.sha256) {
        dspBytes = rawDsp;
        dspName = String(result.dspName || "AH065_V0205.dat");
      }
    }

    return {
      mainBytes,
      panelBytes,
      dspBytes,
      mainName: String(result.mainName || "MAIN 01-10"),
      panelName: String(result.panelName || "PANEL 01-01"),
      dspName,
      savedAt: typeof result.savedAt === "number" ? result.savedAt : 0,
    };
  } finally {
    db.close();
  }
}

/**
 * Delete any locally cached stock firmware from IndexedDB.
 */
export async function clearCachedFirmware(idb) {
  const db = await openDb(idb);
  if (!db) return false;
  try {
    const { ok } = await runTx(db, STORE_NAME, "readwrite", (store) => store.delete(RECORD_KEY));
    return ok;
  } finally {
    db.close();
  }
}

/**
 * Save a verified 32 KiB full FRAM backup locally in IndexedDB so it is safely
 * persisted on the user's device before (and alongside) downloading a .bin copy.
 */
export async function saveFramBackup(
  {
    bytes,
    pass2Bytes = null,
    sha256,
    arenaUsedBytes = 0,
    baud = 38400,
    radioIdentity = "",
    radioVersions = null,
    pass1CapturedAt = 0,
    pass2CapturedAt = 0,
    capturedAt = Date.now(),
    downloaded = false,
  },
  idb
) {
  const arr = toUint8Array(bytes);
  if (!arr || arr.length !== FRAM_SIZE) {
    throw new Error(`saveFramBackup: expected ${FRAM_SIZE} bytes`);
  }
  const structure = await verifyFramDump(arr);
  const actualSha = await sha256Hex(arr);
  if (sha256 && actualSha !== String(sha256).toLowerCase()) {
    throw new Error("saveFramBackup: SHA-256 mismatch");
  }
  let arr2 = null;
  if (pass2Bytes != null) {
    arr2 = toUint8Array(pass2Bytes);
    if (!arr2 || arr2.length !== FRAM_SIZE) {
      throw new Error(`saveFramBackup: pass2Bytes must be ${FRAM_SIZE} bytes`);
    }
    const sha2 = await sha256Hex(arr2);
    if (sha2 !== actualSha) {
      throw new Error("saveFramBackup: pass2Bytes SHA-256 does not match pass1");
    }
  }
  const db = await openDb(idb);
  if (!db) return null;
  try {
    const id = `fram-${capturedAt}-${actualSha.slice(0, 8)}`;
    const record = {
      id,
      bytes: arr,
      ...(arr2 ? { pass2Bytes: arr2 } : {}),
      sha256: actualSha,
      arenaUsedBytes: Number(arenaUsedBytes) || structure.arenaUsedBytes,
      baud: Number(baud) || 38400,
      radioIdentity: String(radioIdentity || ""),
      ...(radioVersions && typeof radioVersions === "object" ? { radioVersions } : {}),
      pass1CapturedAt: Number(pass1CapturedAt) || Number(capturedAt) || Date.now(),
      pass2CapturedAt: Number(pass2CapturedAt) || Number(capturedAt) || Date.now(),
      capturedAt: Number(capturedAt) || Date.now(),
      downloaded: Boolean(downloaded),
    };
    const { ok } = await runTx(db, FRAM_STORE_NAME, "readwrite", (store) => store.put(record));
    return ok ? record : null;
  } finally {
    db.close();
  }
}

/**
 * List structurally verified locally stored FRAM backups, newest first.
 * Rejects any record whose bytes fail SHA-256 or structural signature checks.
 */
export async function listFramBackups(idb) {
  const db = await openDb(idb);
  if (!db) return [];
  try {
    const { ok, result } = await runTx(db, FRAM_STORE_NAME, "readonly", (store) => store.getAll());
    if (!ok || !Array.isArray(result)) return [];
    const verified = [];
    for (const rec of result) {
      const arr = toUint8Array(rec?.bytes);
      if (!arr || arr.length !== FRAM_SIZE) continue;
      let structure;
      try {
        structure = await verifyFramDump(arr);
      } catch {
        continue;
      }
      const hash = await sha256Hex(arr);
      if (hash !== rec.sha256) continue;
      let arr2 = null;
      if (rec.pass2Bytes != null) {
        const candidate2 = toUint8Array(rec.pass2Bytes);
        if (candidate2 && candidate2.length === FRAM_SIZE && (await sha256Hex(candidate2)) === hash) {
          arr2 = candidate2;
        }
      }
      verified.push({
        id: String(rec.id),
        bytes: arr,
        pass2Bytes: arr2,
        sha256: hash,
        arenaUsedBytes: structure.arenaUsedBytes,
        baud: Number(rec.baud) || 38400,
        radioIdentity: String(rec.radioIdentity || ""),
        radioVersions:
          rec.radioVersions && typeof rec.radioVersions === "object" ? rec.radioVersions : null,
        pass1CapturedAt: Number(rec.pass1CapturedAt) || Number(rec.capturedAt) || 0,
        pass2CapturedAt: Number(rec.pass2CapturedAt) || Number(rec.capturedAt) || 0,
        capturedAt: Number(rec.capturedAt) || 0,
        downloaded: Boolean(rec.downloaded),
      });
    }
    verified.sort((a, b) => b.capturedAt - a.capturedAt);
    return verified;
  } finally {
    db.close();
  }
}

/**
 * Mark a locally stored FRAM backup as downloaded by the user.
 */
export async function markFramBackupDownloaded(id, idb) {
  const db = await openDb(idb);
  if (!db) return false;
  try {
    return await updateRecord(db, FRAM_STORE_NAME, id, (store, current) => {
      if (!current) return false;
      store.put({ ...current, downloaded: true });
      return true;
    });
  } finally {
    db.close();
  }
}

/**
 * Delete a locally stored FRAM backup from IndexedDB.
 */
export async function deleteFramBackup(id, idb) {
  const db = await openDb(idb);
  if (!db) return false;
  try {
    const { ok } = await runTx(db, FRAM_STORE_NAME, "readwrite", (store) => store.delete(id));
    return ok;
  } finally {
    db.close();
  }
}

async function gzipBytes(bytes) {
  if (typeof CompressionStream !== "function") {
    return { bytes: new Uint8Array(bytes), compressed: false };
  }
  try {
    const cs = new CompressionStream("gzip");
    const writer = cs.writable.getWriter();
    const writeDone = writer.write(bytes).then(() => writer.close());
    writeDone.catch(() => {});
    const outBuf = await new Response(cs.readable).arrayBuffer();
    await writeDone;
    return { bytes: new Uint8Array(outBuf), compressed: true };
  } catch {
    return { bytes: new Uint8Array(bytes), compressed: false };
  }
}

async function gunzipBytes(bytes) {
  if (typeof DecompressionStream !== "function") return null;
  try {
    const ds = new DecompressionStream("gzip");
    const writer = ds.writable.getWriter();
    const writeDone = writer.write(bytes).then(() => writer.close());
    writeDone.catch(() => {});
    const outBuf = await new Response(ds.readable).arrayBuffer();
    await writeDone;
    return new Uint8Array(outBuf);
  } catch {
    return null;
  }
}

/**
 * Compute a deterministic SHA-256 IndexedDB key for a post-boot simulator snapshot
 * covering firmware images, DSP attachment slot, boot-time bench seeding, and schema version.
 */
export async function computeBootSnapshotKey({
  schemaVersion,
  stockMain,
  stockPanel,
  stockDsp = null,
  patchedMain,
  patchedPanel,
  patchedDsp = null,
  dspSlot = -1,
  benchSeedKind = "default",
  sweepBench = false,
  fc50Attached = false,
  atasAttached = false,
}) {
  const [sm, sp, sd, pm, pp, pd] = await Promise.all([
    sha256Hex(stockMain),
    sha256Hex(stockPanel),
    stockDsp ? sha256Hex(stockDsp) : Promise.resolve("none"),
    sha256Hex(patchedMain),
    sha256Hex(patchedPanel),
    patchedDsp ? sha256Hex(patchedDsp) : Promise.resolve("none"),
  ]);
  const descriptor = [
    "ft891-boot-snap-v1",
    Number(schemaVersion) >>> 0,
    Number(dspSlot),
    String(benchSeedKind || "default"),
    sweepBench ? "1" : "0",
    fc50Attached ? "1" : "0",
    atasAttached ? "1" : "0",
    sm,
    sp,
    sd,
    pm,
    pp,
    pd,
  ].join("|");
  return sha256Hex(new TextEncoder().encode(descriptor));
}

/**
 * Save a post-boot dual-/tri-MCU simulator snapshot in IndexedDB (gzip-compressed when
 * supported) with automatic LRU eviction capped at MAX_BOOT_SNAPSHOTS entries.
 */
export async function saveBootSnapshot(
  {
    id,
    schemaVersion,
    dspSlot = -1,
    slot0Bytes,
    slot1Bytes,
    savedAt = Date.now(),
  },
  idb
) {
  const s0Raw = toUint8Array(slot0Bytes);
  const s1Raw = toUint8Array(slot1Bytes);
  if (!id || !schemaVersion || !s0Raw?.length || !s1Raw?.length) return false;
  const epoch = bootSnapshotEpoch;
  const task = (async () => {
    const [z0, z1] = await Promise.all([gzipBytes(s0Raw), gzipBytes(s1Raw)]);
    if (epoch !== bootSnapshotEpoch) return false;
    const db = await openDb(idb);
    if (!db) return false;
    try {
      if (epoch !== bootSnapshotEpoch) return false;
      const bothCompressed = z0.compressed && z1.compressed;
      const record = {
        id: String(id),
        schemaVersion: Number(schemaVersion) >>> 0,
        dspSlot: Number(dspSlot),
        compressed: bothCompressed,
        slot0Bytes: bothCompressed ? z0.bytes : s0Raw,
        slot1Bytes: bothCompressed ? z1.bytes : s1Raw,
        savedAt: Number(savedAt) || Date.now(),
        lastUsedAt: Number(savedAt) || Date.now(),
      };
      const { ok } = await runTx(db, BOOT_SNAPSHOT_STORE_NAME, "readwrite", (store) => store.put(record));
      if (!ok || epoch !== bootSnapshotEpoch) return false;
      const listed = await runTx(db, BOOT_SNAPSHOT_STORE_NAME, "readonly", (store) => store.getAll());
      if (epoch !== bootSnapshotEpoch) return false;
      if (listed.ok && Array.isArray(listed.result) && listed.result.length > MAX_BOOT_SNAPSHOTS) {
        const victims = listed.result
          .filter((rec) => rec && rec.id !== record.id)
          .sort((a, b) => (Number(a.lastUsedAt) || 0) - (Number(b.lastUsedAt) || 0));
        const excess = listed.result.length - MAX_BOOT_SNAPSHOTS;
        for (let i = 0; i < Math.min(excess, victims.length); i++) {
          if (epoch !== bootSnapshotEpoch) return false;
          await runTx(db, BOOT_SNAPSHOT_STORE_NAME, "readwrite", (store) => store.delete(victims[i].id));
        }
      }
      return true;
    } finally {
      db.close();
    }
  })();
  pendingBootSnapshotSaves.add(task);
  try {
    return await task;
  } finally {
    pendingBootSnapshotSaves.delete(task);
  }
}

/**
 * Load and decompress a cached post-boot simulator snapshot matching `id` and
 * `expectedSchemaVersion`. Automatically evicts stale/corrupt records and returns null.
 */
export async function loadBootSnapshot(id, expectedSchemaVersion, idb) {
  if (!id || !expectedSchemaVersion) return null;
  const db = await openDb(idb);
  if (!db) return null;
  try {
    const { ok, result } = await runTx(db, BOOT_SNAPSHOT_STORE_NAME, "readonly", (store) => store.get(id));
    if (!ok || !result || typeof result !== "object") return null;
    const expected = Number(expectedSchemaVersion) >>> 0;
    const raw0 = toUint8Array(result.slot0Bytes);
    const raw1 = toUint8Array(result.slot1Bytes);
    if ((Number(result.schemaVersion) >>> 0) !== expected || !raw0?.length || !raw1?.length) {
      await updateRecord(db, BOOT_SNAPSHOT_STORE_NAME, id, (store, current) => {
        if (!current || current.savedAt !== result.savedAt) return false;
        store.delete(id);
        return true;
      });
      return null;
    }
    let slot0Bytes = raw0;
    let slot1Bytes = raw1;
    if (result.compressed) {
      const [u0, u1] = await Promise.all([gunzipBytes(raw0), gunzipBytes(raw1)]);
      if (!u0?.length || !u1?.length) {
        await updateRecord(db, BOOT_SNAPSHOT_STORE_NAME, id, (store, current) => {
          if (!current || current.savedAt !== result.savedAt) return false;
          store.delete(id);
          return true;
        });
        return null;
      }
      slot0Bytes = u0;
      slot1Bytes = u1;
    }
    const now = Date.now();
    await updateRecord(db, BOOT_SNAPSHOT_STORE_NAME, id, (store, current) => {
      if (!current || current.savedAt !== result.savedAt) return false;
      store.put({ ...current, lastUsedAt: now });
      return true;
    });
    return {
      id: String(result.id),
      schemaVersion: expected,
      dspSlot: Number(result.dspSlot),
      slot0Bytes,
      slot1Bytes,
      savedAt: Number(result.savedAt) || 0,
    };
  } finally {
    db.close();
  }
}

/**
 * Delete all locally cached post-boot simulator snapshots from IndexedDB.
 */
export async function clearBootSnapshots(idb) {
  bootSnapshotEpoch += 1;
  if (pendingBootSnapshotSaves.size > 0) {
    await Promise.allSettled([...pendingBootSnapshotSaves]);
  }
  const db = await openDb(idb);
  if (!db) return false;
  try {
    const listed = await runTx(db, BOOT_SNAPSHOT_STORE_NAME, "readonly", (store) => store.getAll());
    if (!listed.ok || !Array.isArray(listed.result)) return listed.ok;
    for (const rec of listed.result) {
      if (rec?.id !== undefined) {
        await runTx(db, BOOT_SNAPSHOT_STORE_NAME, "readwrite", (store) => store.delete(rec.id));
      }
    }
    return true;
  } finally {
    db.close();
  }
}
