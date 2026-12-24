"""Check isolated C674x ISTP vectors, startup interrupts, UART, SPI, audio DMA, codec, ePWM1 and timer routines, command mask, CW ramps, APF control and samples, RX Contour reset and control, IF noise blanker setup and samples, RX cache, IF width selection, stage loading and CW/RTTY/DATA builds, frame dispatch, demodulator setup, AM envelopes, FM phase and AF, CTCSS reset and detection, CW zero-beat, SSB quadrature, TX processor and compression, EQ, CW carrier, TX AM, TX FM pre-emphasis, CTCSS and modulation, FFT and memory helpers, AF and RX cut initialization, RX Low-Cut control and samples, FIR steps, NCO math, gain math, RTS cosine, tangent, rounding and software division.

Optional private check: mise exec -- python -m tools.check_dsp_execution /path/to/AH065_V0205.bin
"""

import argparse
import concurrent.futures
import hashlib
import os
import re
import stat
import struct
import subprocess
import sys
import tempfile
import time
import tomllib
from pathlib import Path
from typing import NamedTuple

from ft891study import dsp_cinit, ghidraproject, localfiles, stock
from tools.dsp_transport import ExpectedReport, check_reports

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "tests" / "ghidra"
REPORT_CATALOG = ROOT / "data" / "dsp-reports.toml"
UART_WRITE_MASK_BYTES = 128
MAX_CATALOG_REPORT_BYTES = 4 * 1024 * 1024


def coefficient_tables(decoded):
    """Select the private .cinit payloads by destination, not file offset."""
    records = dsp_cinit.parse_cinit(decoded[0x17400:0x1AA0C])
    return {record.address: record.data for record in records}


def cw_cosine_table_bytes(decoded):
    """Resolve the original CW curve by .cinit destination, not file offset."""
    for record in dsp_cinit.parse_cinit(decoded[0x17400:0x1AA0C]):
        if record.address == 0x11831AA0 and len(record.data) == 396:
            return record.data
    raise ValueError("Missing CW cosine table")


def model_mask(work):
    from ft891study.simbuild import compile_rust_probe

    exe = work / "dsp-write-model"
    compile_rust_probe(SCRIPTS / "dsp_write_model.rs", exe)
    return subprocess.check_output([exe])


def compare_masks(actual, model):
    for mask in (actual, model):
        if len(mask) != UART_WRITE_MASK_BYTES or not set(mask) <= {0, 1}:
            raise ValueError("expected 128 binary write enables")
    differences = sum(a != b for a, b in zip(actual, model, strict=True))
    if differences:
        raise ValueError(f"{differences}/128 write enables differ")
    return sum(actual)


PROBE_GROUPS = ("core", "rx", "io", "tx")

GROUP_OUTPUTS = dict.fromkeys(PROBE_GROUPS, ())


class CinitReportTable(NamedTuple):
    group: str
    address: int
    size: int


# These probe files contain only records. Prefix their decoded table in memory.
CINIT_REPORT_TABLES = {
    "ramps": CinitReportTable("core", 0x11831AA0, 396),
    "tx-processor": CinitReportTable("tx", 0x11832BA8, 202),
    "tx-eq": CinitReportTable("tx", 0x118327D0, 324),
    "tx-input": CinitReportTable("tx", 0x11831AA0, 396),
}

PASSBAND_CINIT_SPECS = (
    ("cinit", 0x11831600, 96),
    ("cinit", 0x11831660, 64),
    ("cinit", 0x118316A0, 96),
    ("cinit", 0x11831700, 64),
    ("cinit", 0x11831740, 108),
    ("cinit", 0x118317B0, 72),
    ("cinit", 0x118317F8, 108),
    ("cinit", 0x11831868, 72),
    ("cinit", 0x118318B0, 132),
    ("cinit", 0x11831938, 88),
    ("cinit", 0x11831990, 48),
    ("cinit", 0x118319C0, 32),
    ("cinit", 0x118319E0, 48),
    ("cinit", 0x11831A10, 32),
)

