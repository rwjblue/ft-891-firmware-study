import { openSerialPortWithRetry, parseVerReply } from "./fram_backup.js";
import {
  decodeMenuReply,
  encodeMenuBusResetDefault,
  encodeMenuSet,
  isMenuBusAcceptingDefault,
  menuBusItem,
  menuBusSlotIndex,
  menuDefinition,
  menuValueRequiredMod,
  menuValues,
  parseMenuBusDefaultMask,
  storedMenuDefinition,
  validMenuPresetValue,
} from "./preset_menu_values.js";
import { acquireRadioLock } from "./radio_lock.js";
import { parseVersionVsReply } from "./version_report.js";

// Keep these rows off the wire even if menuValues accidentally includes them.
const excludedMenus = new Set(["05-06", "05-07", "05-08", "05-17", "17-01", "18-01", "18-02", "18-03"]);
const defaultSetQuietMs = 500; // A bounded observation window, not an acknowledgment or a USB timing guarantee.
const FK01_ERROR_FRAME_RE = /^FK01E,(VERSION|FORMAT|RESOURCE|SLOT|CURSOR|VALUE|BUSY|SAVE);$/;

/**
 * Parse a recognized FK v1 error frame (`FK01E,<CODE>;`) and return its code,
 * or `null` for non-error frames or unrecognized codes (which callers must
 * treat as malformed per the FK v1 protocol).
 * @param {string} frame
 * @returns {"VERSION" | "FORMAT" | "RESOURCE" | "SLOT" | "CURSOR" | "VALUE" | "BUSY" | "SAVE" | null}
 */
export function parseFkErrorCode(frame) {
  if (typeof frame !== "string") return null;
  const match = FK01_ERROR_FRAME_RE.exec(frame);
  return match
    ? /** @type {"VERSION" | "FORMAT" | "RESOURCE" | "SLOT" | "CURSOR" | "VALUE" | "BUSY" | "SAVE"} */ (match[1])
    : null;
}

/**
 * Format an operator-friendly error message for a recognized FK v1 error code,
 * always preserving the exact wire error code (`FK01E,<CODE>`).
 * @param {"VERSION" | "FORMAT" | "RESOURCE" | "SLOT" | "CURSOR" | "VALUE" | "BUSY" | "SAVE"} code
 * @param {string} [targetLabel]
 * @returns {string}
 */
export function formatFkErrorMessage(code, targetLabel = "") {
  const target = targetLabel ? ` for ${targetLabel}` : "";
  switch (code) {
    case "BUSY":
      return targetLabel
        ? `Radio is busy while accessing ${targetLabel} (FK01E,BUSY). Exit Menu, F-LIST, Scope, or any popup to return to the normal idle receive screen, then try again.`
        : "Radio is busy (FK01E,BUSY). Exit Menu, F-LIST, Scope, or any popup to return to the normal idle receive screen, then try again.";
    case "SAVE":
      return targetLabel
        ? `Radio could not confirm saving ${targetLabel} (FK01E,SAVE).`
        : "Radio could not confirm the save (FK01E,SAVE).";
    case "VERSION":
      return `Radio reported an unsupported FK protocol version${target} (FK01E,VERSION). Check firmware compatibility.`;
    case "FORMAT":
      return `Radio rejected the FK request format${target} (FK01E,FORMAT).`;
    case "RESOURCE":
      return targetLabel
        ? `Radio does not support ${targetLabel}’s shortcut bank (FK01E,RESOURCE). Check the installed firmware.`
        : "Radio does not support that shortcut bank (FK01E,RESOURCE). Check the installed firmware.";
    case "SLOT":
      return targetLabel
        ? `Radio does not support shortcut slot ${targetLabel} (FK01E,SLOT). Check the installed firmware.`
        : "Radio does not support that shortcut slot (FK01E,SLOT). Check the installed firmware.";
    case "CURSOR":
      return `Radio shortcut list cursor out of range${target} (FK01E,CURSOR). Reconnect and try again.`;
    case "VALUE":
      return targetLabel
        ? `Radio rejected ${targetLabel} (FK01E,VALUE). That shortcut assignment is not allowed on this firmware.`
        : "Radio rejected that shortcut assignment (FK01E,VALUE).";
  }
}

