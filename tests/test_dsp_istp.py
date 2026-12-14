"""Offline transfer, delay and rejection controls for the DSP 02-05 ISTP probe."""

import struct
import unittest

from tools.dsp_istp_model import check_istp_vectors, istp_trials


class IstpTests(unittest.TestCase):
    def test_dual_controls_and_first_pc_for_every_slot(self):
        trials = list(istp_trials())
        self.assertEqual(len(trials), 32)
        targets = [0x11802020] * 16
        targets[0], targets[15] = 0x11800020, 0x11816F00
        targets[4:9] = [0x11812AE0, 0x11803B98, 0x1180F454, 0x11812E20, 0x1180F6C0]
        seeds = set()
        for i, (slot, sp, data) in enumerate(trials):
            with self.subTest(slot=slot, sp=sp):
                self.assertEqual(slot, i // 2)
                self.assertEqual(sp, (0x11835D20, 0x11835C20)[i % 2])
                entry, b0, stack = struct.unpack_from("<3I", data)
                self.assertEqual((entry, stack), (0x11802000 + slot * 32, sp))
                self.assertNotIn(b0, targets)
                seeds.add(b0)
                self.assertEqual(
                    struct.unpack_from("<3I", data, -24), (targets[slot], b0, sp)
                )
        self.assertEqual(len(seeds), 32)

    def test_nmi_self_transfer_includes_save_reload_and_late_restore(self):
        _, _, nmi = list(istp_trials())[2]
        pc, b0, sp = 0x11802020, 0x13579BDE, 0x11835D20
        self.assertEqual(
            nmi,
            struct.pack("<3I", pc, b0, sp)
            + struct.pack("<IBI", 0x91835D1C, 4, b0)
            + struct.pack("<3I", pc + 12, pc, sp - 4)
            + struct.pack("<IBI", 0x11835D1C, 4, b0)
            + struct.pack("<3I", pc + 24, pc, sp)
            + struct.pack("<3I", pc, b0, sp)
            + struct.pack("<3I", 0xB9FD3174, b0, 0x4602CE8B),
        )

    def test_rejects_wrong_transfers_accesses_guards_and_incomplete_runs(self):
        records = [data for _, _, data in istp_trials()]
        good = bytearray().join(records)
        check_istp_vectors(good)
        size = len(records[0])
        nmi = 2 * size
        # Even a single changed byte in the self-transfer must fail, including
        # the access direction tags, delay snapshots and both stack guards.
        for field in range(size):
            with self.subTest(field=field):
                bad = good.copy()
                bad[nmi + field] ^= 0x80
                with self.assertRaisesRegex(ValueError, "ISTP transfer .*slot 1,"):
                    check_istp_vectors(bad)
        reordered = records.copy()
        reordered[4], reordered[6] = reordered[6], reordered[4]  # Both route to NMI.
        wrong_pc = good.copy()
        landing = 9 * size - 24  # INT4 landing replaced by INT5.
        wrong_pc[landing : landing + 4] = records[10][-24:-20]
        reordered_access = good.copy()
        store, load = slice(nmi + 12, nmi + 21), slice(nmi + 33, nmi + 42)
        reordered_access[store], reordered_access[load] = good[load], good[store]
        for bad in (
            wrong_pc,
            reordered_access,
            b"".join(reordered),
            good[:nmi] + good[nmi + size :],
            good[:-1],
            good + b"\0",
        ):
            with self.assertRaisesRegex(ValueError, "ISTP"):
                check_istp_vectors(bad)
