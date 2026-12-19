"""Generic, patch-policy-free dynamic execution & FRAM tracker for RadioSim observer streams.

Consumes chronologically ordered ``ObsEvent`` batches drained from ``RadioSim``
(no per-instruction Python callbacks) and tracks per-board dynamic invocations,
permitted tail transfers, IRQ/trap foreground suspension, foreground instruction
budgets vs. absolute stack headroom, foreground-only service ISR guards, and
decoded FRAM SPI transaction completeness.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

from ft891study.radiosim import (
    OBS_FRAM_FLAG_AMBIGUOUS,
    OBS_FRAM_FLAG_COMMITTED,
    OBS_FRAM_FLAG_PARTIAL,
    ObsEvent,
)


class TrackerViolation(RuntimeError):
    """Raised when a generic dynamic execution or FRAM tracking invariant fails."""

    def __init__(self, rule: str, message: str, event: ObsEvent | None = None) -> None:
        self.rule = rule
        self.event = event
        loc = ""
        if event is not None:
            loc = (
                f" [board={event.board} seq={event.seq} ms={event.sim_ms} "
                f"pc=0x{event.pc:06x} irq_depth={event.irq_depth}]"
            )
        super().__init__(f"{rule}{loc}: {message}")


@dataclass
class InvocationFrame:
    """One active dynamic invocation frame on a board (foreground or ISR)."""

    board: str
    caller_pc: int
    target_pc: int
    expected_ret_pc: int
    pre_call_sp: int
    entry_sp: int
    entry_fg_insn: int
    entry_total_insn: int
    irq_depth: int
    actor: str | None
    min_sp: int
    tail_history: list[tuple[int, int]] = field(default_factory=list)
    permissions: set[str] = field(default_factory=set)


@dataclass(frozen=True)
class CompletedInvocation:
    """Summary of a completed invocation frame."""

    board: str
    actor: str | None
    target_pc: int
    caller_pc: int
    expected_ret_pc: int
    pre_call_sp: int
    fg_insns: int
    total_insns: int
    max_stack_bytes: int
    irq_depth: int
    tail_history: tuple[tuple[int, int], ...]


class BoardExecutionTracker:
    """Tracks dynamic call stacks, IRQ suspension, budgets, and FRAM for one board."""

    def __init__(
        self,
        *,
        board: str = "main",
        resolve_actor: Callable[[int], str | None] | None = None,
        foreground_only_entries: set[int] | None = None,
        permitted_tail_edges: set[tuple[int, int]] | None = None,
        stack_lo: int = 0xFF2000,
        stack_hi: int = 0xFFC000,
    ) -> None:
        self.board = board
        self._resolve_actor = resolve_actor or (lambda _pc: None)
        self.foreground_only_entries = set(foreground_only_entries or ())
        self.permitted_tail_edges = set(permitted_tail_edges or ())
        self.stack_lo = stack_lo
        self.stack_hi = stack_hi

        self.frames: list[InvocationFrame] = []
        self.completed: list[CompletedInvocation] = []
        self.irq_depth: int = 0
        self.epoch: int | None = None
        self.epoch_transitions: list[tuple[int, int]] = []
        self.fram_events: list[ObsEvent] = []
        self.incomplete_fram_events: list[ObsEvent] = []
        self.last_pc: int | None = None

    @property
    def active_frame(self) -> InvocationFrame | None:
        """Return the currently executing frame (None if foreground is suspended during IRQ)."""
        if not self.frames:
            return None
        top = self.frames[-1]
        if top.irq_depth != self.irq_depth:
            return None
        return top

    @property
    def active_permissions(self) -> frozenset[str]:
        """Return permissions held by the active frame only (empty during IRQ suspension or callee)."""
        frame = self.active_frame
        if frame is None:
            return frozenset()
        return frozenset(frame.permissions)

    def grant_permission(self, perm: str) -> None:
        """Grant a dynamic right to the currently active frame only (never inherited by callees)."""
        frame = self.active_frame
        if frame is None:
            raise TrackerViolation(
                "tracker.no_active_frame",
                f"cannot grant permission {perm!r} with no active frame at irq_depth={self.irq_depth}",
            )
        frame.permissions.add(perm)

    def _record_sp(self, sp: int) -> None:
        """Update absolute stack headroom across ALL live frames (including suspended foreground frames)."""
        if not (self.stack_lo <= sp <= self.stack_hi):
            return
        for frame in self.frames:
            if sp < frame.min_sp:
                frame.min_sp = sp

    def _sync_epoch(self, event: ObsEvent) -> None:
        """Clear boot-local call stack, IRQ state, and permissions when the observer epoch advances."""
        if self.epoch is None:
            self.epoch = event.epoch
            return
        if event.epoch == self.epoch:
            return
        if event.epoch < self.epoch:
            raise TrackerViolation(
                "tracker.epoch_regression",
                f"observer epoch regressed from {self.epoch} to {event.epoch}",
                event,
            )
        self.epoch_transitions.append((self.epoch, event.epoch))
        self.epoch = event.epoch
        self.frames.clear()
        self.irq_depth = 0
        self.last_pc = None

    def feed(self, event: ObsEvent) -> None:
        """Process one chronologically ordered ``ObsEvent``."""
        self._sync_epoch(event)
        if event.board == "fram":
            if self.board == "main":
                self.fram_events.append(event)
                if event.kind in ("fram_incomplete", "fram_unknown_cmd") or (
                    event.flags & (OBS_FRAM_FLAG_PARTIAL | OBS_FRAM_FLAG_AMBIGUOUS)
                ):
                    self.incomplete_fram_events.append(event)
            return

        if event.board != self.board:
            return

        self.irq_depth = event.irq_depth
        self.last_pc = event.pc
        kind = event.kind

        if kind == "irq" or kind == "trap":
            # Suspend foreground rights and include exception-frame SP in stack headroom.
            self._record_sp(event.sp)
            return

        if kind == "rte":
            # Restore prior irq_depth (re-exposing suspended foreground frame when returning to 0).
            self._record_sp(event.sp)
            return

        if kind == "call":
            if event.irq_depth > 0 and event.addr in self.foreground_only_entries:
                raise TrackerViolation(
                    "isr.foreground_only",
                    f"ISR (irq_depth={event.irq_depth}) called foreground-only service 0x{event.addr:06x}",
                    event,
                )
            pre_call_sp = (event.sp + 4) & 0x00FFFFFF
            self._record_sp(event.sp)
            # Callee starts with an empty permission set (never inherits caller permissions).
            frame = InvocationFrame(
                board=self.board,
                caller_pc=event.pc,
                target_pc=event.addr,
                expected_ret_pc=event.value,
                pre_call_sp=pre_call_sp,
                entry_sp=event.sp,
                entry_fg_insn=event.fg_insn,
                entry_total_insn=event.insn,
                irq_depth=event.irq_depth,
                actor=self._resolve_actor(event.addr),
                min_sp=event.sp,
            )
            self.frames.append(frame)
            return

        if kind == "return":
            self._record_sp(event.sp)
            if not self.frames or self.frames[-1].irq_depth != event.irq_depth:
                raise TrackerViolation(
                    "tracker.unmatched_return",
                    f"return to 0x{event.addr:06x} with no matching call at irq_depth={event.irq_depth}",
                    event,
                )
            frame = self.frames.pop()
            if event.addr != frame.expected_ret_pc:
                raise TrackerViolation(
                    "tracker.unmatched_return",
                    f"return target 0x{event.addr:06x} != expected 0x{frame.expected_ret_pc:06x}",
                    event,
                )
            if event.sp != frame.pre_call_sp:
                raise TrackerViolation(
                    "tracker.sp_mismatch",
                    f"return SP 0x{event.sp:06x} != pre-call SP 0x{frame.pre_call_sp:06x}",
                    event,
                )
            fg_insns = event.fg_insn - frame.entry_fg_insn
            total_insns = event.insn - frame.entry_total_insn
            max_stack = frame.pre_call_sp - frame.min_sp
            self.completed.append(
                CompletedInvocation(
                    board=self.board,
                    actor=frame.actor,
                    target_pc=frame.target_pc,
                    caller_pc=frame.caller_pc,
                    expected_ret_pc=frame.expected_ret_pc,
                    pre_call_sp=frame.pre_call_sp,
                    fg_insns=fg_insns,
                    total_insns=total_insns,
                    max_stack_bytes=max_stack,
                    irq_depth=frame.irq_depth,
                    tail_history=tuple(frame.tail_history),
                )
            )
            return

        if kind in ("jump", "bra_s"):
            self._record_sp(event.sp)
            if event.irq_depth > 0 and event.addr in self.foreground_only_entries:
                raise TrackerViolation(
                    "isr.foreground_only",
                    f"ISR (irq_depth={event.irq_depth}) jumped to foreground-only service 0x{event.addr:06x}",
                    event,
                )
            frame = self.active_frame
            if (
                frame is not None
                and (event.pc, event.addr) in self.permitted_tail_edges
            ):
                # Permitted tail transfer: preserve expected_ret_pc and pre_call_sp,
                # switch active actor, and drop caller permissions (no inheritance!).
                frame.tail_history.append((event.pc, event.addr))
                frame.actor = self._resolve_actor(event.addr)
                frame.permissions.clear()
            return

        if kind in ("data_read", "data_write", "exc_read", "exc_write"):
            self._record_sp(event.sp)

    def feed_all(self, events: list[ObsEvent]) -> None:
        for ev in events:
            self.feed(ev)

    def committed_fram_writes(self) -> list[ObsEvent]:
        return [
            ev
            for ev in self.fram_events
            if ev.kind == "fram_write" and (ev.flags & OBS_FRAM_FLAG_COMMITTED)
        ]

    def rejected_fram_writes(self) -> list[ObsEvent]:
        return [
            ev
            for ev in self.fram_events
            if ev.kind == "fram_write" and not (ev.flags & OBS_FRAM_FLAG_COMMITTED)
        ]
