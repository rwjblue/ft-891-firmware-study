/**
 * Browser WebSocket client for live KiwiSDR `mod=iq` complex baseband streams.
 *
 * Mirrors `crates/ft891-sim-cli/src/rig/kiwisdr.rs`: speaks the KiwiSDR `/kiwi/<ts>/SND`
 * protocol, decodes big-endian and little-endian 16-bit signed IQ packets into normalized
 * interleaved Float32 `[I, Q]` pairs, reports S-meter dBm, and auto-follows the simulated
 * FT-891 VFO whenever it moves more than 3 kHz from the KiwiSDR center frequency.
 *
 * Clean-room MIT implementation.
 */

const SND_FLAG_MODE_IQ = 0x08;
const SND_FLAG_COMPRESSED = 0x10;
const SND_FLAG_LITTLE_ENDIAN = 0x80;
const SND_HEADER_BYTES = 10;
const SND_GPS_BYTES = 10;
const RETUNE_THRESHOLD_HZ = 3_000;
const RETUNE_MIN_INTERVAL_MS = 250;
const KEEPALIVE_INTERVAL_MS = 5_000;

function isLoopbackHost(hostname) {
  const h = String(hostname || "").toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
}

/**
 * Parse and validate a user-entered KiwiSDR endpoint for browser WebSocket use.
 *
 * Accepts `wss://host[:port]`, `ws://127.0.0.1:8074`, `ws://localhost:...`, or `host[:port]`.
 * On `https:` pages, non-loopback `ws://` URLs are flagged with `mixedContentBlocked: true`
 * and actionable guidance for either `wss://` or `ft891-rig --kiwi-relay`.
 */
export function parseKiwiEndpoint(raw, pageProtocol = "https:") {
  const trimmed = String(raw || "").trim();
  if (!trimmed) {
    return {
      ok: false,
      wsUrl: "",
      displayHost: "",
      isLocalhost: false,
      mixedContentBlocked: false,
      error: "Enter a KiwiSDR URL (e.g. wss://host:8073 or ws://127.0.0.1:8074).",
    };
  }

  let candidate = trimmed;
  if (/^https?:\/\//i.test(candidate)) {
    candidate = candidate.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
  } else if (!/^wss?:\/\//i.test(candidate)) {
    const bareHost = candidate.split("/")[0].split(":")[0];
    const scheme = isLoopbackHost(bareHost) || pageProtocol !== "https:" ? "ws://" : "wss://";
    const hasPort = /:\d+(?:\/|$)/.test(candidate);
    candidate = `${scheme}${candidate}${hasPort ? "" : ":8073"}`;
  }

  let url;
  try {
    url = new URL(candidate);
  } catch {
    return {
      ok: false,
      wsUrl: "",
      displayHost: "",
      isLocalhost: false,
      mixedContentBlocked: false,
      error: `Invalid KiwiSDR URL: ${trimmed}`,
    };
  }

  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    return {
      ok: false,
      wsUrl: "",
      displayHost: "",
      isLocalhost: false,
      mixedContentBlocked: false,
      error: "KiwiSDR endpoint must use ws:// or wss://.",
    };
  }

  const loopback = isLoopbackHost(url.hostname);
  const displayHost = url.host;
  const basePath = url.pathname.replace(/\/+$/, "");
  const wsBase = `${url.protocol}//${url.host}${basePath}`;

  if (pageProtocol === "https:" && url.protocol === "ws:" && !loopback) {
    return {
      ok: false,
      wsUrl: wsBase,
      displayHost,
      isLocalhost: false,
      mixedContentBlocked: true,
      error:
        `Browsers block plain ws:// from HTTPS pages. Use a wss:// KiwiSDR, or run ` +
        `"ft891-rig --kiwi-relay 127.0.0.1:8074 --kiwisdr ${displayHost}" and connect to ws://127.0.0.1:8074.`,
    };
  }

  return {
    ok: true,
    wsUrl: wsBase,
    displayHost,
    isLocalhost: loopback,
    mixedContentBlocked: false,
    error: "",
  };
}

/**
 * Decode a binary KiwiSDR `SND` packet in uncompressed `mod=iq` mode.
 * Returns `{ seq, smeterDbm, frames, iq }` where `iq` is a Float32Array of interleaved `[I, Q]`,
 * or `null` for non-SND / non-IQ / compressed / truncated frames.
 */
