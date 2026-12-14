// DSP 02-05 synthetic main-loop frame gate through the first RX demod decision.
import { words } from "./words.ts";

export const STACK = 0x11835d20, STORE = 0x80000000, WORK = 0x118270a0;
export const SOURCES = [0x118264a0, 0x11826aa0] as const;
const READY = 0x11825c9c, SCOPE = 0x118329d2, FILTER_TAIL = 0x11832a34;
const MODE = 0x1183206e, LAST = 0x11835ec8, DIRTY = 0x11835eca;
const GPIO_SET = 0x01e26018, SYNC = 0x11825c88;
const DEMOD_LINK = 0x11804b16, SCOPE_LINK = 0x11804ac4;

type FrameOptions = {
  ready?: number; scope?: number; tx?: number; key?: number; filterTail?: number;
  bank?: 0 | 1; mode?: number; last?: number; dirty?: number;
};

// Width zero records the link, stack pointer and any incoming argument registers.
export function boundary(pc: number, link: number, sp: number, ...args: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(link, sp, ...args)]);
}

function access(address: number, data: Buffer): Buffer {
  return Buffer.concat([words(address), Buffer.of(data.length), data]);
}

function half(address: number, value: number): Buffer {
  return access(address, words(value).subarray(0, 2));
}

export function demodExit(
  mode: number, refresh: boolean, source: number,
): [target: number, link: number, a4: number] {
  if (mode === 5) return refresh ? [0x11815600, 0x118135f0, source] : [0x1181562c, 0x118135f8, source];
  if (mode === 6) return refresh ? [0x118101a0, 0x118135ac, source] : [0x11810270, 0x118135b4, source];

  let resume: number, side: number;
  if ([0, 3, 4].includes(mode)) [resume, side] = [0x11813636, 1];
  else if ([1, 8, 9].includes(mode)) [resume, side] = [0x1181352e, 0];
  else if (mode === 2) [resume, side] = [0x11813676, 0];
  else if (mode === 7) [resume, side] = [0x1181356e, 1];
  else [resume, side] = [0x118134ee, 0];
  // Skipping SSB setup preserves the caller's link and the incoming source in A4.
  return refresh ? [0x11815760, resume, side] : [resume, DEMOD_LINK, source];
}

export function frameTask(seed: number, {
  ready = 1, scope = 0, tx = 0, key = 0, filterTail = 0, bank = 0, mode = 5, last = 5, dirty = 0,
}: FrameOptions = {}): Buffer {
  const events = [boundary(0x11817380, 0x11804a88, STACK)];
  const reg = (offset: number) => seed ? seed ^ offset : 0;
  // The ABI helpers use A3 for their own link and save the caller's B3.
  const saved = [words(0x11835d28)];
  for (const low of [0x38, 0x1030, 0x30, 0x1028, 0x28]) saved.push(words(reg(low), reg(low + 4)));
  saved.push(words(reg(0x1008), 0x11800000));
  for (const [i, data] of saved.entries()) events.push(access(STORE | (STACK - 8 * i), data));
  const sp = STACK - 56;
  events.push(half(READY, ready));
  if (!ready) {
    events.push(boundary(0x11817360, 0x11804cc4, sp));
    for (let i = saved.length - 1; i >= 0; i--) events.push(access(STACK - 8 * i, saved[i]));
    return Buffer.concat(events);
  }

  events.push(access(STORE | GPIO_SET, words(1 << 17)), half(STORE | READY, 0),
    boundary(0x1180e08c, SCOPE_LINK, sp), half(SCOPE, scope), boundary(SCOPE_LINK, SCOPE_LINK, sp, scope));
  if (scope) {
    events.push(boundary(0x11804c88, SCOPE_LINK, sp));
    return Buffer.concat(events);
  }
  events.push(half(0x11825c86, tx));
  if (tx) {
    events.push(half(SYNC, key));
    events.push(tx === 1 && key === 1 ? boundary(0x11804bf4, SCOPE_LINK, sp) : boundary(0x1180af30, 0x11804b58, sp));
    return Buffer.concat(events);
  }

  const source = SOURCES[bank];
  events.push(half(FILTER_TAIL, filterTail), access(0x11835d64, words(source)));
  if (filterTail) {
    events.push(half(FILTER_TAIL, filterTail), boundary(0x11804b20, SCOPE_LINK, sp));
    return Buffer.concat(events);
  }

  events.push(boundary(0x11813460, DEMOD_LINK, sp, source, WORK),
    access(STORE | sp, words(1 << 17)), access(STORE | (sp - 8), words(GPIO_SET, READY)),
    half(MODE, mode), half(LAST, last), half(DIRTY, dirty), half(STORE | LAST, mode));
  const refresh = dirty | Number(mode !== last);
  events.push(half(STORE | DIRTY, refresh));
  const [target, link, a4] = demodExit(mode, refresh !== 0, source);
  events.push(boundary(target, link, sp - 16, a4, WORK));
  return Buffer.concat(events);
}

export function* frameWindows(seed: number): Generator<[label: string, record: Buffer]> {
  yield ["init", Buffer.concat([half(STORE | DIRTY, 1), half(STORE | LAST, 0xff)])];
  yield ["cold", frameTask(seed, { last: 0xff, dirty: 1 })];
  for (const ready of [0, 1, 2, 0x8000]) yield [`ready=${ready}`, frameTask(seed, { ready })];
  yield ["scope", frameTask(seed, { scope: 1 })];
  yield ["scope + TX", frameTask(seed, { scope: 0x8000, tx: 1 })];
  for (const [tx, key] of [[1, 0], [1, 1], [0x8000, 0]]) {
    yield [`tx=${tx} key=${key}`, frameTask(seed, { tx, key })];
  }
  for (const filterTail of [1, 0x8000]) yield [`filter=${filterTail}`, frameTask(seed, { filterTail })];
  for (const mode of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0x105, 0xffff]) {
    for (const [last, dirty] of [[mode, 0], [mode ^ 0x100, 0], [mode, 2], [mode ^ 1, 0x8000]]) {
      yield [`mode=${mode} last=${last} dirty=${dirty}`, frameTask(seed, { bank: 1, mode, last, dirty })];
    }
  }
}

export function checkRxFrames(bytes: Uint8Array): void {
  let offset = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    // Slot 0x52 varies between runs but the frame task must not access it.
    for (const slot of [0x32, 0xab57]) {
      for (const [label, expected] of frameWindows(seed)) {
        const end = offset + expected.length;
        if (!expected.equals(bytes.subarray(offset, end))) {
          throw new Error(`unexpected RX frame: seed=0x${seed.toString(16)} slot 0x52=0x${slot.toString(16)} ${label}`);
        }
        offset = end;
      }
    }
  }
  if (offset !== bytes.length) throw new Error("extra RX frame accesses");
}
