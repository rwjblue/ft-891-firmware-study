/**
 * Optional browser-local IndexedDB cache for user-supplied FT-891 stock firmware.
 * Stores decoded MAIN + PANEL bytes strictly on the user's own device so they
 * only have to drop Yaesu's .ZIP once. Re-verifies SHA-256 digests on every load
 * and degrades gracefully when IndexedDB is unavailable (e.g. private browsing).
 *
 * Clean-room MIT implementation.
 */

import { FLASH_SIZE, STOCK_FINGERPRINTS, sha256Hex } from "./patcher.js";

const DB_NAME = "ft891-open-firmware-local-cache";
const DB_VERSION = 1;
const STORE_NAME = "firmware";
const RECORD_KEY = "stock-2022-12";

function openDb(idb = globalThis.indexedDB) {
  if (!idb) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = idb.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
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

function runTx(db, mode, fn) {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, mode);
      const store = tx.objectStore(STORE_NAME);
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

function toUint8Array(val) {
  if (val instanceof Uint8Array) return new Uint8Array(val);
  if (val instanceof ArrayBuffer) return new Uint8Array(val.slice(0));
  if (ArrayBuffer.isView(val)) {
    return new Uint8Array(val.buffer.slice(val.byteOffset, val.byteOffset + val.byteLength));
  }
  return null;
}

/**
 * Save verified stock MAIN + PANEL images locally in IndexedDB.
 * Returns true if cached successfully, false otherwise.
 */
export async function saveCachedFirmware(
  { mainBytes, panelBytes, mainName = "MAIN 01-10", panelName = "PANEL 01-01" },
  idb = globalThis.indexedDB
) {
  const db = await openDb(idb);
  if (!db) return false;
  try {
    const record = {
      mainBytes: new Uint8Array(mainBytes),
      panelBytes: new Uint8Array(panelBytes),
      mainName: String(mainName),
      panelName: String(panelName),
      savedAt: Date.now(),
    };
    const { ok } = await runTx(db, "readwrite", (store) => store.put(record, RECORD_KEY));
    return ok;
  } finally {
    db.close();
  }
}

/**
 * Load and SHA-256-verify cached stock MAIN + PANEL images from IndexedDB.
 * Automatically clears corrupt/mismatched records and returns null.
 */
export async function loadCachedFirmware(idb = globalThis.indexedDB) {
  const db = await openDb(idb);
  if (!db) return null;
  try {
    const { ok, result } = await runTx(db, "readonly", (store) => store.get(RECORD_KEY));
    if (!ok || !result || typeof result !== "object") return null;

    const mainBytes = toUint8Array(result.mainBytes);
    const panelBytes = toUint8Array(result.panelBytes);
    if (!mainBytes || !panelBytes || mainBytes.length !== FLASH_SIZE || panelBytes.length !== FLASH_SIZE) {
      await runTx(db, "readwrite", (store) => store.delete(RECORD_KEY));
      return null;
    }

    const [mHash, pHash] = await Promise.all([sha256Hex(mainBytes), sha256Hex(panelBytes)]);
    if (mHash !== STOCK_FINGERPRINTS.main.sha256 || pHash !== STOCK_FINGERPRINTS.panel.sha256) {
      await runTx(db, "readwrite", (store) => store.delete(RECORD_KEY));
      return null;
    }

    return {
      mainBytes,
      panelBytes,
      mainName: String(result.mainName || "MAIN 01-10"),
      panelName: String(result.panelName || "PANEL 01-01"),
      savedAt: typeof result.savedAt === "number" ? result.savedAt : 0,
    };
  } finally {
    db.close();
  }
}

/**
 * Delete any locally cached firmware from IndexedDB.
 */
export async function clearCachedFirmware(idb = globalThis.indexedDB) {
  const db = await openDb(idb);
  if (!db) return false;
  try {
    const { ok } = await runTx(db, "readwrite", (store) => store.delete(RECORD_KEY));
    return ok;
  } finally {
    db.close();
  }
}
