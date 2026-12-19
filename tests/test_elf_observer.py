"""Offline unit tests for the opt-in H8SX ELF execution observer."""

from __future__ import annotations

import json
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path

from ft891study.elfsim import build_elf_sim


def _make_elf32_h8300_segments(entry: int, segments: list[tuple[int, bytes]]) -> bytes:
    """Build a minimal 32-bit big-endian ELF executable with PT_LOAD segments."""
    ehdr_size = 52
    phdr_size = 32
    phnum = len(segments)
    data_off = ehdr_size + phdr_size * phnum
    ehdr = struct.pack(
        ">16sHHIIIIIHHHHHH",
        b"\x7fELF\x01\x02\x01" + b"\x00" * 9,
        2,  # ET_EXEC
        46,  # EM_H8_300
        1,  # EV_CURRENT
        entry,
        ehdr_size,  # e_phoff
        0,  # e_shoff
        0,  # e_flags
        ehdr_size,
        phdr_size,
        phnum,
        0,
        0,
        0,
    )
    phdrs = bytearray()
    payload = bytearray()
    offset = data_off
    for addr, blob in segments:
        phdrs.extend(
            struct.pack(
                ">IIIIIIII",
                1,  # PT_LOAD
                offset,
                addr,
                addr,
                len(blob),
                len(blob),
                5,  # PF_R | PF_X
                2,
            )
        )
        payload.extend(blob)
        offset += len(blob)
    return ehdr + bytes(phdrs) + bytes(payload)


def _mov_l_imm(reg: int, val: int) -> bytes:
    return struct.pack(">HBI", 0x7A00 | (reg & 7), 0, 0)[:2] + struct.pack(
        ">I", val & 0xFFFFFFFF
    )


def _mov_w_imm(reg: int, val: int) -> bytes:
    return struct.pack(">HH", 0x7900 | (reg & 0xF), val & 0xFFFF)


def _mov_b_imm(reg: int, val: int) -> bytes:
    return bytes([0xF0 | (reg & 0xF), val & 0xFF])


def _mov_b_load32(addr: int, reg: int) -> bytes:
    return struct.pack(">HI", 0x6A20 | (reg & 0xF), addr & 0x00FFFFFF)


def _mov_b_store32(reg: int, addr: int) -> bytes:
    return struct.pack(">HI", 0x6AA0 | (reg & 0xF), addr & 0x00FFFFFF)


def _mov_w_store32(reg: int, addr: int) -> bytes:
    return struct.pack(">HI", 0x6BA0 | (reg & 0xF), addr & 0x00FFFFFF)


def _mov_l_load32(addr: int, reg: int) -> bytes:
    return struct.pack(">HHI", 0x0100, 0x6B20 | (reg & 7), addr & 0x00FFFFFF)


def _mov_l_store32(reg: int, addr: int) -> bytes:
    return struct.pack(">HHI", 0x0100, 0x6BA0 | (reg & 7), addr & 0x00FFFFFF)


def _jsr24(addr: int) -> bytes:
    return struct.pack(">I", 0x5E000000 | (addr & 0x00FFFFFF))


def _bsr8(disp: int) -> bytes:
    return struct.pack(">Bb", 0x55, disp)


def _rts() -> bytes:
    return b"\x54\x70"


def _exit_code_seq(code: int) -> bytes:
    return (
        _mov_w_imm(1, 0xDEAD)
        + _mov_w_imm(2, 0xBEEF)
        + _mov_b_imm(0, code)  # r0h = exit code
        + b"\x01\x80"  # sleep
    )


