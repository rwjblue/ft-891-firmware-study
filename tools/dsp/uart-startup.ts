// DSP 02-05 synthetic global interrupt setup and separate UART0 startup calls.
import { words } from "./words.ts";

const PSC = 0x01c10000, PINMUX3 = 0x01c1412c, UART = 0x01c42000;
const INTMUX1 = 0x01800104, ISTP = 0x11802000;
const STORE = 0x80000000, INT6 = 1 << 6;

function uartSetup(delayed: boolean): Buffer {
  const events = [words(0x11817208, 0x1180f1f4, PSC, 9, 0, 3)];
  function access(address: number, value: number, width: 1 | 2 | 4 = 4): void {
    events.push(words(address), Buffer.of(width), words(value).subarray(0, width));
  }

  access(STORE | (PSC + 0xa24), 3);
  access(STORE | (PSC + 0x120), 1);
  for (const value of delayed ? [0x40000003, 0x40000002] : [0]) access(PSC + 0x128, value);
  for (const value of delayed ? [0x8302, 0x8323, 0x8303] : [3]) access(PSC + 0x824, value);
  const pins = delayed ? 0xffffffff : 0;
  access(PINMUX3, pins);
  access(STORE | PINMUX3, (pins & 0xff00ffff) | 0x220000);

  // Only PWREMU_MGMT uses a halfword. Both accesses at +8 write FCR.
  access(STORE | (UART + 0x30), 0x6001, 2);
  for (const [offset, value] of [[0x34, 0], [0x20, 44], [0x24, 1], [12, 3], [8, 7], [8, 1]]) {
    access(STORE | (UART + offset), value, 1);
  }

  // Each call records B3, CPU IER/IFR/CSR and any arguments at entry.
  let ier = delayed ? 0xa5d2 : 0x92, pending = delayed ? 0xcafefffb : 0xf0;
  const csr = delayed ? 0x20001111 : 0;
  events.push(words(0x11817210, ier, pending, csr, 6, 0x26));
  const mux = delayed ? 0xc2f75619 : 0;
  access(INTMUX1, mux);
  access(STORE | INTMUX1, (mux & 0xff80ffff) | (0x26 << 16));
  pending &= ~INT6;
  events.push(words(0x11817218, ier, pending, csr, 6));
  ier |= INT6;
  events.push(words(0x11817220, ier, pending, csr));

  const received = delayed ? 0x83 : 0x7f;
  access(STORE | (UART + 4), 1, 1); // UART IER
  access(STORE | UART, 0, 1); // THR
  access(UART, received, 1); // RBR returns in A4 without entering the ring.
  events.push(words(ISTP, ier, pending, csr, received));
  const state = Buffer.alloc(5 * 2), fill = Buffer.alloc(32, 0x5a);
  state.writeUInt16LE(1);
  return Buffer.concat([...events, state, fill, Buffer.alloc(3 * 2), fill]);
}

export function* uartStartupTrials(): Generator<[label: string, record: Buffer]> {
  for (const seed of [0, 0x5a5a5a5a]) {
    // The isolated global call clears IFR bits 15:4 and leaves GIE alone.
    const pending = seed ? 0xdeadfff7 : 0, csr = seed ? 0x20001111 : 0;
    yield ["global", words(ISTP, 2, pending & ~0xfff0, csr)];
    yield ["immediate", uartSetup(false)];
    yield ["delayed", uartSetup(true)];
  }
}

export function checkUartStartup(bytes: Uint8Array): void {
  let offset = 0;
  for (const [label, expected] of uartStartupTrials()) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) {
      throw new Error(`unexpected UART0 startup result (${label})`);
    }
    offset = end;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing UART0 startup data");
}
