"""Stock-runner inventory and shadow checks with synthetic probe outputs only."""

import base64
import contextlib
import hashlib
import io
import json
import shutil
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import DEFAULT, patch

from ft891study.cw_envelope import raised_cosine_table
from tools import check_dsp_execution as probe
from tools import dsp_transport
from tools.check_dsp_execution import coefficient_tables

ERASES_REPORT = dsp_transport.ExpectedReport("erases", 201048, {"records": 2688})
STOCK_WRITE_COUNTS = {"syntheticEnabled": 0, "stockEnabled": 53}
SYNTHETIC_WRITE_COUNTS = {"syntheticEnabled": 64, "stockEnabled": 0}
INTERRUPTS_REPORT = dsp_transport.ExpectedReport("interrupts", 49238, {"records": 532})
METERS_REPORT = dsp_transport.ExpectedReport("meters", 24682, {"records": 602})
CORE_RECORD_REPORTS = (INTERRUPTS_REPORT, METERS_REPORT)
UART_REPORTS = (
    dsp_transport.ExpectedReport("result", 43234, STOCK_WRITE_COUNTS),
    dsp_transport.ExpectedReport("commands", 455396, STOCK_WRITE_COUNTS),
    INTERRUPTS_REPORT,
)
VOICE_REPORT = dsp_transport.ExpectedReport("voice", 1009410, {"records": 3588})
DVS_REPORTS = (
    ERASES_REPORT,
    dsp_transport.ExpectedReport("recordings", 392256, {"records": 1360}),
    dsp_transport.ExpectedReport("playback", 128066, {"records": 602}),
    dsp_transport.ExpectedReport("tx-voice", 39716, {"records": 66}),
    VOICE_REPORT,
)
TX_DVS_BATCH = [
    b"erases",
    b"tx-processor",
    b"tx-eq",
    b"recordings",
    b"playback",
    b"tx-voice",
]
COSINE_FOLDS_REPORT = dsp_transport.ExpectedReport(
    "rts-cosine-folds", 23968, {"syntheticCalls": 0, "stockCalls": 48}
)
TIMERS_REPORT = dsp_transport.ExpectedReport("timers", 11560, {"records": 108})
PASSBAND_AND_INT5_REPORTS = tuple(
    dsp_transport.ExpectedReport(source, size, {"records": records})
    for source, size, records in (
        ("filters", 285646, 282),
        ("runs", 441758, 840),
        ("blocks", 216772, 324),
        ("switches", 54922, 252),
        ("mod-resets", 17506, 184),
        ("mod-dispatch", 347252, 1568),
        ("dma", 64310, 728),
    )
)
RX_CONTROL_REPORTS = tuple(
    dsp_transport.ExpectedReport(source, size, {"records": records})
    for source, size, records in (
        ("agc", 17112, 48),
        ("rx-contour", 52138, 108),
        ("rx-resets", 77364, 24),
        ("rx-demod-setup", 144620, 104),
    )
)
INT5_IO_BATCH = [b"blocks", b"switches", b"mod-resets", b"mod-dispatch", b"dma"]
FULL_IO_BATCHES = [
    [b"codec", b"mcasp", b"startup", b"audio-pipeline-init"],
    [b"filters", b"runs", *INT5_IO_BATCH[:3]],
    [*INT5_IO_BATCH[3:], b"af-cut-init", b"fir-steps", b"cascades", b"live"],
]
AF_CUT_INIT_REPORT = dsp_transport.ExpectedReport("af-cut-init", 50268, {"records": 12})
BATCH2_IO_REPORTS = (
    dsp_transport.ExpectedReport("fir-steps", 50452, {"records": 86}),
    dsp_transport.ExpectedReport("cascades", 5540, {"blocks": 64}),
    dsp_transport.ExpectedReport("live", 4404, {"blocks": 22}),
)
TX_AUDIO_BATCH = [b"audio-out", b"tx-input"]
AUDIO_OUT_REPORT = dsp_transport.ExpectedReport("audio-out", 622636, {"records": 432})
TX_INPUT_REPORT = dsp_transport.ExpectedReport(
    "tx-input", 181556, {"syntheticBlocks": 0, "stockBlocks": 108}
)
CINIT_CHECK_REPORTS = (
    probe.CatalogReport(
        "core",
        "check",
        dsp_transport.ExpectedReport(
            "ramps", 40956, {"syntheticBlocks": 0, "stockBlocks": 312}
        ),
    ),
    probe.CatalogReport(
        "tx",
        "check",
        dsp_transport.ExpectedReport(
            "tx-processor", 51758, {"syntheticRecords": 0, "stockRecords": 186}
        ),
    ),
    probe.CatalogReport(
        "tx",
        "check",
        dsp_transport.ExpectedReport(
            "tx-eq", 54082, {"syntheticRecords": 0, "stockRecords": 32}
        ),
    ),
    probe.CatalogReport("tx", "check", TX_INPUT_REPORT),
)
CINIT_SYNTHETIC_COUNTS = {
    "ramps": {"syntheticBlocks": 312, "stockBlocks": 0},
    "tx-processor": {"syntheticRecords": 186, "stockRecords": 0},
    "tx-eq": {"syntheticRecords": 32, "stockRecords": 0},
    "tx-input": {"syntheticBlocks": 108, "stockBlocks": 0},
}
CINIT_SYNTHETIC_REPORTS = {
    row.expected.source: row.expected._replace(
        counts=CINIT_SYNTHETIC_COUNTS[row.expected.source]
    )
    for row in CINIT_CHECK_REPORTS
}
CINIT_FILE_SIZES = {
    "ramps": 40560,
    "tx-processor": 51556,
    "tx-eq": 53758,
    "tx-input": 181160,
}
# Construct the public reference tables independently of the TypeScript frames.
CINIT_TABLES = {
    "ramps": (0x11831AA0, struct.pack("<99f", *raised_cosine_table())),
    "tx-processor": (0x11832BA8, struct.pack("<101H", *range(17, 118))),
    "tx-eq": (0x118327D0, struct.pack("<81f", *(1 + i / 64 for i in range(-40, 41)))),
    "tx-input": (0x11831AA0, struct.pack("<99f", *(min(1, i / 96) for i in range(99)))),
}
GAIN_MATH_REPORT = dsp_transport.ExpectedReport("gain-math", 83456, {})
ISTP_VECTORS_REPORT = dsp_transport.ExpectedReport("istp-vectors", 2496, {})
MEMORY_HELPERS_REPORT = dsp_transport.ExpectedReport("memory-helpers", 52638, {})
RTS_ROUNDING_REPORT = dsp_transport.ExpectedReport("rts-rounding", 57720, {})
STARTUP_REPORTS = (
    dsp_transport.ExpectedReport("uart-startup", 1354, {}),
    dsp_transport.ExpectedReport("startup-interrupts", 15352, {}),
)
POSITIONAL_IO_REPORTS = (
    dsp_transport.ExpectedReport("codec", 962520, {}),
    dsp_transport.ExpectedReport("mcasp", 35618, {}),
    dsp_transport.ExpectedReport("startup", 11056, {}),
)
AUDIO_PIPELINE_INIT_REPORT = dsp_transport.ExpectedReport(
    "audio-pipeline-init",
    696,
    {"initializations": 2, "clearStores": 24, "postCallStores": 0},
)
NB_SAMPLES_REPORT = dsp_transport.ExpectedReport(
    "nb-samples", 425474, {"syntheticRecords": 0, "stockRecords": 37}
)
RX_FM_PHASE_REPORT = dsp_transport.ExpectedReport("rx-fm-phase", 28468, {})
RX_SSB_STOCK_REPORTS = tuple(
    dsp_transport.ExpectedReport(
        source, size, {"syntheticWindows": 0, "stockWindows": windows}
    )
    for source, size, windows in (
        ("rx-ssb-00000000-0032-00-08", 706440, 8),
        ("rx-ssb-00000000-0032-08-13", 441851, 5),
        ("rx-ssb-00000000-ab57-00-08", 706440, 8),
        ("rx-ssb-00000000-ab57-08-13", 441851, 5),
        ("rx-ssb-5a5a5a5a-0032-00-08", 706440, 8),
        ("rx-ssb-5a5a5a5a-0032-08-13", 441851, 5),
        ("rx-ssb-5a5a5a5a-ab57-00-08", 706440, 8),
        ("rx-ssb-5a5a5a5a-ab57-08-13", 441851, 5),
    )
)
RX_SSB_TABLES = {
    0x118331A8: struct.pack("<4f", 1, -2, 0, 3),
    0x118331B8: struct.pack("<4f", -4, 0, 5, 6),
    0x11833268: struct.pack("<12f", 2, 0, 0, 3, 0, 0, -1, 0, 0, 0.25, 0, 0),
    0x11833298: bytes(32),
}
POSITIONAL_EPWM_REPORTS = (
    dsp_transport.ExpectedReport("epwm", 94664, {}),
    dsp_transport.ExpectedReport("epwm-output", 23512, {}),
    dsp_transport.ExpectedReport("epwm-timebase", 62128, {}),
)
TX_AM_REPORT = dsp_transport.ExpectedReport(
    "tx-am", 61824, {"syntheticBlocks": 0, "stockBlocks": 4}
)
TX_COMPRESSION_REPORT = dsp_transport.ExpectedReport("tx-compression", 66628, {})
NCO_MATH_REPORT = dsp_transport.ExpectedReport("nco-math", 30708, {})
TX_FM_REPORT = dsp_transport.ExpectedReport("tx-fm", 48296, {})
TX_FM_SUBTONE_REPORT = dsp_transport.ExpectedReport(
    "tx-fm-subtone", 136565, {"syntheticBlocks": 0, "stockBlocks": 62}
)
TX_FM_SUBTONE_SYNTHETIC_REPORT = TX_FM_SUBTONE_REPORT._replace(
    counts={"syntheticBlocks": 62, "stockBlocks": 0}
)
# Independently supply feedback, a unit delay and a ramp, never read these from a report.
TX_FM_SUBTONE_TABLES = {
    0x118331C8: struct.pack("<3f", 0.5, 0.25, -0.125),
    0x118331D8: struct.pack("<2f", -0.5, 0.25),
    0x118331E8: struct.pack("<3f", 0, 1, 0),
    0x118331F8: bytes(8),
}
TX_FM_SUBTONE_IMAGE = bytes(0x1E894) + struct.pack(
    "<50f", *(7 * i + 0.125 for i in range(1, 51))
)
TX_SSB_REPORT = dsp_transport.ExpectedReport(
    "tx-ssb", 311982, {"syntheticBlocks": 0, "stockBlocks": 10}
)
TX_SSB_SYNTHETIC_REPORT = TX_SSB_REPORT._replace(
    counts={"syntheticBlocks": 10, "stockBlocks": 0}
)
TX_SSB_UNIT_DELAYS = {
    0x11832A38: struct.pack("<3f", 0, 1, 0) * 9,
    0x11832AA8: bytes(72),
}
BASEBAND_REPORT = dsp_transport.ExpectedReport(
    "baseband", 15304, {"syntheticRecords": 0, "stockRecords": 20}
)
BASEBAND_SYNTHETIC_REPORT = BASEBAND_REPORT._replace(
    counts={"syntheticRecords": 20, "stockRecords": 0}
)
BASEBAND_TABLES = {
    0x11833268: struct.pack("<3f", 1, 0, 0) * 4,
    0x11833298: bytes(32),
}
BATCH1_CATALOG_REPORTS = (
    probe.CatalogReport(
        "core",
        "check",
        dsp_transport.ExpectedReport(
            "rts-cosine", 58228, {"syntheticCalls": 0, "stockCalls": 128}
        ),
    ),
    probe.CatalogReport(
        "core",
        "check",
        dsp_transport.ExpectedReport("spi", 70470, {"records": 590}),
    ),
    probe.CatalogReport(
        "io",
        "check",
        dsp_transport.ExpectedReport("af-cut-init", 50268, {"records": 12}),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport(
            "rx-low-cut", 145805, {"syntheticBlocks": 0, "stockBlocks": 22}
        ),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport("apf-sample", 179402, {"records": 66}),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport("notches", 427056, {"records": 1320}),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport(
            "rx-am-envelope", 898978, {"restores": 2, "blocks": 20}
        ),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport("apf", 381210, {"records": 64}),
    ),
    probe.CatalogReport("tx", "check", BASEBAND_REPORT),
)
BATCH2_CATALOG_REPORTS = (
    probe.CatalogReport(
        "tx",
        "check",
        GAIN_MATH_REPORT,
    ),
    probe.CatalogReport(
        "core",
        "check",
        dsp_transport.ExpectedReport("fft", 2007368, {"records": 15}),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport("rx-fm-af", 395786, {"blocks": 11}),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport("ctcss", 2867215, {"records": 15}),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport("cw-zerobeat", 1709346, {"records": 17}),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport("rx-if-width", 1638170, {"records": 320}),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport("rx-if-stages", 1162820, {"records": 148}),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport("rx-if-cw-data", 3164612, {"records": 364}),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport("nb-setup", 1374124, {"records": 114}),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport(
            "apf-linked", 66020, {"syntheticUpdates": 0, "stockUpdates": 48}
        ),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport("soft-division", 55090, {"records": 134}),
    ),
    probe.CatalogReport(
        "rx",
        "check",
        dsp_transport.ExpectedReport(
            "rts-tangent", 172340, {"syntheticCalls": 0, "stockCalls": 160}
        ),
    ),
    *(probe.CatalogReport("io", "check", report) for report in BATCH2_IO_REPORTS),
)
GAIN_MATH_ROW = """
[gain-math]
group = "tx"
route = "check"
bytes = 83456
counts = {}
"""
SHADOW_ROW = """
[gain-math]
group = "tx"
route = "shadow"
bytes = 83456
counts = {}
"""
FUTURE = "synthetic-checker-003"
FUTURE_ROW = f"""
[{FUTURE}]
group = "io"
route = "check"
bytes = 1
counts = {{ trial = 4 }}
"""


def synthetic_cinit_image(tables):
    section = bytearray()
    for address, table in tables.items():
        section.extend(struct.pack("<II", len(table), address) + table)
        section.extend(bytes(-len(section) % 8))
    # An unrelated record fills the remaining section, followed by the terminator.
    padding = 0x1AA0C - 0x17400 - len(section) - 12
    section.extend(struct.pack("<II", padding, 0x11838000) + bytes(padding + 4))
    return bytes(0x17400) + section


