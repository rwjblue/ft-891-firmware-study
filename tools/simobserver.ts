/**
 * Generic, patch-policy-free dynamic execution & FRAM tracker for RadioSim observer streams.
 *
 * Consumes chronologically ordered `ObsEvent` batches drained from `RadioSim`
 * and tracks per-board dynamic invocations, permitted tail transfers, IRQ/trap
 * foreground suspension, foreground instruction budgets vs. absolute stack
 * headroom, foreground-only service ISR guards, and decoded FRAM SPI transaction
 * completeness.
 */

import {
  OBS_FRAM_FLAG_AMBIGUOUS,
  OBS_FRAM_FLAG_COMMITTED,
  OBS_FRAM_FLAG_PARTIAL,
  type ObsEvent,
} from "./radiosim.ts";

export class TrackerViolation extends Error {
  readonly rule: string;
  readonly event: ObsEvent | null;

  constructor(rule: string, message: string, event: ObsEvent | null = null) {
    let loc = "";
    if (event !== null) {
      loc =
        ` [board=${event.board} seq=${event.seq} ms=${event.simMs} ` +
        `pc=0x${event.pc.toString(16).padStart(6, "0")} irq_depth=${event.irqDepth}]`;
    }
    super(`${rule}${loc}: ${message}`);
    this.name = "TrackerViolation";
    this.rule = rule;
    this.event = event;
  }
}

export interface InvocationFrame {
  board: string;
  callerPc: number;
  targetPc: number;
  expectedRetPc: number;
  preCallSp: number;
  entrySp: number;
  entryFgInsn: number;
  entryTotalInsn: number;
  irqDepth: number;
  actor: string | null;
  minSp: number;
  tailHistory: Array<[number, number]>;
  permissions: Set<string>;
}

export interface CompletedInvocation {
  readonly board: string;
  readonly actor: string | null;
  readonly targetPc: number;
  readonly callerPc: number;
  readonly expectedRetPc: number;
  readonly preCallSp: number;
  readonly fgInsns: number;
  readonly totalInsns: number;
  readonly maxStackBytes: number;
  readonly irqDepth: number;
  readonly tailHistory: readonly (readonly [number, number])[];
}

export interface BoardExecutionTrackerOptions {
  board?: string;
  resolveActor?: (pc: number) => string | null;
  foregroundOnlyEntries?: Iterable<number>;
  permittedTailEdges?: Iterable<readonly [number, number]>;
  stackLo?: number;
  stackHi?: number;
}

function edgeKey(from: number, to: number): string {
  return `${from}:${to}`;
}

export class BoardExecutionTracker {
  readonly board: string;
  readonly #resolveActor: (pc: number) => string | null;
  readonly foregroundOnlyEntries: Set<number>;
  readonly #permittedTailEdgeKeys: Set<string>;
  readonly stackLo: number;
  readonly stackHi: number;

  readonly frames: InvocationFrame[] = [];
  readonly completed: CompletedInvocation[] = [];
  irqDepth = 0;
  epoch: number | null = null;
  readonly epochTransitions: Array<[number, number]> = [];
  readonly framEvents: ObsEvent[] = [];
  readonly incompleteFramEvents: ObsEvent[] = [];
  lastPc: number | null = null;

  constructor(options: BoardExecutionTrackerOptions = {}) {
    this.board = options.board ?? "main";
    this.#resolveActor = options.resolveActor ?? (() => null);
    this.foregroundOnlyEntries = new Set(options.foregroundOnlyEntries ?? []);
    this.#permittedTailEdgeKeys = new Set();
    for (const [from, to] of options.permittedTailEdges ?? []) {
      this.#permittedTailEdgeKeys.add(edgeKey(from, to));
    }
    this.stackLo = options.stackLo ?? 0xff2000;
    this.stackHi = options.stackHi ?? 0xffc000;
  }

  /** Return the currently executing frame (null if foreground is suspended during IRQ). */
  get activeFrame(): InvocationFrame | null {
    if (this.frames.length === 0) return null;
    const top = this.frames[this.frames.length - 1];
    if (top.irqDepth !== this.irqDepth) return null;
    return top;
  }

  /** Return permissions held by the active frame only (empty during IRQ suspension or callee). */
  get activePermissions(): ReadonlySet<string> {
    const frame = this.activeFrame;
    if (frame === null) return new Set();
    return new Set(frame.permissions);
  }

  /** Grant a dynamic right to the currently active frame only (never inherited by callees). */
  grantPermission(perm: string): void {
    const frame = this.activeFrame;
    if (frame === null) {
      throw new TrackerViolation(
        "tracker.no_active_frame",
        `cannot grant permission ${JSON.stringify(perm)} with no active frame at irq_depth=${this.irqDepth}`,
      );
    }
    frame.permissions.add(perm);
  }

