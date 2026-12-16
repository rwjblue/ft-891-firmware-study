import { acquireRadioLock } from "./radio_lock.js";

// Unlike the read-only backup transport, FK must never clear or queue input.
// Accept one bounded reply, including while the serial write is completing.
export class PresetCat {
  constructor(onFailure, timeoutMs = 1200) {
    this.onFailure = onFailure;
    this.timeoutMs = timeoutMs;
  }

  async open(baudRate) {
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
    if (this.pending || command.length > 46) throw new Error("Invalid CAT request.");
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