# Multi-table and ROM-backed reports whose decoded tables are prefixed in memory.
PREFIX_REPORT_SPECS = {
    "baseband": (
        "tx",
        (
            ("cinit", 0x11833268, 48),
            ("cinit", 0x11833298, 32),
        ),
    ),
    "fft": (
        "core",
        (
            ("rom", 0x1181E090, 2048),
            ("rom", 0x1181D090, 4096),
        ),
    ),
    "rx-fm-af": (
        "rx",
        (
            ("cinit", 0x1182E4F0, 48),
            ("cinit", 0x1182E520, 32),
            ("cinit", 0x11832720, 12),
            ("cinit", 0x11832730, 8),
            ("cinit", 0x11832740, 12),
            ("cinit", 0x11832750, 8),
            ("cinit", 0x11832760, 12),
            ("cinit", 0x11832770, 8),
            ("cinit", 0x11832780, 36),
            ("cinit", 0x118327A8, 24),
        ),
    ),
    "ctcss": (
        "rx",
        (
            ("rom", 0x1181E960, 100),
            ("rom", 0x1181D090, 4096),
        ),
    ),
    "cw-zerobeat": (
        "rx",
        (
            ("cinit", 0x11832E38, 72),
            ("cinit", 0x11832E80, 48),
            ("rom", 0x1181E090, 2048),
        ),
    ),
    "rx-if-width": (
        "rx",
        (
            ("cinit", 0x1182D038, 84),
            ("cinit", 0x1182CFE0, 84),
            ("cinit", 0x1182DA08, 8),
            ("cinit", 0x1182DA10, 16),
            ("cinit", 0x1182DA20, 16),
            ("cinit", 0x1182DB68, 6),
            ("cinit", 0x1182DB70, 12),
            ("cinit", 0x1182DB80, 12),
            ("cinit", 0x1182D6A0, 104),
            ("cinit", 0x1182D7C8, 68),
            ("cinit", 0x1182D888, 68),
            ("cinit", 0x1182D948, 68),
        ),
    ),
    "rx-if-stages": (
        "rx",
        (
            ("cinit", 0x1182D090, 84),
            ("cinit", 0x1182D0E8, 84),
            ("cinit", 0x1182D270, 84),
            ("cinit", 0x1182D218, 84),
            ("cinit", 0x1182D448, 56),
            ("cinit", 0x1182D608, 56),
            ("cinit", 0x1182DA30, 36),
            ("cinit", 0x1182DA90, 36),
        ),
    ),
    "rx-if-cw-data": (
        "rx",
        (
            ("cinit", 0x1182D140, 68),
            ("cinit", 0x1182D188, 68),
            ("cinit", 0x1182D1D0, 68),
            ("cinit", 0x1182D2C8, 84),
            ("cinit", 0x1182D320, 104),
            ("cinit", 0x1182D4E0, 104),
            ("cinit", 0x1182D448, 56),
            ("cinit", 0x1182D608, 56),
        ),
    ),
    "nb-setup": (
        "rx",
        (
            ("rom", 0x1181EAD8, 44),
            ("rom", 0x1181EB28, 16),
            ("rom", 0x1181EB38, 16),
            ("rom", 0x1181EB48, 8),
            ("rom", 0x1181EB50, 8),
        ),
    ),
    "soft-division": (
        "rx",
        (("cinit", 0x11833440, 8),),
    ),
    "fir-steps": (
        "io",
        (
            ("cinit", 0x11831150, 144),
            ("cinit", 0x1182C350, 364),
        ),
    ),
    "cascades": ("io", PASSBAND_CINIT_SPECS),
    "live": ("io", PASSBAND_CINIT_SPECS),
}
TANGENT_CINIT_TABLES = (
    (0x11833400, 4),
    (0x11833408, 8),
    (0x11833440, 8),
)


class CatalogReport(NamedTuple):
    group: str
    route: str
    expected: ExpectedReport


RX_SSB_FRAME_PREFIX = "rx-ssb-"
RX_SSB_TABLE_LABEL = "rx-ssb-quadrature"
RX_SSB_CINIT_TABLES = (
    (0x118331A8, 16),
    (0x118331B8, 16),
    (0x11833268, 48),
    (0x11833298, 32),
)
RX_SSB_ORDINAL = struct.Struct("<I")
# Require all 52 windows in producer order, including the byte-identical slot
# pairs, independently of the loaded catalog and file inventory.
RX_SSB_REPORTS = tuple(
    CatalogReport(
        "rx",
        "check",
        ExpectedReport(
            f"{RX_SSB_FRAME_PREFIX}{seed:08x}-{slot:04x}-{start:02d}-{end:02d}",
            size,
            {"syntheticWindows": 0, "stockWindows": end - start},
        ),
    )
    for seed in (0, 0x5A5A5A5A)
    for slot in (0x0032, 0xAB57)
    for start, end, size in ((0, 8, 706440), (8, 13, 441851))
)


def require_rx_ssb_catalog(catalog, selected_groups):
    frames = tuple(
        row for row in catalog if row.expected.source.startswith(RX_SSB_FRAME_PREFIX)
    )
    if "rx" not in selected_groups and not frames:
        return
    if frames != RX_SSB_REPORTS or any(
        tuple(row.expected.counts) != ("syntheticWindows", "stockWindows")
        for row in frames
    ):
        raise RuntimeError("Invalid RX SSB report catalog")


def load_report_catalog():
    legacy = {
        source: group for group, names in GROUP_OUTPUTS.items() for source in names
    }
    try:
        with REPORT_CATALOG.open("rb") as stream:
            rows = tomllib.load(stream)
        reports = []
        for source, row in rows.items():
            if (
                not re.fullmatch(r"[a-z][a-z0-9-]{0,31}", source)
                or not isinstance(row, dict)
                or row.keys() != {"group", "route", "bytes", "counts"}
            ):
                raise ValueError
            group, route, size, counts = (
                row[key] for key in ("group", "route", "bytes", "counts")
            )
            reference = CINIT_REPORT_TABLES.get(source)
            prefix_spec = PREFIX_REPORT_SPECS.get(source)
            prefix_size = reference.size if reference else 0
            if source == "commands":
                prefix_size = UART_WRITE_MASK_BYTES
            elif prefix_spec is not None:
                prefix_size = sum(part_size for _, _, part_size in prefix_spec[1])
            if (
                group not in PROBE_GROUPS
                or route not in ("check", "shadow")
                or (route == "check" and source in legacy)
                or (route == "shadow" and legacy.get(source) != group)
                or (reference is not None and group != reference.group)
                or (prefix_spec is not None and group != prefix_spec[0])
                or type(size) is not int
                or not prefix_size < size <= MAX_CATALOG_REPORT_BYTES
                or not isinstance(counts, dict)
                or any(
                    not re.fullmatch(r"[a-z][a-zA-Z0-9]*", key)
                    or type(value) is not int
                    or not 0 <= value < 2**53
                    for key, value in counts.items()
                )
            ):
                raise ValueError
            reports.append(
                CatalogReport(group, route, ExpectedReport(source, size, counts))
            )
        return reports
    except OSError, ValueError:
        raise RuntimeError("Invalid DSP report catalog") from None


