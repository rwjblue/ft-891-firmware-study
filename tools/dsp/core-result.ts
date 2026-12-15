// DSP 02-05: the legacy core probe's composite `result` report.
import { checkUartWriteMaskPrefix, UART_WRITE_MASK_BYTES } from "./uart-write-mask.ts";

const RING_SLOTS = 32, RING_FILL = 0x5a;

function halfwords(...values: number[]): Buffer {
  const data = Buffer.alloc(values.length * 2);
  values.forEach((value, i) => data.writeUInt16LE(value, i * 2));
  return data;
}

function txState(head: number, queued: number, ring: Buffer): Buffer {
  const tail = (head + queued) % RING_SLOTS;
  // IER shadow, head, tail, count, busy, then TX RAM.
  return Buffer.concat([halfwords(queued ? 3 : 1, head, tail, queued, Number(queued > 0)), ring]);
}

function ringTrial(): Buffer {
  const fill = Buffer.alloc(RING_SLOTS, RING_FILL);
  // Reset both cursors and counts without clearing RAM, then write IER.
  return Buffer.concat([txState(0, 0, fill), halfwords(0, 0, 0), fill, Buffer.of(1)]);
}

function edgeTrial(substep: number): Buffer {
  // Index, substep, binary32 linear gain, active, direction. These are
  // predictor initial conditions, not generated ramp samples.
  const up = substep !== 0;
  const gain = Buffer.alloc(4);
  gain.writeFloatLE(Number(up));
  return Buffer.concat([halfwords(up ? 94 : 0, substep), gain, halfwords(1, Number(!up))]);
}

function receivePop(value: number, head: number, tail: number, count: number): Buffer {
  const record = Buffer.alloc(10);
  record.writeInt32LE(value);
  record.writeUInt16LE(head, 4);
  record.writeUInt16LE(tail, 6);
  record.writeUInt16LE(count, 8);
  return record;
}

function replyTrial(start: number): Buffer {
  const ring = Buffer.alloc(RING_SLOTS, RING_FILL);
  const snapshots: Buffer[] = [];
  function snapshot(sent: number, queued: number, ...stores: number[]): void {
    const head = (start + sent) % RING_SLOTS;
    // The length counts bytes in the ordered (port offset, byte) pairs.
    snapshots.push(txState(head, queued, ring), Buffer.of(stores.length, ...stores));
  }

  const thr = 0, ier = 4;
  ring[start] = 0x96;
  snapshot(1, 0, ier, 3, thr, 0x96, ier, 1); // Ready on the first push.
  ring[(start + 1) % RING_SLOTS] = 0x31;
  snapshot(1, 1, ier, 3); // Blocked: arm transmit interrupts.
  ring[(start + 2) % RING_SLOTS] = 0xe2;
  snapshot(1, 2); // Already busy: no immediate send, even when ready.
  snapshot(1, 2); // Still blocked on the first drain.
  snapshot(2, 1, thr, 0x31);
  snapshot(3, 0, thr, 0xe2, ier, 1);
  return Buffer.concat(snapshots);
}

// Expected records in report order, after the independently supplied write mask.
export function* coreResultTrials(): Generator<[label: string, record: Buffer]> {
  for (const trial of [0, 1]) yield [`UART0 ring state (trial ${trial})`, ringTrial()];
  for (const trial of [0, 1]) {
    for (const substep of [0, 2, 4, 6]) {
      yield [`CW edge state (trial ${trial}, substep ${substep})`, edgeTrial(substep)];
    }
  }
  for (const saved of [11, 4]) {
    for (let old = 0; old < 10; old++) {
      for (let mode = 0; mode < 10; mode++) {
        if (old === mode) continue;
        // Active mode, ten cached widths, preserved CW command.
        const cache = Array.from({ length: 10 }, (_, i) => i === 2 || i === 7 ? saved : i % 3);
        cache[mode] = 999;
        yield [`RX cache or CW register on ${old} -> ${mode} (CW ${saved})`, halfwords(mode, ...cache, saved)];
      }
    }
  }
  for (const trial of [0, 1]) {
    for (let start = 0; start < RING_SLOTS; start++) {
      for (let n = 0; n < RING_SLOTS; n++) {
        const slot = (start + n) % RING_SLOTS;
        const value = (RING_SLOTS * start + slot) % 256;
        yield [`UART0 pop at start ${start}, slot ${slot} (trial ${trial})`,
          receivePop(value, (slot + 1) % RING_SLOTS, start, RING_SLOTS - 1 - n)];
      }
      yield [`empty UART0 pop at start ${start} (trial ${trial})`, receivePop(-1, start, start, 0)];
    }
  }
  for (const trial of [0, 1]) {
    for (let start = 0; start < RING_SLOTS; start++) {
      yield [`UART0 reply queue or port writes at start ${start} (trial ${trial})`, replyTrial(start)];
    }
  }
}

function checkWriteMask(actual: Uint8Array, expected: Uint8Array): number {
  for (const mask of [actual, expected]) {
    if (mask?.length !== UART_WRITE_MASK_BYTES || mask.some(value => value !== 0 && value !== 1)) {
      throw new Error(`expected ${UART_WRITE_MASK_BYTES} binary write enables`);
    }
  }
  let enabled = 0, differences = 0;
  for (const [i, value] of actual.entries()) {
    enabled += value;
    if (value !== expected[i]) differences++;
  }
  if (differences) throw new Error(`${differences}/${UART_WRITE_MASK_BYTES} write enables differ`);
  return enabled;
}

function checkCoreResultRecords(bytes: Uint8Array): void {
  let offset = UART_WRITE_MASK_BYTES;
  for (const [label, expected] of coreResultTrials()) {
    const end = offset + expected.length;
    if (end > bytes.length) throw new Error(`incomplete core result: ${label}`);
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`unexpected ${label}`);
    offset = end;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing core result data");
}

export function checkCoreResult(bytes: Uint8Array, expectedMask: Uint8Array): { enabled: number } {
  const enabled = checkWriteMask(bytes.subarray(0, UART_WRITE_MASK_BYTES), expectedMask);
  checkCoreResultRecords(bytes);
  return { enabled };
}

export function checkCoreResultReport(bytes: Uint8Array) {
  const { counts } = checkUartWriteMaskPrefix(bytes);
  checkCoreResultRecords(bytes);
  return counts;
}
