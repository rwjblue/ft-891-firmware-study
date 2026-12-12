/**
 * Optional browser-local IndexedDB cache for user-supplied FT-891 stock firmware
 * (MAIN + PANEL + optional DSP .dat), verified FRAM backups and one opt-in
 * firmware-only ZIP for re-download. The ZIP is never an input to preparation.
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
const DB_VERSION = 2;
const STORE_NAME = "firmware";
const FRAM_STORE_NAME = "fram-backups";
const RECORD_KEY = "stock-2022-12";
const FRAM_SIZE = 0x8000;

const ARCHIVE_KEY = "private-firmware-zip";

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

// Only one explicitly saved output. Never overwrite a ZIP saved by another tab.
export async function saveFirmwareZip({ bytes, filename, simulatorOnly }, idb) {
  const copy = new Uint8Array(bytes);
  const sha256 = await sha256Hex(copy);
  const db = await openDb(idb);
  if (!db) return false;
  try {
    return await updateRecord(db, STORE_NAME, ARCHIVE_KEY, (store, previous) => {
      if (previous) return false;
      store.put({ bytes: copy, filename, simulatorOnly, sha256, savedAt: Date.now() }, ARCHIVE_KEY);
      return true;
    });
  } finally {
    db.close();
  }
}

export async function loadFirmwareZip(idb) {
  const db = await openDb(idb);
  if (!db) return null;
  try {
    const { result } = await runTx(db, STORE_NAME, "readonly", (store) => store.get(ARCHIVE_KEY));
    if (!result) return null;
    const bytes = toUint8Array(result.bytes);
    if (!bytes || (await sha256Hex(bytes)) !== result.sha256) {
      return { corrupt: true, sha256: result.sha256 };
    }
    const filename = /^ft891-firmware-[a-z0-9-]+\.zip$/i.test(result.filename)
      ? result.filename : "ft891-firmware.zip";
    return { ...result, filename, bytes };
  } finally {
    db.close();
  }
}

export async function deleteFirmwareZip(sha256, idb) {
  const db = await openDb(idb);
  if (!db) return false;
  try {
    return await updateRecord(db, STORE_NAME, ARCHIVE_KEY, (store, current) => {
      if (!current || current.sha256 !== sha256) return false;
      store.delete(ARCHIVE_KEY);
      return true;
    });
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