def require_report_inventory(work, expected):
    # Keep project and log files outside the report directory.
    try:
        if not stat.S_ISDIR(work.lstat().st_mode):
            raise RuntimeError("Invalid DSP report directory")
        outputs = {path.name: path.lstat() for path in work.iterdir()}
    except OSError:
        raise RuntimeError("Could not inspect DSP report inventory") from None
    if expected - outputs.keys():
        raise RuntimeError(
            "Ghidra did not complete the isolated DSP schedule (missing report)"
        )
    if outputs.keys() - expected:
        raise RuntimeError("Unexpected DSP report output")
    if any(
        not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
        for info in outputs.values()
    ):
        raise RuntimeError("Invalid DSP report file")


def read_catalog_report(path, size):
    with path.open("rb") as stream:
        data = stream.read(size + 1)
    if len(data) != size:
        raise RuntimeError("Unexpected DSP report size")
    return data


def check_tx_ssb_coefficients(report, tables):
    """Compare the report prefix with the independently decoded .cinit payloads."""
    if report[:108] != tables.get(0x11832A38) or report[108:180] != tables.get(
        0x11832AA8
    ):
        raise ValueError("TX SSB coefficients do not match decoded tables")


def check_tx_fm_subtone_tables(report, decoded, tables):
    """Check the prefix against the decoded .cinit records and verified image."""
    coefficients = bytearray()
    for address, size in (
        (0x118331C8, 12),
        (0x118331D8, 8),
        (0x118331E8, 12),
        (0x118331F8, 8),
    ):
        payload = tables.get(address, b"")
        if len(payload) != size:
            raise ValueError("missing or malformed TX FM pre-emphasis coefficients")
        coefficients.extend(payload)
    start = 0x1181E894 - 0x11800000
    lookup = decoded[start : start + 200]
    if len(lookup) != 200:
        raise ValueError("short TX FM subtone table")
    if report[:40] != coefficients or report[40:240] != lookup:
        raise ValueError("TX FM subtone tables do not match the decoded image")


def require_cinit_table(tables, source, address, size):
    payload = tables.get(address, b"")
    if len(payload) != size:
        raise ValueError(f"missing or malformed {source} .cinit table")
    return payload


def require_rom_slice(decoded, source, address, size):
    start = address - 0x11800000
    payload = decoded[start : start + size]
    if len(payload) != size:
        raise ValueError(f"missing or malformed {source} ROM table")
    return payload


def check_tangent_tables(report, tables, source):
    """Compare the 20-byte tangent/division prefix with decoded .cinit tables."""
    expected = b"".join(
        require_cinit_table(tables, source, address, size)
        for address, size in TANGENT_CINIT_TABLES
    )
    if report[: len(expected)] != expected:
        raise ValueError(f"{source} inputs do not match decoded tables")


def require_rx_ssb_prefixes(reports, tables):
    """Check frame order and compare every coefficient prefix with decoded .cinit."""
    coefficients = b"".join(
        require_cinit_table(tables, RX_SSB_TABLE_LABEL, address, size)
        for address, size in RX_SSB_CINIT_TABLES
    )
    offset = RX_SSB_ORDINAL.size
    prefix_size = offset + len(coefficients)
    for ordinal, row in enumerate(RX_SSB_REPORTS):
        source = row.expected.source
        frame = reports[source]
        if frame[:offset] != RX_SSB_ORDINAL.pack(ordinal):
            raise ValueError(f"{source} has an unexpected RX SSB frame ordinal")
        if frame[offset:prefix_size] != coefficients:
            raise ValueError(
                f"{source} RX SSB coefficients do not match decoded tables"
            )


def print_qualification_table_fingerprints(tables, selected):
    """Emit only the .cinit digests used as TypeScript qualification evidence."""
    evidence = []
    seen = set()
    for group, source, address, size in (
        *(
            (ref.group, source, ref.address, ref.size)
            for source, ref in CINIT_REPORT_TABLES.items()
        ),
        *(
            ("rx", RX_SSB_TABLE_LABEL, address, size)
            for address, size in RX_SSB_CINIT_TABLES
        ),
    ):
        if group not in selected or (address, size) in seen:
            continue
        payload = require_cinit_table(tables, source, address, size)
        seen.add((address, size))
        evidence.append(
            f"DSP 02-05 .cinit {source} {address:#010x} ({size} bytes) "
            f"SHA-256: {hashlib.sha256(payload).hexdigest()}"
        )
    for line in evidence:
        print(line)