function menuReadCommand(id, modIds) {
  if (typeof id !== "string" || id.length !== 5 || !/^\d{2}-\d{2}$/.test(id)) throw new Error("Invalid menu number.");
  if (excludedMenus.has(id)) throw new Error(`Menu ${id} is not available for preset CAT reads.`);
  const row = menuDefinition(id, modIds);
  if (!row) {
    const bus = menuBusItem(id);
    if (bus) {
      throw new Error(`Menu ${id} (${bus.title}) requires ${bus.modId} firmware on the connected radio.`);
    }
    throw new Error(`Menu ${id} is not available for preset CAT reads.`);
  }
  const command = row.read?.command;
  if (command !== `EX${id.replace("-", "")};`) {
    throw new Error(`Menu ${id} is not available for preset CAT reads.`);
  }
  return command;
}

function menuRequests(desired, modIds) {
  return Object.entries(desired).sort(([a], [b]) => a.localeCompare(b)).map(([id, value]) => {
    if (typeof id !== "string" || id.length !== 5 || !/^\d{2}-\d{2}$/.test(id)) throw new Error("Invalid menu number.");
    if (excludedMenus.has(id) || !storedMenuDefinition(id)) {
      throw new Error(`Menu ${id} is not available for preset CAT reads.`);
    }
    if (!validMenuPresetValue(id, value, modIds)) {
      const requiredMod = menuValueRequiredMod(id, value, modIds);
      throw new Error(requiredMod
        ? `Invalid value for Menu ${id}: "${value}" requires ${requiredMod} firmware on the connected radio.`
        : `Invalid value for Menu ${id}.`);
    }
    const read = menuReadCommand(id, modIds);
    const set = encodeMenuSet(id, value, modIds);
    const prefix = read.slice(0, -1);
    if (typeof set !== "string" || set.length > 46 || !set.startsWith(prefix) || !set.endsWith(";") ||
        !/^[ -:<-~]+$/.test(set.slice(prefix.length, -1)) || /[^ -~]/.test(set)) {
      throw new Error(`Menu ${id} value is not available for preset CAT writes.`);
    }
    return { id, value, read, set };
  });
}

// Unlike the backup transport, this session must never clear or queue input.
// Accept one bounded reply, including while the serial write is completing.
export class PresetCat {
  #ready = false;
  #busy = false;
  #writer;
  #pending;
  #interruptSilence;

  constructor(onFailure, timeoutMs = 1200, setQuietMs = defaultSetQuietMs) {
    this.onFailure = onFailure;
    this.timeoutMs = timeoutMs;
    this.setQuietMs = setQuietMs;
    this.versions = null;
    this.vsReply = "";
    this.buildInfo = null;
  }

  get installedModIds() {
    return this.buildInfo?.decoded?.modIds ?? [];
  }

  async connect(baudRate) {
    if (this.started) throw new Error("Use a new CAT session to reconnect.");
    this.started = true;
    return this.run(async () => {
      await this.#open(baudRate);
      await this.requireIdleReceive();
      await this.#requireFt891();
      this.versions = await this.#readVersions();
      const vs = await this.#readBuildVersion();
      this.vsReply = vs.vsReply;
      this.buildInfo = vs.buildInfo;
      this.#ready = true;
    });
  }

