"""Offline synthetic dual-MCU & FRAM observer tests for RadioSim (`ft891study/radiosim.py`)."""

from __future__ import annotations

import struct
import unittest

from ft891study.radiosim import (
    OBS_ABI_VERSION,
    OBS_BOARD_MAIN,
    OBS_BOARD_PANEL,
    OBS_FRAM_FLAG_BP_BLOCKED,
    OBS_FRAM_FLAG_COMMITTED,
    OBS_FRAM_FLAG_PARTIAL,
    OBS_WATCH_CONTROL,
    OBS_WATCH_CONTROL_ALL,
    OBS_WATCH_DEST,
    OBS_WATCH_EXC,
    OBS_WATCH_ORIGIN,
    OBS_WATCH_VECTOR,
    OBS_WATCH_WRITE,
    ObsRule,
    RadioSim,
    SimFaultError,
    SimObserverError,
)
from ft891study.simobserver import BoardExecutionTracker, TrackerViolation

FLASH_SIZE = 393216


def _mov_l_imm(reg: int, val: int) -> bytes:
    return struct.pack(">HI", 0x7A00 | (reg & 7), val & 0xFFFFFFFF)


def _mov_b_imm(reg: int, val: int) -> bytes:
    return bytes([0xF0 | (reg & 0xF), val & 0xFF])


def _mov_b_store32(reg: int, addr: int) -> bytes:
    return struct.pack(">HI", 0x6AA0 | (reg & 0xF), addr & 0x00FFFFFF)


def _jsr24(addr: int) -> bytes:
    return struct.pack(">I", 0x5E000000 | (addr & 0x00FFFFFF))


def _jmp24(addr: int) -> bytes:
    return struct.pack(">I", 0x5A000000 | (addr & 0x00FFFFFF))


def _rts() -> bytes:
    return b"\x54\x70"


def _rte() -> bytes:
    return b"\x56\x70"


def _sleep() -> bytes:
    return b"\x01\x80"


def _make_flash(
    reset_pc: int,
    chunks: list[tuple[int, bytes]],
    *,
    vectors: dict[int, int] | None = None,
) -> bytes:
    buf = bytearray(b"\xff" * FLASH_SIZE)
    struct.pack_into(">I", buf, 0, reset_pc)
    if vectors:
        for vec_num, target in vectors.items():
            struct.pack_into(">I", buf, vec_num * 4, target)
    for addr, data in chunks:
        buf[addr : addr + len(data)] = data
    return bytes(buf)


def _idle_flash() -> bytes:
    return _make_flash(0x000200, [(0x000200, _mov_l_imm(7, 0x00FFC000) + _sleep())])


def _emit_fram_spi_byte(val: int, wp_bit: int = 0x04) -> bytes:
    """Emit H8SX instructions writing IO_PFDR (0xFFFF5E) to clock out one Mode 3 SPI byte."""
    out = bytearray()
    for bit in range(7, -1, -1):
        mosi = 0x02 if ((val >> bit) & 1) else 0x00
        # SCK=0, CS=0, MOSI, WP
        out.extend(_mov_b_imm(8, wp_bit | mosi))
        out.extend(_mov_b_store32(8, 0xFFFF5E))
        # SCK=1 (0x08), CS=0, MOSI, WP -> rising edge samples MOSI
        out.extend(_mov_b_imm(8, 0x08 | wp_bit | mosi))
        out.extend(_mov_b_store32(8, 0xFFFF5E))
    return bytes(out)


def _emit_fram_cs(high: bool, wp_bit: int = 0x04) -> bytes:
    val = (0x01 if high else 0x00) | 0x08 | wp_bit
    return _mov_b_imm(8, val) + _mov_b_store32(8, 0xFFFF5E)