def parse_jobs(raw):
    """Parse ``--jobs`` (positive integer or ``auto``; default 1)."""
    if raw is None:
        return 1
    if isinstance(raw, int):
        if isinstance(raw, bool) or raw < 1:
            raise ValueError(
                f"--jobs must be a positive integer or 'auto', got {raw!r}"
            )
        return raw
    text = str(raw).strip().lower()
    if not text:
        return 1
    if text == "auto":
        return max(1, os.cpu_count() or 1)
    try:
        value = int(text)
    except ValueError as exc:
        raise ValueError(
            f"--jobs must be a positive integer or 'auto', got {raw!r}"
        ) from exc
    if value < 1:
        raise ValueError(f"--jobs must be >= 1, got {raw!r}")
    return value


def parse_groups(raw):
    """Parse ``--groups`` (``all`` or comma-separated subset of PROBE_GROUPS)."""
    if raw is None:
        return PROBE_GROUPS
    if isinstance(raw, (list, tuple, set, frozenset)):
        tokens = [str(item).strip().lower() for item in raw]
    else:
        text = str(raw).strip().lower()
        if not text or text == "all":
            return PROBE_GROUPS
        tokens = [part.strip() for part in text.split(",")]
    if not tokens or any(not tok for tok in tokens):
        raise ValueError(
            f"--groups must be 'all' or a comma-separated list from {PROBE_GROUPS}, got {raw!r}"
        )
    unknown = [tok for tok in tokens if tok not in GROUP_OUTPUTS]
    if unknown:
        raise ValueError(
            f"unknown --groups value(s) {unknown!r}; expected subset of {PROBE_GROUPS}"
        )
    wanted = set(tokens)
    return tuple(group for group in PROBE_GROUPS if group in wanted)


def check_full_spi_report(path):
    """Validate the optional ~8 MiB continuous SPI1 report via tools/dsp/spi.ts."""
    python = Path(sys.base_prefix).resolve().parent
    if python.name != "python" or python.parent.name != "installs":
        raise RuntimeError("DSP report check failed")
    node = python.parent / "node/24.24.0/bin/node"
    script = (
        'import { readFileSync } from "node:fs";'
        'import { checkSpi } from "./tools/dsp/spi.ts";'
        "checkSpi(readFileSync(process.argv[1]), true);"
    )
    subprocess.run(
        [node, "--experimental-strip-types", "--input-type=module", "-e", script, path],
        cwd=ROOT,
        check=True,
    )


