/**
 * Stock-backed cpu evidence for MAIN 01-10, not a boot-ROM or erase test.
 *
 * Run from the study root: node sim/tests/verify-panel-bridge.ts DECODED_DIR [--candidate PATH]
 */

import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { pathToFileURL } from "node:url";
import { RadioSim } from "../../tools/radiosim.ts";
import { compileRustProbe } from "../../tools/simbuild.ts";
import { readStockDecoded } from "../../tools/stock-main.ts";

const BOOT_CHECK = 0x1366;
const BRIDGE = 0x26310;
const BRIDGE_FLAGS = 0xff204c;
const PANEL_RX = 0xff2100;
const EXPECTED_CANDIDATE_SHA256 =
  "c6c66ad1516b13a9b504e0d85d30119ba56be286199a485317e0a5217970c7f5";

/** Original synthetic PANEL: no ready frame, reply only to received bytes. */
export function silentPeer(): Buffer {
  const vector = Buffer.alloc(0x400, 0);
  vector.writeUInt32BE(0x400, 0);
  const code = Buffer.from(
    [
      "017d483000fffe92", // enable PANEL SCI4 receive/transmit, no interrupts
      "6a2800fffe94736847f6", // wait for RDRF
      "6a2800fffe956aa800ff2100", // save received byte at PANEL_RX
      "0a086aa800fffe93", // send byte + 1, distinguish from local echo
      "017d480000fffe9440d8", // clear receive/transmit flags and poll again
    ].join(""),
    "hex",
  );
  return Buffer.concat([vector, code]);
}

export function packet(data: Uint8Array): Buffer {
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    sum = (sum + data[i]) & 0xff;
  }
  const out = Buffer.alloc(data.length + 1);
  out.set(data, 0);
  out[data.length] = -sum & 0xff;
  return out;
}

export function syntheticMap(): Buffer {
  const sizes = [
    ...Array<number>(8).fill(4096),
    32768,
    ...Array<number>(5).fill(65536),
  ];
  const body = Buffer.alloc(1 + sizes.length * 8);
  body[0] = 14;
  let off = 1;
  let start = 0;
  for (const size of sizes) {
    body.writeUInt32BE(start >>> 0, off);
    start += size;
    body.writeUInt32BE((start - 1) >>> 0, off + 4);
    off += 8;
  }
  const header = Buffer.alloc(3);
  header[0] = 0x36;
  header.writeUInt16BE(body.length, 1);
  return packet(Buffer.concat([header, body]));
}

function encodeHexToken(data: Uint8Array): string {
  if (data.length === 0) return "-";
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("hex");
}

class TimingDriver {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #rl: Interface;
  readonly #lines: AsyncIterator<string>;
  readonly #stderrChunks: string[] = [];

  constructor(binPath: string) {
    this.#child = spawn(binPath, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.#child.stderr.setEncoding("utf8");
    this.#child.stderr.on("data", (chunk: string) => {
      this.#stderrChunks.push(chunk);
    });
    this.#rl = createInterface({ input: this.#child.stdout, crlfDelay: Infinity });
    this.#lines = this.#rl[Symbol.asyncIterator]();
  }

  async #request(cmd: string): Promise<string> {
    this.#child.stdin.write(`${cmd}\n`);
    const next = await this.#lines.next();
    if (next.done) {
      throw new Error(
        `panel_bridge_timing exited unexpectedly while handling ${cmd.slice(0, 32)}: ${this.#stderrChunks.join("")}`,
      );
    }
    return next.value;
  }

  async boot(mainImage: Uint8Array, peer: Uint8Array): Promise<number> {
    const reply = await this.#request(`BOOT ${encodeHexToken(mainImage)} ${encodeHexToken(peer)}`);
    const m = /^OK (-?\d+)$/.exec(reply);
    if (!m) throw new Error(`unexpected BOOT reply: ${reply}`);
    return Number(m[1]);
  }

  async burst(
    frame: Uint8Array,
    spacing: number,
    lead: number,
    outbound: boolean,
    fasterTx: boolean,
  ): Promise<{ sent: number; overrun: number; error: number }> {
    const reply = await this.#request(
      `BURST ${spacing} ${lead} ${outbound ? 1 : 0} ${fasterTx ? 1 : 0} ${encodeHexToken(frame)}`,
    );
    const m = /^BURST (-?\d+) (\d+) (\d+)$/.exec(reply);
    if (!m) throw new Error(`unexpected BURST reply: ${reply}`);
    return { sent: Number(m[1]), overrun: Number(m[2]), error: Number(m[3]) };
  }

  async close(): Promise<void> {
    try {
      await this.#request("QUIT");
    } catch {
      // Process may already have exited.
    }
    this.#rl.close();
    this.#child.stdin.end();
    await new Promise<void>((resolveExit) => {
      if (this.#child.exitCode !== null || this.#child.signalCode !== null) {
        resolveExit();
        return;
      }
      this.#child.once("close", () => resolveExit());
    });
  }
}