class StockDspReportCatalogTests(unittest.TestCase):
    def test_stock_catalog_is_valid_and_declares_gain_math_check(self):
        self.assertIn(
            probe.CatalogReport("tx", "check", GAIN_MATH_REPORT),
            probe.load_report_catalog(),
        )
        self.assertNotIn("gain-math", probe.GROUP_OUTPUTS["tx"])

    def test_stock_catalog_requires_batch2_migrated_reports_and_empty_legacy_groups(
        self,
    ):
        catalog = {row.expected.source: row for row in probe.load_report_catalog()}
        for group in probe.PROBE_GROUPS:
            self.assertEqual(probe.GROUP_OUTPUTS[group], ())
        for row in BATCH2_CATALOG_REPORTS:
            source = row.expected.source
            with self.subTest(source=source):
                actual = catalog[source]
                self.assertEqual(actual, row)
                self.assertEqual(
                    list(actual.expected.counts), list(row.expected.counts)
                )

    def test_stock_catalog_requires_memory_helpers_in_the_core_shard(self):
        self.assertIn(
            probe.CatalogReport("core", "check", MEMORY_HELPERS_REPORT),
            probe.load_report_catalog(),
        )

    def test_stock_catalog_requires_rts_rounding_in_the_core_shard(self):
        self.assertIn(
            probe.CatalogReport("core", "check", RTS_ROUNDING_REPORT),
            probe.load_report_catalog(),
        )

    def test_stock_catalog_requires_uart_startup_and_startup_interrupts_in_core(self):
        catalog = probe.load_report_catalog()
        for report in STARTUP_REPORTS:
            self.assertIn(probe.CatalogReport("core", "check", report), catalog)

    def test_stock_catalog_requires_codec_mcasp_and_startup_in_the_io_shard(self):
        catalog = probe.load_report_catalog()
        for report in POSITIONAL_IO_REPORTS:
            self.assertIn(probe.CatalogReport("io", "check", report), catalog)

    def test_stock_catalog_requires_all_three_epwm_reports_in_the_tx_shard(self):
        catalog = probe.load_report_catalog()
        for report in POSITIONAL_EPWM_REPORTS:
            self.assertIn(probe.CatalogReport("tx", "check", report), catalog)

    def test_stock_catalog_requires_timers_in_the_core_shard(self):
        self.assertIn(
            probe.CatalogReport("core", "check", TIMERS_REPORT),
            probe.load_report_catalog(),
        )
        self.assertNotIn(TIMERS_REPORT.source, probe.GROUP_OUTPUTS["core"])

    def test_stock_catalog_requires_passband_and_int5_reports_in_order_in_io(self):
        names = {report.source for report in PASSBAND_AND_INT5_REPORTS}
        self.assertEqual(
            [
                row
                for row in probe.load_report_catalog()
                if row.expected.source in names
            ],
            [
                probe.CatalogReport("io", "check", report)
                for report in PASSBAND_AND_INT5_REPORTS
            ],
        )
        self.assertTrue(names.isdisjoint(probe.GROUP_OUTPUTS["io"]))

    def test_stock_catalog_requires_rx_control_reports_in_order(self):
        names = {report.source for report in RX_CONTROL_REPORTS}
        self.assertEqual(
            [
                row
                for row in probe.load_report_catalog()
                if row.expected.source in names
            ],
            [
                probe.CatalogReport("rx", "check", report)
                for report in RX_CONTROL_REPORTS
            ],
        )
        self.assertTrue(names.isdisjoint(probe.GROUP_OUTPUTS["rx"]))

    def test_stock_catalog_requires_the_exact_ordered_rx_ssb_frame_set(self):
        rows = [
            row
            for row in probe.load_report_catalog()
            if row.expected.source.startswith("rx-ssb-")
        ]
        self.assertEqual(
            rows,
            [
                probe.CatalogReport("rx", "check", report)
                for report in RX_SSB_STOCK_REPORTS
            ],
        )
        for row in rows:
            self.assertEqual(
                list(row.expected.counts), ["syntheticWindows", "stockWindows"]
            )
            self.assertNotIn(row.expected.source, probe.GROUP_OUTPUTS["rx"])
        self.assertNotIn("rx-ssb-quadrature", probe.GROUP_OUTPUTS["rx"])
        self.assertEqual(sum(row.expected.size - 116 for row in rows), 4592236)

    def test_stock_catalog_requires_table_prefixed_reports_in_core_and_tx(self):
        catalog = {row.expected.source: row for row in probe.load_report_catalog()}
        for row in CINIT_CHECK_REPORTS:
            source = row.expected.source
            with self.subTest(source=source):
                actual = catalog[source]
                self.assertEqual(actual, row)
                self.assertEqual(
                    list(actual.expected.counts), list(row.expected.counts)
                )
                self.assertNotIn(source, probe.GROUP_OUTPUTS[row.group])
                self.assertEqual(
                    actual.expected.size,
                    CINIT_FILE_SIZES[source] + len(CINIT_TABLES[source][1]),
                )

    def test_stock_catalog_requires_uart_meters_and_dvs_positional_reports(self):
        catalog = {row.expected.source: row for row in probe.load_report_catalog()}
        for group, reports in (
            ("core", (*UART_REPORTS, METERS_REPORT)),
            ("tx", DVS_REPORTS),
        ):
            for report in reports:
                with self.subTest(source=report.source):
                    row = catalog[report.source]
                    self.assertEqual(row, probe.CatalogReport(group, "check", report))
                    self.assertEqual(list(row.expected.counts), list(report.counts))
                    self.assertNotIn(report.source, probe.GROUP_OUTPUTS[group])

    def test_stock_tx_catalog_splits_erase_table_and_voice_batches(self):
        catalog = [row for row in probe.load_report_catalog() if row.group == "tx"]
        self.assertIn(probe.CatalogReport("tx", "check", AUDIO_OUT_REPORT), catalog)
        self.assertNotIn(AUDIO_OUT_REPORT.source, probe.GROUP_OUTPUTS["tx"])
        expected = [row.expected for row in catalog if row.route == "check"]
        reports = {report.source: bytes(report.size) for report in expected}
        batches = dsp_transport._prepare_batches(expected, reports)
        self.assertEqual(
            [
                (
                    len(batch.frames),
                    sum(len(data) for _, data in batch.frames),
                    len(batch.response),
                )
                for batch in batches
            ],
            [
                (11, 923634, 636),
                (7, 1003491, 538),
                (1, 1009410, 87),
                (9, 915010, 689),
            ],
        )
        self.assertEqual(
            [[name for name, _ in batch.frames] for batch in batches[1:]],
            [
                [b"tx-fm-subtone", *TX_DVS_BATCH],
                [b"voice"],
                [
                    *TX_AUDIO_BATCH,
                    *(report.source.encode() for report in expected[-7:]),
                ],
            ],
        )

    def test_stock_catalog_batches_core_io_and_tx_reports_by_payload_not_shard(self):
        catalog = [
            row
            for row in probe.load_report_catalog()
            if row.group in {"core", "io", "tx"}
        ]
        expected = [row.expected for row in catalog if row.route == "check"]
        batches = dsp_transport._prepare_batches(
            expected, {report.source: bytes(report.size) for report in expected}
        )
        self.assertEqual(
            [
                (
                    len(b.frames),
                    sum(len(data) for _, data in b.frames),
                    len(b.response),
                )
                for b in batches
            ],
            [
                (13, 808920, 941),
                (5, 1033858, 366),
                (11, 976743, 677),
                (7, 878486, 507),
                (2, 727404, 145),
                (2, 1034092, 146),
                (5, 700762, 333),
                (10, 1028404, 744),
                (2, 65572, 175),
                (1, 2007368, 83),
                (3, 60396, 199),
            ],
        )
        self.assertEqual(
            [[name for name, _ in b.frames] for b in batches[3:]],
            [
                [*TX_DVS_BATCH, b"timers"],
                [b"filters", b"runs"],
                [b"voice", b"meters"],
                INT5_IO_BATCH,
                [
                    *TX_AUDIO_BATCH,
                    *(report.source.encode() for report in expected[-14:-6]),
                ],
                [b"af-cut-init", b"baseband"],
                [b"fft"],
                [b"fir-steps", b"cascades", b"live"],
            ],
        )

    def test_stock_catalog_requires_batch1_migrated_reports(self):
        catalog = {row.expected.source: row for row in probe.load_report_catalog()}
        for row in BATCH1_CATALOG_REPORTS:
            source = row.expected.source
            with self.subTest(source=source):
                actual = catalog[source]
                self.assertEqual(actual, row)
                self.assertEqual(
                    list(actual.expected.counts), list(row.expected.counts)
                )
                self.assertNotIn(source, probe.GROUP_OUTPUTS[row.group])

    def test_stock_catalog_requires_tx_am_in_the_tx_shard(self):
        self.assertIn(
            probe.CatalogReport("tx", "check", TX_AM_REPORT),
            probe.load_report_catalog(),
        )

    def test_stock_catalog_requires_tx_compression_in_the_tx_shard(self):
        self.assertIn(
            probe.CatalogReport("tx", "check", TX_COMPRESSION_REPORT),
            probe.load_report_catalog(),
        )

    def test_stock_catalog_requires_nco_math_in_the_tx_shard(self):
        self.assertIn(
            probe.CatalogReport("tx", "check", NCO_MATH_REPORT),
            probe.load_report_catalog(),
        )

    def test_stock_catalog_requires_tx_fm_in_the_tx_shard(self):
        self.assertIn(
            probe.CatalogReport("tx", "check", TX_FM_REPORT),
            probe.load_report_catalog(),
        )

    def test_stock_catalog_requires_tx_ssb_in_the_tx_shard(self):
        (row,) = (
            report
            for report in probe.load_report_catalog()
            if report.expected.source == "tx-ssb"
        )
        self.assertEqual(row, probe.CatalogReport("tx", "check", TX_SSB_REPORT))
        self.assertEqual(
            list(row.expected.counts.items()), list(TX_SSB_REPORT.counts.items())
        )

    def test_stock_catalog_requires_tx_fm_subtone_in_the_tx_shard(self):
        (row,) = (
            report
            for report in probe.load_report_catalog()
            if report.expected.source == "tx-fm-subtone"
        )
        self.assertEqual(row, probe.CatalogReport("tx", "check", TX_FM_SUBTONE_REPORT))
        self.assertEqual(
            list(row.expected.counts.items()), list(TX_FM_SUBTONE_REPORT.counts.items())
        )

    def test_stock_catalog_requires_nb_samples_in_the_rx_shard(self):
        (row,) = (
            report
            for report in probe.load_report_catalog()
            if report.expected.source == "nb-samples"
        )
        self.assertEqual(row, probe.CatalogReport("rx", "check", NB_SAMPLES_REPORT))
        self.assertEqual(
            list(row.expected.counts.items()), list(NB_SAMPLES_REPORT.counts.items())
        )


class QualificationTableFingerprintTests(unittest.TestCase):
    def test_only_selected_table_digests_are_printed(self):
        tables = {
            0x11831AA0: b"R" * 396,
            0x11832BA8: b"P" * 202,
            0x118327D0: b"E" * 324,
            0x118331A8: b"A" * 16,
            0x118331B8: b"B" * 16,
            0x11833268: b"N" * 48,
            0x11833298: b"D" * 32,
            0x11830000: b"not a qualification table",
        }
        curve = "0x11831aa0 (396 bytes) SHA-256: 6afe8ecfc8272fc2909cbaf47e844eb2c6868c044dab92a055f7c2234acca259"
        tx_tables = [
            "DSP 02-05 .cinit tx-processor 0x11832ba8 (202 bytes) SHA-256: "
            "d7f4bc85fe6d22c922cb341145d0737268e0f7284309620888a01499ea7aa66b",
            "DSP 02-05 .cinit tx-eq 0x118327d0 (324 bytes) SHA-256: "
            "916e0a2039a8bb5da13070e4208b4ad7e0a23807f654a92c2dde73712e86eb88",
        ]
        core_curve = f"DSP 02-05 .cinit ramps {curve}"
        for selected, expected in (
            ({"io"}, []),
            (
                {"io", "rx"},
                [
                    "DSP 02-05 .cinit rx-ssb-quadrature 0x118331a8 (16 bytes) SHA-256: "
                    "991204fba2b6216d476282d375ab88d20e6108d109aecded97ef424ddd114706",
                    "DSP 02-05 .cinit rx-ssb-quadrature 0x118331b8 (16 bytes) SHA-256: "
                    "900dfeb7f1b5e344209e2abce56c333dafe606fb3bf59f68ab2b0e2ef8a0662b",
                    "DSP 02-05 .cinit rx-ssb-quadrature 0x11833268 (48 bytes) SHA-256: "
                    "500059245c6e6c3ed0a7533594f54d3e2bf0e87bff580f0147b02ef0d35bdffd",
                    "DSP 02-05 .cinit rx-ssb-quadrature 0x11833298 (32 bytes) SHA-256: "
                    "bb391415c05e39d77ca17381d3be3f7d0cd5e5332e5a579311adaa0aa62106e9",
                ],
            ),
            ({"core"}, [core_curve]),
            ({"tx"}, [*tx_tables, f"DSP 02-05 .cinit tx-input {curve}"]),
            ({"core", "tx"}, [core_curve, *tx_tables]),
        ):
            with (
                self.subTest(selected=selected),
                contextlib.redirect_stdout(io.StringIO()) as out,
            ):
                probe.print_qualification_table_fingerprints(tables, selected)
                self.assertEqual(out.getvalue().splitlines(), expected)

    def test_missing_or_wrong_table_extents_produce_no_fingerprints(self):
        for data in (None, bytes(323), bytes(325)):
            tables = {0x11832BA8: bytes(202)}
            if data is not None:
                tables[0x118327D0] = data
            with (
                self.subTest(data_size=None if data is None else len(data)),
                contextlib.redirect_stdout(io.StringIO()) as out,
                self.assertRaisesRegex(
                    ValueError, "missing or malformed tx-eq .cinit table"
                ),
            ):
                probe.print_qualification_table_fingerprints(tables, {"tx"})
            self.assertEqual(out.getvalue(), "")

    def test_rx_ssb_requires_all_four_exact_table_extents_before_printing(self):
        exact = {0x118331A8: 16, 0x118331B8: 16, 0x11833268: 48, 0x11833298: 32}
        for address, size in exact.items():
            for bad_size in (None, size - 1, size + 1):
                tables = {a: bytes(n) for a, n in exact.items() if a != address}
                if bad_size is not None:
                    tables[address] = bytes(bad_size)
                with (
                    self.subTest(address=hex(address), bad_size=bad_size),
                    contextlib.redirect_stdout(io.StringIO()) as out,
                    self.assertRaisesRegex(
                        ValueError,
                        "missing or malformed rx-ssb-quadrature .cinit table",
                    ),
                ):
                    probe.print_qualification_table_fingerprints(tables, {"rx"})
                self.assertEqual(out.getvalue(), "")


class DspReportCatalogTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Compile the public oracle and generate fixtures before mocking subprocess.run.
        with tempfile.TemporaryDirectory() as tmp:
            cls.public_write_mask = probe.model_mask(Path(tmp))
        fixture = probe.ROOT / "tests/dsp/checker-reports.ts"
        rows = json.loads(subprocess.check_output(["node", fixture], timeout=60))
        cls.c_mask_uart_fixtures = {
            row["source"]: base64.b64decode(row["data"], validate=True)
            for row in json.loads(
                subprocess.check_output(
                    ["node", fixture, "--uart-c-mask", cls.public_write_mask.hex()],
                    timeout=60,
                )
            )
        }
        cls.full_tx_fixtures = {
            row["source"]: row
            for row in json.loads(
                subprocess.check_output(["node", fixture, "--full-tx"], timeout=60)
            )
        }
        sources = {
            report.source
            for report in (
                GAIN_MATH_REPORT,
                *POSITIONAL_IO_REPORTS,
                AUDIO_PIPELINE_INIT_REPORT,
                AF_CUT_INIT_REPORT,
                *BATCH2_IO_REPORTS,
                *POSITIONAL_EPWM_REPORTS,
                *UART_REPORTS,
                METERS_REPORT,
                *DVS_REPORTS,
                COSINE_FOLDS_REPORT,
                TIMERS_REPORT,
                *PASSBAND_AND_INT5_REPORTS,
                AUDIO_OUT_REPORT,
                *RX_CONTROL_REPORTS,
                *(row.expected for row in CINIT_CHECK_REPORTS),
                ISTP_VECTORS_REPORT,
                MEMORY_HELPERS_REPORT,
                RTS_ROUNDING_REPORT,
                TX_COMPRESSION_REPORT,
                NCO_MATH_REPORT,
                TX_FM_REPORT,
                TX_FM_SUBTONE_REPORT,
                TX_SSB_REPORT,
                BASEBAND_REPORT,
                *RX_SSB_STOCK_REPORTS,
                RX_FM_PHASE_REPORT,
                *STARTUP_REPORTS,
            )
        }
        sources |= {"fft", "nb-setup", "rts-tangent", "apf-linked"}
        fixtures = {
            row["source"]: base64.b64decode(row["data"], validate=True)
            for row in rows
            if row["source"] in sources
        }
        cls.gain_fixture = fixtures[GAIN_MATH_REPORT.source]
        cls.batch2_io_fixtures = {
            report.source: fixtures[report.source] for report in BATCH2_IO_REPORTS
        }
        cls.fft_fixture = fixtures["fft"]
        cls.nb_setup_fixture = fixtures["nb-setup"]
        cls.rts_tangent_fixture = fixtures["rts-tangent"]
        cls.apf_linked_fixture = fixtures["apf-linked"]
        cls.startup_fixtures = {
            report.source: fixtures[report.source] for report in STARTUP_REPORTS
        }
        cls.io_fixtures = {
            report.source: fixtures[report.source] for report in POSITIONAL_IO_REPORTS
        }
        cls.audio_pipeline_init_fixture = fixtures[AUDIO_PIPELINE_INIT_REPORT.source]
        cls.af_cut_init_fixture = fixtures[AF_CUT_INIT_REPORT.source]
        cls.epwm_fixtures = {
            report.source: fixtures[report.source] for report in POSITIONAL_EPWM_REPORTS
        }
        cls.audio_out_fixture = fixtures[AUDIO_OUT_REPORT.source]
        cls.rx_control_fixtures = {
            report.source: fixtures[report.source] for report in RX_CONTROL_REPORTS
        }
        cls.cinit_fixtures = {source: fixtures[source] for source in CINIT_TABLES}
        cls.core_record_fixtures = {
            report.source: fixtures[report.source] for report in CORE_RECORD_REPORTS
        }
        cls.synthetic_mask_uart_fixtures = {
            report.source: fixtures[report.source] for report in UART_REPORTS[:2]
        }
        cls.dvs_fixtures = {
            report.source: fixtures[report.source] for report in DVS_REPORTS
        }
        cls.cosine_folds_fixture = fixtures[COSINE_FOLDS_REPORT.source]
        cls.timers_fixture = fixtures[TIMERS_REPORT.source]
        cls.passband_and_int5_fixtures = {
            report.source: fixtures[report.source]
            for report in PASSBAND_AND_INT5_REPORTS
        }
        cls.istp_fixture = fixtures[ISTP_VECTORS_REPORT.source]
        cls.memory_fixture = fixtures[MEMORY_HELPERS_REPORT.source]
        cls.compression_fixture = fixtures[TX_COMPRESSION_REPORT.source]
        cls.nco_fixture = fixtures[NCO_MATH_REPORT.source]
        cls.tx_fm_fixture = fixtures[TX_FM_REPORT.source]
        cls.tx_fm_subtone_fixture = fixtures[TX_FM_SUBTONE_REPORT.source]
        cls.tx_ssb_fixture = fixtures[TX_SSB_REPORT.source]
        cls.baseband_fixture = fixtures[BASEBAND_REPORT.source]
        cls.rx_ssb_fixtures = {
            report.source: fixtures[report.source] for report in RX_SSB_STOCK_REPORTS
        }
        cls.rx_fm_phase_fixture = fixtures[RX_FM_PHASE_REPORT.source]
        cls.rounding_fixture = fixtures[RTS_ROUNDING_REPORT.source]

    def setUp(self):
        self.temp = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.stock_catalog = probe.REPORT_CATALOG
        self.catalog = self.temp / "catalog.toml"
        self.write_catalog("")
        self.gain = None
        self.io_reports = {}
        self.epwm_reports = {}
        self.dvs_reports = {}
        self.timers_report = None
        self.core_record_reports = {}
        self.uart_reports = {}
        self.audio_out = None
        self.rx_control_reports = {}
        self.cinit_reports = {}
        self.compression = None  # Most fixture catalogs omit this positional output.
        self.nco = None
        self.tx_fm = None
        self.tx_fm_subtone = None
        self.tx_ssb = None
        self.rx_ssb_reports = {}
        self.memory = None
        self.rounding = None
        self.startup_reports = {}
        self.extra = {}
        self.omit = set()
        self.enterContext(patch.object(probe, "REPORT_CATALOG", self.catalog))
        self.read_decoded = self.enterContext(
            patch.object(probe.stock, "read_decoded", return_value=b"synthetic")
        )
        self.enterContext(
            patch.object(probe.localfiles, "private_parent", return_value=self.temp)
        )
        self.enterContext(
            patch.object(probe.ghidraproject, "headless", return_value="unused")
        )
        self.coefficient_tables = self.enterContext(
            patch.object(probe, "coefficient_tables")
        )
        self.fingerprints = self.enterContext(
            patch.object(probe, "print_qualification_table_fingerprints")
        )
        self.run_probe = self.enterContext(
            patch.object(
                probe.subprocess, "run", wraps=subprocess.run, side_effect=self.produce
            )
        )
        self.enterContext(
            patch.object(
                probe,
                "model_mask",
                wraps=probe.model_mask,
                return_value=self.public_write_mask,
            )
        )
        self.tx_fm_subtone_tables = self.enterContext(
            patch.object(
                probe,
                "check_tx_fm_subtone_tables",
                wraps=probe.check_tx_fm_subtone_tables,
            )
        )
        self.tx_ssb_coefficients = self.enterContext(
            patch.object(
                probe,
                "check_tx_ssb_coefficients",
                wraps=probe.check_tx_ssb_coefficients,
            )
        )
        self.ts = self.enterContext(
            patch.object(probe, "check_reports", wraps=probe.check_reports)
        )

    def write_catalog(self, text):
        self.catalog.write_text(text, encoding="utf-8")

    def produce(self, cmd, **kwargs):
        self.assertEqual(cmd[-1], "-deleteProject")
        args = cmd[cmd.index("C674xProbe.java") + 1 : -1]
        self.assertEqual(len(args), 42)
        work = args[1].parent
        self.assertEqual(
            args[1:4], [work / name for name in ("result", "commands", "interrupts")]
        )
        self.assertEqual(args[6:8], [work / "spi", "false"])
        self.assertEqual(
            args[8:13],
            [work / name for name in ("codec", "mcasp", "dma", "startup", "blocks")],
        )
        self.assertEqual(args[4], work / "timers")
        self.assertEqual(args[13], work / "ramps")
        self.assertEqual(args[15:17], [work / "filters", work / "runs"])
        self.assertEqual(args[22:24], [work / "tx-input", work / "audio-out"])
        self.assertEqual(args[24:26], [work / "voice", work / "rx-resets"])
        self.assertEqual(
            args[26:29], [work / name for name in ("erases", "recordings", "playback")]
        )
        self.assertEqual(args[34], work / "tx-voice")
        self.assertEqual(
            args[29:34],
            [
                work / name
                for name in ("notches", "epwm", "epwm-output", "epwm-timebase", "agc")
            ],
        )
        neighbors = (
            "tx-processor",
            "tx-eq",
            "gain-math",
            "tx-compression",
            "apf",
            "soft-division",
        )
        self.assertEqual(args[35:41], [work / name for name in neighbors])
        groups = probe.PROBE_GROUPS if args[41] == "all" else args[41].split(",")
        for group in groups:
            for name in probe.GROUP_OUTPUTS[group]:
                if name not in self.omit and name != "gain-math":
                    (work / name).touch()
        for group, indices, reports in (
            ("core", (1, 2), self.uart_reports),
            ("core", (3, 5), self.core_record_reports),
            ("rx", (25, 33), self.rx_control_reports),
            ("tx", (24, 26, 27, 28, 34), self.dvs_reports),
        ):
            if group in groups:
                for index in indices:
                    output = args[index]
                    if output.name in reports and output.name not in self.omit:
                        output.write_bytes(reports[output.name])
        for group, index in (("core", 13), ("tx", 22), ("tx", 35), ("tx", 36)):
            output = args[index]
            if (
                group in groups
                and output.name in self.cinit_reports
                and output.name not in self.omit
            ):
                output.write_bytes(self.cinit_reports[output.name])
        if "core" in groups:
            if self.timers_report is not None and TIMERS_REPORT.source not in self.omit:
                args[4].write_bytes(self.timers_report)
            if self.memory is not None and "memory-helpers" not in self.omit:
                args[13].with_name("memory-helpers").write_bytes(self.memory)
            if self.rounding is not None and "rts-rounding" not in self.omit:
                args[3].with_name("rts-rounding").write_bytes(self.rounding)
            for source, data in self.startup_reports.items():
                if source not in self.omit:
                    args[3].with_name(source).write_bytes(data)
        if "rx" in groups:
            for source, sibling in (
                ("rx-demod-setup", args[3]),
                ("rx-contour", args[39]),
            ):
                if source in self.rx_control_reports and source not in self.omit:
                    sibling.with_name(source).write_bytes(
                        self.rx_control_reports[source]
                    )
            for source, data in self.rx_ssb_reports.items():
                if source not in self.omit:
                    args[3].with_name(source).write_bytes(data)
        if "io" in groups:
            for output in (
                *args[8:13],
                *(args[index] for index in (14, 15, 16, 17, 18, 19, 20)),
                args[11].with_name(AUDIO_PIPELINE_INIT_REPORT.source),
                args[15].with_name(AF_CUT_INIT_REPORT.source),
                args[15].with_name("fir-steps"),
            ):
                if output.name in self.io_reports and output.name not in self.omit:
                    output.write_bytes(self.io_reports[output.name])
        if "tx" in groups:
            if self.audio_out is not None and "audio-out" not in self.omit:
                args[23].write_bytes(self.audio_out)
            for output in args[30:33]:
                if output.name in self.epwm_reports and output.name not in self.omit:
                    output.write_bytes(self.epwm_reports[output.name])
            if self.nco is not None and "nco-math" not in self.omit:
                args[37].with_name("nco-math").write_bytes(self.nco)
            if self.tx_fm is not None and "tx-fm" not in self.omit:
                args[37].with_name("tx-fm").write_bytes(self.tx_fm)
            if self.tx_fm_subtone is not None and "tx-fm-subtone" not in self.omit:
                args[37].with_name("tx-fm-subtone").write_bytes(self.tx_fm_subtone)
            if self.tx_ssb is not None and "tx-ssb" not in self.omit:
                args[37].with_name("tx-ssb").write_bytes(self.tx_ssb)
            if self.gain is not None and "gain-math" not in self.omit:
                args[37].write_bytes(self.gain)
            if self.compression is not None and "tx-compression" not in self.omit:
                args[38].write_bytes(self.compression)
        for name, produce in self.extra.items():
            produce(work / name)

    def use_stock_catalog_rows(self, *reports):
        with patch.object(probe, "REPORT_CATALOG", self.stock_catalog):
            rows = [
                row for row in probe.load_report_catalog() if row.expected in reports
            ]
        self.enterContext(patch.object(probe, "load_report_catalog", return_value=rows))

    def test_gain_math_check_reads_once_and_passes_to_restricted_checker(self):
        self.write_catalog(GAIN_MATH_ROW)
        self.gain = self.gain_fixture
        reads = []
        path_open = Path.open

        def track_read(path, mode, *args, **kwargs):
            if path.name == "gain-math" and mode == "rb":
                reads.append(path.name)
            return path_open(path, mode, *args, **kwargs)

        with patch.object(Path, "open", track_read):
            probe.check(Path(__file__), groups="tx")
        self.run_probe.assert_called_once()
        self.assertEqual(reads, ["gain-math"])
        self.ts.assert_called_once()
        expected, reports = self.ts.call_args.args
        self.assertEqual(expected, [GAIN_MATH_REPORT])
        self.assertEqual(reports, {"gain-math": self.gain})

    def test_dvs_rejects_unlisted_missing_and_wrong_size_outputs_before_dispatch(self):
        self.use_stock_catalog_rows(*DVS_REPORTS)
        self.dvs_reports = self.dvs_fixtures.copy()
        rows = probe.load_report_catalog()
        with contextlib.redirect_stdout(io.StringIO()) as out:
            for row in rows:
                source = row.expected.source
                data = self.dvs_fixtures[source]
                with (
                    self.subTest(source=source, defect="unlisted"),
                    patch.object(
                        probe,
                        "load_report_catalog",
                        return_value=[r for r in rows if r != row],
                    ),
                    self.assertRaisesRegex(
                        RuntimeError, "Unexpected DSP report output"
                    ),
                ):
                    probe.check(Path(__file__), groups="tx")
                for bad, message in (
                    (None, "missing report"),
                    (data[:-1], "Unexpected DSP report size"),
                    (data + b"\0", "Unexpected DSP report size"),
                ):
                    if bad is None:
                        del self.dvs_reports[source]
                    else:
                        self.dvs_reports[source] = bad
                    with (
                        self.subTest(
                            source=source, size=None if bad is None else len(bad)
                        ),
                        self.assertRaisesRegex(RuntimeError, message),
                    ):
                        probe.check(Path(__file__), groups="tx")
                self.dvs_reports[source] = data
        self.assertEqual(out.getvalue(), "")
        self.ts.assert_not_called()
        self.fingerprints.assert_not_called()

    def test_dvs_same_size_corruption_in_restricted_batches_fails_cli_without_success(
        self,
    ):
        self.use_stock_catalog_rows(*DVS_REPORTS)
        self.dvs_reports = self.dvs_fixtures.copy()
        with (
            patch.object(
                probe.sys,
                "argv",
                ["check_dsp_execution", str(Path(__file__)), "--groups", "tx"],
            ),
            patch.object(
                dsp_transport, "_check_batch", wraps=dsp_transport._check_batch
            ) as check_batch,
        ):
            for source, data in self.dvs_fixtures.items():
                corrupted = data[:-1] + bytes([data[-1] ^ 1])
                self.dvs_reports[source] = corrupted
                check_batch.reset_mock()
                with self.subTest(source=source):
                    with (
                        contextlib.redirect_stdout(io.StringIO()) as out,
                        contextlib.redirect_stderr(io.StringIO()) as err,
                        self.assertRaises(SystemExit) as failure,
                    ):
                        probe.main()
                    self.assertEqual(failure.exception.code, 2)
                    self.assertIn("error: DSP report check failed", err.getvalue())
                    self.assertEqual(out.getvalue(), "")
                    # Voice fails in a later batch, after the other DVS reports pass.
                    self.assertEqual(
                        check_batch.call_count,
                        2 if source == VOICE_REPORT.source else 1,
                    )
                    self.assertIn(
                        (source.encode(), corrupted),
                        check_batch.call_args.args[0].frames,
                    )
                self.dvs_reports[source] = data
        self.fingerprints.assert_not_called()

    def test_positional_meters_and_audio_out_follow_shards_and_share_bounded_bytes(
        self,
    ):
        rows = [
            probe.CatalogReport("core", "check", METERS_REPORT),
            probe.CatalogReport("tx", "check", AUDIO_OUT_REPORT),
        ]
        self.use_stock_catalog_rows(*(row.expected for row in rows))
        self.audio_out = self.audio_out_fixture
        self.core_record_reports["meters"] = self.core_record_fixtures["meters"]
        fixtures = {"audio-out": self.audio_out, **self.core_record_reports}
        groups = tuple(dict.fromkeys(row.group for row in rows))
        opens = []
        path_open = Path.open

        def track_read(path, mode, *args, **kwargs):
            if mode == "rb" and path.name in fixtures:
                opens.append(path.name)
            return path_open(path, mode, *args, **kwargs)

        with (
            patch.object(Path, "open", track_read),
            patch.object(
                probe, "read_catalog_report", wraps=probe.read_catalog_report
            ) as read,
        ):
            for group in groups:
                with self.subTest(group=group):
                    expected = [row.expected for row in rows if row.group == group]
                    probe.check(Path(__file__), groups=group)
                    self.ts.assert_called_once()
                    actual, reports = self.ts.call_args.args
                    self.assertEqual(actual, expected)
                    self.assertEqual(
                        reports,
                        {report.source: fixtures[report.source] for report in expected},
                    )
                    self.assertEqual(opens, [report.source for report in expected])
                    self.assertEqual(
                        [
                            (call.args[0].name, call.args[1])
                            for call in read.call_args_list
                        ],
                        [(report.source, report.size) for report in expected],
                    )
                    opens.clear()
                    self.ts.reset_mock()
                    read.reset_mock()

    def test_timers_meters_dvs_passband_int5_and_tx_audio_use_real_batches(self):
        # The public ramp exercises framing, not the stock curve fingerprint.
        tx_input = CINIT_SYNTHETIC_REPORTS["tx-input"]
        selected = (
            ERASES_REPORT,
            TIMERS_REPORT,
            METERS_REPORT,
            VOICE_REPORT,
            AUDIO_OUT_REPORT,
            TX_INPUT_REPORT,
            *PASSBAND_AND_INT5_REPORTS,
        )
        with patch.object(probe, "REPORT_CATALOG", self.stock_catalog):
            rows = [
                row._replace(expected=tx_input)
                if row.expected == TX_INPUT_REPORT
                else row
                for row in probe.load_report_catalog()
                if row.expected in selected
            ]
        expected = [row.expected for row in rows]
        self.audio_out = self.audio_out_fixture
        self.use_cinit_fixtures("tx-input")
        self.dvs_reports = {
            report.source: self.dvs_fixtures[report.source]
            for report in (ERASES_REPORT, VOICE_REPORT)
        }
        self.timers_report = self.timers_fixture
        self.core_record_reports["meters"] = self.core_record_fixtures["meters"]
        self.io_reports = self.passband_and_int5_fixtures.copy()
        with (
            patch.object(probe, "load_report_catalog", return_value=rows),
            patch.object(
                dsp_transport, "_check_batch", wraps=dsp_transport._check_batch
            ) as check_batch,
        ):
            probe.check(Path(__file__), groups="tx,core,io")
        self.ts.assert_called_once_with(
            expected,
            {
                TIMERS_REPORT.source: self.timers_report,
                **self.core_record_reports,
                **self.dvs_reports,
                **self.io_reports,
                "audio-out": self.audio_out,
                "tx-input": self.cinit_fixtures["tx-input"],
            },
        )
        self.assertEqual(
            [
                [name for name, _ in call.args[0].frames]
                for call in check_batch.call_args_list
            ],
            [
                [b"erases", b"timers", b"filters", b"runs"],
                [b"voice", b"meters"],
                INT5_IO_BATCH,
                TX_AUDIO_BATCH,
            ],
        )
        self.assertEqual(
            check_batch.call_args.args[0].frames,
            [
                (b"audio-out", self.audio_out),
                (b"tx-input", self.cinit_fixtures["tx-input"]),
            ],
        )
        self.assertEqual(self.run_probe.call_args.args[0][-2], "core,io,tx")

    def test_audio_out_rejects_bad_inventory_and_size_before_dispatch(self):
        self.audio_out = self.audio_out_fixture
        with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report output"):
            probe.check(Path(__file__), groups="tx")
        self.use_stock_catalog_rows(AUDIO_OUT_REPORT)
        self.omit = {"audio-out"}
        with self.assertRaisesRegex(RuntimeError, "missing report"):
            probe.check(Path(__file__), groups="tx")
        self.omit.clear()
        for wrong_size in (self.audio_out_fixture[:-1], self.audio_out_fixture + b"\0"):
            self.audio_out = wrong_size
            with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report size"):
                probe.check(Path(__file__), groups="tx")
        self.ts.assert_not_called()
        self.fingerprints.assert_not_called()

    def test_audio_out_same_size_corruption_fails_restricted_checker_without_success(
        self,
    ):
        self.use_stock_catalog_rows(AUDIO_OUT_REPORT)
        data = self.audio_out_fixture
        self.audio_out = data[:-1] + bytes([data[-1] ^ 1])
        with (
            patch.object(
                probe.sys, "argv", ["check_dsp_execution", __file__, "--groups", "tx"]
            ),
            patch.object(
                dsp_transport, "_check_batch", wraps=dsp_transport._check_batch
            ) as check_batch,
            contextlib.redirect_stdout(io.StringIO()) as out,
            contextlib.redirect_stderr(io.StringIO()) as err,
            self.assertRaises(SystemExit) as failure,
        ):
            probe.main()
        self.assertEqual(failure.exception.code, 2)
        self.assertTrue(err.getvalue().endswith("error: DSP report check failed\n"))
        self.assertEqual(out.getvalue(), "")
        check_batch.assert_called_once()
        self.assertEqual(
            check_batch.call_args.args[0].frames, [(b"audio-out", self.audio_out)]
        )
        self.fingerprints.assert_not_called()

    def test_unlisted_rx_control_reports_fail_before_dispatch(self):
        self.use_stock_catalog_rows(*RX_SSB_STOCK_REPORTS)
        self.use_rx_ssb_fixtures()
        for source, data in self.rx_control_fixtures.items():
            with self.subTest(source=source):
                self.rx_control_reports = {source: data}
                with self.assertRaisesRegex(
                    RuntimeError, "Unexpected DSP report output"
                ):
                    probe.check(Path(__file__), groups="rx")
        self.ts.assert_not_called()
        self.fingerprints.assert_not_called()

    def test_rx_control_reports_reject_missing_and_wrong_sizes_before_dispatch(self):
        self.use_stock_catalog_rows(*RX_CONTROL_REPORTS, *RX_SSB_STOCK_REPORTS)
        self.use_rx_ssb_fixtures()
        for source, data in self.rx_control_fixtures.items():
            with self.subTest(source=source):
                self.rx_control_reports = self.rx_control_fixtures.copy()
                self.omit = {source}
                with self.assertRaisesRegex(RuntimeError, "missing report"):
                    probe.check(Path(__file__), groups="rx")
                self.omit.clear()
                for wrong_size in (data[:-1], data + b"\0"):
                    self.rx_control_reports[source] = wrong_size
                    with self.assertRaisesRegex(
                        RuntimeError, "Unexpected DSP report size"
                    ):
                        probe.check(Path(__file__), groups="rx")
        self.ts.assert_not_called()
        self.fingerprints.assert_not_called()

    def test_passband_and_int5_reject_unlisted_missing_and_wrong_size_before_dispatch(
        self,
    ):
        self.use_stock_catalog_rows(*PASSBAND_AND_INT5_REPORTS)
        self.io_reports = self.passband_and_int5_fixtures.copy()
        rows = probe.load_report_catalog()
        with contextlib.redirect_stdout(io.StringIO()) as out:
            for row in rows:
                source = row.expected.source
                data = self.passband_and_int5_fixtures[source]
                with (
                    self.subTest(source=source, defect="unlisted"),
                    patch.object(
                        probe,
                        "load_report_catalog",
                        return_value=[r for r in rows if r != row],
                    ),
                    self.assertRaisesRegex(
                        RuntimeError, "Unexpected DSP report output"
                    ),
                ):
                    probe.check(Path(__file__), groups="io")
                self.omit = {source}
                with (
                    self.subTest(source=source, defect="missing"),
                    self.assertRaisesRegex(RuntimeError, "missing report"),
                ):
                    probe.check(Path(__file__), groups="io")
                self.omit.clear()
                for wrong_size in (data[:-1], data + b"\0"):
                    self.io_reports[source] = wrong_size
                    with (
                        self.subTest(source=source, size=len(wrong_size)),
                        self.assertRaisesRegex(
                            RuntimeError, "Unexpected DSP report size"
                        ),
                    ):
                        probe.check(Path(__file__), groups="io")
                self.io_reports[source] = data
        self.assertEqual(out.getvalue(), "")
        self.ts.assert_not_called()
        self.fingerprints.assert_not_called()

    def test_passband_and_int5_corruption_or_wrong_count_in_late_batch_fails_cli(
        self,
    ):
        rows = self.use_full_io_fixtures()
        with (
            patch.object(
                probe.sys,
                "argv",
                ["check_dsp_execution", str(Path(__file__)), "--groups", "io"],
            ),
            patch.object(
                dsp_transport, "_check_batch", wraps=dsp_transport._check_batch
            ) as check_batch,
        ):
            for report in PASSBAND_AND_INT5_REPORTS:
                source = report.source
                data = self.passband_and_int5_fixtures[source]
                last_batch = next(
                    index
                    for index, batch in enumerate(FULL_IO_BATCHES)
                    if source.encode() in batch
                )
                for bad_data, counts in (
                    (data[:-1] + bytes([data[-1] ^ 1]), report.counts),
                    (data, {"records": report.counts["records"] + 1}),
                ):
                    self.io_reports[source] = bad_data
                    check_batch.reset_mock()
                    with (
                        self.subTest(source=source, counts=counts),
                        patch.object(
                            probe,
                            "load_report_catalog",
                            return_value=[
                                row._replace(expected=report._replace(counts=counts))
                                if row.expected == report
                                else row
                                for row in rows
                            ],
                        ),
                        contextlib.redirect_stdout(io.StringIO()) as out,
                        contextlib.redirect_stderr(io.StringIO()) as err,
                        self.assertRaises(SystemExit) as failure,
                    ):
                        probe.main()
                    self.assertEqual(failure.exception.code, 2)
                    self.assertIn("error: DSP report check failed\n", err.getvalue())
                    self.assertEqual(out.getvalue(), "")
                    # Earlier batches pass before the defective report is checked.
                    self.assertEqual(
                        [
                            [name for name, _ in call.args[0].frames]
                            for call in check_batch.call_args_list
                        ],
                        FULL_IO_BATCHES[: last_batch + 1],
                    )
                    self.assertIn(
                        (source.encode(), bad_data),
                        check_batch.call_args.args[0].frames,
                    )
                self.io_reports[source] = data
        self.fingerprints.assert_not_called()

    def test_timers_check_uses_one_bounded_read_in_the_core_shard(self):
        self.use_stock_catalog_rows(TIMERS_REPORT)
        self.timers_report = self.timers_fixture
        probe.check(Path(__file__), groups="io", check_ts_shadow=True)
        self.ts.assert_not_called()

        opens = []
        path_open = Path.open

        def track_read(path, mode, *args, **kwargs):
            if mode == "rb" and path.name == TIMERS_REPORT.source:
                opens.append(path)
            return path_open(path, mode, *args, **kwargs)

        with (
            patch.object(Path, "open", track_read),
            patch.object(
                probe, "read_catalog_report", wraps=probe.read_catalog_report
            ) as read,
            patch.object(
                dsp_transport, "_check_batch", wraps=dsp_transport._check_batch
            ) as check_batch,
        ):
            probe.check(Path(__file__), groups="core")
        self.assertEqual(len(opens), 1)
        read.assert_called_once_with(opens[0], TIMERS_REPORT.size)
        self.ts.assert_called_once_with(
            [TIMERS_REPORT], {TIMERS_REPORT.source: self.timers_fixture}
        )
        check_batch.assert_called_once()
        self.assertEqual(
            check_batch.call_args.args[0].frames, [(b"timers", self.timers_fixture)]
        )

    def test_timers_reject_unlisted_missing_and_wrong_size_outputs_before_dispatch(
        self,
    ):
        self.timers_report = data = self.timers_fixture
        with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report output"):
            probe.check(Path(__file__), groups="core")

        self.use_stock_catalog_rows(TIMERS_REPORT)
        self.omit = {TIMERS_REPORT.source}
        with self.assertRaisesRegex(RuntimeError, "missing report"):
            probe.check(Path(__file__), groups="core")
        self.omit.clear()
        for wrong_size in (data[:-1], data + b"\0"):
            with self.subTest(size=len(wrong_size)):
                self.timers_report = wrong_size
                with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report size"):
                    probe.check(Path(__file__), groups="core")
        self.ts.assert_not_called()
        self.fingerprints.assert_not_called()

    def test_timers_corruption_or_count_mismatch_fails_cli_without_success(self):
        data = self.timers_fixture
        for report, timers in (
            (TIMERS_REPORT, data[:-1] + bytes([data[-1] ^ 1])),
            (TIMERS_REPORT._replace(counts={"records": 109}), data),
        ):
            self.timers_report = timers
            self.ts.reset_mock()
            with (
                self.subTest(counts=report.counts),
                patch.object(
                    probe,
                    "load_report_catalog",
                    return_value=[probe.CatalogReport("core", "check", report)],
                ),
                patch.object(
                    probe.sys,
                    "argv",
                    ["check_dsp_execution", str(Path(__file__)), "--groups", "core"],
                ),
                contextlib.redirect_stdout(io.StringIO()) as out,
                contextlib.redirect_stderr(io.StringIO()) as err,
                self.assertRaises(SystemExit) as failure,
            ):
                probe.main()
            self.assertEqual(failure.exception.code, 2)
            self.assertIn("error: DSP report check failed", err.getvalue())
            self.assertEqual(out.getvalue(), "")
            self.ts.assert_called_once_with([report], {report.source: timers})
        self.fingerprints.assert_not_called()

    def use_uart_fixtures(self, frames):
        self.uart_reports = {
            "result": frames["result"],
            "commands": frames["commands"][128:],
        }
        self.core_record_reports["interrupts"] = self.core_record_fixtures["interrupts"]

    def test_core_qualifies_uart_reports_with_the_public_c_mask(self):
        self.use_cinit_fixtures("ramps")
        self.use_uart_fixtures(self.c_mask_uart_fixtures)
        self.startup_reports = self.startup_fixtures.copy()
        self.memory = self.memory_fixture
        self.rounding = self.rounding_fixture
        self.extra = {
            "istp-vectors": lambda path: path.write_bytes(self.istp_fixture),
            "rts-cosine-folds": lambda path: path.write_bytes(
                self.cosine_folds_fixture
            ),
        }
        self.assertEqual(
            hashlib.sha256(self.public_write_mask).hexdigest(),
            "0b6eb8b3ca04a2830966486931ac4d2325d382d3bdcb329bfd36d64f6f5f5708",
        )
        synthetic_counts = {
            "ramps": CINIT_SYNTHETIC_COUNTS["ramps"],
            "rts-cosine-folds": {"syntheticCalls": 48, "stockCalls": 0},
        }
        self.timers_report = self.timers_fixture
        self.core_record_reports["meters"] = self.core_record_fixtures["meters"]
        fixture_sources = {
            *self.cinit_reports,
            *self.core_record_reports,
            *self.uart_reports,
            *self.extra,
            *self.startup_reports,
            MEMORY_HELPERS_REPORT.source,
            RTS_ROUNDING_REPORT.source,
            TIMERS_REPORT.source,
        }
        with patch.object(probe, "REPORT_CATALOG", self.stock_catalog):
            rows = [
                row._replace(
                    expected=row.expected._replace(
                        counts=synthetic_counts.get(
                            row.expected.source, row.expected.counts
                        )
                    )
                )
                for row in probe.load_report_catalog()
                if row.group == "core" and row.expected.source in fixture_sources
            ]
        self.assertEqual({row.expected.source for row in rows}, fixture_sources)
        opens = []
        reads = []
        path_open = Path.open
        tracked_sources = (
            self.cinit_reports.keys()
            | self.uart_reports.keys()
            | self.core_record_reports.keys()
        )

        @contextlib.contextmanager
        def track_reads(stream, source):
            with stream, patch.object(stream, "read", wraps=stream.read) as read:
                yield stream
                reads.extend((source, call.args) for call in read.call_args_list)

        def track_open(path, mode, *args, **kwargs):
            stream = path_open(path, mode, *args, **kwargs)
            if mode == "rb" and path.name in tracked_sources:
                opens.append(path)
                return track_reads(stream, path.name)
            return stream

        def run_with_c_mask(cmd, **kwargs):
            if cmd[0] == "unused":  # Still substitute only the headless probe.
                return self.produce(cmd, **kwargs)
            return DEFAULT

        self.run_probe.side_effect = run_with_c_mask
        probe.model_mask.return_value = DEFAULT
        with (
            patch.object(probe, "load_report_catalog", return_value=rows),
            patch.object(Path, "open", track_open),
            patch.object(probe, "compare_masks", wraps=probe.compare_masks) as compare,
            patch.object(
                dsp_transport, "_check_batch", wraps=dsp_transport._check_batch
            ) as check_batch,
        ):
            self.assertEqual(probe.check(Path(__file__), groups="core"), 53)
        check_batch.assert_called_once()
        self.fingerprints.assert_called_once()
        self.ts.assert_called_once()
        expected, frames = self.ts.call_args.args
        self.assertEqual(expected, [row.expected for row in rows])
        self.assertEqual(
            reads,
            [
                ("ramps", (40561,)),
                ("result", (43235,)),
                ("commands", (455269,)),
                ("interrupts", (49239,)),
                ("meters", (24683,)),
            ],
        )
        self.assertEqual([path.name for path in opens], [source for source, _ in reads])
        probe.model_mask.assert_called_once_with(opens[0].parent.parent)
        mask = self.uart_reports["result"][:128]
        compare.assert_called_once_with(mask, self.public_write_mask)
        self.assertEqual(frames["commands"], mask + self.uart_reports["commands"])
        batch_frames = dict(check_batch.call_args.args[0].frames)
        for source, data in (
            self.c_mask_uart_fixtures | self.core_record_fixtures
        ).items():
            with self.subTest(source=source):
                self.assertEqual(frames[source], data)
                self.assertEqual(batch_frames[source.encode()], data)

    def test_uart_commands_require_a_validated_result_mask(self):
        self.use_uart_fixtures(self.c_mask_uart_fixtures)
        rows = [probe.CatalogReport("core", "check", report) for report in UART_REPORTS]
        result = self.uart_reports.pop("result")
        with patch.object(
            probe, "load_report_catalog", return_value=rows[1:]
        ) as catalog:
            with self.assertRaisesRegex(RuntimeError, "write-enable mask unavailable"):
                probe.check(Path(__file__), groups="core")
            probe.model_mask.assert_not_called()
            self.uart_reports["result"] = result
            catalog.return_value = rows
            mask = self.public_write_mask
            for bad in (b"", mask[:-1] + b"\x02"):
                probe.model_mask.return_value = bad
                with self.assertRaisesRegex(ValueError, "expected 128 binary"):
                    probe.check(Path(__file__), groups="core")
            # Even a binary reference with the same count must agree slot for slot.
            altered = bytes((mask[16],)) + mask[1:16] + bytes((mask[0],)) + mask[17:]
            probe.model_mask.return_value = altered
            with self.assertRaisesRegex(ValueError, "2/128 write enables differ"):
                probe.check(Path(__file__), groups="core")
        self.ts.assert_not_called()
        self.fingerprints.assert_not_called()

    def test_synthetic_uart_mask_cannot_meet_either_stock_count(self):
        self.use_uart_fixtures(self.synthetic_mask_uart_fixtures)
        mask = self.uart_reports["result"][:128]
        probe.model_mask.return_value = mask  # Let the independent comparison pass.
        for stock in UART_REPORTS[:2]:
            rows = [
                probe.CatalogReport(
                    "core",
                    "check",
                    report
                    if report == stock or report.source == "interrupts"
                    else report._replace(counts=SYNTHETIC_WRITE_COUNTS),
                )
                for report in UART_REPORTS
            ]
            with (
                self.subTest(stock=stock.source),
                patch.object(probe, "load_report_catalog", return_value=rows),
                contextlib.redirect_stdout(io.StringIO()) as out,
                self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"),
            ):
                probe.check(Path(__file__), groups="core")
            self.assertEqual(out.getvalue(), "")
        self.assertEqual(self.ts.call_count, 2)
        self.fingerprints.assert_not_called()

    def test_uart_result_and_commands_reject_inventory_and_size_errors_before_dispatch(
        self,
    ):
        self.use_stock_catalog_rows(*UART_REPORTS)
        self.use_uart_fixtures(self.c_mask_uart_fixtures)
        rows = probe.load_report_catalog()
        for source, data in self.uart_reports.items():
            with (
                self.subTest(source=source, defect="unlisted"),
                patch.object(
                    probe,
                    "load_report_catalog",
                    return_value=[row for row in rows if row.expected.source != source],
                ),
                self.assertRaisesRegex(RuntimeError, "Unexpected DSP report output"),
            ):
                probe.check(Path(__file__), groups="core")
            self.omit = {source}
            with (
                self.subTest(source=source, defect="missing"),
                self.assertRaisesRegex(RuntimeError, "missing report"),
            ):
                probe.check(Path(__file__), groups="core")
            self.omit.clear()
            for bad in (data[:-1], data + b"\0"):
                self.uart_reports[source] = bad
                with (
                    self.subTest(source=source, size=len(bad)),
                    self.assertRaisesRegex(RuntimeError, "Unexpected DSP report size"),
                ):
                    probe.check(Path(__file__), groups="core")
            self.uart_reports[source] = data
        probe.model_mask.assert_not_called()
        self.ts.assert_not_called()
        self.fingerprints.assert_not_called()

    def test_uart_result_and_commands_corruption_fails_restricted_checker_without_success(
        self,
    ):
        self.use_stock_catalog_rows(*UART_REPORTS)
        self.use_uart_fixtures(self.c_mask_uart_fixtures)
        with (
            patch.object(
                probe.sys,
                "argv",
                ["check_dsp_execution", str(Path(__file__)), "--groups", "core"],
            ),
            patch.object(
                dsp_transport, "_check_batch", wraps=dsp_transport._check_batch
            ) as check_batch,
        ):
            for source, data in self.uart_reports.items():
                self.uart_reports[source] = data[:-1] + bytes([data[-1] ^ 1])
                with (
                    self.subTest(source=source),
                    contextlib.redirect_stdout(io.StringIO()) as out,
                    contextlib.redirect_stderr(io.StringIO()) as err,
                    self.assertRaises(SystemExit) as failure,
                ):
                    probe.main()
                self.assertEqual(failure.exception.code, 2)
                self.assertTrue(
                    err.getvalue().endswith("error: DSP report check failed\n")
                )
                self.assertEqual(out.getvalue(), "")
                check_batch.assert_called_once()
                result = self.uart_reports["result"]
                self.assertEqual(
                    check_batch.call_args.args[0].frames,
                    [
                        (b"result", result),
                        (b"commands", result[:128] + self.uart_reports["commands"]),
                        (b"interrupts", self.core_record_fixtures["interrupts"]),
                    ],
                )
                check_batch.reset_mock()
                self.uart_reports[source] = data
        self.fingerprints.assert_not_called()

    def test_interrupts_and_meters_reject_inventory_and_size_errors_before_dispatch(
        self,
    ):
        self.use_stock_catalog_rows(*CORE_RECORD_REPORTS)
        rows = probe.load_report_catalog()
        self.core_record_reports = self.core_record_fixtures.copy()
        for row in rows:
            source = row.expected.source
            data = self.core_record_fixtures[source]
            with (
                self.subTest(source=source, defect="unlisted"),
                patch.object(
                    probe,
                    "load_report_catalog",
                    return_value=[other for other in rows if other != row],
                ),
                self.assertRaisesRegex(RuntimeError, "Unexpected DSP report output"),
            ):
                probe.check(Path(__file__), groups="core")
            self.omit = {source}
            with (
                self.subTest(source=source, defect="missing"),
                self.assertRaisesRegex(RuntimeError, "missing report"),
            ):
                probe.check(Path(__file__), groups="core")
            self.omit.clear()
            for wrong_size in (data[:-1], data + b"\0"):
                self.core_record_reports[source] = wrong_size
                with (
                    self.subTest(source=source, size=len(wrong_size)),
                    self.assertRaisesRegex(RuntimeError, "Unexpected DSP report size"),
                ):
                    probe.check(Path(__file__), groups="core")
            self.core_record_reports[source] = data
        self.ts.assert_not_called()
        self.fingerprints.assert_not_called()

    def test_interrupts_and_meters_corruption_fails_restricted_checker_without_success(
        self,
    ):
        self.use_stock_catalog_rows(*CORE_RECORD_REPORTS)
        self.core_record_reports = self.core_record_fixtures.copy()
        with (
            patch.object(
                probe.sys,
                "argv",
                ["check_dsp_execution", str(Path(__file__)), "--groups", "core"],
            ),
            patch.object(
                dsp_transport, "_check_batch", wraps=dsp_transport._check_batch
            ) as check_batch,
        ):
            for report in CORE_RECORD_REPORTS:
                source = report.source
                data = self.core_record_fixtures[source]
                self.core_record_reports[source] = data[:-1] + bytes([data[-1] ^ 1])
                with (
                    self.subTest(source=source),
                    contextlib.redirect_stdout(io.StringIO()) as out,
                    contextlib.redirect_stderr(io.StringIO()) as err,
                    self.assertRaises(SystemExit) as failure,
                ):
                    probe.main()
                self.assertEqual(failure.exception.code, 2)
                self.assertTrue(
                    err.getvalue().endswith("error: DSP report check failed\n")
                )
                self.assertEqual(out.getvalue(), "")
                check_batch.assert_called_once()
                self.assertEqual(
                    check_batch.call_args.args[0].frames,
                    [
                        (row.source.encode(), self.core_record_reports[row.source])
                        for row in CORE_RECORD_REPORTS
                    ],
                )
                check_batch.reset_mock()
                self.core_record_reports[source] = data
        self.fingerprints.assert_not_called()

    def use_cinit_fixtures(self, *sources):
        self.cinit_reports = {
            source: self.cinit_fixtures[source][-CINIT_FILE_SIZES[source] :]
            for source in sources
        }
        tables = dict(CINIT_TABLES[source] for source in sources)
        self.coefficient_tables.side_effect = coefficient_tables
        self.read_decoded.return_value = synthetic_cinit_image(tables)
        return tables

    def test_cinit_reports_pass_decoded_prefix_and_unchanged_raw_to_restricted_node(
        self,
    ):
        rows = [
            row._replace(expected=CINIT_SYNTHETIC_REPORTS[row.expected.source])
            for row in CINIT_CHECK_REPORTS
        ]
        opens = []
        path_open = Path.open

        def track_read(path, mode, *args, **kwargs):
            if mode == "rb" and path.name in CINIT_TABLES:
                opens.append(path.name)
            return path_open(path, mode, *args, **kwargs)

        with (
            patch.object(probe, "load_report_catalog", return_value=rows),
            patch.object(Path, "open", track_read),
            patch.object(
                probe, "read_catalog_report", wraps=probe.read_catalog_report
            ) as read,
            patch.object(
                dsp_transport, "_check_batch", wraps=dsp_transport._check_batch
            ) as check_batch,
        ):
            for group in ("core", "io", "tx"):
                with self.subTest(group=group):
                    expected = [row.expected for row in rows if row.group == group]
                    sources = [report.source for report in expected]
                    self.use_cinit_fixtures(*sources)
                    probe.check(Path(__file__), groups=group)
                    self.assertEqual(self.run_probe.call_args.args[0][-2], group)
                    self.assertEqual(opens, sources)
                    self.assertEqual(
                        [
                            (call.args[0].name, call.args[1])
                            for call in read.call_args_list
                        ],
                        [(source, CINIT_FILE_SIZES[source]) for source in sources],
                    )
                    if expected:
                        framed = {
                            source: CINIT_TABLES[source][1] + self.cinit_reports[source]
                            for source in sources
                        }
                        self.ts.assert_called_once_with(expected, framed)
                        check_batch.assert_called_once()
                        self.assertEqual(
                            check_batch.call_args.args[0].frames,
                            [
                                (source.encode(), frame)
                                for source, frame in framed.items()
                            ],
                        )
                    else:
                        self.ts.assert_not_called()
                        check_batch.assert_not_called()
                    opens.clear()
                    read.reset_mock()
                    self.ts.reset_mock()
                    check_batch.reset_mock()

    def test_cinit_reports_reject_bad_inventory_size_and_same_size_corruption(self):
        for group, _, report in CINIT_CHECK_REPORTS:
            source = report.source
            self.use_cinit_fixtures(source)
            raw = self.cinit_reports[source]
            synthetic = CINIT_SYNTHETIC_REPORTS[source]
            with self.subTest(source=source):
                with self.assertRaisesRegex(
                    RuntimeError, "Unexpected DSP report output"
                ):
                    probe.check(Path(__file__), groups=group)
                with (
                    patch.object(
                        probe,
                        "load_report_catalog",
                        return_value=[probe.CatalogReport(group, "check", synthetic)],
                    ),
                    patch.object(
                        dsp_transport, "_check_batch", wraps=dsp_transport._check_batch
                    ) as check_batch,
                ):
                    self.omit = {source}
                    with self.assertRaisesRegex(RuntimeError, "missing report"):
                        probe.check(Path(__file__), groups=group)
                    self.omit.clear()
                    for malformed in (
                        raw[:-1],
                        raw + b"\0",
                        self.cinit_fixtures[source],
                    ):
                        self.cinit_reports[source] = malformed
                        with self.assertRaisesRegex(
                            RuntimeError, "Unexpected DSP report size"
                        ):
                            probe.check(Path(__file__), groups=group)
                    self.ts.assert_not_called()
                    check_batch.assert_not_called()
                    corrupted = raw[:-1] + bytes([raw[-1] ^ 1])
                    self.cinit_reports[source] = corrupted
                    with (
                        patch.object(
                            probe.sys,
                            "argv",
                            ["check_dsp_execution", __file__, "--groups", group],
                        ),
                        contextlib.redirect_stdout(io.StringIO()) as out,
                        contextlib.redirect_stderr(io.StringIO()) as err,
                        self.assertRaises(SystemExit) as failure,
                    ):
                        probe.main()
                    self.assertEqual(failure.exception.code, 2)
                    self.assertTrue(
                        err.getvalue().endswith("error: DSP report check failed\n")
                    )
                    self.assertEqual(out.getvalue(), "")
                    framed = CINIT_TABLES[source][1] + corrupted
                    self.ts.assert_called_once_with([synthetic], {source: framed})
                    check_batch.assert_called_once()
                    self.assertEqual(
                        check_batch.call_args.args[0].frames,
                        [(source.encode(), framed)],
                    )
                    self.ts.reset_mock()
        self.fingerprints.assert_not_called()

    def test_cinit_reports_reject_missing_or_wrong_reference_and_synthetic_for_stock(
        self,
    ):
        # These bytes are outside the observed reads, so replay alone would
        # accept the report with the wrong table. Restricted Node must reject it.
        unused_offset = {"ramps": 395, "tx-processor": 0, "tx-eq": 4, "tx-input": 395}
        for row in CINIT_CHECK_REPORTS:
            source = row.expected.source
            tables = self.use_cinit_fixtures(source)
            raw = self.cinit_reports[source]
            address, table = CINIT_TABLES[source]
            synthetic_row = row._replace(expected=CINIT_SYNTHETIC_REPORTS[source])
            with self.subTest(source=source):
                with patch.object(
                    probe, "load_report_catalog", return_value=[synthetic_row]
                ):
                    for bad in (None, table[:-1], table + b"\0"):
                        reference = tables.copy()
                        if bad is None:
                            del reference[address]
                        else:
                            reference[address] = bad
                        self.read_decoded.return_value = synthetic_cinit_image(
                            reference
                        )
                        with self.assertRaisesRegex(
                            ValueError, f"missing or malformed {source} .cinit table"
                        ):
                            probe.check(Path(__file__), groups=row.group)
                    self.ts.assert_not_called()
                    bad_table = bytearray(table)
                    bad_table[unused_offset[source]] ^= 1
                    reference = tables | {address: bytes(bad_table)}
                    self.read_decoded.return_value = synthetic_cinit_image(reference)
                    with self.assertRaisesRegex(
                        RuntimeError, "^DSP report check failed$"
                    ):
                        probe.check(Path(__file__), groups=row.group)
                    self.ts.assert_called_once_with(
                        [synthetic_row.expected],
                        {source: reference[address] + raw},
                    )
                self.ts.reset_mock()
                self.read_decoded.return_value = synthetic_cinit_image(tables)
                with (
                    patch.object(probe, "load_report_catalog", return_value=[row]),
                    self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"),
                ):
                    probe.check(Path(__file__), groups=row.group)
                self.ts.assert_called_once_with(
                    [row.expected], {source: self.cinit_fixtures[source]}
                )
                self.ts.reset_mock()
        self.fingerprints.assert_not_called()

    def test_tx_input_requires_exact_curve_bytes_independently_from_decoded_image(self):
        self.use_stock_catalog_rows(TX_INPUT_REPORT)
        tables = self.use_cinit_fixtures("tx-input")
        # Keep the prefix map valid while varying the actual decoded image.
        self.coefficient_tables.side_effect = None
        self.coefficient_tables.return_value = tables
        address, prefix = CINIT_TABLES["tx-input"]
        for defect, image_tables, diagnostic in (
            ("missing", {}, "Missing CW cosine table"),
            ("short", {address: prefix[:-1]}, "Missing CW cosine table"),
            ("long", {address: prefix + b"\0"}, "Missing CW cosine table"),
            (
                "negative zero",
                {address: struct.pack("<f", -0.0) + prefix[4:]},
                r"TX input \.cinit table does not match the decoded curve",
            ),
            (
                "unused byte",
                {address: prefix[:-1] + bytes([prefix[-1] ^ 1])},
                r"TX input \.cinit table does not match the decoded curve",
            ),
        ):
            with self.subTest(defect=defect):
                self.read_decoded.return_value = synthetic_cinit_image(image_tables)
                with self.assertRaisesRegex(ValueError, f"^{diagnostic}$"):
                    probe.check(Path(__file__), groups="tx")
        self.ts.assert_not_called()
        self.fingerprints.assert_not_called()

    def use_rx_ssb_fixtures(self):
        self.rx_ssb_reports = self.rx_ssb_fixtures.copy()
        self.coefficient_tables.side_effect = coefficient_tables
        self.read_decoded.return_value = synthetic_cinit_image(RX_SSB_TABLES)

    def test_rx_ssb_rejects_incomplete_or_changed_catalog_before_headless(self):
        rows = [
            f'[{source}]\ngroup = "rx"\nroute = "check"\nbytes = {size}\n'
            f"counts = {{ syntheticWindows = 0, stockWindows = {counts['stockWindows']} }}\n"
            for source, size, counts in RX_SSB_STOCK_REPORTS
        ]
        last = rows[-1]
        for label, catalog in (
            ("none", []),
            ("missing late frame", rows[:-1]),
            ("late frames reordered", [*rows[:-2], last, rows[-2]]),
            ("extra frame", [*rows, last.replace("08-13", "05-10")]),
            ("substitute frame", [*rows[:-1], last.replace("08-13", "05-10")]),
            ("wrong shard", [*rows[:-1], last.replace('"rx"', '"io"')]),
            ("wrong size", [*rows[:-1], last.replace("441851", "441850")]),
            (
                "wrong counts",
                [*rows[:-1], last.replace("stockWindows = 5", "stockWindows = 4")],
            ),
            (
                "count order",
                [
                    *rows[:-1],
                    last.replace(
                        "syntheticWindows = 0, stockWindows = 5",
                        "stockWindows = 5, syntheticWindows = 0",
                    ),
                ],
            ),
        ):
            with self.subTest(label=label):
                self.write_catalog("".join(catalog))
                with self.assertRaisesRegex(
                    RuntimeError, "Invalid RX SSB report catalog"
                ):
                    probe.check(Path(__file__), groups="rx")
        self.run_probe.assert_not_called()
        self.fingerprints.assert_not_called()

    def test_rx_ssb_rejects_partial_extra_or_cross_batch_substituted_files(self):
        self.use_stock_catalog_rows(*RX_SSB_STOCK_REPORTS)
        self.use_rx_ssb_fixtures()
        other_slot = RX_SSB_STOCK_REPORTS[5].source
        late = RX_SSB_STOCK_REPORTS[-1].source
        data = self.rx_ssb_reports[late]
        swapped = self.rx_ssb_reports[other_slot]
        self.assertEqual(data[4:], swapped[4:])
        self.omit = {late}
        with self.assertRaisesRegex(RuntimeError, "missing report"):
            probe.check(Path(__file__), groups="rx")
        self.omit.clear()
        self.extra["rx-ssb-quadrature"] = Path.touch
        with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report output"):
            probe.check(Path(__file__), groups="rx")
        self.extra.clear()
        for payload, error, message in (
            (data[:-1], RuntimeError, "Unexpected DSP report size"),
            (data + b"\0", RuntimeError, "Unexpected DSP report size"),
            (swapped, ValueError, "unexpected RX SSB frame ordinal"),
        ):
            self.rx_ssb_reports[late] = payload
            with self.assertRaisesRegex(error, message):
                probe.check(Path(__file__), groups="rx")
        self.ts.assert_not_called()
        self.fingerprints.assert_not_called()

    def test_rx_ssb_checks_every_decoded_extent_and_table_byte_before_dispatch(self):
        self.use_stock_catalog_rows(*RX_SSB_STOCK_REPORTS)
        self.use_rx_ssb_fixtures()
        bad_extent = "missing or malformed rx-ssb-quadrature .cinit table"
        for address, table in RX_SSB_TABLES.items():
            # A long record can also overlap the next destination and fail decoding.
            oversized = (
                "overlapping .cinit destinations"
                if address + len(table) in RX_SSB_TABLES
                else bad_extent
            )
            for invalid, message in (
                (None, bad_extent),
                (table[:-1], bad_extent),
                (table + b"\0", oversized),
            ):
                with self.subTest(
                    address=hex(address), size=None if invalid is None else len(invalid)
                ):
                    tables = RX_SSB_TABLES.copy()
                    if invalid is None:
                        del tables[address]
                    else:
                        tables[address] = invalid
                    self.read_decoded.return_value = synthetic_cinit_image(tables)
                    with self.assertRaisesRegex(ValueError, message):
                        probe.check(Path(__file__), groups="rx")
        self.read_decoded.return_value = synthetic_cinit_image(RX_SSB_TABLES)
        late = RX_SSB_STOCK_REPORTS[-1].source
        for offset in (4, 20, 36, 84):
            with self.subTest(prefix_offset=offset):
                data = bytearray(self.rx_ssb_fixtures[late])
                data[offset] ^= 1
                self.rx_ssb_reports[late] = bytes(data)
                with self.assertRaisesRegex(
                    ValueError, "RX SSB coefficients do not match decoded tables"
                ):
                    probe.check(Path(__file__), groups="rx")
        self.ts.assert_not_called()
        self.fingerprints.assert_not_called()

    def test_rx_ssb_typescript_frames_match_aggregate_digest(self):
        data = bytearray()
        coefficients = b"".join(RX_SSB_TABLES.values())
        for ordinal, (source, size, _) in enumerate(RX_SSB_STOCK_REPORTS):
            frame = self.rx_ssb_fixtures[source]
            with self.subTest(source=source):
                self.assertEqual(len(frame), size)
                self.assertEqual(frame[:116], struct.pack("<I", ordinal) + coefficients)
            data.extend(memoryview(frame)[116:])
        self.assertEqual(len(data), 4_592_236)
        self.assertEqual(
            hashlib.sha256(data).hexdigest(),
            "73c9697f9e85117d9f562aee20bd298ef3e49e7564dd19bc653d090968eb3c50",
        )

    def use_mixed_rx_fixtures(self):
        expected = [RX_FM_PHASE_REPORT, *RX_SSB_STOCK_REPORTS, *RX_CONTROL_REPORTS]
        self.use_stock_catalog_rows(*expected)
        self.use_rx_ssb_fixtures()
        self.rx_control_reports = self.rx_control_fixtures.copy()
        self.extra[RX_FM_PHASE_REPORT.source] = lambda path: path.write_bytes(
            self.rx_fm_phase_fixture
        )
        data = {
            RX_FM_PHASE_REPORT.source: self.rx_fm_phase_fixture,
            **self.rx_ssb_fixtures,
            **self.rx_control_reports,
        }
        return expected, data

    def synthetic_rx_ssb_expected(self, rows):
        # Change only the expected SSB replies so the public tables can pass.
        return [
            row._replace(
                counts={
                    "syntheticWindows": row.counts["stockWindows"],
                    "stockWindows": 0,
                }
            )
            if row.source in self.rx_ssb_fixtures
            else row
            for row in rows
        ]

    def assert_mixed_rx_batch_frames(self, check_batch, data):
        batches = [
            [RX_FM_PHASE_REPORT.source, RX_SSB_STOCK_REPORTS[0].source],
            *[[row.source] for row in RX_SSB_STOCK_REPORTS[1:-1]],
            [
                RX_SSB_STOCK_REPORTS[-1].source,
                *(row.source for row in RX_CONTROL_REPORTS),
            ],
        ]
        self.assertEqual(
            [call.args[0].frames for call in check_batch.call_args_list],
            [
                [(source.encode("ascii"), data[source]) for source in batch]
                for batch in batches
            ],
        )

    def test_mixed_rx_synthetic_ssb_fixtures_are_rejected_at_stock_counts(self):
        expected, data = self.use_mixed_rx_fixtures()
        with self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"):
            probe.check(Path(__file__), groups="rx")
        self.ts.assert_called_once_with(expected, data)
        self.fingerprints.assert_not_called()

    def test_rx_ssb_and_controls_share_bounded_reads_in_real_node_batches(self):
        expected, data = self.use_mixed_rx_fixtures()
        opens = []
        reads = []
        path_open = Path.open

        @contextlib.contextmanager
        def track_reads(stream, source):
            with stream, patch.object(stream, "read", wraps=stream.read) as read:
                yield stream
                reads.extend((source, call.args) for call in read.call_args_list)

        def track_open(path, mode, *args, **kwargs):
            stream = path_open(path, mode, *args, **kwargs)
            if path.name in data and mode == "rb":
                opens.append(path.name)
                return track_reads(stream, path.name)
            return stream

        self.ts.side_effect = lambda rows, reports: dsp_transport.check_reports(
            self.synthetic_rx_ssb_expected(rows), reports
        )
        with (
            patch.object(Path, "open", track_open),
            patch.object(
                dsp_transport, "_check_batch", wraps=dsp_transport._check_batch
            ) as check_batch,
        ):
            probe.check(Path(__file__), groups="rx")
        self.assertEqual(opens, [row.source for row in expected])
        self.assertEqual(reads, [(row.source, (row.size + 1,)) for row in expected])
        self.ts.assert_called_once_with(expected, data)
        self.assert_mixed_rx_batch_frames(check_batch, data)
        self.fingerprints.assert_called_once()
        tables, selected = self.fingerprints.call_args.args
        self.assertEqual(selected, {"rx"})
        self.assertEqual(
            {address: tables[address] for address in RX_SSB_TABLES}, RX_SSB_TABLES
        )

    def test_mixed_rx_final_batch_rejects_wrong_count_or_same_size_corruption(self):
        expected, data = self.use_mixed_rx_fixtures()
        last_ssb = RX_SSB_STOCK_REPORTS[-1].source
        self.assertEqual(
            (expected[-1].source, expected[-1].counts),
            ("rx-demod-setup", {"records": 104}),
        )
        real_check_batch = dsp_transport._check_batch
        for source in (last_ssb, None, *(row.source for row in RX_CONTROL_REPORTS)):
            with self.subTest(defect=source or "wrong rx-demod-setup count"):
                self.rx_ssb_reports = self.rx_ssb_fixtures.copy()
                self.rx_control_reports = self.rx_control_fixtures.copy()
                sent = data.copy()
                if source is not None:
                    raw = data[source]
                    corrupted = raw[:-1] + bytes([raw[-1] ^ 1])
                    report_files = (
                        self.rx_ssb_reports
                        if source == last_ssb
                        else self.rx_control_reports
                    )
                    report_files[source] = sent[source] = corrupted

                def check_synthetic(rows, reports, *, wrong_count=source is None):
                    replies = self.synthetic_rx_ssb_expected(rows)
                    if wrong_count:
                        replies[-1] = replies[-1]._replace(counts={"records": 103})
                    dsp_transport.check_reports(replies, reports)

                passed = []

                def record_successful_batch(batch):
                    real_check_batch(batch)
                    passed.append(batch)

                self.ts.side_effect = check_synthetic
                with (
                    patch.object(
                        probe.sys,
                        "argv",
                        ["check_dsp_execution", __file__, "--groups", "rx"],
                    ),
                    patch.object(
                        dsp_transport,
                        "_check_batch",
                        side_effect=record_successful_batch,
                    ) as check_batch,
                    contextlib.redirect_stdout(io.StringIO()) as out,
                    contextlib.redirect_stderr(io.StringIO()) as err,
                    self.assertRaises(SystemExit) as failure,
                ):
                    probe.main()
                self.assertEqual(failure.exception.code, 2)
                self.assertEqual(
                    err.getvalue().splitlines()[-1],
                    "check_dsp_execution: error: DSP report check failed",
                )
                self.assertNotIn(str(self.temp), err.getvalue())
                self.assertNotIn(source or "rx-demod-setup", err.getvalue())
                self.assertEqual(out.getvalue(), "")
                self.ts.assert_called_once_with(expected, sent)
                self.assert_mixed_rx_batch_frames(check_batch, sent)
                self.assertEqual(
                    passed, [call.args[0] for call in check_batch.call_args_list[:-1]]
                )
                checked = json.loads(check_batch.call_args.args[0].response)["checked"]
                self.assertEqual(
                    checked[0],
                    {
                        "source": last_ssb,
                        "bytes": 441851,
                        "counts": {"syntheticWindows": 5, "stockWindows": 0},
                    },
                )
                self.assertEqual(
                    checked[-1]["counts"], {"records": 103 if source is None else 104}
                )
                self.fingerprints.assert_not_called()
                self.ts.reset_mock()

    def test_gain_math_rejects_unlisted_missing_wrong_size_and_corrupt_output(self):
        self.write_catalog("")
        self.gain = self.gain_fixture
        with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report output"):
            probe.check(Path(__file__), groups="tx")

        self.write_catalog(GAIN_MATH_ROW)
        self.gain = None
        with self.assertRaisesRegex(RuntimeError, "missing report"):
            probe.check(Path(__file__), groups="tx")

        for wrong_size in (self.gain_fixture[:-1], self.gain_fixture + b"\0"):
            self.gain = wrong_size
            with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report size"):
                probe.check(Path(__file__), groups="tx")
        self.ts.assert_not_called()

        self.gain = self.gain_fixture[:-1] + bytes([self.gain_fixture[-1] ^ 1])
        with self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"):
            probe.check(Path(__file__), groups="tx")
        self.ts.assert_called_once_with([GAIN_MATH_REPORT], {"gain-math": self.gain})

    def test_tx_am_and_gain_math_selection_follows_group(self):
        with patch.object(probe, "REPORT_CATALOG", self.stock_catalog):
            rows = [
                report
                for report in probe.load_report_catalog()
                if report.expected.source in ("gain-math", "tx-am")
            ]
        self.enterContext(patch.object(probe, "load_report_catalog", return_value=rows))
        self.ts.return_value = None  # Test routing with a placeholder, not stock bytes.
        probe.check(Path(__file__), groups="io")
        self.ts.assert_not_called()

        self.gain = self.gain_fixture
        data = bytes(TX_AM_REPORT.size)
        self.extra["tx-am"] = lambda path: path.write_bytes(data)
        probe.check(Path(__file__), groups="tx")
        self.ts.assert_called_once_with(
            [GAIN_MATH_REPORT, TX_AM_REPORT], {"gain-math": self.gain, "tx-am": data}
        )

    def use_full_io_fixtures(self):
        # The public initializer fixture has two delayed stores per trial.
        audio_init = AUDIO_PIPELINE_INIT_REPORT._replace(
            counts={**AUDIO_PIPELINE_INIT_REPORT.counts, "postCallStores": 4}
        )
        with patch.object(probe, "REPORT_CATALOG", self.stock_catalog):
            rows = [
                row._replace(expected=audio_init)
                if row.expected == AUDIO_PIPELINE_INIT_REPORT
                else row
                for row in probe.load_report_catalog()
                if row.group == "io"
            ]
        self.enterContext(patch.object(probe, "load_report_catalog", return_value=rows))
        io_tables = {}
        raw_batch2 = {}
        for source in ("fir-steps", "cascades", "live"):
            framed = self.batch2_io_fixtures[source]
            cursor = 0
            for _, address, size in probe.PREFIX_REPORT_SPECS[source][1]:
                chunk = framed[cursor : cursor + size]
                if address in io_tables:
                    self.assertEqual(io_tables[address], chunk)
                io_tables[address] = chunk
                cursor += size
            raw_batch2[source] = framed[cursor:]
        self.coefficient_tables.side_effect = None
        self.coefficient_tables.return_value = io_tables
        self.io_reports = {
            **self.io_fixtures,
            audio_init.source: self.audio_pipeline_init_fixture,
            **self.passband_and_int5_fixtures,
            AF_CUT_INIT_REPORT.source: self.af_cut_init_fixture,
            **raw_batch2,
        }
        return rows

    def test_full_io_batches_dispatch_only_in_io_and_read_passband_and_int5_once(self):
        rows = self.use_full_io_fixtures()
        opens = []
        reads = []
        path_open = Path.open

        @contextlib.contextmanager
        def track_reads(stream, source):
            with stream, patch.object(stream, "read", wraps=stream.read) as read:
                yield stream
                reads.extend((source, call.args) for call in read.call_args_list)

        def track_open(path, mode, *args, **kwargs):
            stream = path_open(path, mode, *args, **kwargs)
            if mode == "rb" and path.name in self.passband_and_int5_fixtures:
                opens.append(path.name)
                return track_reads(stream, path.name)
            return stream

        with (
            patch.object(Path, "open", track_open),
            patch.object(
                dsp_transport, "_check_batch", wraps=dsp_transport._check_batch
            ) as check_batch,
        ):
            for group in ("core", "tx"):
                with self.subTest(group=group):
                    probe.check(Path(__file__), groups=group)
                    self.ts.assert_not_called()
            self.assertEqual(opens, [])
            probe.check(Path(__file__), groups="io")
        self.assertEqual(opens, [report.source for report in PASSBAND_AND_INT5_REPORTS])
        self.assertEqual(
            reads,
            [
                (report.source, (report.size + 1,))
                for report in PASSBAND_AND_INT5_REPORTS
            ],
        )
        self.ts.assert_called_once_with(
            [row.expected for row in rows],
            self.io_reports | self.batch2_io_fixtures,
        )
        self.assertEqual(
            [
                [name for name, _ in call.args[0].frames]
                for call in check_batch.call_args_list
            ],
            FULL_IO_BATCHES,
        )

    def test_unlisted_positional_io_reports_fail_before_dispatch(self):
        for source, data in self.io_fixtures.items():
            with self.subTest(source=source):
                self.io_reports = {source: data}
                with self.assertRaisesRegex(
                    RuntimeError, "Unexpected DSP report output"
                ):
                    probe.check(Path(__file__), groups="io")
        self.ts.assert_not_called()

    def test_positional_io_reports_reject_missing_wrong_size_and_corrupt_output(self):
        self.use_stock_catalog_rows(*POSITIONAL_IO_REPORTS)
        for source, data in self.io_fixtures.items():
            with self.subTest(source=source):
                self.io_reports = self.io_fixtures.copy()
                self.omit = {source}
                with self.assertRaisesRegex(RuntimeError, "missing report"):
                    probe.check(Path(__file__), groups="io")
                self.omit.clear()
                for wrong_size in (data[:-1], data + b"\0"):
                    self.io_reports[source] = wrong_size
                    with self.assertRaisesRegex(
                        RuntimeError, "Unexpected DSP report size"
                    ):
                        probe.check(Path(__file__), groups="io")
                self.ts.assert_not_called()

                self.io_reports[source] = data[:-1] + bytes([data[-1] ^ 1])
                with self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"):
                    probe.check(Path(__file__), groups="io")
                self.ts.assert_called_once_with(
                    list(POSITIONAL_IO_REPORTS), self.io_reports
                )
                self.ts.reset_mock()

    def test_epwm_checks_positional_tx_outputs_with_compression_and_gain_math(self):
        expected = [GAIN_MATH_REPORT, *POSITIONAL_EPWM_REPORTS, TX_COMPRESSION_REPORT]
        self.use_stock_catalog_rows(*expected)
        self.gain = self.gain_fixture
        self.epwm_reports = self.epwm_fixtures.copy()
        self.compression = self.compression_fixture
        reports = {
            "gain-math": self.gain,
            **self.epwm_reports,
            "tx-compression": self.compression,
        }

        probe.check(Path(__file__), groups="io")
        self.ts.assert_not_called()

        probe.check(Path(__file__), groups="tx")
        self.ts.assert_called_once_with(expected, reports)

    def test_unlisted_epwm_reports_fail_before_dispatch(self):
        for source, data in self.epwm_fixtures.items():
            with self.subTest(source=source):
                self.epwm_reports = {source: data}
                with self.assertRaisesRegex(
                    RuntimeError, "Unexpected DSP report output"
                ):
                    probe.check(Path(__file__), groups="tx")
        self.ts.assert_not_called()

    def test_epwm_reports_reject_missing_wrong_size_and_corrupt_positional_outputs(
        self,
    ):
        self.use_stock_catalog_rows(*POSITIONAL_EPWM_REPORTS)
        for source, data in self.epwm_fixtures.items():
            with self.subTest(source=source):
                self.epwm_reports = self.epwm_fixtures.copy()
                self.omit = {source}
                with self.assertRaisesRegex(RuntimeError, "missing report"):
                    probe.check(Path(__file__), groups="tx")
                self.omit.clear()
                for wrong_size in (data[:-1], data + b"\0"):
                    self.epwm_reports[source] = wrong_size
                    with self.assertRaisesRegex(
                        RuntimeError, "Unexpected DSP report size"
                    ):
                        probe.check(Path(__file__), groups="tx")
                self.ts.assert_not_called()

                self.epwm_reports[source] = data[:-1] + bytes([data[-1] ^ 1])
                with self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"):
                    probe.check(Path(__file__), groups="tx")
                self.ts.assert_called_once_with(
                    list(POSITIONAL_EPWM_REPORTS), self.epwm_reports
                )
                self.ts.reset_mock()

    def test_tx_compression_checks_positional_output_with_gain_math(self):
        self.use_stock_catalog_rows(GAIN_MATH_REPORT, TX_COMPRESSION_REPORT)
        self.gain = self.gain_fixture
        self.compression = self.compression_fixture
        probe.check(Path(__file__), groups="io")
        self.ts.assert_not_called()

        probe.check(Path(__file__), groups="tx")
        self.ts.assert_called_once_with(
            [GAIN_MATH_REPORT, TX_COMPRESSION_REPORT],
            {"gain-math": self.gain, "tx-compression": self.compression},
        )

    def test_tx_compression_rejects_unlisted_wrong_size_and_corrupt_output(self):
        data = self.compression_fixture
        self.compression = data
        with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report output"):
            probe.check(Path(__file__), groups="tx")

        self.use_stock_catalog_rows(GAIN_MATH_REPORT, TX_COMPRESSION_REPORT)
        self.gain = self.gain_fixture
        for wrong_size in (data[:-1], data + b"\0"):
            self.compression = wrong_size
            with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report size"):
                probe.check(Path(__file__), groups="tx")
        self.ts.assert_not_called()

        self.compression = data[:-1] + bytes([data[-1] ^ 1])
        with self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"):
            probe.check(Path(__file__), groups="tx")
        self.ts.assert_called_once_with(
            [GAIN_MATH_REPORT, TX_COMPRESSION_REPORT],
            {"gain-math": self.gain, "tx-compression": self.compression},
        )

    def test_nco_math_checks_tx_sibling_with_compression_and_gain_math(self):
        self.use_stock_catalog_rows(
            GAIN_MATH_REPORT, TX_COMPRESSION_REPORT, NCO_MATH_REPORT
        )
        self.gain = self.gain_fixture
        self.nco = self.nco_fixture
        self.compression = self.compression_fixture
        reports = {
            "gain-math": self.gain,
            "tx-compression": self.compression,
            "nco-math": self.nco,
        }
        probe.check(Path(__file__), groups="io")
        self.ts.assert_not_called()

        probe.check(Path(__file__), groups="tx")
        self.ts.assert_called_once_with(
            [GAIN_MATH_REPORT, TX_COMPRESSION_REPORT, NCO_MATH_REPORT], reports
        )

    def test_nco_math_rejects_unlisted_wrong_size_and_corrupt_sibling(self):
        data = self.nco_fixture
        self.nco = data
        with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report output"):
            probe.check(Path(__file__), groups="tx")

        self.use_stock_catalog_rows(
            GAIN_MATH_REPORT, TX_COMPRESSION_REPORT, NCO_MATH_REPORT
        )
        self.gain = self.gain_fixture
        self.compression = self.compression_fixture
        for wrong_size in (data[:-1], data + b"\0"):
            self.nco = wrong_size
            with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report size"):
                probe.check(Path(__file__), groups="tx")
        self.ts.assert_not_called()

        self.nco = data[:-1] + bytes([data[-1] ^ 1])
        with self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"):
            probe.check(Path(__file__), groups="tx")
        self.ts.assert_called_once_with(
            [GAIN_MATH_REPORT, TX_COMPRESSION_REPORT, NCO_MATH_REPORT],
            {
                "gain-math": self.gain,
                "tx-compression": self.compression,
                "nco-math": self.nco,
            },
        )

    def test_tx_fm_checks_tx_sibling_with_compression_and_nco(self):
        expected = [TX_COMPRESSION_REPORT, NCO_MATH_REPORT, TX_FM_REPORT]
        self.use_stock_catalog_rows(*expected)
        self.compression = self.compression_fixture
        self.nco = self.nco_fixture
        self.tx_fm = self.tx_fm_fixture
        probe.check(Path(__file__), groups="io")
        self.ts.assert_not_called()

        probe.check(Path(__file__), groups="tx")
        self.ts.assert_called_once_with(
            expected,
            {
                "tx-compression": self.compression,
                "nco-math": self.nco,
                "tx-fm": self.tx_fm,
            },
        )

    def test_tx_fm_rejects_unlisted_missing_wrong_size_and_corrupt_sibling(self):
        data = self.tx_fm_fixture
        self.tx_fm = data
        with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report output"):
            probe.check(Path(__file__), groups="tx")

        self.use_stock_catalog_rows(TX_FM_REPORT)
        self.tx_fm = None
        with self.assertRaisesRegex(RuntimeError, "missing report"):
            probe.check(Path(__file__), groups="tx")

        for wrong_size in (data[:-1], data + b"\0"):
            self.tx_fm = wrong_size
            with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report size"):
                probe.check(Path(__file__), groups="tx")
        self.ts.assert_not_called()

        self.tx_fm = data[:-1] + bytes([data[-1] ^ 1])
        with self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"):
            probe.check(Path(__file__), groups="tx")
        self.ts.assert_called_once_with([TX_FM_REPORT], {"tx-fm": self.tx_fm})

    def test_tx_ssb_checks_one_read_with_decoded_tables_and_gain_math(self):
        # The coefficient comparison and TypeScript checker use public unit delays.
        synthetic = TX_SSB_SYNTHETIC_REPORT
        rows = [
            probe.CatalogReport("tx", "check", GAIN_MATH_REPORT),
            probe.CatalogReport("tx", "check", TX_FM_REPORT),
            probe.CatalogReport("tx", "check", synthetic),
        ]
        self.enterContext(patch.object(probe, "load_report_catalog", return_value=rows))
        self.coefficient_tables.return_value = TX_SSB_UNIT_DELAYS
        self.gain = self.gain_fixture
        self.tx_fm = self.tx_fm_fixture
        self.tx_ssb = self.tx_ssb_fixture
        probe.check(Path(__file__), groups="io")
        self.ts.assert_not_called()
        self.tx_ssb_coefficients.assert_not_called()

        reads = []
        path_open = Path.open

        def track_read(path, mode, *args, **kwargs):
            if path.name == "tx-ssb" and mode == "rb":
                reads.append(path.name)
            return path_open(path, mode, *args, **kwargs)

        reports = {
            "gain-math": self.gain,
            "tx-fm": self.tx_fm,
            "tx-ssb": self.tx_ssb,
        }
        with patch.object(Path, "open", track_read):
            probe.check(Path(__file__), groups="tx")
        self.assertEqual(reads, ["tx-ssb"])
        self.coefficient_tables.assert_called_with(b"synthetic")
        self.tx_ssb_coefficients.assert_called_once_with(
            self.tx_ssb, TX_SSB_UNIT_DELAYS
        )
        self.ts.assert_called_once_with(
            [GAIN_MATH_REPORT, TX_FM_REPORT, synthetic], reports
        )
        self.assertIs(
            self.tx_ssb_coefficients.call_args.args[0],
            self.ts.call_args.args[1]["tx-ssb"],
        )

    def test_tx_ssb_valid_report_rejects_bad_independently_decoded_tables(self):
        row = probe.CatalogReport("tx", "check", TX_SSB_SYNTHETIC_REPORT)
        self.enterContext(
            patch.object(probe, "load_report_catalog", return_value=[row])
        )
        self.tx_ssb = self.tx_ssb_fixture
        for address, data in TX_SSB_UNIT_DELAYS.items():
            for defect in ("truncated", "missing", "same-length mismatch"):
                with self.subTest(address=hex(address), defect=defect):
                    tables = TX_SSB_UNIT_DELAYS.copy()
                    if defect == "truncated":
                        tables[address] = data[:-4]
                    elif defect == "missing":
                        del tables[address]
                    else:
                        tables[address] = data[:-1] + bytes([data[-1] ^ 1])
                    self.coefficient_tables.return_value = tables
                    with self.assertRaisesRegex(ValueError, "TX SSB coefficients"):
                        probe.check(Path(__file__), groups="tx")
        self.ts.assert_not_called()

    def test_tx_ssb_rejects_unlisted_missing_wrong_size_synthetic_and_corrupt_sibling(
        self,
    ):
        data = self.tx_ssb_fixture
        self.tx_ssb = data
        with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report output"):
            probe.check(Path(__file__), groups="tx")

        self.use_stock_catalog_rows(TX_SSB_REPORT)
        self.omit = {"tx-ssb"}
        with self.assertRaisesRegex(RuntimeError, "missing report"):
            probe.check(Path(__file__), groups="tx")
        self.omit.clear()
        for wrong_size in (data[:-1], data + b"\0"):
            self.tx_ssb = wrong_size
            with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report size"):
                probe.check(Path(__file__), groups="tx")
        self.tx_ssb_coefficients.assert_not_called()
        self.ts.assert_not_called()

        self.coefficient_tables.return_value = TX_SSB_UNIT_DELAYS
        self.tx_ssb = data
        with self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"):
            probe.check(Path(__file__), groups="tx")
        self.tx_ssb_coefficients.assert_called_once()
        self.ts.assert_called_once_with([TX_SSB_REPORT], {"tx-ssb": data})

        self.ts.reset_mock()
        self.tx_ssb = data[:-1] + bytes([data[-1] ^ 1])
        row = probe.CatalogReport("tx", "check", TX_SSB_SYNTHETIC_REPORT)
        with (
            patch.object(probe, "load_report_catalog", return_value=[row]),
            self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"),
        ):
            probe.check(Path(__file__), groups="tx")
        self.ts.assert_called_once_with(
            [TX_SSB_SYNTHETIC_REPORT], {"tx-ssb": self.tx_ssb}
        )

    def test_full_tx_batches_include_table_reports(self):
        with patch.object(probe, "REPORT_CATALOG", self.stock_catalog):
            stock_rows = [
                row for row in probe.load_report_catalog() if row.group == "tx"
            ]
        synthetic_reports = {
            **CINIT_SYNTHETIC_REPORTS,
            "tx-am": TX_AM_REPORT._replace(
                counts={"syntheticBlocks": 4, "stockBlocks": 0}
            ),
            "tx-fm-subtone": TX_FM_SUBTONE_SYNTHETIC_REPORT,
            "tx-ssb": TX_SSB_SYNTHETIC_REPORT,
            "baseband": BASEBAND_SYNTHETIC_REPORT,
        }
        # Keep stock-shaped rows and explicit overrides. Other public fixtures
        # can substitute their declared size and ordered counts only when the
        # same count pair explicitly distinguishes synthetic from stock records.
        rows = []
        for row in stock_rows:
            expected = row.expected
            source = expected.source
            if source in synthetic_reports:
                expected = synthetic_reports[source]
            elif fixture := self.full_tx_fixtures.get(source):
                counts = fixture["counts"]
                if len(counts) == 2 and tuple(counts) == tuple(expected.counts):
                    synthetic_key, stock_key = counts
                    if (
                        synthetic_key.startswith("synthetic")
                        and stock_key
                        == "stock" + synthetic_key.removeprefix("synthetic")
                        and counts[synthetic_key] > 0
                        and counts[stock_key] == 0
                        and expected.counts[synthetic_key] == 0
                        and expected.counts[stock_key] > 0
                    ):
                        expected = expected._replace(
                            size=fixture["bytes"], counts=counts
                        )
            rows.append(row._replace(expected=expected))
        self.gain = self.gain_fixture
        self.epwm_reports = self.epwm_fixtures.copy()
        self.compression = self.compression_fixture
        self.nco = self.nco_fixture
        self.tx_fm = self.tx_fm_fixture
        self.tx_ssb = self.tx_ssb_fixture
        self.tx_fm_subtone = self.tx_fm_subtone_fixture
        self.dvs_reports = self.dvs_fixtures.copy()
        self.audio_out = self.audio_out_fixture
        tables = {
            **TX_SSB_UNIT_DELAYS,
            **TX_FM_SUBTONE_TABLES,
            **BASEBAND_TABLES,
            **self.use_cinit_fixtures("tx-processor", "tx-eq", "tx-input"),
        }
        cinit_image = synthetic_cinit_image(tables)
        image = cinit_image + TX_FM_SUBTONE_IMAGE[len(cinit_image) :]
        self.read_decoded.return_value = image
        self.coefficient_tables.side_effect = None
        self.coefficient_tables.return_value = tables

        def write_fixture(path, data):
            # A fixture must not replace another mock producer's output.
            with path.open("xb") as output:
                output.write(data)

        baseband_prefix = sum(
            size for _, _, size in probe.PREFIX_REPORT_SPECS["baseband"][1]
        )
        with patch.object(probe, "load_report_catalog", return_value=rows) as catalog:
            probe.check(Path(__file__), groups="io")
            self.tx_fm_subtone_tables.assert_not_called()
            self.ts.assert_not_called()
            sources = (row.expected.source for row in rows if row.route == "check")
            for source in sources:
                if source in self.full_tx_fixtures:
                    data = base64.b64decode(
                        self.full_tx_fixtures[source]["data"], validate=True
                    )
                    self.extra[source] = lambda path, data=data: write_fixture(
                        path, data
                    )
            self.extra["baseband"] = lambda path: write_fixture(
                path, self.baseband_fixture[baseband_prefix:]
            )

            reads = []
            path_open = Path.open

            tracked = [
                "tx-fm-subtone",
                *self.dvs_reports,
                "audio-out",
                "tx-input",
            ]

            def track_read(path, mode, *args, **kwargs):
                if path.name in tracked and mode == "rb":
                    reads.append(path.name)
                return path_open(path, mode, *args, **kwargs)

            second_batch = [b"tx-fm-subtone", *TX_DVS_BATCH]
            final_batch = [
                *TX_AUDIO_BATCH,
                *(row.expected.source.encode() for row in rows[-7:]),
            ]
            with (
                patch.object(Path, "open", track_read),
                patch.object(
                    probe, "read_catalog_report", wraps=probe.read_catalog_report
                ) as read,
                patch.object(
                    dsp_transport, "_check_batch", wraps=dsp_transport._check_batch
                ) as check_batch,
            ):
                probe.check(Path(__file__), groups="tx")
                self.assertEqual(reads, tracked)
                self.assertEqual(
                    [
                        (call.args[0].name, call.args[1])
                        for call in read.call_args_list
                        if call.args[0].name in self.dvs_reports
                        or call.args[0].name in {"audio-out", "tx-input"}
                    ],
                    [
                        *((report.source, report.size) for report in DVS_REPORTS),
                        (AUDIO_OUT_REPORT.source, AUDIO_OUT_REPORT.size),
                        (TX_INPUT_REPORT.source, CINIT_FILE_SIZES["tx-input"]),
                    ],
                )
                self.tx_fm_subtone_tables.assert_called_once_with(
                    self.tx_fm_subtone, image, tables
                )
                self.ts.assert_called_once()
                expected, reports = self.ts.call_args.args
                self.assertIs(
                    self.tx_fm_subtone_tables.call_args.args[0],
                    reports["tx-fm-subtone"],
                )
                batches = [call.args[0].frames for call in check_batch.call_args_list]
                dispatched = {
                    name.decode(): data for batch in batches for name, data in batch
                }
                for source, data in self.dvs_reports.items():
                    self.assertEqual(reports[source], data)
                    self.assertIs(dispatched[source], reports[source])
                for source in self.cinit_reports:
                    self.assertEqual(dispatched[source], self.cinit_fixtures[source])
                self.assertEqual(reports["audio-out"], self.audio_out)
                self.assertIs(dispatched["audio-out"], reports["audio-out"])
                self.read_decoded.assert_called_with(Path(__file__).resolve(), "DSP")
                self.coefficient_tables.assert_called_with(image)
                self.fingerprints.assert_called_with(tables, {"tx"})
                self.assertEqual(expected, [row.expected for row in rows])
                self.assertEqual(
                    [[name for name, _ in batch] for batch in batches],
                    [
                        [report.source.encode() for report in expected[:11]],
                        second_batch,
                        [b"voice"],
                        final_batch,
                    ],
                )

            # A later count mismatch still withholds fingerprints, even after earlier batches pass.
            stock_reports = {row.expected.source: row.expected for row in stock_rows}
            for mismatched, failed_batch, failed_names in (
                (TX_FM_SUBTONE_REPORT, 2, second_batch),
                (
                    synthetic_reports["tx-processor"]._replace(
                        counts={"syntheticRecords": 185, "stockRecords": 0}
                    ),
                    2,
                    second_batch,
                ),
                (
                    synthetic_reports["tx-eq"]._replace(
                        counts={"syntheticRecords": 31, "stockRecords": 0}
                    ),
                    2,
                    second_batch,
                ),
                (
                    stock_reports["tx-voice"]._replace(counts={"records": 65}),
                    2,
                    second_batch,
                ),
                (
                    VOICE_REPORT._replace(counts={"records": 3587}),
                    3,
                    [b"voice"],
                ),
                (AUDIO_OUT_REPORT._replace(counts={"records": 431}), 4, final_batch),
                (TX_INPUT_REPORT, 4, final_batch),
            ):
                catalog.return_value = [
                    row._replace(expected=mismatched)
                    if row.expected.source == mismatched.source
                    else row
                    for row in rows
                ]
                self.fingerprints.reset_mock()
                with (
                    self.subTest(source=mismatched.source),
                    patch.object(
                        dsp_transport, "_check_batch", wraps=dsp_transport._check_batch
                    ) as check_batch,
                    contextlib.redirect_stdout(io.StringIO()) as out,
                    self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"),
                ):
                    probe.check(Path(__file__), groups="tx")
                self.assertEqual(check_batch.call_count, failed_batch)
                self.assertEqual(
                    [name for name, _ in check_batch.call_args.args[0].frames],
                    failed_names,
                )
                self.assertEqual(out.getvalue(), "")
                self.fingerprints.assert_not_called()

    def test_tx_fm_subtone_rejects_unlisted_missing_wrong_size_and_corrupt_sibling(
        self,
    ):
        data = self.tx_fm_subtone_fixture
        self.tx_fm_subtone = data
        with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report output"):
            probe.check(Path(__file__), groups="tx")

        self.use_stock_catalog_rows(TX_FM_SUBTONE_REPORT)
        self.tx_fm_subtone = None
        with self.assertRaisesRegex(RuntimeError, "missing report"):
            probe.check(Path(__file__), groups="tx")

        for wrong_size in (data[:-1], data + b"\0"):
            self.tx_fm_subtone = wrong_size
            with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report size"):
                probe.check(Path(__file__), groups="tx")
        self.tx_fm_subtone_tables.assert_not_called()
        self.ts.assert_not_called()

        self.read_decoded.return_value = TX_FM_SUBTONE_IMAGE
        self.coefficient_tables.return_value = TX_FM_SUBTONE_TABLES
        self.tx_fm_subtone = data[:-1] + bytes([data[-1] ^ 1])
        row = probe.CatalogReport("tx", "check", TX_FM_SUBTONE_SYNTHETIC_REPORT)
        with (
            patch.object(probe, "load_report_catalog", return_value=[row]),
            self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"),
        ):
            probe.check(Path(__file__), groups="tx")
        self.tx_fm_subtone_tables.assert_called_once_with(
            self.tx_fm_subtone, TX_FM_SUBTONE_IMAGE, TX_FM_SUBTONE_TABLES
        )
        self.ts.assert_called_once_with(
            [TX_FM_SUBTONE_SYNTHETIC_REPORT], {"tx-fm-subtone": self.tx_fm_subtone}
        )

    def test_tx_fm_subtone_valid_report_rejects_invalid_external_tables(self):
        self.use_stock_catalog_rows(TX_FM_SUBTONE_REPORT)
        self.tx_fm_subtone = self.tx_fm_subtone_fixture
        self.read_decoded.return_value = TX_FM_SUBTONE_IMAGE
        for address, payload in TX_FM_SUBTONE_TABLES.items():
            wrong = payload[:-1] + bytes([payload[-1] ^ 1])
            for defect, replacement, message in (
                ("missing", None, "coefficients"),
                ("truncated", payload[:-4], "coefficients"),
                ("wrong same-length", wrong, "do not match the decoded image"),
            ):
                with self.subTest(address=hex(address), defect=defect):
                    tables = TX_FM_SUBTONE_TABLES.copy()
                    if replacement is None:
                        del tables[address]
                    else:
                        tables[address] = replacement
                    self.coefficient_tables.return_value = tables
                    with self.assertRaisesRegex(ValueError, message):
                        probe.check(Path(__file__), groups="tx")

        self.coefficient_tables.return_value = TX_FM_SUBTONE_TABLES
        image = TX_FM_SUBTONE_IMAGE
        for defect, decoded, message in (
            ("missing", image[:-200], "short TX FM subtone table"),
            ("truncated", image[:-1], "short TX FM subtone table"),
            (
                "wrong same-length",
                image[:-1] + bytes([image[-1] ^ 1]),
                "do not match the decoded image",
            ),
        ):
            with self.subTest(lookup=defect):
                self.read_decoded.return_value = decoded
                with self.assertRaisesRegex(ValueError, message):
                    probe.check(Path(__file__), groups="tx")
        self.ts.assert_not_called()

    def test_memory_helpers_checks_core_sibling_with_other_core_reports(self):
        expected = [ISTP_VECTORS_REPORT, MEMORY_HELPERS_REPORT, RTS_ROUNDING_REPORT]
        self.use_stock_catalog_rows(*expected)
        self.memory = self.memory_fixture
        self.rounding = self.rounding_fixture
        probe.check(Path(__file__), groups="io", check_ts_shadow=True)
        self.ts.assert_not_called()

        self.extra["istp-vectors"] = lambda path: path.write_bytes(self.istp_fixture)
        probe.check(Path(__file__), groups="core,io")
        self.ts.assert_called_once_with(
            expected,
            {
                "istp-vectors": self.istp_fixture,
                "memory-helpers": self.memory,
                "rts-rounding": self.rounding,
            },
        )

    def test_missing_memory_helpers_fails_core_with_all_other_reports_present(self):
        self.rounding = self.rounding_fixture
        # Inventory must reject the missing sibling before any report is read.
        self.extra = {
            "istp-vectors": lambda path: path.write_bytes(self.istp_fixture),
            "rts-cosine-folds": Path.touch,
            **dict.fromkeys((report.source for report in UART_REPORTS), Path.touch),
        }
        with (
            patch.object(probe, "REPORT_CATALOG", self.stock_catalog),
            self.assertRaisesRegex(RuntimeError, "missing report"),
        ):
            probe.check(Path(__file__), groups="core")
        self.ts.assert_not_called()

    def test_memory_helpers_rejects_unlisted_wrong_size_and_corrupt_sibling(self):
        data = self.memory_fixture
        self.memory = data
        with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report output"):
            probe.check(Path(__file__), groups="core")

        self.use_stock_catalog_rows(MEMORY_HELPERS_REPORT)
        for wrong_size in (data[:-1], data + b"\0"):
            self.memory = wrong_size
            with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report size"):
                probe.check(Path(__file__), groups="core")
        self.ts.assert_not_called()

        self.memory = data[:-1] + bytes([data[-1] ^ 1])
        with self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"):
            probe.check(Path(__file__), groups="core")
        self.ts.assert_called_once_with(
            [MEMORY_HELPERS_REPORT], {"memory-helpers": self.memory}
        )

    def test_startup_reports_check_core_siblings_with_other_core_reports(self):
        expected = [
            ISTP_VECTORS_REPORT,
            MEMORY_HELPERS_REPORT,
            RTS_ROUNDING_REPORT,
            *STARTUP_REPORTS,
        ]
        self.use_stock_catalog_rows(*expected)
        self.startup_reports = self.startup_fixtures.copy()
        self.memory = self.memory_fixture
        self.rounding = self.rounding_fixture
        probe.check(Path(__file__), groups="io", check_ts_shadow=True)
        self.ts.assert_not_called()

        self.extra["istp-vectors"] = lambda path: path.write_bytes(self.istp_fixture)
        probe.check(Path(__file__), groups="core,io")
        self.ts.assert_called_once_with(
            expected,
            {
                "istp-vectors": self.istp_fixture,
                "memory-helpers": self.memory,
                "rts-rounding": self.rounding,
                **self.startup_reports,
            },
        )

    def test_unlisted_startup_reports_fail_inventory_before_dispatch(self):
        for source, data in self.startup_fixtures.items():
            with self.subTest(source=source):
                self.startup_reports = {source: data}
                with self.assertRaisesRegex(
                    RuntimeError, "Unexpected DSP report output"
                ):
                    probe.check(Path(__file__), groups="core")
        self.ts.assert_not_called()

    def test_startup_reports_reject_wrong_sizes_before_dispatch(self):
        self.use_stock_catalog_rows(*STARTUP_REPORTS)
        for source, data in self.startup_fixtures.items():
            for wrong_size in (data[:-1], data + b"\0"):
                with self.subTest(source=source, size=len(wrong_size)):
                    self.startup_reports = {**self.startup_fixtures, source: wrong_size}
                    with self.assertRaisesRegex(
                        RuntimeError, "Unexpected DSP report size"
                    ):
                        probe.check(Path(__file__), groups="core")
        self.ts.assert_not_called()

    def test_startup_reports_reject_same_size_corruption_in_restricted_dispatch(self):
        self.use_stock_catalog_rows(*STARTUP_REPORTS)
        for source, data in self.startup_fixtures.items():
            with self.subTest(source=source):
                corrupt = data[:-1] + bytes([data[-1] ^ 1])
                self.startup_reports = {**self.startup_fixtures, source: corrupt}
                self.ts.reset_mock()
                with self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"):
                    probe.check(Path(__file__), groups="core")
                self.ts.assert_called_once_with(
                    list(STARTUP_REPORTS), self.startup_reports
                )

    def test_rts_rounding_checks_core_sibling_with_istp_vectors(self):
        self.use_stock_catalog_rows(ISTP_VECTORS_REPORT, RTS_ROUNDING_REPORT)
        self.rounding = self.rounding_fixture
        probe.check(Path(__file__), groups="io", check_ts_shadow=True)
        self.ts.assert_not_called()

        self.extra["istp-vectors"] = lambda path: path.write_bytes(self.istp_fixture)
        probe.check(Path(__file__), groups="core,io")
        self.ts.assert_called_once_with(
            [ISTP_VECTORS_REPORT, RTS_ROUNDING_REPORT],
            {"istp-vectors": self.istp_fixture, "rts-rounding": self.rounding},
        )

    def test_rts_rounding_rejects_unlisted_missing_wrong_size_and_corrupt_sibling(self):
        data = self.rounding_fixture
        self.rounding = data
        with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report output"):
            probe.check(Path(__file__), groups="core")

        self.use_stock_catalog_rows(ISTP_VECTORS_REPORT, RTS_ROUNDING_REPORT)
        self.extra["istp-vectors"] = lambda path: path.write_bytes(self.istp_fixture)
        self.rounding = None
        with self.assertRaisesRegex(RuntimeError, "missing report"):
            probe.check(Path(__file__), groups="core")

        for wrong_size in (data[:-1], data + b"\0"):
            self.rounding = wrong_size
            with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report size"):
                probe.check(Path(__file__), groups="core")
        self.ts.assert_not_called()

        self.rounding = data[:-1] + bytes([data[-1] ^ 1])
        with self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"):
            probe.check(Path(__file__), groups="core")
        self.ts.assert_called_once_with(
            [ISTP_VECTORS_REPORT, RTS_ROUNDING_REPORT],
            {"istp-vectors": self.istp_fixture, "rts-rounding": self.rounding},
        )

    def test_nb_samples_is_selected_with_other_rx_checks(self):
        with patch.object(probe, "REPORT_CATALOG", self.stock_catalog):
            rows = probe.load_report_catalog()
        self.ts.return_value = None  # Test catalog routing, not stock report contents.
        with patch.object(
            probe,
            "load_report_catalog",
            return_value=[row for row in rows if row.group == "rx"],
        ):
            probe.check(Path(__file__), groups="io")
        self.ts.assert_not_called()

        expected = [row.expected for row in rows if row.group == "rx"]
        self.assertIn(NB_SAMPLES_REPORT, expected)
        self.use_rx_ssb_fixtures()
        rx_tables = dict(RX_SSB_TABLES)
        for address, size in probe.TANGENT_CINIT_TABLES:
            rx_tables[address] = bytes(size)
        for source, (group, specs) in probe.PREFIX_REPORT_SPECS.items():
            if group == "rx":
                for kind, address, size in specs:
                    if kind == "cinit":
                        rx_tables[address] = bytes(size)
        self.coefficient_tables.side_effect = None
        self.coefficient_tables.return_value = rx_tables
        self.read_decoded.return_value = bytes(0x20000)

        dispatched = {}
        for report in expected:
            if report.source in self.rx_ssb_reports:
                continue
            prefix_spec = probe.PREFIX_REPORT_SPECS.get(report.source)
            if prefix_spec is not None:
                prefix_len = sum(size for _, _, size in prefix_spec[1])
                raw = bytes(report.size - prefix_len)
                dispatched[report.source] = bytes(prefix_len) + raw
            else:
                raw = self.rx_control_fixtures.get(report.source, bytes(report.size))
                dispatched[report.source] = raw
            self.extra[report.source] = lambda path, payload=raw: path.write_bytes(
                payload
            )
        self.assertLessEqual(
            {"rx-fm-phase", "rx-high-cut", "nb-setup"}, dispatched.keys()
        )
        with patch.object(probe, "load_report_catalog", return_value=rows):
            probe.check(Path(__file__), groups="rx")
        self.ts.assert_called_once_with(expected, dispatched | self.rx_ssb_reports)

    def test_batch2_rom_prefix_and_tangent_tables_validate_before_dispatch(self):
        # Verify ROM prefixing (fft, nb-setup) and 20-byte tangent prefix checking (rts-tangent, apf-linked).
        fft_row = next(r for r in BATCH2_CATALOG_REPORTS if r.expected.source == "fft")
        self.use_stock_catalog_rows(fft_row.expected)
        fft_prefix = self.fft_fixture[:6144]
        fft_raw = self.fft_fixture[6144:]
        self.extra["fft"] = lambda path: path.write_bytes(fft_raw)
        self.read_decoded.return_value = bytes(0x1D090)
        with self.assertRaisesRegex(ValueError, "missing or malformed fft ROM table"):
            probe.check(Path(__file__), groups="core")
        self.ts.assert_not_called()

        image = bytearray(0x20000)
        image[0x1E090 : 0x1E090 + 2048] = fft_prefix[:2048]
        image[0x1D090 : 0x1D090 + 4096] = fft_prefix[2048:6144]
        self.read_decoded.return_value = bytes(image)
        probe.check(Path(__file__), groups="core")
        self.ts.assert_called_once_with([fft_row.expected], {"fft": self.fft_fixture})
        self.ts.reset_mock()

        # Verify tangent 20-byte prefix validation on rts-tangent and apf-linked.
        for source, fixture in (
            ("rts-tangent", self.rts_tangent_fixture),
            ("apf-linked", self.apf_linked_fixture),
        ):
            with self.subTest(source=source):
                self.use_rx_ssb_fixtures()
                row = probe.CatalogReport(
                    "rx",
                    "check",
                    dsp_transport.ExpectedReport(source, len(fixture), {}),
                )
                rx_rows = [
                    *(
                        probe.CatalogReport("rx", "check", r)
                        for r in RX_SSB_STOCK_REPORTS
                    ),
                    row,
                ]
                self.extra = {source: lambda path, data=fixture: path.write_bytes(data)}
                tables = dict(RX_SSB_TABLES)
                cursor = 0
                for address, size in probe.TANGENT_CINIT_TABLES:
                    tables[address] = fixture[cursor : cursor + size]
                    cursor += size
                self.coefficient_tables.side_effect = None
                self.coefficient_tables.return_value = tables | {
                    0x11833400: bytes([fixture[0] ^ 1]) + fixture[1:4]
                }
                with (
                    patch.object(probe, "load_report_catalog", return_value=rx_rows),
                    self.assertRaisesRegex(
                        ValueError, f"{source} inputs do not match decoded tables"
                    ),
                ):
                    probe.check(Path(__file__), groups="rx")
                self.ts.assert_not_called()

    def test_rx_frames_is_required_only_in_rx_and_checks_size_before_dispatch(self):
        self.catalog.write_bytes(self.stock_catalog.read_bytes())
        (row,) = (
            row
            for row in probe.load_report_catalog()
            if row.expected.source == "rx-frames"
        )
        self.assertEqual((row.group, row.route), ("rx", "check"))
        self.use_stock_catalog_rows(row.expected, *RX_SSB_STOCK_REPORTS)
        self.use_rx_ssb_fixtures()
        probe.check(Path(__file__), groups="io")
        with self.assertRaisesRegex(RuntimeError, "missing report"):
            probe.check(Path(__file__), groups="rx")
        self.extra["rx-frames"] = Path.touch
        with self.assertRaisesRegex(RuntimeError, "Unexpected DSP report size"):
            probe.check(Path(__file__), groups="rx")
        self.ts.assert_not_called()

    def test_future_report_is_discovered_in_its_group_and_checked_by_name(self):
        self.write_catalog(GAIN_MATH_ROW + FUTURE_ROW)
        self.gain = self.gain_fixture
        probe.check(Path(__file__), groups="tx")
        self.ts.assert_called_once_with([GAIN_MATH_REPORT], {"gain-math": self.gain})
        self.ts.reset_mock()
        self.extra[FUTURE] = lambda path: path.write_bytes(b"\x03")
        code = self.temp / "code"
        code.mkdir()
        shutil.copyfile(
            probe.ROOT / "tools/dsp/checker-batch.ts", code / "checker-batch.ts"
        )
        shutil.copyfile(
            probe.ROOT / "tests/dsp/scaling-checkers.ts", code / "scaling-checkers.ts"
        )
        (code / "main.ts").write_text(
            'import { serveChecker } from "./checker-batch.ts";\n'
            'import { registrations } from "./scaling-checkers.ts";\n'
            "serveChecker(import.meta.dirname, registrations);\n",
            encoding="utf-8",
        )
        with patch.object(dsp_transport, "_CODE", code):
            probe.check(Path(__file__), groups="io")
            self.ts.assert_called_once_with(
                [dsp_transport.ExpectedReport(FUTURE, 1, {"trial": 4})],
                {FUTURE: b"\x03"},
            )
            self.write_catalog(
                GAIN_MATH_ROW + FUTURE_ROW.replace("trial = 4", "trial = 5")
            )
            with self.assertRaisesRegex(RuntimeError, "^DSP report check failed$"):
                probe.check(Path(__file__), groups="io")

    def test_catalog_rejects_bad_names_shards_collisions_routes_sizes_and_counts(self):
        ramps = '[ramps]\ngroup = "core"\nroute = "check"\nbytes = 40956\ncounts = { syntheticBlocks = 0, stockBlocks = 312 }\n'
        for bad in (
            ramps.replace('"core"', '"tx"'),
            ramps.replace('"check"', '"shadow"'),
            ramps.replace("40956", "396"),
            FUTURE_ROW.replace(FUTURE, '"../escaped"'),
            FUTURE_ROW.replace(FUTURE, '"/escaped"'),
            FUTURE_ROW.replace(FUTURE, "fir-steps"),
            FUTURE_ROW.replace(FUTURE, "baseband")
            .replace('"io"', '"core"')
            .replace("bytes = 1", "bytes = 15304"),
            FUTURE_ROW.replace(FUTURE, "baseband")
            .replace('"io"', '"tx"')
            .replace("bytes = 1", "bytes = 80"),
            FUTURE_ROW.replace(FUTURE, "commands")
            .replace('"io"', '"core"')
            .replace("bytes = 1", "bytes = 128"),
            FUTURE_ROW.replace('"io"', '"not-a-group"'),
            FUTURE_ROW.replace('"check"', '"shadow"'),
            FUTURE_ROW.replace('"check"', '"ignored"'),
            FUTURE_ROW.replace("bytes = 1", "bytes = true"),
            FUTURE_ROW.replace("bytes = 1", "bytes = 4194305"),
            FUTURE_ROW.replace("trial = 4", "trial = -1"),
            FUTURE_ROW.replace("trial = 4", "trial = false"),
            FUTURE_ROW + FUTURE_ROW,
            FUTURE_ROW + 'path = "different"\n',
            SHADOW_ROW,
        ):
            with self.subTest(bad=bad):
                self.write_catalog(bad)
                with self.assertRaisesRegex(
                    RuntimeError, "^Invalid DSP report catalog$"
                ):
                    probe.check(Path(__file__), groups="tx")
        self.run_probe.assert_not_called()

    def test_missing_stock_catalog_report_fails_its_group(self):
        self.catalog.write_bytes(self.stock_catalog.read_bytes())
        reports = probe.load_report_catalog()
        for group in probe.PROBE_GROUPS:
            sources = {
                report.expected.source
                for report in reports
                if report.group == group and report.route == "check"
            }
            for missing in sorted(sources):
                with self.subTest(group=group, missing=missing):
                    self.omit = {missing}
                    self.gain = self.compression = self.nco = b""
                    self.io_reports = dict.fromkeys(self.io_fixtures, b"")
                    self.extra = dict.fromkeys(
                        sources
                        - {missing, "gain-math", "tx-compression", "nco-math"}
                        - self.io_reports.keys(),
                        Path.touch,
                    )
                    with self.assertRaisesRegex(RuntimeError, "missing report"):
                        probe.check(Path(__file__), groups=group)
        self.ts.assert_not_called()

    def test_report_inventory_and_size_fail_before_dispatch(self):
        self.write_catalog(GAIN_MATH_ROW + FUTURE_ROW)
        self.gain = self.gain_fixture
        target = self.temp / "outside-report"
        target.write_bytes(b"\x03")
        for group, produce, message in (
            ("io", None, "missing report"),
            (
                "tx",
                lambda path: path.write_bytes(b"\x03"),
                "Unexpected DSP report output",
            ),
            ("io", lambda path: path.symlink_to(target), "Invalid DSP report file"),
            ("io", lambda path: path.hardlink_to(target), "Invalid DSP report file"),
            ("io", lambda path: path.mkdir(), "Invalid DSP report file"),
            ("io", lambda path: path.write_bytes(b""), "Unexpected DSP report size"),
            (
                "io",
                lambda path: path.write_bytes(b"\x03\x04"),
                "Unexpected DSP report size",
            ),
        ):
            with self.subTest(group=group, message=message):
                self.extra = {FUTURE: produce} if produce else {}
                with self.assertRaisesRegex(RuntimeError, message):
                    probe.check(Path(__file__), groups=group)
        self.ts.assert_not_called()

    def test_cli_hides_headless_failure_argv(self):
        self.run_probe.side_effect = subprocess.CalledProcessError(
            1, ["headless", str(self.temp)]
        )
        with (
            patch.object(
                probe.sys,
                "argv",
                ["probe", __file__, "--groups", "tx", "--check-ts-shadow"],
            ),
            contextlib.redirect_stderr(io.StringIO()) as err,
            self.assertRaises(SystemExit) as exit_status,
        ):
            probe.main()
        self.assertEqual(exit_status.exception.code, 2)
        self.assertIn("DSP probe file access or subprocess failed", err.getvalue())
        self.assertNotIn(str(self.temp), err.getvalue())