def check(image, *, full_spi=False, jobs=1, groups="all", check_ts_shadow=False):
    jobs = parse_jobs(jobs)
    selected_groups = parse_groups(groups)
    catalog = load_report_catalog()
    require_rx_ssb_catalog(catalog, selected_groups)
    catalog = [
        report
        for report in catalog
        if report.group in selected_groups
        and (report.route == "check" or check_ts_shadow)
        and not (full_spi and report.expected.source == "spi")
    ]
    image = image.resolve(strict=True)
    # The script also verifies the BinaryLoader digest against these checked bytes.
    decoded = stock.read_decoded(image, "DSP")
    digest = hashlib.sha256(decoded).hexdigest()
    temp = localfiles.private_parent(Path(tempfile.gettempdir()))
    with tempfile.TemporaryDirectory(prefix="ft891-dsp-", dir=temp) as tmp:
        workspace = Path(tmp)
        snapshot_dir = workspace / "import"
        snapshot_dir.mkdir(mode=0o700)
        # Keep the BinaryLoader name, but import only the authenticated bytes.
        snapshot = snapshot_dir / image.name
        snapshot.write_bytes(decoded)
        snapshot.chmod(0o400)
        work = workspace / "reports"
        work.mkdir(mode=0o700)
        result = work / "result"
        commands = work / "commands"
        interrupts = work / "interrupts"
        # The catalog validates timers, meters and spi; Java still writes them via args[4..6].
        timers = work / "timers"
        meters = work / "meters"
        spi = work / "spi"
        # The catalog validates codec, mcasp and startup; Java still writes
        # them via args[8], args[9] and args[11], respectively.
        codec = work / "codec"
        mcasp = work / "mcasp"
        dma = work / "dma"
        startup = work / "startup"
        blocks = work / "blocks"
        # Java writes raw records for the table-prefixed reports; the catalog
        # pins their framed sizes and the runner adds the decoded tables.
        ramps = work / "ramps"
        switches = work / "switches"
        filters = work / "filters"
        runs = work / "runs"
        cascades = work / "cascades"
        live = work / "live"
        mod_resets = work / "mod-resets"
        dispatch = work / "mod-dispatch"
        baseband = work / "baseband"
        tx_input = work / "tx-input"
        audio_out = work / "audio-out"
        # The catalog validates DVS reports; Java still needs their positional paths.
        voice = work / "voice"
        rx_resets = work / "rx-resets"
        erases = work / "erases"
        recordings = work / "recordings"
        playback = work / "playback"
        notches = work / "notches"
        # The catalog validates these three reports; Java still writes them
        # via args[30], args[31] and args[32], respectively.
        epwm = work / "epwm"
        epwm_output = work / "epwm-output"
        epwm_timebase = work / "epwm-timebase"
        agc = work / "agc"
        tx_voice = work / "tx-voice"
        tx_processor = work / "tx-processor"
        tx_eq = work / "tx-eq"
        gain_math = work / "gain-math"
        # The catalog validates this report; Java still writes it via args[38].
        tx_compression = work / "tx-compression"
        apf = work / "apf"
        soft_division = work / "soft-division"
        settings = ghidraproject.settings_for("DSP", "02-05")
        headless = ghidraproject.headless()
        script_args = [
            digest,
            result,
            commands,
            interrupts,
            timers,
            meters,
            spi,
            str(full_spi).lower(),
            codec,
            mcasp,
            dma,
            startup,
            blocks,
            ramps,
            switches,
            filters,
            runs,
            cascades,
            live,
            mod_resets,
            dispatch,
            baseband,
            tx_input,
            audio_out,
            voice,
            rx_resets,
            erases,
            recordings,
            playback,
            notches,
            epwm,
            epwm_output,
            epwm_timebase,
            agc,
            tx_voice,
            tx_processor,
            tx_eq,
            gain_math,
            tx_compression,
            apf,
            soft_division,
        ]

        def run_group(group_arg):
            if group_arg == "all":
                proj_dir = workspace
                xdg_dir = workspace
                proj_name = "DspProbe"
            else:
                safe = group_arg.replace(",", "-")
                proj_dir = workspace / f"ghidra-{safe}"
                xdg_dir = workspace / f"xdg-{safe}"
                proj_dir.mkdir(mode=0o700)
                xdg_dir.mkdir(mode=0o700)
                proj_name = f"DspProbe-{safe}"
            env = {
                **os.environ,
                "XDG_CONFIG_HOME": str(xdg_dir),
                "XDG_CACHE_HOME": str(xdg_dir),
            }
            t0 = time.monotonic()
            # Headless -readOnly discards the import after scripts run; the
            # probe can still modify its Program in memory.
            subprocess.run(
                [
                    headless,
                    proj_dir,
                    proj_name,
                    "-import",
                    snapshot,
                    "-loader",
                    "BinaryLoader",
                    "-loader-baseAddr",
                    hex(settings.image_base),
                    "-processor",
                    settings.language,
                    "-noanalysis",
                    "-readOnly",
                    "-log",
                    proj_dir / "headless.log",
                    "-scriptlog",
                    proj_dir / "script.log",
                    "-scriptPath",
                    SCRIPTS,
                    "-postScript",
                    "C674xProbe.java",
                    *script_args,
                    group_arg,
                    "-deleteProject",
                ],
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.STDOUT,
                timeout=3600 if full_spi else 1200,
                check=True,
            )
            return group_arg, time.monotonic() - t0

        if jobs > 1 and len(selected_groups) > 1:
            workers = min(jobs, len(selected_groups))
            t_all = time.monotonic()
            with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
                for grp, elapsed in pool.map(run_group, selected_groups):
                    print(
                        f"[dsp-probe] group={grp} elapsed={elapsed:.1f}s",
                        file=sys.stderr,
                        flush=True,
                    )
            print(
                f"[dsp-probe] {len(selected_groups)} groups finished in {time.monotonic() - t_all:.1f}s ({workers} workers)",
                file=sys.stderr,
                flush=True,
            )
        else:
            arg = (
                "all" if selected_groups == PROBE_GROUPS else ",".join(selected_groups)
            )
            grp, elapsed = run_group(arg)
            if arg != "all":
                print(
                    f"[dsp-probe] group={grp} elapsed={elapsed:.1f}s",
                    file=sys.stderr,
                    flush=True,
                )
        # Headless may return zero after a script exception.
        expected_inventory = {
            name for group in selected_groups for name in GROUP_OUTPUTS[group]
        } | {report.expected.source for report in catalog}
        if full_spi and "core" in selected_groups:
            expected_inventory.add("spi")
        require_report_inventory(work, expected_inventory)

        selected = set(selected_groups)
        tables = coefficient_tables(decoded)
        reports = {}

        if "core" in selected and full_spi:
            check_full_spi_report(spi)

        for report in catalog:
            if report.route != "check":
                continue
            source, framed_size, _ = report.expected
            prefix_spec = PREFIX_REPORT_SPECS.get(source)
            if prefix_spec is not None:
                prefix = b"".join(
                    require_cinit_table(tables, source, address, size)
                    if kind == "cinit"
                    else require_rom_slice(decoded, source, address, size)
                    for kind, address, size in prefix_spec[1]
                )
                raw = read_catalog_report(work / source, framed_size - len(prefix))
                reports[source] = prefix + raw
                continue
            reference = CINIT_REPORT_TABLES.get(source)
            if reference is None:
                file_size = framed_size
                if source == "commands":
                    file_size -= UART_WRITE_MASK_BYTES
                reports[source] = read_catalog_report(work / source, file_size)
                continue
            table = require_cinit_table(
                tables, source, reference.address, reference.size
            )
            file_size = framed_size - reference.size
            raw = read_catalog_report(work / source, file_size)
            if source == "tx-input" and table != cw_cosine_table_bytes(decoded):
                raise ValueError(
                    "TX input .cinit table does not match the decoded curve"
                )
            reports[source] = table + raw

        if "rx" in selected:
            require_rx_ssb_prefixes(reports, tables)
            for source in ("rts-tangent", "apf-linked"):
                if source in reports:
                    check_tangent_tables(reports[source], tables, source)

        enabled = None
        write_mask = None
        if "result" in reports:
            write_mask = reports["result"][:UART_WRITE_MASK_BYTES]
            enabled = compare_masks(write_mask, model_mask(workspace))
        if "commands" in reports:
            if write_mask is None:
                raise RuntimeError("UART0 write-enable mask unavailable")
            raw = reports["commands"]
            reports["commands"] = write_mask + raw
        if "tx-ssb" in reports:
            check_tx_ssb_coefficients(reports["tx-ssb"], tables)
        if "tx-fm-subtone" in reports:
            check_tx_fm_subtone_tables(reports["tx-fm-subtone"], decoded, tables)
        if catalog or reports:
            check_reports([report.expected for report in catalog], reports)
        print_qualification_table_fingerprints(tables, selected)
        return enabled


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("decoded_image", type=Path)
    cli.add_argument(
        "--full-spi",
        action="store_true",
        help="run both 10,001-sample phases without advancing the counter (several minutes)",
    )
    cli.add_argument(
        "-j",
        "--jobs",
        default="1",
        help="parallel Ghidra probe groups (positive integer or 'auto', default: 1)",
    )
    cli.add_argument(
        "--groups",
        default="all",
        help="comma-separated probe groups to run (core,rx,io,tx or 'all', default: all)",
    )
    cli.add_argument(
        "--check-ts-shadow",
        action="store_true",
        help="also require TypeScript shadow validation for the selected probe groups (stock CI pilot)",
    )
    args = cli.parse_args()
    try:
        selected = set(parse_groups(args.groups))
        enabled = check(
            args.decoded_image,
            full_spi=args.full_spi,
            jobs=args.jobs,
            groups=args.groups,
            check_ts_shadow=args.check_ts_shadow,
        )
    except OSError, subprocess.SubprocessError:
        # Exception text can contain private paths and the complete headless argv.
        cli.error("DSP probe file access or subprocess failed")
    except (ValueError, RuntimeError) as error:
        cli.error(str(error))
    if "core" in selected:
        print(f"DSP 02-05 0x1180ef84: 128/128 write enables match ({enabled} enabled)")
        print(
            "DSP 02-05 0x1180eb20: link gate, 128 writes and polls, mask controls and notifications match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11815d84: isolated ISTP, IER, IFR and CSR results match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11817200/0x1180f1e0: UART0 setup, supplied PSC polls, INT6 routing and port aliases match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11815000: caller GIE writes and links match (8 startup windows, 2 changed callbacks)"
        )
        print(
            "DSP 02-05 0x11802000: all 16 ISTP first transfers and stack saves/restores match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11816f80/0x11816e80/0x118173c0: 120 direct splits and 240 linked "
            "rounding and truncation calls match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11813960: 128 finite cosine calls, including 84 linked "
            "truncations and splits, match (2 seeds)"
        )
    if "rx" in selected:
        print(
            "DSP 02-05 0x11804a84/0x11813440/0x11813460: 256 frame gates and 224 RX dispatch prefixes match "
            "(2 seeds, paired slot 0x52 values)"
        )
        print(
            "DSP 02-05 0x11815600/0x118101a0/0x11815760: 64 linked and 40 isolated RX demod setups match "
            "(2 seeds, paired slot 0x52 values)"
        )
        print(
            "DSP 02-05 0x1181562c/0x11816d60: 20 AM blocks, 1920 fast roots and DC steps, "
            "save/restore and 2 isolated pops match (2 seeds, paired slot 0x52 values on AM)"
        )
        print(
            "DSP 02-05 0x11815784: 52 SSB-path blocks and 208 linked biquads match "
            "(4 phases, 2 seeds, paired slot 0x52 values)"
        )
        print(
            "DSP 02-05 0x11814620/0x11810488: 120 isolated and 68 linked phase calls match "
            "(24 four-pair FM windows, supplied I/Q, 2 seeds)"
        )
        print(
            "DSP 02-05 0x11810510/0x1180ffa0: 11 FM AF blocks, 87 linked 48-word sections, "
            "9 returns and 2 stops at CTCSS detector entry match"
        )
        print(
            "DSP 02-05 0x11810b00/0x11810d38: 22 RX Low-Cut blocks, 11 coefficient recalculations, "
            "24 linked biquads and 7 final bypass copies match (2 seeds)"
        )
        print(
            "DSP 02-05 0x1180fc40/0x1180fca4: 2 CTCSS resets, 2 linked FFTs and 11 supplied spectra "
            "match (separate peak schedule, no tap caller)"
        )
        print(
            "DSP 02-05 0x1180e520/0x1180e560: 2 CW zero-beat resets, 4 blocks (24 linked biquads, "
            "2 linked 512-point FFTs) and 11 supplied spectra match"
        )
    if "core" in selected:
        print(
            "DSP 02-05 0x11814258/0x11814200: 2 linked and 1 isolated PLL setup, 12 delay returns match (supplied status)"
        )
        print(
            "DSP 02-05 0x1180f454: 256 IIR inputs, full RX, 0x52 default/store and queued replies match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11812d68/0x11812ae0: Timer2 setup, link gate and 16 watchdog cases match (2 seeds)"
        )
        print(
            "DSP 02-05 0x118080a8/0x11809f80: 301 S-meter and COMP polls match per seed (supplied log10, 2 seeds)"
        )
    if "tx" in selected:
        print(
            "DSP 02-05 0x11813824/0x11813874: ePWM1 A/B compares match "
            "(1,536 helper calls, 56 duty calls, 8 startup and 128 AGC tail windows)"
        )
        print(
            "DSP 02-05 0x11814f68: ePWM1 output setup matches "
            "(352 helper calls and 8 startup windows, 2 seeds)"
        )
        print(
            "DSP 02-05 0x11814ea0: ePWM1 time base matches "
            "(984 helper calls and 8 startup windows, 2 seeds)"
        )
    if "rx" in selected:
        print(
            "DSP 02-05 0x11811e6c/0x11811d60/0x11811e8c: 12 RX Contour resets, 64 updates and 32 runner "
            "windows match (46 inert coefficient returns, 12 bypasses and 20 stops before the biquad)"
        )
        print(
            "DSP 02-05 0x11808ba0/0x11808a34/0x11808308: IF noise blanker setup and command caches match "
            "(4 history resets, 6 initializations, 104 updates, 2 seeds)"
        )
        print(
            "DSP 02-05 0x11808860/0x11808500: IF noise blanker routing, delay and sample decisions match "
            "(22 runner calls, 2 bypasses, 20 linked 32-sample blocks)"
        )
        print(
            "DSP 02-05 0x11808194/0x11807884/0x11807a48: RX AGC init, reset and command caches match "
            "(4 initializations, 8 resets, 36 update prefixes, supplied power results, 2 seeds)"
        )
    if "core" in selected:
        mode = "continuous" if args.full_spi else "seeded counters"
        print(
            f"DSP 02-05 0x1181306c/0x11812e20: SPI1 setup, INT7, both sample phases and meter gate match ({mode}, 2 seeds)"
        )
    if "io" in selected:
        print(
            "DSP 02-05 0x11812a0c: CS4270 control, seven frames and 19,780 delay increments match (2 seeds + control)"
        )
        print(
            "DSP 02-05 0x1180f810/0x1180f6c0: McASP0 reset and 256 INT8 status pairs match (2 seeds)"
        )
        print(
            "DSP 02-05 0x1180f868/0x11803b98: six EDMA sets and 363 INT5 prefixes match (2 seeds)"
        )
        print(
            "DSP 02-05 0x1180f9c0: McASP0 format, DMA enables and both XSTAT waits match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11803d24: key edges, mute and IF input match over 162 INT5 blocks (2 seeds)"
        )
    if "core" in selected:
        print(
            "DSP 02-05 0x1180c240: CW setup, stable ramps and shape changes match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11816200/0x11816ac0/0x11817040: 12 radix-2 passes, 13 permutations "
            "and 2 buffer clears match (isolated calls, including 512 and 1024 points)"
        )
        print(
            "DSP 02-05 0x11816780/0x11816c20: 96 fills and 86 byte copies match (isolated calls)"
        )
        print(
            "DSP 02-05 0x11817180: 20 aligned word-copy data paths match "
            "(return delayed two cycles, counts of at least 16 bytes)"
        )
    if "io" in selected:
        print(
            "DSP 02-05 0x11803a80: TX/RX switch dispatch and input mute match (2 seeds)"
        )
        print(
            "DSP 02-05 0x1180b840/0x11813450: baseband reset and RX dirty flag match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11815b80: TX reset and SSB/CW oscillator setup match (15 shifts, 2 seeds)"
        )
        print(
            "DSP 02-05 0x11815b94: TX modulator dispatch and setup match (784 calls per seed, 2 seeds)"
        )
    if "tx" in selected:
        print(
            "DSP 02-05 0x1180b8b0: TX baseband 32-to-4 filtering and calls match (10 modes, 2 seeds)"
        )
        print(
            "DSP 02-05 0x11803d24: INT5 TX input, fade and dispatch match (54 blocks per seed, 2 seeds)"
        )
        print(
            "DSP 02-05 0x118042e4: DMA output, bank handoff and DVS repeats match (416 blocks)"
        )
        print(
            "DSP 02-05 0x1180a804: DVS commands, states and UART notifications match "
            "(3,124 parses, 404 INT5 blocks)"
        )
        print(
            "DSP 02-05 0x1180ac34: DVS erase requests and notifications match "
            "(2,560 calls with supplied poll results)"
        )
        print(
            "DSP 02-05 0x1180ab28 and 0x1180aa78: DVS staging and stop replies match "
            "(832 four-sample blocks, 192 final transfers)"
        )
        print(
            "DSP 02-05 0x1180a044/0x11809e00 and 0x1180a544/0x1180a3ac: TX processor setup, "
            "cache and both compression boundaries match (2 seeds, supplied power and division)"
        )
        print(
            "DSP 02-05 0x118111c4/0x118110b0/0x11810f60/0x118112c4: TX EQ reset, cache, "
            "coefficients and in-place sections match (2 seeds, supplied division and cosine)"
        )
        print(
            "DSP 02-05 0x118147e0/0x118148b0/0x11815ef4/0x11815dc0: 120 NCO steps, "
            "108 linked and 184 isolated fast sine/cosine calls match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11816470: 24 CW carrier blocks, 18 linked initializations, "
            "768 oscillator steps and 576 fast cosine calls match (2 seeds)"
        )
        print(
            "DSP 02-05 0x11814980: TX AM routing, DC and cosine steps and five sections match (4 blocks)"
        )
        print(
            "DSP 02-05 0x11812058/0x11816014: TX FM pre-emphasis and CTCSS match "
            "(62 four-word blocks, 224 cosine steps, 124 biquad calls)"
        )
        print(
            "DSP 02-05 0x118120cc: 8 TX FM blocks, 4 deviation updates, 256 oscillator steps "
            "and 249 fast cosine calls match (2 seeds)"
        )
        print(
            "DSP 02-05 0x118123e0: TX SSB shift, quadrature mix, nine sections and output clamp match (10 blocks)"
        )
        print(
            "DSP 02-05 0x11814cc0/0x118166a0/0x11816100: 88 square roots with linked helpers, "
            "88 splits and 1,056 scales match (2 seeds)"
        )
        print(
            "DSP 02-05 0x1180a0c4/0x11816fe0: 40 compression windows with 160 linked roots, "
            "84 linked and 96 direct divisions match (2 seeds)"
        )
    if "rx" in selected:
        print(
            "DSP 02-05 0x118061a4/0x11805c60/0x11806570/0x1180692c: 64 CW APF windows, "
            "70 FIR setups and 72 linked divisions match (2 seeds, supplied tangent)"
        )
        print(
            "DSP 02-05 0x11805c60/0x11813fe0: 48 CW APF updates, 30 linked tangents and "
            "120 coefficient divisions match (2 seeds, split schedules)"
        )
        print(
            "DSP 02-05 0x118062d4/0x11813dc0: 34 APF sample steps, 32 direct and 102 linked sine calls, "
            "90 FIR steps with signed remainder match (2 seeds, synthetic filters)"
        )
        print(
            "DSP 02-05 0x11810660/0x118170c0/0x11816b80: 78 software divisions, "
            "36 direct NaN checks and 20 direct high products match (2 seeds, split schedules)"
        )
        print(
            "DSP 02-05 0x11813fe0/0x118141e0: 160 finite tangent calls and shared returns match "
            "(linked truncation, split and software division, 2 seeds)"
        )
    if "tx" in selected:
        print(
            "DSP 02-05 0x1180ad50 and 0x1180ad00: DVS TX conversion and dispatch match "
            "(66 calls, 264 conversions, stages 0–4 and invalid stage 5)"
        )
        print(
            "DSP 02-05 0x1180ae68: DVS playback matches with checked branch targets "
            "(712 calls including 10 AF windows, 1,576 output samples)"
        )
    if "rx" in selected:
        print(
            "DSP 02-05 0x11807240, 0x1180b694 and 0x1180ca2c: notch resets match "
            "(120 calls, IF updates return immediately); 0x1180afc4: 1,200 IF update windows match"
        )
        print(
            "DSP 02-05 0x11802698/0x11802718/0x11802798/0x11802c68: 320 RX IF width selections "
            "match (2 seeds; SSB builder and FM stage loader return immediately)"
        )
        print(
            "DSP 02-05 0x118024d0/0x11802320: 116 SSB builds with linked stage loads and "
            "32 direct loads match (2 seeds, supplied widths, pointers and shifts)"
        )
        print(
            "DSP 02-05 0x118028a0: 364 CW/RTTY/DATA RX IF switch-arm windows match "
            "(304 linked builds, 48 cache hits, 12 bypasses, 2 seeds, stop before sample processing)"
        )
        print(
            "DSP 02-05 0x11803a0c and 0x1180e500: RX IF and scope resets match (24 calls)"
        )
    if "io" in selected:
        print(
            "DSP 02-05 0x11813164: TX passband setup and three AF resets match (2 seeds)"
        )
        print(
            "DSP 02-05 0x118119a0/0x11811588/0x11810cf8: boot AF chain and RX high/low cut "
            "initializers match (12 isolated calls, 2 seeds)"
        )
        print(
            "DSP 02-05 0x11814b50/0x11814c10/0x11816a00: stride-two and full FIR steps, "
            "wrap and signed remainder match (68 steps, 18 isolated remainders, 2 seeds)"
        )
        print(
            "DSP 02-05 0x118132cc: TX passband dispatch and cache match (410 calls per seed, 2 seeds)"
        )
        print(
            "DSP 02-05 0x11813200: four-sample TX cascades and section histories match (2 seeds)"
        )
        print(
            "DSP 02-05 0x118132cc: UART-driven TX filter changes match (two 11-block trials)"
        )
    if "core" in selected:
        print("DSP 02-05 0x1180f254: UART0 rings and interrupt enable match (2 seeds)")
        print("DSP 02-05 0x1180f3f4: 1,056 UART0 pops match per seed (2 seeds)")
        print(
            "DSP 02-05 0x1180f2e0/0x1180f100: UART0 reply order matches at 32 positions (2 seeds)"
        )
        print(
            "DSP 02-05 0x1180c1d0/0x1180c208: 4/4 key edges match (2 seeds, 5 fields)"
        )
        print(
            "DSP 02-05 0x11802f04: 90/90 RX mode changes invalidate only the incoming cache slot (2 seeds)"
        )


if __name__ == "__main__":
    main()