export function parseKiwiSndIqPacket(raw) {
  const bytes =
    raw instanceof Uint8Array
      ? raw
      : raw instanceof ArrayBuffer
        ? new Uint8Array(raw)
        : ArrayBuffer.isView(raw)
          ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
          : null;
  if (!bytes || bytes.length < SND_HEADER_BYTES + SND_GPS_BYTES + 4) return null;
  if (bytes[0] !== 0x53 || bytes[1] !== 0x4e || bytes[2] !== 0x44) return null; // "SND"

  const flags = bytes[3];
  if ((flags & SND_FLAG_MODE_IQ) === 0 || (flags & SND_FLAG_COMPRESSED) !== 0) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seq = view.getUint32(4, true);
  const smeterRaw = view.getUint16(8, false);
  const smeterDbm = 0.1 * smeterRaw - 127.0;

  const payloadOff = SND_HEADER_BYTES + SND_GPS_BYTES;
  const payloadBytes = bytes.length - payloadOff;
  const frames = payloadBytes >>> 2;
  if (frames === 0) return null;

  const littleEndian = (flags & SND_FLAG_LITTLE_ENDIAN) !== 0;
  const iq = new Float32Array(frames * 2);
  const scale = 1 / 32768;
  for (let i = 0; i < frames; i++) {
    const off = payloadOff + i * 4;
    iq[i * 2] = view.getInt16(off, littleEndian) * scale;
    iq[i * 2 + 1] = view.getInt16(off + 2, littleEndian) * scale;
  }
  return { seq, smeterDbm, frames, iq };
}

/**
 * Parse a KiwiSDR text `MSG` frame (e.g. `MSG sample_rate=12000 ...` or `MSG badp=1`).
 */
export function parseKiwiMsgText(text) {
  const s = String(text || "").trim();
  if (!s.startsWith("MSG ")) return null;
  const fields = {};
  for (const token of s.slice(4).split(/\s+/)) {
    const eq = token.indexOf("=");
    if (eq > 0) {
      fields[token.slice(0, eq)] = token.slice(eq + 1);
    }
  }
  const out = {};
  const rateStr = fields.audio_rate || fields.sample_rate;
  if (rateStr) {
    const hz = Math.round(Number.parseFloat(rateStr));
    if (Number.isFinite(hz) && hz >= 4_000 && hz <= 48_000) {
      out.sampleRateHz = hz;
    }
  }
  if (fields.badp && fields.badp !== "0") out.error = "KiwiSDR rejected password (badp).";
  if (fields.too_busy) out.error = `KiwiSDR is busy (${fields.too_busy} slots full).`;
  if (fields.down && fields.down !== "0") out.error = "KiwiSDR receiver is offline/down.";
  return out;
}

function clampVfoHz(hz) {
  const n = Math.round(Number(hz) || 14_030_000);
  return Math.max(30_000, Math.min(30_000_000, n));
}

/**
 * Create a live KiwiSDR WebSocket I/Q client that streams complex frames and auto-retunes
 * as the FT-891 VFO moves.
 */