  #recordSp(sp: number): void {
    if (sp < this.stackLo || sp > this.stackHi) return;
    for (const frame of this.frames) {
      if (sp < frame.minSp) {
        frame.minSp = sp;
      }
    }
  }

  #syncEpoch(event: ObsEvent): void {
    if (this.epoch === null) {
      this.epoch = event.epoch;
      return;
    }
    if (event.epoch === this.epoch) return;
    if (event.epoch < this.epoch) {
      throw new TrackerViolation(
        "tracker.epoch_regression",
        `observer epoch regressed from ${this.epoch} to ${event.epoch}`,
        event,
      );
    }
    this.epochTransitions.push([this.epoch, event.epoch]);
    this.epoch = event.epoch;
    this.frames.length = 0;
    this.irqDepth = 0;
    this.lastPc = null;
  }

  /** Process one chronologically ordered `ObsEvent`. */
  feed(event: ObsEvent): void {
    this.#syncEpoch(event);
    if (event.board === "fram") {
      if (this.board === "main") {
        this.framEvents.push(event);
        if (
          event.kind === "fram_incomplete" ||
          event.kind === "fram_unknown_cmd" ||
          (event.flags & (OBS_FRAM_FLAG_PARTIAL | OBS_FRAM_FLAG_AMBIGUOUS)) !== 0
        ) {
          this.incompleteFramEvents.push(event);
        }
      }
      return;
    }

    if (event.board !== this.board) return;

    this.irqDepth = event.irqDepth;
    this.lastPc = event.pc;
    const kind = event.kind;

    if (kind === "irq" || kind === "trap") {
      this.#recordSp(event.sp);
      return;
    }

    if (kind === "rte") {
      this.#recordSp(event.sp);
      return;
    }

    if (kind === "call") {
      if (event.irqDepth > 0 && this.foregroundOnlyEntries.has(event.addr)) {
        throw new TrackerViolation(
          "isr.foreground_only",
          `ISR (irq_depth=${event.irqDepth}) called foreground-only service 0x${event.addr.toString(16).padStart(6, "0")}`,
          event,
        );
      }
      const preCallSp = (event.sp + 4) & 0x00ffffff;
      this.#recordSp(event.sp);
      this.frames.push({
        board: this.board,
        callerPc: event.pc,
        targetPc: event.addr,
        expectedRetPc: event.value,
        preCallSp,
        entrySp: event.sp,
        entryFgInsn: event.fgInsn,
        entryTotalInsn: event.insn,
        irqDepth: event.irqDepth,
        actor: this.#resolveActor(event.addr),
        minSp: event.sp,
        tailHistory: [],
        permissions: new Set(),
      });
      return;
    }

    if (kind === "return") {
      this.#recordSp(event.sp);
      if (this.frames.length === 0 || this.frames[this.frames.length - 1].irqDepth !== event.irqDepth) {
        throw new TrackerViolation(
          "tracker.unmatched_return",
          `return to 0x${event.addr.toString(16).padStart(6, "0")} with no matching call at irq_depth=${event.irqDepth}`,
          event,
        );
      }
      const frame = this.frames.pop()!;
      if (event.addr !== frame.expectedRetPc) {
        throw new TrackerViolation(
          "tracker.unmatched_return",
          `return target 0x${event.addr.toString(16).padStart(6, "0")} != expected 0x${frame.expectedRetPc.toString(16).padStart(6, "0")}`,
          event,
        );
      }
      if (event.sp !== frame.preCallSp) {
        throw new TrackerViolation(
          "tracker.sp_mismatch",
          `return SP 0x${event.sp.toString(16).padStart(6, "0")} != pre-call SP 0x${frame.preCallSp.toString(16).padStart(6, "0")}`,
          event,
        );
      }
      this.completed.push({
        board: this.board,
        actor: frame.actor,
        targetPc: frame.targetPc,
        callerPc: frame.callerPc,
        expectedRetPc: frame.expectedRetPc,
        preCallSp: frame.preCallSp,
        fgInsns: event.fgInsn - frame.entryFgInsn,
        totalInsns: event.insn - frame.entryTotalInsn,
        maxStackBytes: frame.preCallSp - frame.minSp,
        irqDepth: frame.irqDepth,
        tailHistory: frame.tailHistory.map(([a, b]) => [a, b] as const),
      });
      return;
    }

    if (kind === "jump" || kind === "bra_s") {
      this.#recordSp(event.sp);
      if (event.irqDepth > 0 && this.foregroundOnlyEntries.has(event.addr)) {
        throw new TrackerViolation(
          "isr.foreground_only",
          `ISR (irq_depth=${event.irqDepth}) jumped to foreground-only service 0x${event.addr.toString(16).padStart(6, "0")}`,
          event,
        );
      }
      const frame = this.activeFrame;
      if (frame !== null && this.#permittedTailEdgeKeys.has(edgeKey(event.pc, event.addr))) {
        frame.tailHistory.push([event.pc, event.addr]);
        frame.actor = this.#resolveActor(event.addr);
        frame.permissions.clear();
      }
      return;
    }

    if (
      kind === "data_read" ||
      kind === "data_write" ||
      kind === "exc_read" ||
      kind === "exc_write"
    ) {
      this.#recordSp(event.sp);
    }
  }

  feedAll(events: readonly ObsEvent[]): void {
    for (const ev of events) {
      this.feed(ev);
    }
  }

  committedFramWrites(): ObsEvent[] {
    return this.framEvents.filter(
      (ev) => ev.kind === "fram_write" && (ev.flags & OBS_FRAM_FLAG_COMMITTED) !== 0,
    );
  }

  rejectedFramWrites(): ObsEvent[] {
    return this.framEvents.filter(
      (ev) => ev.kind === "fram_write" && (ev.flags & OBS_FRAM_FLAG_COMMITTED) === 0,
    );
  }
}