class RadioSimObserverTests(unittest.TestCase):
    def test_main_and_panel_dual_mcu_nested_calls_tail_and_off_on_parity(self) -> None:
        """Observe MAIN + PANEL simultaneously with nested calls, tail transfer, and no permission inheritance."""
        # MAIN program:
        #   0x0200: SP=0xffc000, jsr 0x0400 (outer), sleep
        #   0x0400 (outer): write 0x11 to 0xff3000, jsr 0x0500 (inner), jmp 0x0600 (tail)
        #   0x0500 (inner): write 0x22 to 0xff3001, rts
        #   0x0600 (tail):  write 0x33 to 0xff3002, rts (returns directly to 0x0200 caller!)
        main_entry = 0x000200
        outer_pc = 0x000400
        inner_pc = 0x000500
        tail_pc = 0x000600

        main_prog = _mov_l_imm(7, 0x00FFC000) + _jsr24(outer_pc) + _sleep()
        outer_prefix = (
            _mov_b_imm(8, 0x11) + _mov_b_store32(8, 0xFF3000) + _jsr24(inner_pc)
        )
        outer_tail_jmp_pc = outer_pc + len(outer_prefix)
        outer_prog = outer_prefix + _jmp24(tail_pc)
        inner_prog = _mov_b_imm(8, 0x22) + _mov_b_store32(8, 0xFF3001) + _rts()
        tail_prog = _mov_b_imm(8, 0x33) + _mov_b_store32(8, 0xFF3002) + _rts()
        main_img = _make_flash(
            main_entry,
            [
                (main_entry, main_prog),
                (outer_pc, outer_prog),
                (inner_pc, inner_prog),
                (tail_pc, tail_prog),
            ],
        )

        # PANEL program: writes LCD byte (0xff24f6) via helper and sleeps
        panel_entry = 0x000200
        panel_helper = 0x000400
        panel_prog = _mov_l_imm(7, 0x00FFC000) + _jsr24(panel_helper) + _sleep()
        panel_helper_prog = _mov_b_imm(8, 0xA5) + _mov_b_store32(8, 0xFF24F6) + _rts()
        panel_img = _make_flash(
            panel_entry,
            [(panel_entry, panel_prog), (panel_helper, panel_helper_prog)],
        )

        # Baseline run with observer OFF
        with RadioSim(main_img, panel_img) as sim_off:
            sim_off.step_ms(1)
            st_off = sim_off.status()
            ram_off = sim_off.read_main_ram_bytes(0xFF3000, 4)
            lcd_off = sim_off.lcd_bytes()

        # Observed run from cold boot
        rules = [
            ObsRule(
                OBS_BOARD_MAIN, OBS_WATCH_DEST | OBS_WATCH_WRITE, 0xFF3000, 0xFF3004
            ),
            ObsRule(OBS_BOARD_MAIN, OBS_WATCH_CONTROL_ALL),
            ObsRule(
                OBS_BOARD_PANEL, OBS_WATCH_DEST | OBS_WATCH_WRITE, 0xFF24F6, 0xFF24F8
            ),
            ObsRule(OBS_BOARD_PANEL, OBS_WATCH_CONTROL_ALL),
        ]
        with RadioSim(main_img, panel_img) as sim_on:
            sim_on.enable_observer(rules, max_events=256)
            sim_on.step_ms(1)
            obs_st = sim_on.observer_status()
            events = sim_on.drain_observer_events()
            st_on = sim_on.status()
            ram_on = sim_on.read_main_ram_bytes(0xFF3000, 4)
            lcd_on = sim_on.lcd_bytes()

        # Exact guest equivalence off vs on
        self.assertEqual(st_off.main_insns, st_on.main_insns)
        self.assertEqual(st_off.panel_insns, st_on.panel_insns)
        self.assertEqual(st_off.lcd_write_count, st_on.lcd_write_count)
        self.assertEqual(ram_off, b"\x11\x22\x33\x00")
        self.assertEqual(ram_off, ram_on)
        self.assertEqual(lcd_off, lcd_on)

        self.assertEqual(obs_st.version, OBS_ABI_VERSION)
        self.assertEqual(obs_st.epoch, 1)
        self.assertEqual(obs_st.dropped, 0)
        self.assertFalse(obs_st.overflow)
        self.assertEqual(obs_st.emitted, len(events))
        self.assertEqual([e.seq for e in events], list(range(len(events))))

        # Both MAIN and PANEL events present
        boards = {e.board for e in events}
        self.assertEqual(boards, {"main", "panel"})

        # Track dynamic invocations + verify callee does NOT inherit caller permissions
        def main_actor(pc: int) -> str | None:
            if outer_pc <= pc < inner_pc:
                return "outer"
            if inner_pc <= pc < tail_pc:
                return "inner"
            if tail_pc <= pc < tail_pc + 0x100:
                return "tail"
            return None

        tracker = BoardExecutionTracker(
            board="main",
            resolve_actor=main_actor,
            permitted_tail_edges={(outer_tail_jmp_pc, tail_pc)},
        )
        saw_inner_no_inherit = False
        saw_tail_no_inherit = False
        for ev in events:
            tracker.feed(ev)
            if ev.board == "main" and ev.kind == "call" and ev.addr == outer_pc:
                tracker.grant_permission("lease:outer")
                self.assertIn("lease:outer", tracker.active_permissions)
            elif ev.board == "main" and ev.kind == "call" and ev.addr == inner_pc:
                # Callee MUST NOT inherit caller's dynamic permission!
                self.assertEqual(tracker.active_permissions, frozenset())
                saw_inner_no_inherit = True
            elif ev.board == "main" and ev.kind == "jump" and ev.addr == tail_pc:
                # Permitted tail transfer switches actor and drops caller permission
                self.assertEqual(tracker.active_permissions, frozenset())
                self.assertEqual(tracker.active_frame.actor, "tail")
                saw_tail_no_inherit = True

        self.assertTrue(saw_inner_no_inherit)
        self.assertTrue(saw_tail_no_inherit)
        self.assertEqual(len(tracker.frames), 0)
        self.assertEqual(len(tracker.completed), 2)
        # Inner finished first, then outer (via tail) returned cleanly to 0x0200+10!
        self.assertEqual(tracker.completed[0].actor, "inner")
        self.assertEqual(tracker.completed[1].actor, "tail")
        self.assertEqual(
            tracker.completed[1].tail_history, ((outer_tail_jmp_pc, tail_pc),)
        )

    def test_irq_service_steps_fg_suspension_budget_exclusion_and_isr_guard(
        self,
    ) -> None:
        """IRQ suspends foreground rights, excludes ISR insns from FG budget, includes ISR stack, and blocks FG-only calls."""
        # MAIN enables TPU0 1ms timer (TSTR=0x01 @ 0xffffbc, TIER0=0x01 @ 0xffffc4),
        # clears CCR.I (andc #0x7f, ccr = 0x06 0x7f), then calls fg_work (0x0400).
        # fg_work loops ~900 iterations (spanning >1ms so TPU0 IRQ vector 88 fires!),
        # then returns and sleeps.
        # TPU0 ISR at 0x0600 pushes ER0-ER1 (8 bytes), writes 0x77 to 0xff3010, runs
        # 16 NOPs, pops ER0-ER1, and RTEs.
        main_entry = 0x000200
        fg_work = 0x000400
        isr_pc = 0x000600
        fg_only_svc = 0x000700

        main_prog = (
            _mov_l_imm(7, 0x00FFC000)
            + _mov_b_imm(8, 0x01)
            + _mov_b_store32(8, 0xFFFFBC)  # TSTR = 1 (TPU0 start)
            + _mov_b_store32(8, 0xFFFFC4)  # TIER_0 = 1 (TGIEA)
            + bytes([0x06, 0x7F])  # andc #0x7f, ccr (unmask IRQs in Mode 0)
            + _jsr24(fg_work)
            + _sleep()
            + bytes([0x40, 0xFC])  # bra -4 (re-enter sleep after wake)
        )
        # fg_work: loop 7000 times (14,002 fg insns > 1ms @ ~11,056 insns/ms) so TPU0 fires mid-callback
        fg_prog = (
            bytes([0x79, 0x00, 0x1B, 0x58])  # mov.w #7000, r0
            + bytes([0x1B, 0x50])  # dec.w #1, r0
            + bytes([0x46, 0xFC])  # bne -4
            + _rts()
        )
        # Normal ISR: stm.l er0-er1, @-er7; write 0x77 to 0xff3010; 16 nops; ldm.l @er7+, er0-er1; rte
        isr_good = (
            bytes([0x01, 0x10, 0x6D, 0xF0])  # stm.l er0-er1, @-er7 (8 bytes)
            + _mov_b_imm(8, 0x77)
            + _mov_b_store32(8, 0xFF3010)
            + (b"\x00\x00" * 16)
            + bytes([0x01, 0x10, 0x6D, 0x71])  # ldm.l @er7+, er0-er1
            + _rte()
        )
        main_img = _make_flash(
            main_entry,
            [(main_entry, main_prog), (fg_work, fg_prog), (isr_pc, isr_good)],
            vectors={88: isr_pc},
        )

        rules = [
            ObsRule(
                OBS_BOARD_MAIN, OBS_WATCH_DEST | OBS_WATCH_WRITE, 0xFF3010, 0xFF3012
            ),
            ObsRule(OBS_BOARD_MAIN, OBS_WATCH_DEST | OBS_WATCH_EXC, 0xFFBF00, 0xFFC000),
            ObsRule(OBS_BOARD_MAIN, OBS_WATCH_DEST | OBS_WATCH_VECTOR, 88 * 4, 89 * 4),
            ObsRule(
                OBS_BOARD_MAIN,
                OBS_WATCH_ORIGIN | OBS_WATCH_WRITE,
                isr_pc,
                isr_pc + 0x80,
            ),
            ObsRule(OBS_BOARD_MAIN, OBS_WATCH_CONTROL, fg_work, isr_pc + 0x100),
            ObsRule(OBS_BOARD_MAIN, OBS_WATCH_CONTROL, main_entry, main_entry + 0x40),
        ]
        with RadioSim(main_img, _idle_flash()) as sim:
            sim.enable_observer(rules, max_events=4096)
            sim.step_ms(2)
            events = sim.drain_observer_events()

        tracker = BoardExecutionTracker(
            board="main",
            resolve_actor=lambda pc: (
                "fg_work"
                if fg_work <= pc < isr_pc
                else ("isr" if isr_pc <= pc < fg_only_svc else None)
            ),
            foreground_only_entries={fg_only_svc},
        )
        saw_irq = False
        saw_suspended = False
        saw_restored = False
        for ev in events:
            tracker.feed(ev)
            if ev.kind == "call" and ev.addr == fg_work:
                tracker.grant_permission("fg:active")
            elif ev.kind == "irq":
                saw_irq = True
                # Foreground right MUST be suspended during IRQ!
                self.assertEqual(tracker.active_permissions, frozenset())
                saw_suspended = True
            elif ev.kind == "rte" and saw_irq:
                # Foreground right MUST be restored after RTE!
                self.assertIn("fg:active", tracker.active_permissions)
                saw_restored = True

        self.assertTrue(saw_irq and saw_suspended and saw_restored)
        self.assertTrue(
            any(
                ev.kind == "vector_read" and ev.addr == 88 * 4 and ev.value == isr_pc
                for ev in events
            )
        )
        self.assertEqual(len(tracker.completed), 1)
        fg_done = tracker.completed[0]
        self.assertEqual(fg_done.actor, "fg_work")
        # Foreground instruction budget MUST exclude ISR work!
        self.assertLess(fg_done.fg_insns, fg_done.total_insns)
        # Expected fg_insns: 1 (mov.w) + 7000*2 (dec+bne) + 1 (rts) = 14002
        self.assertEqual(fg_done.fg_insns, 14002)
        # Absolute stack headroom MUST be exact: return addr (4) + IRQ frame (4) + ISR stm.l (8) = 16 B,
        # NOT polluted by the ISR's non-stack RAM write to 0xFF3010!
        self.assertEqual(fg_done.max_stack_bytes, 16)

        # Negative test: ISR calling a foreground-only service MUST be forbidden!
        isr_bad = _jsr24(fg_only_svc) + _rte()
        bad_img = _make_flash(
            main_entry,
            [
                (main_entry, main_prog),
                (fg_work, fg_prog),
                (isr_pc, isr_bad),
                (fg_only_svc, _rts()),
            ],
            vectors={88: isr_pc},
        )
        with RadioSim(bad_img, _idle_flash()) as sim:
            sim.enable_observer(
                [
                    ObsRule(
                        OBS_BOARD_MAIN, OBS_WATCH_CONTROL, fg_work, fg_only_svc + 0x20
                    ),
                    ObsRule(
                        OBS_BOARD_MAIN, OBS_WATCH_CONTROL, main_entry, main_entry + 0x40
                    ),
                ],
                max_events=4096,
            )
            sim.step_ms(2)
            bad_events = sim.drain_observer_events()

        bad_tracker = BoardExecutionTracker(
            board="main", foreground_only_entries={fg_only_svc}
        )
        with self.assertRaises(TrackerViolation) as ctx:
            bad_tracker.feed_all(bad_events)
        self.assertEqual(ctx.exception.rule, "isr.foreground_only")

        # Filtered control stream watching only an ISR-called helper (without watching ISR entry/RTE)
        # must still synchronize irq_depth so active_frame and grant_permission work cleanly.
        isr_helper = 0x000720
        isr_calls_helper = _jsr24(isr_helper) + _rte()
        helper_img = _make_flash(
            main_entry,
            [
                (main_entry, main_prog),
                (fg_work, fg_prog),
                (isr_pc, isr_calls_helper),
                (isr_helper, _rts()),
            ],
            vectors={88: isr_pc},
        )
        with RadioSim(helper_img, _idle_flash()) as sim:
            sim.enable_observer(
                [
                    ObsRule(
                        OBS_BOARD_MAIN, OBS_WATCH_CONTROL, isr_helper, isr_helper + 0x10
                    )
                ],
                max_events=256,
            )
            sim.step_ms(2)
            filtered_events = sim.drain_observer_events()
        self.assertFalse(any(ev.kind in ("irq", "rte") for ev in filtered_events))
        ftracker = BoardExecutionTracker(
            board="main",
            resolve_actor=lambda pc: "isr_helper" if pc == isr_helper else None,
        )
        granted = False
        for ev in filtered_events:
            ftracker.feed(ev)
            if ev.kind == "call" and ev.addr == isr_helper:
                self.assertEqual(ftracker.irq_depth, 1)
                self.assertIsNotNone(ftracker.active_frame)
                ftracker.grant_permission("isr:helper")
                self.assertIn("isr:helper", ftracker.active_permissions)
                granted = True
        self.assertTrue(granted)
        self.assertEqual(len(ftracker.completed), 1)
        self.assertEqual(ftracker.completed[0].irq_depth, 1)

    def test_fram_spi_attempts_commits_protections_and_partial_transactions(
        self,
    ) -> None:
        """FRAM observer decodes blocked attempts, committed writes, reads, and partial transactions."""
        entry = 0x000200
        code = bytearray()
        code.extend(_mov_l_imm(7, 0x00FFC000))

        # 1) Blocked WRITE at 0x0200 while BP=11 (default power-on lock)
        tx1_pc = entry + len(code)
        code.extend(_emit_fram_cs(False))
        code.extend(_emit_fram_spi_byte(0x02))  # WRITE
        code.extend(_emit_fram_spi_byte(0x02))
        code.extend(_emit_fram_spi_byte(0x00))
        code.extend(_emit_fram_spi_byte(0x5A))
        code.extend(_emit_fram_cs(True))

        # 2) Unlock: WREN + WRSR(0x00)
        code.extend(_emit_fram_cs(False))
        code.extend(_emit_fram_spi_byte(0x06))  # WREN
        code.extend(_emit_fram_spi_byte(0x01))  # WRSR
        code.extend(_emit_fram_spi_byte(0x00))  # BP=00
        code.extend(_emit_fram_cs(True))

        # 3) Committed WRITE at 0x0200 = 0x5A
        tx3_pc = entry + len(code)
        code.extend(_emit_fram_cs(False))
        code.extend(_emit_fram_spi_byte(0x02))  # WRITE
        code.extend(_emit_fram_spi_byte(0x02))
        code.extend(_emit_fram_spi_byte(0x00))
        code.extend(_emit_fram_spi_byte(0x5A))
        code.extend(_emit_fram_cs(True))

        # 4) READ at 0x0200
        code.extend(_emit_fram_cs(False))
        code.extend(_emit_fram_spi_byte(0x03))  # READ
        code.extend(_emit_fram_spi_byte(0x02))
        code.extend(_emit_fram_spi_byte(0x00))
        code.extend(_emit_fram_spi_byte(0x00))
        code.extend(_emit_fram_cs(True))

        # 5) Partial aborted WRITE (CS raised after 1 address byte)
        tx5_pc = entry + len(code)
        code.extend(_emit_fram_cs(False))
        code.extend(_emit_fram_spi_byte(0x02))  # WRITE
        code.extend(_emit_fram_spi_byte(0x04))  # addr_hi only!
        code.extend(_emit_fram_cs(True))

        code.extend(_sleep())
        main_img = _make_flash(entry, [(entry, bytes(code))])

        with RadioSim(main_img, _idle_flash()) as sim_off:
            sim_off.step_ms(2)
            fram_off = sim_off.fram_bytes()
            st_off = sim_off.status()

        with RadioSim(main_img, _idle_flash()) as sim_on:
            sim_on.enable_observer([], max_events=256, observe_fram=True)
            sim_on.step_ms(2)
            events = sim_on.drain_observer_events()
            fram_on = sim_on.fram_bytes()
            st_on = sim_on.status()

        # Device protections & final contents preserved identically off vs on
        self.assertEqual(fram_off, fram_on)
        self.assertEqual(fram_on[0x0200], 0x5A)
        self.assertEqual(st_off.fram_write_count, 1)
        self.assertEqual(st_on.fram_write_count, 1)
        self.assertEqual(st_off.fram_read_count, 1)
        self.assertEqual(st_on.fram_read_count, 1)

        tracker = BoardExecutionTracker(board="main")
        tracker.feed_all(events)
        self.assertEqual(len(tracker.rejected_fram_writes()), 1)
        self.assertEqual(len(tracker.committed_fram_writes()), 1)
        self.assertEqual(len(tracker.incomplete_fram_events), 1)

        rej = tracker.rejected_fram_writes()[0]
        self.assertEqual(rej.addr, 0x0200)
        self.assertEqual(rej.value, 0x5A)
        self.assertEqual(rej.old_value, 0xFF)
        self.assertTrue(rej.flags & OBS_FRAM_FLAG_BP_BLOCKED)
        self.assertFalse(rej.flags & OBS_FRAM_FLAG_COMMITTED)
        self.assertEqual(rej.initiator_pc, tx1_pc + 2)  # mov.b r0l, @0xffff5e

        com = tracker.committed_fram_writes()[0]
        self.assertEqual(com.addr, 0x0200)
        self.assertEqual(com.value, 0x5A)
        self.assertTrue(com.flags & OBS_FRAM_FLAG_COMMITTED)
        self.assertEqual(com.initiator_pc, tx3_pc + 2)

        inc = tracker.incomplete_fram_events[0]
        self.assertEqual(inc.kind, "fram_incomplete")
        self.assertTrue(inc.flags & OBS_FRAM_FLAG_PARTIAL)
        self.assertEqual(inc.initiator_pc, tx5_pc + 2)

    def test_cold_boot_snapshot_scrubbing_restore_rejection_and_isolation(self) -> None:
        """Enforce cold boot, scrub host pointers in snapshots, reject observed restore, and isolate instances."""
        entry = 0x000200
        prog = (
            _mov_l_imm(7, 0x00FFC000)
            + _mov_b_imm(8, 0x42)
            + _mov_b_store32(8, 0xFF3000)
            + _sleep()
        )
        img = _make_flash(entry, [(entry, prog)])

        # 1) Cannot attach observer after execution
        with RadioSim(img, _idle_flash()) as sim:
            sim.step_ms(1)
            with self.assertRaises(SimObserverError):
                sim.enable_observer(
                    [
                        ObsRule(
                            OBS_BOARD_MAIN,
                            OBS_WATCH_DEST | OBS_WATCH_WRITE,
                            0xFF3000,
                            0xFF3002,
                        )
                    ]
                )

        # 2) Snapshot from an observed session scrubs host pointers and restores cleanly into an unobserved instance
        with RadioSim(img, _idle_flash()) as sim_obs:
            sim_obs.enable_observer(
                [
                    ObsRule(
                        OBS_BOARD_MAIN,
                        OBS_WATCH_DEST | OBS_WATCH_WRITE,
                        0xFF3000,
                        0xFF3002,
                    )
                ],
                max_events=64,
                observe_fram=True,
            )
            sim_obs.step_ms(1)
            snap = sim_obs.snapshot()
            # Reject restore into an observed session!
            with self.assertRaises(SimObserverError):
                sim_obs.restore(snap)
            # Cold reset increments epoch while keeping observer attached and active
            _ = sim_obs.drain_observer_events()
            sim_obs.reset()
            self.assertEqual(sim_obs.observer_status().epoch, 2)
            sim_obs.step_ms(1)
            epoch2_events = sim_obs.drain_observer_events()
            self.assertTrue(
                any(
                    ev.epoch == 2 and ev.kind == "data_write" and ev.addr == 0xFF3000
                    for ev in epoch2_events
                )
            )

        # 2b) BoardExecutionTracker clears boot-local frames, IRQ depth, and permissions on epoch change
        loop_fn = 0x000400
        reset_prog = (
            _mov_l_imm(7, 0x00FFC000) + _jsr24(loop_fn) + _sleep() + bytes([0x40, 0xFC])
        )
        # Spin forever inside loop_fn so reset interrupts an active call frame
        loop_prog = bytes([0x40, 0xFE])  # bra -2
        reset_img = _make_flash(entry, [(entry, reset_prog), (loop_fn, loop_prog)])
        with RadioSim(reset_img, _idle_flash()) as sim_ep:
            sim_ep.enable_observer(
                [ObsRule(OBS_BOARD_MAIN, OBS_WATCH_CONTROL, entry, loop_fn + 0x20)],
                max_events=256,
            )
            sim_ep.step_ms(1)
            ep1_events = sim_ep.drain_observer_events()
            tracker = BoardExecutionTracker(
                board="main",
                resolve_actor=lambda pc: "loop_fn" if pc == loop_fn else None,
            )
            for ev in ep1_events:
                tracker.feed(ev)
                if ev.kind == "call" and ev.addr == loop_fn:
                    tracker.grant_permission("ep1:secret")
            self.assertEqual(len(tracker.frames), 1)
            self.assertIn("ep1:secret", tracker.active_permissions)

            sim_ep.reset()
            sim_ep.step_ms(1)
            ep2_events = sim_ep.drain_observer_events()
            self.assertTrue(any(ev.epoch == 2 for ev in ep2_events))
            tracker.feed_all(ep2_events)
            self.assertEqual(tracker.epoch, 2)
            self.assertEqual(tracker.epoch_transitions, [(1, 2)])
            # Epoch 1 frame and permission MUST be discarded; only the fresh epoch 2 frame remains
            self.assertEqual(len(tracker.frames), 1)
            self.assertEqual(tracker.active_permissions, frozenset())

        # Restore into an ordinary unobserved instance (cached snapshot path) works cleanly
        with RadioSim(img, _idle_flash()) as sim_plain:
            sim_plain.restore(snap)
            sim_plain.step_ms(1)
            self.assertEqual(sim_plain.read_main_ram(0xFF3000), 0x42)
            # Cannot attach observer after restoring a non-cold-boot snapshot!
            with self.assertRaises(SimObserverError):
                sim_plain.enable_observer(
                    [
                        ObsRule(
                            OBS_BOARD_MAIN,
                            OBS_WATCH_DEST | OBS_WATCH_WRITE,
                            0xFF3000,
                            0xFF3002,
                        )
                    ]
                )

        # 3) Per-instance isolation: two observed instances with disjoint watches do not interfere
        with (
            RadioSim(img, _idle_flash()) as sim_a,
            RadioSim(img, _idle_flash()) as sim_b,
        ):
            sim_a.enable_observer(
                [
                    ObsRule(
                        OBS_BOARD_MAIN,
                        OBS_WATCH_DEST | OBS_WATCH_WRITE,
                        0xFF3000,
                        0xFF3001,
                    )
                ],
                max_events=32,
            )
            sim_b.enable_observer(
                [
                    ObsRule(
                        OBS_BOARD_MAIN,
                        OBS_WATCH_DEST | OBS_WATCH_WRITE,
                        0xFF4000,
                        0xFF4001,
                    )
                ],
                max_events=32,
            )
            sim_a.step_ms(1)
            sim_b.step_ms(1)
            self.assertEqual(len(sim_a.drain_observer_events()), 1)
            self.assertEqual(len(sim_b.drain_observer_events()), 0)

    def test_observer_overflow_distinguished_from_success_and_cpu_fault(self) -> None:
        """Observer overflow raises SimObserverError; CPU fault raises SimFaultError."""
        entry = 0x000200
        noisy_prog = (
            _mov_l_imm(7, 0x00FFC000)
            + _mov_b_imm(8, 1)
            + _mov_b_store32(8, 0xFF3000)
            + _mov_b_store32(8, 0xFF3001)
            + _mov_b_store32(8, 0xFF3002)
            + _mov_b_store32(8, 0xFF3003)
            + _sleep()
        )
        noisy_img = _make_flash(entry, [(entry, noisy_prog)])
        with RadioSim(noisy_img, _idle_flash()) as sim:
            sim.enable_observer(
                [
                    ObsRule(
                        OBS_BOARD_MAIN,
                        OBS_WATCH_DEST | OBS_WATCH_WRITE,
                        0xFF3000,
                        0xFF3004,
                    )
                ],
                max_events=2,
            )
            with self.assertRaises(SimObserverError) as ctx:
                sim.step_ms(1)
            self.assertIsNotNone(ctx.exception.status)
            self.assertTrue(ctx.exception.status.overflow)
            self.assertEqual(ctx.exception.status.dropped, 2)
            self.assertEqual(ctx.exception.status.emitted, 2)

        # CPU fault must still raise SimFaultError (not SimObserverError)
        fault_img = _make_flash(entry, [(entry, b"\x00\x01")])
        with RadioSim(fault_img, _idle_flash()) as sim:
            sim.enable_observer(
                [
                    ObsRule(
                        OBS_BOARD_MAIN,
                        OBS_WATCH_DEST | OBS_WATCH_WRITE,
                        0xFF3000,
                        0xFF3004,
                    )
                ],
                max_events=32,
            )
            with self.assertRaises(SimFaultError):
                sim.step_ms(1)

    def test_observed_checkpoint_restore_preserves_observer_and_rejects_mismatched_flash(
        self,
    ) -> None:
        """In-session observed checkpoint restore advances epoch and rejects foreign images."""
        entry = 0x000200
        prog = (
            _mov_l_imm(7, 0x00FFC000)
            + _mov_b_imm(8, 0x11)
            + _mov_b_store32(8, 0xFF3000)
            + _mov_b_imm(8, 0x22)
            + _mov_b_store32(8, 0xFF3001)
            + _sleep()
        )
        img_a = _make_flash(entry, [(entry, prog)])
        img_b = _make_flash(entry, [(entry, prog[:-2] + b"\x00\x00" + _sleep())])
        rule = ObsRule(
            OBS_BOARD_MAIN, OBS_WATCH_DEST | OBS_WATCH_WRITE, 0xFF3000, 0xFF3002
        )

        with RadioSim(img_b, _idle_flash()) as sim_b:
            sim_b.step_ms(1)
            foreign_snap = sim_b.snapshot()

        # Same-image snapshot captured from an UNOBSERVED simulator MUST also be rejected!
        with RadioSim(img_a, _idle_flash()) as sim_unobs:
            sim_unobs.step_ms(1)
            unobserved_same_img_snap = sim_unobs.snapshot()

        with RadioSim(img_a, _idle_flash()) as sim:
            sim.enable_observer([rule], max_events=64)
            # Same-image unobserved snapshot MUST be rejected for lack of provenance!
            with self.assertRaises(SimObserverError):
                sim.restore_observed_checkpoint(unobserved_same_img_snap)

            # Capture checkpoint at cold boot before step_ms(1)
            ckpt = sim.snapshot()
            sim.step_ms(1)
            ev1 = sim.drain_observer_events()
            self.assertEqual([e.addr for e in ev1], [0xFF3000, 0xFF3001])
            self.assertTrue(all(e.epoch == 1 for e in ev1))
            self.assertEqual(sim.read_main_ram(0xFF3000), 0x11)

            # Plain restore() MUST still be rejected while observing!
            with self.assertRaises(SimObserverError):
                sim.restore(ckpt)

            # Cross-image checkpoint MUST be rejected by restore_observed_checkpoint()!
            with self.assertRaises(SimObserverError):
                sim.restore_observed_checkpoint(foreign_snap)

            # Same-image unobserved snapshot MUST STILL be rejected after capturing ckpt!
            with self.assertRaises(SimObserverError):
                sim.restore_observed_checkpoint(unobserved_same_img_snap)

            # Same-image in-session checkpoint restore advances epoch and keeps observing!
            sim.restore_observed_checkpoint(ckpt)
            self.assertEqual(sim.observer_status().epoch, 2)
            self.assertEqual(sim.read_main_ram(0xFF3000), 0x00)
            sim.step_ms(1)
            ev2 = sim.drain_observer_events()
            self.assertEqual([e.addr for e in ev2], [0xFF3000, 0xFF3001])
            self.assertTrue(all(e.epoch == 2 for e in ev2))
            self.assertEqual(sim.read_main_ram(0xFF3000), 0x11)

            # Retaining provenance across >64 subsequent snapshots (both distinct and repeated)
            for _ in range(70):
                sim.step_ms(1)
                sim.drain_observer_events()
                _ = sim.snapshot()
            _ = sim.snapshot()  # duplicate state
            sim.restore_observed_checkpoint(ckpt)
            self.assertEqual(sim.observer_status().epoch, 3)
            self.assertEqual(sim.read_main_ram(0xFF3000), 0x00)


if __name__ == "__main__":
    unittest.main()