export function createKiwiSdrClient({
  endpoint,
  password = "",
  user = "ft891-sim",
  initialVfoHz = 14_030_000,
  pageProtocol = typeof location !== "undefined" ? location.protocol : "https:",
  WebSocketImpl = typeof WebSocket !== "undefined" ? WebSocket : null,
  nowFn = () => Date.now(),
  onIqFrames = () => {},
  onConfig = () => {},
  onStatus = () => {},
} = {}) {
  const parsed = parseKiwiEndpoint(endpoint, pageProtocol);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  if (typeof WebSocketImpl !== "function") {
    throw new Error("WebSocket is not available in this browser.");
  }

  let closed = false;
  let centerHz = clampVfoHz(initialVfoHz);
  let sampleRateHz = 12_000;
  let smeterDbm = -120;
  let framesRx = 0;
  let lastRetuneAt = 0;
  let keepaliveTimer = null;

  const ts = Math.floor(nowFn() / 1000);
  const fullUrl = `${parsed.wsUrl}/kiwi/${ts}/SND`;
  const ws = new WebSocketImpl(fullUrl);
  ws.binaryType = "arraybuffer";

  const emitStatus = (state, detail = "") => {
    onStatus({
      state,
      detail,
      endpoint: parsed.displayHost,
      centerHz,
      sampleRateHz,
      smeterDbm,
      framesRx,
    });
  };

  const sendTune = (hz) => {
    centerHz = clampVfoHz(hz);
    const khz = (centerHz / 1000).toFixed(3);
    if (ws.readyState === 1) {
      ws.send(`SET mod=iq low_cut=-6000 high_cut=6000 freq=${khz}`);
    }
    onConfig({ centerHz, sampleRateHz });
  };

  queueMicrotask(() => {
    if (!closed) emitStatus("connecting");
  });

  ws.addEventListener("open", () => {
    if (closed) return;
    const pass = password ? String(password).trim() : "#";
    ws.send(`SET auth t=kiwi p=${pass}`);
    ws.send(`SET ident_user=${String(user || "ft891-sim").trim()}`);
    ws.send("SET AR OK in=12000 out=44100");
    ws.send("SET compression=0");
    ws.send("SET agc=0 hang=0 thresh=-100 slope=6 decay=1000 manGain=50");
    sendTune(centerHz);
    keepaliveTimer = setInterval(() => {
      if (!closed && ws.readyState === 1) {
        try {
          ws.send("SET keepalive");
        } catch {
          // ignore
        }
      }
    }, KEEPALIVE_INTERVAL_MS);
    emitStatus("connected");
  });

  ws.addEventListener("message", (ev) => {
    if (closed) return;
    const data = ev.data;
    if (typeof data === "string") {
      const msg = parseKiwiMsgText(data);
      if (!msg) return;
      if (msg.error) {
        emitStatus("error", msg.error);
        close();
        return;
      }
      if (msg.sampleRateHz && msg.sampleRateHz !== sampleRateHz) {
        sampleRateHz = msg.sampleRateHz;
        onConfig({ centerHz, sampleRateHz });
        emitStatus(framesRx > 0 ? "streaming" : "connected");
      }
      return;
    }

    const handleBytes = (buf) => {
      const u8 = new Uint8Array(buf);
      if (u8.length >= 4 && u8[0] === 0x4d && u8[1] === 0x53 && u8[2] === 0x47 && u8[3] === 0x20) {
        // Binary-framed "MSG ..." text from KiwiSDR
        const text = new TextDecoder().decode(u8);
        const msg = parseKiwiMsgText(text);
        if (msg?.error) {
          emitStatus("error", msg.error);
          close();
          return;
        }
        if (msg?.sampleRateHz && msg.sampleRateHz !== sampleRateHz) {
          sampleRateHz = msg.sampleRateHz;
          onConfig({ centerHz, sampleRateHz });
        }
        return;
      }
      const pkt = parseKiwiSndIqPacket(u8);
      if (!pkt) return;
      smeterDbm = pkt.smeterDbm;
      const wasFirst = framesRx === 0;
      framesRx += pkt.frames;
      onIqFrames(pkt.iq, pkt);
      if (wasFirst || framesRx % 4096 < pkt.frames) {
        emitStatus("streaming");
      }
    };

    if (data instanceof ArrayBuffer) {
      handleBytes(data);
    } else if (ArrayBuffer.isView(data)) {
      handleBytes(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    } else if (data && typeof data.arrayBuffer === "function") {
      data.arrayBuffer().then((buf) => {
        if (!closed) handleBytes(buf);
      });
    }
  });

  ws.addEventListener("error", () => {
    if (closed) return;
    emitStatus("error", `WebSocket connection failed for ${parsed.displayHost}`);
  });

  ws.addEventListener("close", () => {
    if (keepaliveTimer) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
    if (!closed) {
      closed = true;
      emitStatus("closed");
    }
  });

  function setVfoHz(vfoHz) {
    if (closed) return false;
    const clamped = clampVfoHz(vfoHz);
    if (Math.abs(clamped - centerHz) <= RETUNE_THRESHOLD_HZ) return false;
    const now = nowFn();
    if (now - lastRetuneAt < RETUNE_MIN_INTERVAL_MS) return false;
    lastRetuneAt = now;
    sendTune(clamped);
    emitStatus(framesRx > 0 ? "streaming" : "connected");
    return true;
  }

  function close() {
    if (closed) return;
    closed = true;
    if (keepaliveTimer) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
    try {
      ws.close();
    } catch {
      // ignore
    }
    emitStatus("closed");
  }

  return {
    url: fullUrl,
    endpoint: parsed.displayHost,
    setVfoHz,
    close,
    getStatus: () => ({
      state: closed ? "closed" : framesRx > 0 ? "streaming" : "connected",
      endpoint: parsed.displayHost,
      centerHz,
      sampleRateHz,
      smeterDbm,
      framesRx,
    }),
  };
}