export function testSilentPanelTimeout(mainImage: Uint8Array): void {
  using sim = new RadioSim(mainImage, silentPeer());
  const waiting: number[] = [];
  let forwarding: number | null = null;
  // Sample PCs rather than relying on a single instruction boundary:
  // both loops also call the scheduler and service interrupts.
  for (let ms = 1; ms <= 7000; ms++) {
    sim.stepMs(1);
    const pc = sim.status().mainPc;
    if (BOOT_CHECK <= pc && pc < 0x13a0) {
      waiting.push(ms);
    }
    if (BRIDGE <= pc && pc < 0x26410) {
      forwarding = ms;
      break;
    }
  }
  assert.ok(waiting.length > 0, "expected MAIN to wait in boot_panel_key_mode_check");
  assert.notEqual(forwarding, null, "expected MAIN to enter panel_firmware_passthrough_bridge");
  assert.ok(
    waiting[waiting.length - 1] - waiting[0] >= 4800,
    `waiting window too short: ${waiting[waiting.length - 1] - waiting[0]}ms`,
  );
  assert.ok(
    forwarding! - waiting[0] <= 5200,
    `forwarding transition too late: ${forwarding! - waiting[0]}ms`,
  );
  assert.equal(sim.readMainRam(BRIDGE_FLAGS) & 2, 2);
  assert.equal(sim.status().sci4PanelTxTotal, 0);
  assert.equal(sim.catRead().length, 0);

  for (const request of [0x45, 0x00, 0x9a, 0xff]) {
    assert.equal(sim.catWrite(Uint8Array.of(request)), 1);
    sim.stepMs(3);
    assert.equal(sim.readPanelRam(PANEL_RX), request);
    assert.deepEqual(sim.catRead(), Uint8Array.of((request + 1) & 0xff));
  }
  assert.equal(sim.status().sci5TxTotal, 4);
  assert.equal(sim.status().sci4PanelTxTotal, 4);
}

