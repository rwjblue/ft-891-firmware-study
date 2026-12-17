import { decodeMenuReply, menuRegistry } from "./preset_menu_registry.js";
import { acquireRadioLock } from "./radio_lock.js";

// Unlike the backup transport, this session must never clear or queue input.
// Accept one bounded reply, including while the serial write is completing.
export class PresetCat {
  #ready = false;
  #busy = false;

  constructor(onFailure, timeoutMs = 1200) {
    this.onFailure = onFailure;
    this.timeoutMs = timeoutMs;
  }

  async connect(baudRate) {
    if (this.started) throw new Error("Use a new CAT session to reconnect.");
    this.started = true;
    return this.run(async () => {
      await this.#open(baudRate);
      await this.requireIdleReceive();
      if (await this.request("ID;") !== "ID0650;") throw new Error("Expected an FT-891 on the Enhanced USB CAT port.");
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
    if (typeof id !== "string" || !/^\d{2}-\d{2}$/.test(id)) throw new Error("Invalid menu number.");
    const row = menuRegistry[id];
    const command = `EX${id.replace("-", "")};`;
    // Enforce the read-only wire form even if registry metadata changes.
    if (row?.status !== "read-candidate" || row.read?.command !== command) throw new Error("Menu is not verified for CAT reads.");
    if (!this.#ready) throw new Error("Connect to an FT-891 before reading menu settings.");
    return this.run(async () => {
      await this.requireIdleReceive();
      return decodeMenuReply(id, await this.request(command));
    });
  }

  async requireIdleReceive() {
    // Read Auto Information without toggling it, even temporarily.
    if (await this.request("AI;") !== "AI0;") throw new Error("Expected AI0. Turn off Auto Information and close other CAT clients first.");
    if (await this.request("TX;") !== "TX0;") throw new Error("Return to idle receive with TX Watch off.");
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
    this.opening = Promise.resolve(port.open({ baudRate, dataBits: 8, stopBits: 2, parity: "none", flowControl: "none" }));
    await this.opening;
    if (this.stopped) throw this.stopped;
    this.reader = port.readable.getReader();
    this.writer = port.writable.getWriter();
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
          const pending = this.pending;
          if (!pending || pending.complete) throw new Error("Unsolicited CAT traffic. Close other CAT clients and check Auto Information.");
          if (byte > 127) throw new Error("Non-ASCII CAT reply.");
          pending.frame += String.fromCharCode(byte);
          const frame = pending.frame;
          const terminated = byte === 0x3b;
          if (frame.startsWith("FK") && (frame.length === 4 || terminated) && !frame.startsWith("FK01")) {
            throw new Error("Unsupported FK version. Expected FK01.");
          }
          if (frame.length > 56 || (frame.length === 56 && !terminated)) throw new Error("Oversized CAT reply.");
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
    if (this.stopped) throw this.stopped;
    if (!this.writer || this.pending || command.length > 46) throw new Error("Invalid CAT request.");
    const { promise, resolve } = Promise.withResolvers();
    const deadline = performance.now() + this.timeoutMs;
    const timeout = new Error("CAT timed out. Check the Enhanced port and Menu 05-06 baud rate.");
    let timer;
    const interrupted = new Promise((_, reject) => {
      this.pending = { frame: "", resolve, reject };
      timer = setTimeout(() => reject(timeout), this.timeoutMs);
    });
    try {
      const sent = this.writer.write(new TextEncoder().encode(command));
      const [frame] = await Promise.race([Promise.all([promise, sent]), interrupted]);
      if (this.stopped) throw this.stopped;
      if (performance.now() > deadline) throw timeout;
      return frame;
    } finally {
      clearTimeout(timer);
      this.pending = null;
    }
  }

  close(reason = new Error("Disconnected.")) {
    if (!this.stopped) {
      this.#ready = false;
      this.stopped = reason;
      this.pending?.reject(reason);
      this.closing = this.cleanup();
    }
    return this.closing;
  }

  async cleanup() {
    try {
      this.port?.removeEventListener("disconnect", this.unplug);
      if (!this.opening) return;
      try { await this.opening; } catch { return; }
      this.writer?.releaseLock();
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