def _parse_ndjson(path: Path) -> tuple[dict, list[dict], dict]:
    lines = [
        json.loads(line)
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    assert len(lines) >= 2, f"expected header + summary, got {lines!r}"
    header = lines[0]
    summary = lines[-1]
    events = lines[1:-1]
    assert header["type"] == "header"
    assert summary["type"] == "summary"
    for ev in events:
        assert ev["type"] == "event"
    return header, events, summary


class ElfObserverTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.sim = build_elf_sim()

    def test_call_nested_discarded_read_and_restored_write(self) -> None:
        """Catch a discarded OOB read and a restored OOB write with exact PC/order."""
        main_addr = 0x001000
        msg_addr = 0x001200
        borrower_addr = 0x048600
        helper_addr = 0x048640
        lease_base = 0xFF909C
        guard_addr = lease_base + 4  # 0xFF90A0, one byte past 4-byte lease
        msg = b"ok\n"

        # Borrower at 0x048600:
        #   +0x00: mov.b #0x55, r0l               (2B)
        #   +0x02: mov.b r0l, @0xff909c:32        (6B) -> legal write inside lease
        #   +0x08: bsr helper                     (2B) -> ret_pc = 0x04860a, disp = 0x36
        #   +0x0a: mov.b @0xff90a0:32, r1l        (6B) -> OOB read original 0xaa
        #   +0x10: mov.b #0xee, r0l               (2B)
        #   +0x12: mov.b r0l, @0xff90a0:32        (6B) -> transient OOB write 0xee
        #   +0x18: mov.b r1l, @0xff90a0:32        (6B) -> restores OOB byte to 0xaa!
        #   +0x1e: rts                            (2B)
        borrower_valid_write_pc = borrower_addr + 0x02
        borrower_bsr_pc = borrower_addr + 0x08
        borrower_bsr_ret_pc = borrower_addr + 0x0A
        borrower_read_pc = borrower_addr + 0x0A
        borrower_transient_write_pc = borrower_addr + 0x12
        borrower_restore_write_pc = borrower_addr + 0x18
        borrower_rts_pc = borrower_addr + 0x1E
        borrower_code = (
            _mov_b_imm(8, 0x55)
            + _mov_b_store32(8, lease_base)
            + _bsr8(helper_addr - borrower_bsr_ret_pc)
            + _mov_b_load32(guard_addr, 9)
            + _mov_b_imm(8, 0xEE)
            + _mov_b_store32(8, guard_addr)
            + _mov_b_store32(9, guard_addr)
            + _rts()
        )
        borrower_end = borrower_addr + len(borrower_code)

        # Nested helper at 0x048640:
        #   +0x00: mov.b @0xff90a0:32, r0l        (6B) -> discarded OOB read!
        #   +0x06: mov.b #0x00, r0l               (2B) -> discards read value
        #   +0x08: rts                            (2B)
        helper_oob_read_pc = helper_addr
        helper_rts_pc = helper_addr + 0x08
        helper_code = _mov_b_load32(guard_addr, 8) + _mov_b_imm(8, 0x00) + _rts()
        helper_end = helper_addr + len(helper_code)

        # Main at 0x001000:
        #   Setup SP=0xffc000, seed guard byte 0xaa, set callee-saved ER4..6,
        #   call borrower, verify guard byte is STILL 0xaa (proving restore!),
        #   write "ok\n" via magic 0xc7 syscall, exit 0 (or 1 if guard changed).
        main_parts = [
            _mov_l_imm(7, 0x00FFC000),  # SP = 0xffc000
            _mov_b_imm(8, 0xAA),
            _mov_b_store32(8, guard_addr),  # seed guard byte = 0xaa
            _mov_l_imm(4, 0x44444444),
            _mov_l_imm(5, 0x55555555),
            _mov_l_imm(6, 0x66666666),
        ]
        main_seed_write_pc = main_addr + sum(len(p) for p in main_parts[:2])
        main_jsr_borrower_pc = main_addr + sum(len(p) for p in main_parts)
        main_parts.append(_jsr24(borrower_addr))
        main_after_borrower_pc = main_addr + sum(len(p) for p in main_parts)
        # Verify final RAM at guard_addr == 0xaa (branch to fail if not)
        ok_body = (
            # Magic write syscall (fd=1, buf=msg_addr, len=3)
            _mov_l_imm(0, 1)
            + _mov_l_imm(1, msg_addr)
            + _mov_l_imm(2, len(msg))
            + _jsr24(0x0000C7)
            + _exit_code_seq(0)
        )
        main_parts.extend(
            [
                _mov_b_load32(guard_addr, 8),
                bytes([0xA8, 0xAA]),  # cmp.b #0xaa, r0l
                bytes([0x46, len(ok_body)]),  # bne -> fail
                ok_body,
                _exit_code_seq(1),
            ]
        )
        main_code = b"".join(main_parts)

        elf_bytes = _make_elf32_h8300_segments(
            main_addr,
            [
                (main_addr, main_code),
                (msg_addr, msg),
                (borrower_addr, borrower_code),
                (helper_addr, helper_code),
            ],
        )

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            elf = tmp_dir / "contract.elf"
            watches = tmp_dir / "watches.txt"
            events_path = tmp_dir / "events.ndjson"
            elf.write_bytes(elf_bytes)
            watches.write_text(
                "\n".join(
                    [
                        "# Observe borrower/helper writes, guard byte from ANY code, and control edges",
                        "version 1",
                        "board main",
                        "max_events 1024",
                        f"watch origin write {borrower_addr:#x} {helper_end:#x}",
                        f"watch dest rw {guard_addr:#x} {guard_addr + 1:#x}",
                        f"watch control range {borrower_addr:#x} {helper_end:#x}",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )

            # Unobserved baseline
            res_off = subprocess.run(
                [self.sim, "--h8300sx", "--strict", "--stack-floor", "0xffbf00", elf],
                capture_output=True,
                check=False,
            )
            # Observed run
            res_on = subprocess.run(
                [
                    self.sim,
                    "--h8300sx",
                    "--strict",
                    "--stack-floor",
                    "0xffbf00",
                    "--observe",
                    watches,
                    "--events",
                    events_path,
                    elf,
                ],
                capture_output=True,
                check=False,
            )

            self.assertEqual(res_off.returncode, 0, res_off.stderr.decode())
            self.assertEqual(res_on.returncode, 0, res_on.stderr.decode())
            self.assertEqual(res_off.stdout, msg)
            self.assertEqual(res_on.stdout, msg)
            self.assertEqual(res_off.stderr, b"")
            self.assertEqual(res_on.stderr, b"")

            header, events, summary = _parse_ndjson(events_path)
            self.assertEqual(header["version"], 1)
            self.assertEqual(header["board"], "main")
            self.assertEqual(header["entry"], main_addr)
            self.assertEqual(header["rule_count"], 3)
            self.assertEqual(header["limits"]["max_events"], 1024)

            self.assertTrue(summary["completed"])
            self.assertEqual(summary["stop_reason"], "sleep")
            self.assertEqual(summary["exit_code"], 0)
            self.assertEqual(summary["dropped"], 0)
            self.assertFalse(summary["overflow"])
            self.assertEqual(summary["events_emitted"], len(events))
            self.assertEqual(summary["events_matched"], len(events))

            # Verify exact event sequence and monotonic seq / insn
            seqs = [e["seq"] for e in events]
            self.assertEqual(seqs, list(range(len(events))))
            insns = [e["insn"] for e in events]
            self.assertEqual(insns, sorted(insns))

            # Expected ordered events:
            # 0: main seeds guard_addr=0xaa (matched by dest rw even from unknown main code)
            # 1: call main -> borrower
            # 2: borrower legal write 0x55 to lease_base (origin write)
            # 3: borrower bsr push32 return address to stack (origin write)
            # 4: call borrower -> helper
            # 5: helper discarded OOB read at guard_addr == 0xaa
            # 6: return helper -> borrower
            # 7: borrower OOB read at guard_addr == 0xaa
            # 8: borrower transient OOB write 0xee at guard_addr
            # 9: borrower restored OOB write 0xaa at guard_addr
            # 10: return borrower -> main
            # 11: main verifies guard_addr == 0xaa (dest rw)
            expected_summary = [
                ("data_write", main_seed_write_pc, guard_addr, 1, 0xAA),
                ("call", main_jsr_borrower_pc, borrower_addr, None, None),
                ("data_write", borrower_valid_write_pc, lease_base, 1, 0x55),
                ("data_write", borrower_bsr_pc, 0x00FFBFF8, 4, borrower_bsr_ret_pc),
                ("call", borrower_bsr_pc, helper_addr, None, None),
                ("data_read", helper_oob_read_pc, guard_addr, 1, 0xAA),
                ("return", helper_rts_pc, borrower_bsr_ret_pc, None, None),
                ("data_read", borrower_read_pc, guard_addr, 1, 0xAA),
                ("data_write", borrower_transient_write_pc, guard_addr, 1, 0xEE),
                ("data_write", borrower_restore_write_pc, guard_addr, 1, 0xAA),
                ("return", borrower_rts_pc, main_after_borrower_pc, None, None),
                ("data_read", main_after_borrower_pc, guard_addr, 1, 0xAA),
            ]
            self.assertEqual(len(events), len(expected_summary))
            for ev, (kind, pc, target, width, value) in zip(
                events, expected_summary, strict=True
            ):
                self.assertEqual(ev["board"], "main")
                self.assertEqual(ev["kind"], kind)
                self.assertEqual(ev["pc"], pc)
                self.assertFalse(ev["delay_slot"])
                if width is not None:
                    self.assertEqual(ev["addr"], target)
                    self.assertEqual(ev["width"], width)
                    self.assertEqual(ev["value"], value)
                else:
                    self.assertEqual(ev["to_pc"], target)

            # Verify register & SP preservation at borrower call/return boundary
            call_ev = events[1]
            ret_ev = events[10]
            self.assertEqual(call_ev["ret_pc"], main_after_borrower_pc)
            self.assertEqual(call_ev["sp"], 0x00FFBFFC)
            self.assertEqual(ret_ev["sp"], 0x00FFC000)
            self.assertEqual(call_ev["er"][4:7], [0x44444444, 0x55555555, 0x66666666])
            self.assertEqual(ret_ev["er"][4:7], call_ev["er"][4:7])
            self.assertEqual(call_ev["ccr"], 0x80)
            self.assertEqual(borrower_end, borrower_addr + 0x20)

    def test_rmw_crossing_bound_long_bra_s_and_system_events(self) -> None:
        """Cover long/word boundary crossings, RMW, BRA/S delay slot, and TRAPA/RTE."""
        entry = 0x001000
        handler = 0x001400
        watch_lo = 0xFF9102
        watch_hi = 0xFF9106

        # Program at 0x001000:
        #   0x1000: mov.l #0x00ffc000, er7               (6B)
        #   0x1006: mov.l #0x12345678, er0               (6B)
        #   0x100c: mov.l er0, @0xff9100:32              (8B) -> 32-bit write crossing watch_lo
        #   0x1014: mov.l @0xff9104:32, er1              (8B) -> 32-bit read crossing watch_hi
        #   0x101c: mov.w #0xbeef, r2                    (4B)
        #   0x1020: mov.w r2, @0xff9105:32               (6B) -> 16-bit write crossing watch_hi
        #   0x1026: mov.l #0x00ff9103, er3               (6B)
        #   0x102c: bset #0, @er3                        (4B) -> RMW (0x78 -> 0x79)
        #   0x1030: bra/s +6 (-> 0x1038)                 (2B)
        #   0x1032: mov.b r2l, @0xff9102:32              (6B) -> delay slot!
        #   0x1038: trapa #0                             (2B)
        #   0x103a: exit(0)
        prog = (
            _mov_l_imm(7, 0x00FFC000)
            + _mov_l_imm(0, 0x12345678)
            + _mov_l_store32(0, 0xFF9100)
            + _mov_l_load32(0xFF9104, 1)
            + _mov_w_imm(2, 0xBEEF)
            + _mov_w_store32(2, 0xFF9105)
            + _mov_l_imm(3, 0x00FF9103)
            + bytes([0x7D, 0x30, 0x70, 0x00])  # bset #0, @er3
            + bytes([0x40, 0x07])  # bra/s +6 (delay_pc=0x1032 -> target=0x1038)
            + _mov_b_store32(10, 0xFF9102)  # r2l = 0xef
            + bytes([0x57, 0x00])  # trapa #0
            + _exit_code_seq(0)
        )
        # TRAPA #0 handler at 0x001400: write 0x33 to 0xff9104, then rte
        handler_code = (
            _mov_b_imm(8, 0x33)
            + _mov_b_store32(8, 0xFF9104)
            + bytes([0x56, 0x70])  # rte
        )
        # Vector table: TRAPA #0 is vector 8 (address 0x20)
        vec_table = struct.pack(">I", handler)

        elf_bytes = _make_elf32_h8300_segments(
            entry,
            [
                (0x000020, vec_table),
                (entry, prog),
                (handler, handler_code),
            ],
        )

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            elf = tmp_dir / "ops.elf"
            watches_data = tmp_dir / "watches_data.txt"
            events_data = tmp_dir / "events_data.ndjson"
            watches_sys = tmp_dir / "watches_sys.txt"
            events_sys = tmp_dir / "events_sys.ndjson"
            elf.write_bytes(elf_bytes)

            # 1) Data-only + control watches: vectors & exception frames must NOT appear as data
            watches_data.write_text(
                "\n".join(
                    [
                        "version 1",
                        f"watch dest rw {watch_lo:#x} {watch_hi:#x}",
                        "watch dest rw 0x000000 0x000100",
                        "watch dest rw 0xffbf00 0xffc000",
                        "watch control all",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )
            res = subprocess.run(
                [
                    self.sim,
                    "--h8300sx",
                    "--observe",
                    watches_data,
                    "--events",
                    events_data,
                    elf,
                ],
                capture_output=True,
                check=False,
            )
            self.assertEqual(res.returncode, 0, res.stderr.decode())
            _, evs, summary = _parse_ndjson(events_data)
            self.assertTrue(summary["completed"])
            self.assertEqual(summary["dropped"], 0)

            # Ensure no vector_read or exc_read/exc_write leaked into data watches
            self.assertEqual(
                [e["kind"] for e in evs],
                [
                    "data_write",  # 32-bit crossing lo (no fallback splits!)
                    "data_read",  # 32-bit crossing hi
                    "data_write",  # 16-bit crossing hi
                    "data_read",  # RMW bset read
                    "data_write",  # RMW bset write
                    "data_write",  # BRA/S delay-slot write
                    "bra_s",  # BRA/S control edge
                    "trap",  # TRAPA #0
                    "data_write",  # handler write
                    "rte",  # RTE
                ],
            )
            self.assertEqual(
                (evs[0]["pc"], evs[0]["addr"], evs[0]["width"], evs[0]["value"]),
                (0x100C, 0xFF9100, 4, 0x12345678),
            )
            self.assertEqual(
                (evs[1]["pc"], evs[1]["addr"], evs[1]["width"], evs[1]["value"]),
                (0x1014, 0xFF9104, 4, 0x00000000),
            )
            self.assertEqual(
                (evs[2]["pc"], evs[2]["addr"], evs[2]["width"], evs[2]["value"]),
                (0x1020, 0xFF9105, 2, 0xBEEF),
            )
            # RMW shares exact PC and insn
            self.assertEqual(evs[3]["pc"], 0x102C)
            self.assertEqual(evs[4]["pc"], 0x102C)
            self.assertEqual(evs[3]["insn"], evs[4]["insn"])
            self.assertEqual((evs[3]["value"], evs[4]["value"]), (0x78, 0x79))
            # BRA/S delay slot attribution
            self.assertEqual(evs[5]["pc"], 0x1032)
            self.assertTrue(evs[5]["delay_slot"])
            self.assertEqual(
                (evs[5]["addr"], evs[5]["width"], evs[5]["value"]), (0xFF9102, 1, 0xEF)
            )
            self.assertEqual(
                (evs[6]["pc"], evs[6]["to_pc"], evs[6]["delay_pc"]),
                (0x1030, 0x1038, 0x1032),
            )
            self.assertFalse(evs[6]["delay_slot"])
            # TRAPA and RTE
            self.assertEqual(
                (evs[7]["pc"], evs[7]["to_pc"], evs[7]["vector"], evs[7]["ret_pc"]),
                (0x1038, handler, 0, 0x103A),
            )
            self.assertEqual(
                (evs[8]["pc"], evs[8]["addr"], evs[8]["value"]),
                (handler + 2, 0xFF9104, 0x33),
            )
            self.assertEqual((evs[9]["pc"], evs[9]["to_pc"]), (handler + 8, 0x103A))

            # 2) Opt-in vector + exc watches distinguish them explicitly
            watches_sys.write_text(
                "\n".join(
                    [
                        "version 1",
                        "watch dest vector 0x000000 0x000100",
                        "watch dest exc 0xffbf00 0xffc000",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )
            res_sys = subprocess.run(
                [
                    self.sim,
                    "--h8300sx",
                    "--observe",
                    watches_sys,
                    "--events",
                    events_sys,
                    elf,
                ],
                capture_output=True,
                check=False,
            )
            self.assertEqual(res_sys.returncode, 0, res_sys.stderr.decode())
            _, sys_evs, _ = _parse_ndjson(events_sys)
            self.assertEqual(
                [(e["kind"], e["pc"], e["addr"], e["width"]) for e in sys_evs],
                [
                    ("exc_write", 0x1038, 0xFFBFFC, 4),
                    ("vector_read", 0x1038, 0x000020, 4),
                    ("exc_read", handler + 8, 0xFFBFFC, 4),
                ],
            )

    def test_control_all_and_range_bra_bcc_semantics(self) -> None:
        """control all captures taken BRA/Bcc; control range captures boundary crossings."""
        entry = 0x001000
        tail_target = 0x001040
        # 0x1000: mov.b #0, r0l      (2B) -> Z=1
        # 0x1002: bne +2             (2B) -> untaken
        # 0x1004: beq +2             (2B) -> taken to 0x1008 (intra-range)
        # 0x1006: nop                (2B) -> skipped
        # 0x1008: bra +2             (2B) -> taken to 0x100c (intra-range)
        # 0x100a: nop                (2B) -> skipped
        # 0x100c: bra +0x32          (2B) -> taken to 0x1040 (crosses 0x1020 boundary)
        prog = (
            _mov_b_imm(8, 0)
            + bytes([0x46, 0x02])  # bne +2 (untaken)
            + bytes([0x47, 0x02])  # beq +2 (taken -> 0x1008)
            + bytes([0x00, 0x00])  # nop
            + bytes([0x40, 0x02])  # bra +2 (taken -> 0x100c)
            + bytes([0x00, 0x00])  # nop
            + bytes([0x40, tail_target - 0x100E])  # bra -> 0x1040
        )
        elf_bytes = _make_elf32_h8300_segments(
            entry, [(entry, prog), (tail_target, _exit_code_seq(0))]
        )

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            elf = tmp_dir / "branch.elf"
            elf.write_bytes(elf_bytes)

            w_all = tmp_dir / "all.txt"
            e_all = tmp_dir / "all.ndjson"
            w_all.write_text("version 1\nwatch control all\n", encoding="utf-8")
            res = subprocess.run(
                [self.sim, "--observe", w_all, "--events", e_all, elf],
                capture_output=True,
                check=False,
            )
            self.assertEqual(res.returncode, 0, res.stderr.decode())
            _, evs_all, sum_all = _parse_ndjson(e_all)
            self.assertTrue(sum_all["completed"])
            self.assertEqual(
                [(e["kind"], e["pc"], e["to_pc"]) for e in evs_all],
                [
                    ("jump", 0x1004, 0x1008),
                    ("jump", 0x1008, 0x100C),
                    ("jump", 0x100C, tail_target),
                ],
            )

            w_rng = tmp_dir / "range.txt"
            e_rng = tmp_dir / "range.ndjson"
            w_rng.write_text(
                "version 1\nwatch control range 0x001000 0x001020\n",
                encoding="utf-8",
            )
            res = subprocess.run(
                [self.sim, "--observe", w_rng, "--events", e_rng, elf],
                capture_output=True,
                check=False,
            )
            self.assertEqual(res.returncode, 0, res.stderr.decode())
            _, evs_rng, sum_rng = _parse_ndjson(e_rng)
            self.assertTrue(sum_rng["completed"])
            self.assertEqual(
                [(e["kind"], e["pc"], e["to_pc"]) for e in evs_rng],
                [("jump", 0x100C, tail_target)],
            )

    def test_observer_off_vs_on_identical_guest_counters(self) -> None:
        """Guest exit code, stdout, and instruction count match identically off vs on."""
        entry = 0x001000
        msg_addr = 0x001100
        msg = b"hello\n"
        prog = (
            _mov_l_imm(7, 0x00FFC000)
            + _mov_b_imm(8, 0x12)
            + _mov_b_store32(8, 0xFF909C)
            + _mov_l_imm(0, 1)
            + _mov_l_imm(1, msg_addr)
            + _mov_l_imm(2, len(msg))
            + _jsr24(0x0000C7)
            + _exit_code_seq(37)
        )
        elf_bytes = _make_elf32_h8300_segments(entry, [(entry, prog), (msg_addr, msg)])

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            elf = tmp_dir / "parity.elf"
            watches = tmp_dir / "watches.txt"
            events_path = tmp_dir / "events.ndjson"
            elf.write_bytes(elf_bytes)
            watches.write_text(
                "version 1\nwatch dest rw 0xff9000 0xff9200\nwatch control all\n",
                encoding="utf-8",
            )

            off = subprocess.run(
                [self.sim, "--h8300sx", elf], capture_output=True, check=False
            )
            on = subprocess.run(
                [
                    self.sim,
                    "--h8300sx",
                    "--observe",
                    watches,
                    "--events",
                    events_path,
                    elf,
                ],
                capture_output=True,
                check=False,
            )
            self.assertEqual(off.returncode, 37)
            self.assertEqual(on.returncode, 37)
            self.assertEqual(off.stdout, msg)
            self.assertEqual(on.stdout, msg)
            self.assertEqual(off.stderr, b"")
            self.assertEqual(on.stderr, b"")

            _, evs, summary = _parse_ndjson(events_path)
            self.assertTrue(summary["completed"])
            self.assertEqual(summary["exit_code"], 37)
            # Confirm syscall return edge balances the jsr @0xc7 call
            kinds = [e["kind"] for e in evs]
            self.assertIn("call", kinds)
            self.assertIn("syscall", kinds)

            # Confirm instruction count matches --watch-cycles-int boundary off and on
            total_insns = summary["insns"]
            for extra in (
                [],
                ["--observe", str(watches), "--events", str(events_path)],
            ):
                trap_run = subprocess.run(
                    [
                        self.sim,
                        "--h8300sx",
                        "--watch-cycles-int",
                        str(total_insns - 1),
                        *extra,
                        elf,
                    ],
                    capture_output=True,
                    check=False,
                )
                pass_run = subprocess.run(
                    [
                        self.sim,
                        "--h8300sx",
                        "--watch-cycles-int",
                        str(total_insns),
                        *extra,
                        elf,
                    ],
                    capture_output=True,
                    check=False,
                )
                self.assertEqual(trap_run.returncode, 5)
                self.assertEqual(pass_run.returncode, 37)

    def test_event_overflow_and_bounds(self) -> None:
        """Bounded max_events caps emitted events and reports exact drop counts."""
        entry = 0x001000
        prog = (
            _mov_l_imm(7, 0x00FFC000)
            + _mov_b_imm(8, 1)
            + _mov_b_store32(8, 0xFF909C)
            + _mov_b_store32(8, 0xFF909D)
            + _mov_b_store32(8, 0xFF909E)
            + _mov_b_store32(8, 0xFF909F)
            + _mov_b_store32(8, 0xFF90A0)
            + _exit_code_seq(0)
        )
        elf_bytes = _make_elf32_h8300_segments(entry, [(entry, prog)])

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            elf = tmp_dir / "overflow.elf"
            elf.write_bytes(elf_bytes)

            for cap, expected_emitted, expected_dropped in (
                (2, 2, 3),
                (0, 0, 5),
                (5, 5, 0),
            ):
                watches = tmp_dir / f"w_{cap}.txt"
                events_path = tmp_dir / f"e_{cap}.ndjson"
                watches.write_text(
                    f"version 1\nmax_events {cap}\nwatch dest write 0xff909c 0xff90a1\n",
                    encoding="utf-8",
                )
                res = subprocess.run(
                    [
                        self.sim,
                        "--h8300sx",
                        "--observe",
                        watches,
                        "--events",
                        events_path,
                        elf,
                    ],
                    capture_output=True,
                    check=False,
                )
                self.assertEqual(res.returncode, 0, res.stderr.decode())
                _, evs, summary = _parse_ndjson(events_path)
                self.assertEqual(len(evs), expected_emitted)
                self.assertEqual(summary["events_emitted"], expected_emitted)
                self.assertEqual(summary["events_matched"], 5)
                self.assertEqual(summary["dropped"], expected_dropped)
                self.assertEqual(summary["overflow"], expected_dropped > 0)
                self.assertTrue(summary["completed"])

    def test_incomplete_execution_modes(self) -> None:
        """Early stops write completed=false with exact stop_reason and exit_code."""
        entry = 0x001000
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            watches = tmp_dir / "watches.txt"
            watches.write_text(
                "version 1\nwatch origin write 0x001000 0x002000\n", encoding="utf-8"
            )

            # 1) --watch-cycles-int trap
            elf_loop = tmp_dir / "loop.elf"
            elf_loop.write_bytes(
                _make_elf32_h8300_segments(
                    entry, [(entry, bytes([0x40, 0xFE]))]
                )  # bra -2
            )
            ev_path = tmp_dir / "cycles.ndjson"
            res = subprocess.run(
                [
                    self.sim,
                    "--watch-cycles-int",
                    "3",
                    "--observe",
                    watches,
                    "--events",
                    ev_path,
                    elf_loop,
                ],
                capture_output=True,
                check=False,
            )
            self.assertEqual(res.returncode, 5)
            _, _, summary = _parse_ndjson(ev_path)
            self.assertFalse(summary["completed"])
            self.assertEqual(summary["stop_reason"], "watch_cycles")
            self.assertEqual(summary["exit_code"], 5)
            self.assertEqual(summary["insns"], 3)

            # 2) --watch-pc-int trap
            elf_pc = tmp_dir / "pc.elf"
            elf_pc.write_bytes(
                _make_elf32_h8300_segments(
                    entry, [(entry, bytes([0x00, 0x00]) + _exit_code_seq(0))]
                )
            )
            ev_path = tmp_dir / "pc.ndjson"
            res = subprocess.run(
                [
                    self.sim,
                    "--watch-pc-int",
                    "0x1002",
                    "--observe",
                    watches,
                    "--events",
                    ev_path,
                    elf_pc,
                ],
                capture_output=True,
                check=False,
            )
            self.assertEqual(res.returncode, 5)
            _, _, summary = _parse_ndjson(ev_path)
            self.assertFalse(summary["completed"])
            self.assertEqual(summary["stop_reason"], "watch_pc")
            self.assertEqual(summary["final_pc"], 0x1002)

            # 3) --strict invalid ROM write captures offending write before stopping
            elf_strict = tmp_dir / "strict.elf"
            elf_strict.write_bytes(
                _make_elf32_h8300_segments(
                    entry,
                    [
                        (
                            entry,
                            _mov_b_imm(8, 0x99)
                            + _mov_b_store32(8, 0x001800)
                            + _exit_code_seq(0),
                        )
                    ],
                )
            )
            ev_path = tmp_dir / "strict.ndjson"
            res = subprocess.run(
                [
                    self.sim,
                    "--strict",
                    "--observe",
                    watches,
                    "--events",
                    ev_path,
                    elf_strict,
                ],
                capture_output=True,
                check=False,
            )
            self.assertEqual(res.returncode, 99)
            _, evs, summary = _parse_ndjson(ev_path)
            self.assertFalse(summary["completed"])
            self.assertEqual(summary["stop_reason"], "strict_write")
            self.assertEqual(summary["exit_code"], 99)
            self.assertEqual(len(evs), 1)
            self.assertEqual(
                (evs[0]["kind"], evs[0]["pc"], evs[0]["addr"], evs[0]["value"]),
                ("data_write", 0x1002, 0x001800, 0x99),
            )

            # 4) --stack-floor violation
            elf_sp = tmp_dir / "sp.elf"
            elf_sp.write_bytes(
                _make_elf32_h8300_segments(
                    entry, [(entry, _mov_l_imm(7, 0x00FF3000) + _exit_code_seq(0))]
                )
            )
            ev_path = tmp_dir / "sp.ndjson"
            res = subprocess.run(
                [
                    self.sim,
                    "--stack-floor",
                    "0xff3004",
                    "--observe",
                    watches,
                    "--events",
                    ev_path,
                    elf_sp,
                ],
                capture_output=True,
                check=False,
            )
            self.assertEqual(res.returncode, 99)
            _, _, summary = _parse_ndjson(ev_path)
            self.assertFalse(summary["completed"])
            self.assertEqual(summary["stop_reason"], "stack_floor")

            # 5) Unimplemented opcode fault
            elf_fault = tmp_dir / "fault.elf"
            elf_fault.write_bytes(
                _make_elf32_h8300_segments(entry, [(entry, bytes([0x00, 0x01]))])
            )
            ev_path = tmp_dir / "fault.ndjson"
            res = subprocess.run(
                [
                    self.sim,
                    "--observe",
                    watches,
                    "--events",
                    ev_path,
                    elf_fault,
                ],
                capture_output=True,
                check=False,
            )
            self.assertEqual(res.returncode, 99)
            _, _, summary = _parse_ndjson(ev_path)
            self.assertFalse(summary["completed"])
            self.assertEqual(summary["stop_reason"], "fault")

    def test_malformed_options_and_watch_files(self) -> None:
        """Malformed CLI combinations or watch configs fail cleanly with exit 2."""
        entry = 0x001000
        elf_bytes = _make_elf32_h8300_segments(entry, [(entry, _exit_code_seq(0))])

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            elf = tmp_dir / "ok.elf"
            good_w = tmp_dir / "good.txt"
            out_ev = tmp_dir / "out.ndjson"
            elf.write_bytes(elf_bytes)
            good_w.write_text("version 1\n", encoding="utf-8")

            # Half-specified observer CLI
            for args in (
                ["--observe", str(good_w), str(elf)],
                ["--events", str(out_ev), str(elf)],
                [
                    "--observe",
                    str(good_w),
                    "--observe",
                    str(good_w),
                    "--events",
                    str(out_ev),
                    str(elf),
                ],
                [
                    "--observe",
                    str(good_w),
                    "--events",
                    str(out_ev),
                    "--events",
                    str(out_ev),
                    str(elf),
                ],
                [
                    "--observe",
                    str(tmp_dir / "missing.txt"),
                    "--events",
                    str(out_ev),
                    str(elf),
                ],
                [
                    "--observe",
                    str(good_w),
                    "--events",
                    str(tmp_dir / "no_dir" / "e.ndjson"),
                    str(elf),
                ],
            ):
                res = subprocess.run(
                    [self.sim, *args], capture_output=True, check=False
                )
                self.assertEqual(
                    res.returncode, 2, f"expected exit 2 for {args}: {res.stderr!r}"
                )

            # Malformed watch file contents
            bad_specs = [
                "",  # missing version
                "version 2\n",  # unsupported version
                "version 1\nversion 1\n",  # duplicate version
                "version 1\nboard dsp\n",  # unknown board
                "version 1\nmax_events -1\n",  # negative
                "version 1\nmax_events 99999999\n",  # exceeds hard cap
                "version 1\nwatch origin write 0x2000 0x1000\n",  # lo >= hi
                "version 1\nwatch dest rw 0x0 0x1000001\n",  # hi > 24-bit space
                "version 1\nwatch dest bogus 0x1000 0x2000\n",  # invalid access kind
                "version 1\nwatch control range 0x1000 0x1000\n",  # empty range
                "version 1\nunknown_directive 1\n",  # unknown directive
            ]
            for idx, body in enumerate(bad_specs):
                bad_w = tmp_dir / f"bad_{idx}.txt"
                bad_w.write_text(body, encoding="utf-8")
                res = subprocess.run(
                    [self.sim, "--observe", bad_w, "--events", out_ev, elf],
                    capture_output=True,
                    check=False,
                )
                self.assertEqual(
                    res.returncode,
                    2,
                    f"expected exit 2 for bad watch spec #{idx} ({body!r})",
                )


if __name__ == "__main__":
    unittest.main()