export async function testReplyTiming(
  mainImage: Uint8Array,
  candidateImage: Uint8Array | null = null,
): Promise<void> {
  const eraseMap = syntheticMap();
  const device = packet(
    Buffer.concat([Buffer.from([0x30, 15, 1, 13]), Buffer.from("4C03R5F61653R", "ascii")]),
  );
  const program = packet(
    Buffer.concat([
      Buffer.from([0x50, 0, 0, 0, 0]),
      Buffer.from(Array.from({ length: 128 }, (_, i) => i)),
    ]),
  );
  assert.deepEqual([eraseMap.length, device.length, program.length], [117, 18, 134]);

  // One slot per 1/16 bit. The manual locates the TDR transfer at
  // stop time, not a measured sub-bit phase. Sweep 0..2 bits early.
  const limits: Readonly<Record<number, readonly [number, number, number]>> = {
    160: [32, 33, 34],
    168: [65, 67, 69],
    174: [262, 270, 278],
  };
  const peer = silentPeer();
  const tmpDir = mkdtempSync(join(tmpdir(), "ft891-panel-bridge-"));
  try {
    const ext = process.platform === "win32" ? ".exe" : "";
    const binPath = join(tmpDir, `panel_bridge_timing${ext}`);
    const rsPath = join(import.meta.dirname, "panel_bridge_timing.rs");
    compileRustProbe(rsPath, binPath, { crateType: "bin" });

    const driver = new TimingDriver(binPath);
    try {
      const images: ReadonlyArray<readonly [string, Uint8Array | null]> = [
        ["stock", mainImage],
        ["rebuild", candidateImage],
      ];
      for (const [name, image] of images) {
        if (image === null) continue;
        assert.equal(image.length, 0x60000);
        assert.equal(await driver.boot(image, peer), 0);

        const check = async (
          frame: Uint8Array,
          spacing: number,
          lead: number,
          options: { outbound?: boolean; fasterTx?: boolean } = {},
        ): Promise<void> => {
          const outbound = options.outbound ?? false;
          const fasterTx = options.fasterTx ?? false;
          const { sent, overrun, error } = await driver.burst(
            frame,
            spacing,
            lead,
            outbound,
            fasterTx,
          );
          const ctx = `image=${name} length=${frame.length} spacing=${spacing} lead=${lead} outbound=${outbound} fasterTx=${fasterTx}`;
          // In this fixture only, the byte after the forwarded
          // prefix remains in RDR when the next arrival overruns.
          const limit =
            fasterTx || spacing === 176 ? frame.length : limits[spacing][Math.trunc(lead / 16)];
          if (frame.length > limit) {
            assert.deepEqual([sent, overrun, error], [limit, limit + 2, 1], ctx);
          } else {
            assert.deepEqual([sent, overrun, error], [frame.length, 0, 0], ctx);
          }
        };

        for (const lead of [0, 16, 32]) {
          await check(program, 176, lead, { outbound: true });
          await check(program, 160, lead, { outbound: true });
          await check(device, 160, lead);
          await check(eraseMap.subarray(0, 32), 160, lead);
          for (const size of [12, 16, 24, 128, 1024]) {
            const pattern = Buffer.alloc(size);
            for (let i = 0; i < size; i++) {
              pattern[i] = i & 0xff;
            }
            const hdr = Buffer.alloc(5);
            hdr[0] = 0x52;
            hdr.writeUInt32BE(size, 1);
            const reply = packet(Buffer.concat([hdr, pattern]));
            assert.equal(reply.length, size + 6);
            await check(reply, 160, lead);
            if (size === 1024) {
              for (const spacing of [168, 174, 176]) {
                await check(reply, spacing, lead);
              }
              await check(reply, 160, lead, { fasterTx: true });
            }
          }
          for (const spacing of [160, 168, 174, 176]) {
            await check(eraseMap, spacing, lead);
          }
          await check(eraseMap, 160, lead, { fasterTx: true });
        }
      }
    } finally {
      await driver.close();
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function testHealthyPanel(mainImage: Uint8Array, panelImage: Uint8Array): void {
  using sim = new RadioSim(mainImage, panelImage);
  sim.stepMs(2000);
  assert.ok(sim.status().sci4PanelTxTotal > 0);
  sim.stepMs(5000);
  assert.equal(sim.readMainRam(BRIDGE_FLAGS) & 2, 0);
  assert.ok(sim.status().lcdWriteCount > 0);
  assert.equal(sim.dspSummary().linkReady, true);
  assert.equal(sim.cat("ID;"), "ID0650;");
}

function parseCliArgs(argv: readonly string[]): {
  decoded: string;
  candidate: string | null;
} {
  let decoded: string | null = null;
  let candidate: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "usage: node sim/tests/verify-panel-bridge.ts DECODED_DIR [--candidate PATH]",
      );
      process.exit(0);
    } else if (arg === "--candidate") {
      if (i + 1 >= argv.length) {
        throw new Error("--candidate requires a path");
      }
      candidate = argv[++i];
    } else if (arg.startsWith("--candidate=")) {
      candidate = arg.slice("--candidate=".length);
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown option: ${arg}`);
    } else if (decoded === null) {
      decoded = arg;
    } else {
      throw new Error(`unexpected positional argument: ${arg}`);
    }
  }
  if (decoded === null) {
    throw new Error(
      "usage: node sim/tests/verify-panel-bridge.ts DECODED_DIR [--candidate PATH]",
    );
  }
  return { decoded, candidate };
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let parsed: { decoded: string; candidate: string | null };
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }

  let candidateImage: Buffer | null = null;
  if (parsed.candidate !== null) {
    const image = readFileSync(parsed.candidate);
    const digest = createHash("sha256").update(image).digest("hex");
    if (digest !== EXPECTED_CANDIDATE_SHA256) {
      console.error("not the expected MAIN rebuild");
      return 2;
    }
    candidateImage = image;
  }

  const mainImage = readStockDecoded(join(parsed.decoded, "AH065_M_V0110.bin"), "MAIN");
  const panelImage = readStockDecoded(join(parsed.decoded, "AH065_P_V0101.bin"), "PANEL");

  testSilentPanelTimeout(mainImage);
  await testReplyTiming(mainImage, candidateImage);
  testHealthyPanel(mainImage, panelImage);
  console.log("PASS PANEL BRIDGE: silent timeout, reply timing sweep, and healthy panel boot");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