  async run(action) {
    if (this.stopped) throw this.stopped;
    if (this.#busy) throw new Error("CAT request in progress.");
    this.#busy = true;
    try {
      const result = await action();
      if (this.stopped) throw this.stopped;
      return result;
    } catch (error) {
      await this.close();
      throw error;
    } finally {
      this.#busy = false;
    }
  }

  async readMenu(id) {
    const command = menuReadCommand(id, this.installedModIds);
    if (!this.#ready) throw new Error("Connect to an FT-891 before reading menu settings.");
    return this.run(async () => {
      await this.requireIdleReceive();
      return decodeMenuReply(id, await this.#request(command), this.installedModIds);
    });
  }

  /**
   * Read the 12-byte (96-bit) Menu Bus 1.1.0+ accept-defaults bitmap via `EX1900;`.
   * Returns `Uint8Array(12)` when supported, or `null` when the radio replies `?;`
   * (stock firmware or older `menu-bus <= 1.0.0`).
   * @returns {Promise<Uint8Array | null>}
   */
  async readMenuBusDefaultMask() {
    if (!this.#ready) throw new Error("Connect to an FT-891 before reading Menu Bus defaults.");
    return this.run(async () => {
      await this.requireIdleReceive();
      return this.#readMenuBusDefaultMask();
    });
  }

  /**
   * Reset one Menu Bus slot (`19-01`..`19-96`) back to accept-defaults (`1`) via
   * `EX1900R<NN>;` without changing its stored value, then verify via `EX1900;`.
   * @param {string} menu
   * @param {(state: string) => void} [onState]
   * @returns {Promise<Uint8Array>}
   */
  async resetMenuBusAcceptDefault(menu, onState) {
    const command = encodeMenuBusResetDefault(menu);
    if (!command) throw new Error(`Invalid Menu Bus row for accept-defaults reset: ${menu}.`);
    if (!this.#ready) throw new Error("Connect to an FT-891 before updating Menu Bus defaults.");
    return this.run(async () => {
      await this.#requireMenuConditions();
      onState?.("Uncertain");
      await this.#sendSilentRawCommand(command, `Menu ${menu} default-mask reset`);
      await this.#requireMenuConditions();
      const mask = await this.#readMenuBusDefaultMask();
      if (!mask || !isMenuBusAcceptingDefault(mask, menu)) {
        throw new Error(`Menu ${menu} accept-defaults reset read-back did not match.`);
      }
      await this.#requireFt891();
      return mask;
    });
  }

  async reviewMenus(desired) {
    if (!this.#ready) throw new Error("Connect to an FT-891 before reviewing menu settings.");
    const rows = menuRequests(desired, this.installedModIds);
    return this.run(async () => {
      await this.#requireMenuConditions();
      const current = {};
      for (const row of rows) current[row.id] = await this.#readMenuValue(row);
      await this.#checkPowerLimits(rows.filter(({ id, value }) => current[id] !== value));
      await this.#requireMenuConditions();
      return current;
    });
  }

  async applyMenus(current, desired, checkSelection, onState, options = {}) {
    if (!this.#ready) throw new Error("Connect to an FT-891 before writing menu settings.");
    const rows = menuRequests(desired, this.installedModIds);
    const baseline = { ...current };
    const changed = rows.filter(({ id, value }) => baseline[id] !== value);
    const keepSpec = options?.keepAcceptDefaults;
    const keepSet = keepSpec === true
      ? new Set(changed.map(({ id }) => id).filter(id => menuBusSlotIndex(id) >= 0))
      : keepSpec
        ? new Set([...keepSpec].filter(id => menuBusSlotIndex(id) >= 0))
        : null;
    const checkBaseline = async row => {
      const latest = await this.#readMenuValue(row);
      if (latest !== baseline[row.id]) throw new Error(`Menu ${row.id} changed since review (reviewed ${baseline[row.id]}, now ${latest}).`);
    };
    return this.run(async () => {
      await this.#requireMenuConditions();
      for (const row of rows) await checkBaseline(row);
      await this.#checkPowerLimits(changed);
      checkSelection();
      for (const row of changed) {
        await this.#requireMenuConditions();
        await checkBaseline(row);
        checkSelection();
        await this.#sendSilentMenuSet(row, onState);
        // No reply slot is open for the Set. The two fresh reads are fenced
        // by distinct queries: one delayed Set echo cannot satisfy both.
        await this.#requireMenuConditions();
        for (let i = 0; i < 2; i++) {
          if (await this.#readMenuValue(row) !== row.value) throw new Error(`Menu ${row.id} read-back did not match.`);
          await this.#requireFt891();
        }
        if (keepSet?.has(row.id)) {
          const resetCmd = encodeMenuBusResetDefault(row.id);
          if (resetCmd) {
            await this.#sendSilentRawCommand(resetCmd, `Menu ${row.id} default-mask reset`);
            await this.#requireMenuConditions();
            const mask = await this.#readMenuBusDefaultMask();
            if (!mask || !isMenuBusAcceptingDefault(mask, row.id)) {
              throw new Error(`Menu ${row.id} accept-defaults reset read-back did not match.`);
            }
            await this.#requireFt891();
          }
        }
        onState(row.id, "Verified");
        checkSelection();
      }
      if (changed.length && rows.length > 1) {
        // Check for a later Set affecting another selected setting (including a no-op row).
        for (const row of rows) {
          const written = baseline[row.id] !== row.value;
          if (written) onState(row.id, "Uncertain");
          if (await this.#readMenuValue(row) !== row.value) throw new Error(`Menu ${row.id} changed during application.`);
          await this.#requireFt891();
          if (written) onState(row.id, "Verified");
        }
      }
    });
  }

  async #readMenuBusDefaultMask() {
    const reply = await this.#request("EX1900;");
    if (reply === "?;") return null;
    const mask = parseMenuBusDefaultMask(reply);
    if (!mask) throw new Error("Unexpected Menu Bus default-mask reply.");
    return mask;
  }

  async #readMenuValue({ id, read }) {
    const value = decodeMenuReply(id, await this.#request(read), this.installedModIds);
    if (value === null) throw new Error(`Unexpected Menu ${id} reply. No value assumed.`);
    return value;
  }

  async #requireFt891() {
    if (await this.#request("ID;") !== "ID0650;") throw new Error("Expected an FT-891 on the Enhanced USB CAT port.");
  }

  async #readVersions() {
    const reply = await this.#request("VERAH065H;");
    if (reply === "?;") return null;
    return parseVerReply(reply);
  }

  async #readBuildVersion() {
    const reply = await this.#request("VS;", 128);
    if (!reply || reply === "?;") return { vsReply: "", buildInfo: null };
    try {
      const parsed = parseVersionVsReply(reply);
      if (parsed?.decoded) return { vsReply: reply, buildInfo: parsed };
    } catch {
      // Unrecognized or non-catalog VS reply: keep raw vsReply, fall back to stock menu schemas.
    }
    return { vsReply: reply, buildInfo: null };
  }

  async #requireMenuConditions() {
    await this.#requireFt891();
    await this.#requireAiOff();
    if (await this.#request("TS;") !== "TS0;") {
      throw new Error("TX Watch (TXW) is on. Turn off TX Watch on the radio to return to normal receive.");
    }
    await this.#requireReceive();
  }

  async #checkPowerLimits(rows) {
    const needsVariant = rows.filter(({ id, value }) => {
      if (!/^16-0[1-6]$/.test(id)) return false;
      const maxima = menuValues[id]?.value?.variantMaxima;
      if (!Array.isArray(maxima) || maxima.length !== 3 || !maxima.every(Number.isFinite)) {
        throw new Error(`Cannot determine the power limit for Menu ${id}.`);
      }
      return value > Math.min(...maxima);
    });
    if (!needsVariant.length) return;
    // Stock JP Read returns a 16-bit configuration word and its complement.
    // Only the region bits of the low byte matter (docs/studies/menu-items.md).
    const affected = needsVariant.map(({ id }) => id).join(", ");
    let reply;
    try { reply = await this.#request("JP0891;"); } catch (error) {
      throw new Error(`Cannot determine the power limit for Menu ${affected}. ${error.message}`);
    }
    const match = /^JP0891([0-9A-F]{4})([0-9A-F]{4});$/.exec(reply);
    const config = match ? parseInt(match[1], 16) : 0;
    if (!match || (config ^ parseInt(match[2], 16)) !== 0xffff) {
      throw new Error(`Cannot determine the power limit for Menu ${affected}. Unexpected radio variant reply.`);
    }
    const bits = config & 0x18;
    const variant = bits === 0x18 ? 2 : bits === 0 ? 1 : 0;
    for (const { id, value } of needsVariant) {
      const maximum = menuValues[id].value.variantMaxima[variant];
      if (value > maximum) throw new Error(`Menu ${id}: ${value} W exceeds this radio’s ${maximum} W limit.`);
    }
  }

  async #sendSilentMenuSet({ id, set }, onState) {
    if (this.stopped) throw this.stopped;
    onState(id, "Uncertain");
    await this.#sendSilentRawCommand(set, `Menu ${id} Set`);
  }

  async #sendSilentRawCommand(command, label) {
    if (this.stopped) throw this.stopped;
    const interrupted = Promise.withResolvers();
    this.#interruptSilence = interrupted.reject;
    let timer;
    try {
      const sent = this.#writer.write(new TextEncoder().encode(command));
      await Promise.race([sent, interrupted.promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} did not finish sending.`)), this.timeoutMs);
      })]);
      clearTimeout(timer);
      await Promise.race([interrupted.promise, new Promise(resolve => {
        timer = setTimeout(resolve, this.setQuietMs);
      })]);
      if (this.stopped) throw this.stopped;
    } finally {
      clearTimeout(timer);
      this.#interruptSilence = undefined;
    }
  }

  async requireIdleReceive() {
    await this.#requireAiOff();
    await this.#requireReceive();
  }

  async #requireAiOff() {
    // Read Auto Information without toggling it, even temporarily.
    if (await this.#request("AI;") !== "AI0;") {
      throw new Error(
        "CAT Auto Information (AI) is on. Close other CAT software (such as WSJT-X, flrig, or loggers) and power-cycle the radio to turn Auto Information off.",
      );
    }
  }

  async #requireReceive() {
    if (await this.#request("TX;") !== "TX0;") {
      throw new Error("Radio is transmitting. Release PTT or turn off MOX to return to idle receive.");
    }
  }

  async #open(baudRate) {
    const release = await acquireRadioLock();
    if (this.stopped) {
      release();
      throw this.stopped;
    }
    this.release = release;
    const port = await navigator.serial.requestPort();
    if (this.stopped) throw this.stopped;
    this.port = port;
    this.unplug = () => this.fail(new Error("USB disconnected."));
    port.addEventListener("disconnect", this.unplug);
    const openOpts = { baudRate, dataBits: 8, stopBits: 2, parity: "none", flowControl: "none" };
    this.opening = openSerialPortWithRetry(port, () => port.open(openOpts), {
      shouldAbort: () => Boolean(this.stopped),
    });
    await this.opening;
    if (this.stopped) throw this.stopped;
    this.reader = port.readable.getReader();
    this.#writer = port.writable.getWriter();
    this.pump();
    // Let the reader reject already queued data before sending AI;.
    await new Promise(resolve => setTimeout(resolve, 0));
  }

  async pump() {
    try {
      while (!this.stopped) {
        const { value, done } = await this.reader.read();
        if (this.stopped) return;
        if (done) throw new Error("CAT input closed.");
        for (const byte of value) {
          const pending = this.#pending;
          if (this.#interruptSilence) throw new Error("Unexpected CAT bytes during a silent Menu Set.");
          if (!pending || pending.complete) throw new Error("Unsolicited CAT traffic. Close other CAT clients and check Auto Information.");
          if (byte > 127) throw new Error("Non-ASCII CAT reply.");
          pending.frame += String.fromCharCode(byte);
          const frame = pending.frame;
          const terminated = byte === 0x3b;
          if (frame.startsWith("FK") && (frame.length === 4 || terminated) && !frame.startsWith("FK01")) {
            throw new Error("Unsupported FK version. Expected FK01.");
          }
          const limit = pending.maxLen ?? 56;
          if (frame.length > limit || (frame.length === limit && !terminated)) throw new Error("Oversized CAT reply.");
          if (terminated) {
            pending.complete = true;
            pending.resolve(frame);
          }
        }
      }
    } catch (error) {
      this.fail(error);
    }
  }

  fail(error) {
    if (this.stopped) return;
    this.close(error);
    this.onFailure(error);
  }

  async request(command) {
    if (typeof command !== "string" || !/^FK01[ACQRW],[ -:<-~]+;$/.test(command)) {
      throw new Error("Only FK v1 requests are allowed on this path.");
    }
    return this.#request(command);
  }

  async #request(command, maxReplyLen = 56) {
    if (this.stopped) throw this.stopped;
    if (!this.#writer || this.#pending || this.#interruptSilence || command.length > 46 || command.indexOf(";") !== command.length - 1) {
      throw new Error("Invalid CAT request.");
    }
    const { promise, resolve } = Promise.withResolvers();
    const deadline = performance.now() + this.timeoutMs;
    const timeout = new Error("CAT timed out. Check the Enhanced port and Menu 05-06 baud rate.");
    let timer;
    const interrupted = new Promise((_, reject) => {
      this.#pending = { frame: "", maxLen: maxReplyLen, resolve, reject };
      timer = setTimeout(() => reject(timeout), this.timeoutMs);
    });
    try {
      const sent = this.#writer.write(new TextEncoder().encode(command));
      const [frame] = await Promise.race([Promise.all([promise, sent]), interrupted]);
      if (this.stopped) throw this.stopped;
      if (performance.now() > deadline) throw timeout;
      return frame;
    } finally {
      clearTimeout(timer);
      this.#pending = null;
    }
  }

  close(reason = new Error("Disconnected.")) {
    if (!this.stopped) {
      this.#ready = false;
      this.stopped = reason;
      this.#pending?.reject(reason);
      this.#interruptSilence?.(reason);
      this.closing = this.cleanup();
    }
    return this.closing;
  }

  async cleanup() {
    try {
      this.port?.removeEventListener("disconnect", this.unplug);
      if (!this.opening) return;
      try { await this.opening; } catch { return; }
      this.#writer?.releaseLock();
      try { await this.reader?.cancel(); } catch { /* Already disconnected. */ }
      this.reader?.releaseLock();
      await this.port.close();
    } catch {
      return "Couldn’t close the CAT port. Check USB before reconnecting.";
    } finally {
      this.release?.();
    }
  }
}
