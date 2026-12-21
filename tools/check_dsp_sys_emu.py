"""Run continuous C674x DSP system emulation (native C99 default, or Ghidra oracle).

Optional private check:
  mise exec -- python -m tools.check_dsp_sys_emu /path/to/AH065_V0205.bin
  mise exec -- python -m tools.check_dsp_sys_emu --backend ghidra /path/to/AH065_V0205.bin
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from ft891study import ghidraproject, localfiles, stock

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "tests" / "ghidra"
SIM_DIR = ROOT / "sim"
SIM_CORE_DIR = SIM_DIR / "core"

L2_BASE = 0x11800000
L2_SIZE = 256 * 1024

DEFAULT_ENTRY = "0x11816f00"
DEFAULT_MIN_INT5 = 40
DEFAULT_MAX_CYCLES = 12_000_000
DEFAULT_TIMER2_PRESCALE = 100
DEFAULT_TX_TOGGLE = "32:36"
DEFAULT_BACKEND = "native"

NATIVE_SOURCES = (
    SIM_DIR / "c674x_run.c",
    SIM_CORE_DIR / "c674x.c",
    SIM_CORE_DIR / "c674x_aot.c",
    SIM_CORE_DIR / "ft891_dsp_board.c",
)
NATIVE_HEADERS = (
    SIM_CORE_DIR / "c674x.h",
    SIM_CORE_DIR / "c674x_aot.h",
    SIM_CORE_DIR / "ft891_dsp_board.h",
)


def _parse_json_int(value: Any) -> int:
    if isinstance(value, bool):
        raise ValueError(f"expected integer, got bool {value!r}")
    if isinstance(value, int):
        return value
    if isinstance(value, str):
        return int(value.strip(), 0)
    raise ValueError(f"cannot parse JSON integer: {value!r}")


def _parse_hex_bytes(text: str) -> bytes:
    cleaned = "".join(text.replace("_", "").split())
    if len(cleaned) & 1:
        raise ValueError(f"odd hex length: {len(cleaned)}")
    return bytes.fromhex(cleaned)


def _overlay_l2(
    l2: bytearray,
    touched: dict[int, str],
    patch_id: str,
    addr: int,
    data: bytes,
    expect: bytes | None,
) -> None:
    off = addr - L2_BASE
    if off < 0 or off + len(data) > L2_SIZE:
        raise ValueError(f"{patch_id}: L2 write out of range 0x{addr:08x}")
    if expect is not None:
        if len(expect) != len(data):
            raise ValueError(f"{patch_id}: expect length mismatch")
        if bytes(l2[off : off + len(expect)]) != expect:
            raise ValueError(f"{patch_id}: L2 expect mismatch at 0x{addr:08x}")
    for i in range(len(data)):
        va = addr + i
        prev = touched.get(va)
        if prev is not None:
            raise ValueError(
                f"{patch_id}: L2 byte collision at 0x{va:08x} (already written by {prev})"
            )
    for i in range(len(data)):
        touched[addr + i] = patch_id
    l2[off : off + len(data)] = data


def _parse_ti_boot_sections(blob: bytes) -> list[tuple[int, int, bytes]]:
    sections: list[tuple[int, int, bytes]] = []
    pos = 12
    while pos + 4 <= len(blob):
        (sec_size,) = struct.unpack_from("<I", blob, pos)
        if sec_size == 0:
            break
        if pos + 8 + sec_size > len(blob):
            raise ValueError(f"truncated TI boot-table section at 0x{pos:x}")
        (addr,) = struct.unpack_from("<I", blob, pos + 4)
        sections.append((addr, pos + 8, bytes(blob[pos + 8 : pos + 8 + sec_size])))
        pos += 8 + sec_size
    return sections


def apply_patch_jsons(
    decoded_l2: bytes,
    patch_jsons: list[Path],
    stock_dat: Path | None = None,
) -> tuple[bytes, list[str]]:
    """Apply DSP patch JSON overlays (format='dat-l2' and legacy format='dat') to L2 RAM."""
    if len(decoded_l2) > L2_SIZE:
        raise ValueError(
            f"decoded L2 image too large: {len(decoded_l2)} bytes (max {L2_SIZE})"
        )
    l2 = bytearray(L2_SIZE)
    l2[: len(decoded_l2)] = decoded_l2
    touched: dict[int, str] = {}
    applied_ids: list[str] = []

    for patch_path in patch_jsons:
        doc = json.loads(patch_path.read_text(encoding="utf-8"))
        patch_id = str(doc.get("id", patch_path.name))
        applied_ids.append(patch_id)
        targets = doc.get("targets")
        if not isinstance(targets, dict):
            continue
        dsp = None
        for key, value in targets.items():
            if str(key).lower() == "dsp" and isinstance(value, dict):
                dsp = value
                break
        if dsp is None:
            continue
        fmt = str(dsp.get("format", "dat"))
        if fmt == "dat-l2":
            for sec in dsp.get("sections") or []:
                addr = _parse_json_int(
                    sec["address"] if "address" in sec else sec["offset"]
                )
                data = _parse_hex_bytes(
                    str(sec["hex"] if "hex" in sec else sec["data"])
                )
                _overlay_l2(l2, touched, patch_id, addr, data, None)
            for reg in dsp.get("regions") or []:
                addr = _parse_json_int(
                    reg["address"] if "address" in reg else reg["offset"]
                )
                data = _parse_hex_bytes(
                    str(reg["hex"] if "hex" in reg else reg["data"])
                )
                expect = (
                    _parse_hex_bytes(str(reg["expect"]))
                    if reg.get("expect") is not None
                    else None
                )
                _overlay_l2(l2, touched, patch_id, addr, data, expect)
        elif fmt == "dat":
            if stock_dat is None:
                raise ValueError(
                    f"{patch_id}: legacy format='dat' patch requires --stock-dat <path>"
                )
            raw = stock_dat.read_bytes()
            target_size = (
                _parse_json_int(dsp["result_size"])
                if "result_size" in dsp
                else len(raw)
            )
            patched = bytearray(target_size)
            raw_touched = bytearray(target_size)
            copy_len = min(len(raw), target_size)
            patched[:copy_len] = raw[:copy_len]
            for reg in dsp.get("regions") or []:
                off = _parse_json_int(reg["offset"])
                data = _parse_hex_bytes(
                    str(reg["hex"] if "hex" in reg else reg["data"])
                )
                if off < 0 or off + len(data) > target_size:
                    raise ValueError(
                        f"{patch_id}: legacy write out of range at 0x{off:x}"
                    )
                if reg.get("expect") is not None:
                    exp = _parse_hex_bytes(str(reg["expect"]))
                    if len(exp) != len(data) or raw[off : off + len(exp)] != exp:
                        raise ValueError(
                            f"{patch_id}: legacy expect mismatch at 0x{off:x}"
                        )
                for i in range(len(data)):
                    if raw_touched[off + i] != 0:
                        raise ValueError(
                            f"{patch_id}: overlapping legacy region byte at 0x{off + i:x}"
                        )
                    raw_touched[off + i] = 1
                patched[off : off + len(data)] = data
            pristine_l2 = bytearray(L2_SIZE)
            pristine_mask = bytearray(L2_SIZE)
            for addr, _file_off, sec_data in _parse_ti_boot_sections(raw):
                sec_off = addr - L2_BASE
                if sec_off < 0 or sec_off + len(sec_data) > L2_SIZE:
                    raise ValueError(
                        f"{patch_id}: stock .dat section out of range 0x{addr:08x}"
                    )
                pristine_l2[sec_off : sec_off + len(sec_data)] = sec_data
                pristine_mask[sec_off : sec_off + len(sec_data)] = b"\x01" * len(
                    sec_data
                )
            # Only overlay bytes that were explicitly touched, differ from pristine stock_dat,
            # or belong to newly added sections, so stacking a legacy format='dat' patch after
            # a format='dat-l2' patch preserves earlier overlays and detects L2 collisions symmetrically.
            for addr, file_off, sec_data in _parse_ti_boot_sections(bytes(patched)):
                sec_off = addr - L2_BASE
                if sec_off < 0 or sec_off + len(sec_data) > L2_SIZE:
                    raise ValueError(f"{patch_id}: L2 write out of range 0x{addr:08x}")
                i = 0
                n = len(sec_data)
                while i < n:
                    if (
                        pristine_mask[sec_off + i] != 0
                        and sec_data[i] == pristine_l2[sec_off + i]
                        and raw_touched[file_off + i] == 0
                    ):
                        i += 1
                        continue
                    j = i + 1
                    while j < n and (
                        pristine_mask[sec_off + j] == 0
                        or sec_data[j] != pristine_l2[sec_off + j]
                        or raw_touched[file_off + j] != 0
                    ):
                        j += 1
                    _overlay_l2(
                        l2,
                        touched,
                        patch_id,
                        addr + i,
                        sec_data[i:j],
                        None,
                    )
                    i = j
        else:
            raise ValueError(f"{patch_id}: unsupported DSP patch format {fmt!r}")

    return bytes(l2), applied_ids


def ensure_native_runner() -> Path:
    """Build (or reuse a source-hashed cached build of) the zero-Java c674x_run CLI."""
    cc = (
        os.environ.get("CC")
        or shutil.which("cc")
        or shutil.which("clang")
        or shutil.which("gcc")
    )
    if not cc:
        raise RuntimeError("no C compiler found for native C674x runner (set CC)")

    hasher = hashlib.sha256()
    hasher.update(cc.encode("utf-8"))
    for path in (*NATIVE_HEADERS, *NATIVE_SOURCES):
        hasher.update(path.name.encode("utf-8"))
        hasher.update(path.read_bytes())
    tag = hasher.hexdigest()[:16]

    cache_root = Path(tempfile.gettempdir()) / "ft891-c674x-runner"
    cache_root.mkdir(parents=True, exist_ok=True)
    exe_suffix = ".exe" if os.name == "nt" else ""
    binary = cache_root / f"c674x_run-{tag}{exe_suffix}"
    if binary.is_file():
        return binary

    tmp_bin = cache_root / f"c674x_run-{tag}-{os.getpid()}{exe_suffix}"
    cmd = [
        cc,
        "-std=c99",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-pedantic",
        "-O3",
        f"-I{SIM_CORE_DIR}",
        *(str(p) for p in NATIVE_SOURCES),
        "-o",
        str(tmp_bin),
    ]
    if os.name == "posix" and os.uname().sysname == "Linux":
        cmd.append("-ldl")
    subprocess.run(cmd, check=True)
    os.replace(tmp_bin, binary)
    return binary


def validate_stock_metrics(metrics: dict[str, Any], *, tx_toggle: bool = True) -> None:
    """Assert end-to-end stock DSP-02-05 system health invariants."""
    if metrics.get("status") != "ok":
        raise ValueError(f"unexpected emulator status: {metrics.get('status')!r}")
    if not metrics.get("reached_dsp_main"):
        raise ValueError("DSP did not reach dsp_main (0x11815000)")
    sim_ms = float(metrics.get("simulated_ms", 0.0))
    if sim_ms < 10.0:
        raise ValueError(
            f"simulated_ms too short ({sim_ms:.3f} ms; expected >= 10.0 ms)"
        )
    int5_frames = int(metrics.get("int5_frames", 0))
    if int5_frames < 30:
        raise ValueError(f"too few INT5 audio frames ({int5_frames}; expected >= 30)")
    if int(metrics.get("audio_frames_published", 0)) < 2:
        raise ValueError("expected >= 2 published audio frames")
    if int(metrics.get("audio_frames_consumed", 0)) < 2:
        raise ValueError("expected >= 2 consumed audio frames")
    overruns = int(metrics.get("audio_frame_overruns", -1))
    if overruns != 0:
        raise ValueError(f"audio frame overruns detected: {overruns}")

    spi_transfers = int(metrics.get("spi1_transfers", 0))
    int7_wakeups = int(metrics.get("int7_wakeups", 0))
    spi_rate_hz = float(metrics.get("spi1_rate_hz", 0.0))
    if spi_transfers < 300 or int7_wakeups < 300:
        raise ValueError(
            f"unexpectedly low SPI1/INT7 activity (transfers={spi_transfers}, int7={int7_wakeups})"
        )
    if not (25_000.0 <= spi_rate_hz <= 52_000.0):
        raise ValueError(
            f"SPI1 steady-state rate out of expected ~48 kHz band: {spi_rate_hz:.1f} Hz"
        )

    wakeups = metrics.get("wakeups") or {}
    if int(wakeups.get("4", 0)) < 1:
        raise ValueError("expected >= 1 Timer64P2 INT4 wakeup")
    if int(wakeups.get("6", 0)) < 4:
        raise ValueError("expected >= 4 UART0 INT6 wakeups")

    replies = {
        row.get("label"): row
        for row in (metrics.get("uart0_replies") or [])
        if isinstance(row, dict)
    }
    ver = replies.get("version")
    if not ver or ver.get("reply") != "0502":
        raise ValueError(f"UART0 0xf0 version reply mismatch: {ver!r}")
    mode_ack = replies.get("rx_mode_usb")
    if not mode_ack or mode_ack.get("reply") != "06":
        raise ValueError(f"UART0 0x31 mode ACK mismatch: {mode_ack!r}")
    smeter = replies.get("smeter")
    if not smeter or len(str(smeter.get("reply", ""))) != 4:
        raise ValueError(f"UART0 0xa1 S-meter reply malformed: {smeter!r}")

    if tx_toggle:
        if not metrics.get("tx_active_observed"):
            raise ValueError("GPIO TX toggle did not assert dsp_tx_active_flag")
        if not metrics.get("rx_return_observed"):
            raise ValueError("GPIO RX return did not clear dsp_tx_active_flag")

    emifa_writes = int(metrics.get("emifa_writes", -1))
    emifa_sbl_faults = int(metrics.get("emifa_sbl_faults", -1))
    if emifa_writes != 0 or emifa_sbl_faults != 0:
        raise ValueError(
            f"unexpected EMIFA CS2 writes during stock RX/TX run "
            f"(writes={emifa_writes}, sbl_faults={emifa_sbl_faults})"
        )


def validate_completion_metrics(metrics: dict[str, Any], *, min_int5: int = 0) -> None:
    """Verify the emulator reached its requested completion target rather than exhausting cycles."""
    status = metrics.get("status")
    if status != "ok":
        raise ValueError(
            f"DSP system emulator did not complete cleanly (status={status!r}, "
            f"int5_frames={metrics.get('int5_frames')}, total_cycles={metrics.get('total_cycles')})"
        )
    if metrics.get("target_reached") is False:
        raise ValueError(
            f"DSP system emulator exhausted cycle budget before reaching completion target "
            f"(int5_frames={metrics.get('int5_frames')}, min_int5={min_int5})"
        )
    if min_int5 > 0 and int(metrics.get("int5_frames", 0)) < min_int5:
        raise ValueError(
            f"expected >= {min_int5} McASP/EDMA INT5 frames, got {metrics.get('int5_frames')}"
        )


def _run_sys_emu_native(
    decoded: bytes,
    *,
    entry: str,
    min_int5: int,
    max_cycles: int,
    timer2_prescale: int,
    tx_toggle: str | None,
    resolved_patches: list[Path],
    resolved_dat: Path | None,
    aot: bool = True,
    wav_in: Path | None = None,
    wav_out: Path | None = None,
    wav_bits: int = 16,
    cmds: list[str] | None = None,
    fail_on_overrun: bool = False,
    allow_dvs_flash: bool = False,
    no_uart_script: bool = False,
) -> dict[str, Any]:
    runner = ensure_native_runner()
    patched_l2, patch_ids = apply_patch_jsons(decoded, resolved_patches, resolved_dat)

    temp = localfiles.private_parent(Path(tempfile.gettempdir()))
    with tempfile.TemporaryDirectory(prefix="ft891-dsp-native-", dir=temp) as tmp:
        workspace = Path(tmp)
        l2_path = workspace / "l2_image.bin"
        out_json = workspace / "metrics.json"
        l2_path.write_bytes(patched_l2)

        cmd: list[str] = [
            str(runner),
            "--image",
            str(l2_path),
            "--entry",
            entry,
            "--min-int5",
            str(min_int5),
            "--max-cycles",
            str(max_cycles),
            "--timer2-prescale",
            str(timer2_prescale),
            "--tx-toggle",
            tx_toggle or "",
            "--aot" if aot else "--no-aot",
            "--out-json",
            str(out_json),
        ]
        if no_uart_script:
            cmd.append("--no-uart-script")
        if wav_in is not None:
            cmd.extend(["--wav-in", str(wav_in)])
        if wav_out is not None:
            cmd.extend(["--wav-out", str(wav_out), "--wav-bits", str(wav_bits)])
        for spec in cmds or []:
            cmd.extend(["--cmd", spec])
        if fail_on_overrun:
            cmd.append("--fail-on-overrun")
        if allow_dvs_flash:
            cmd.append("--allow-dvs-flash")
        for pid in patch_ids:
            cmd.extend(["--patch-name", pid])

        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=120,
            check=False,
        )
        if proc.returncode != 0:
            detail = (proc.stderr or proc.stdout).strip()
            raise RuntimeError(f"c674x_run failed (rc={proc.returncode}): {detail}")
        if not out_json.is_file():
            raise RuntimeError("c674x_run did not produce metrics.json")
        return json.loads(out_json.read_text(encoding="utf-8"))


def _run_sys_emu_ghidra(
    image: Path,
    decoded: bytes,
    *,
    entry: str,
    min_int5: int,
    max_cycles: int,
    timer2_prescale: int,
    tx_toggle: str | None,
    resolved_patches: list[Path],
    resolved_dat: Path | None,
) -> dict[str, Any]:
    digest = hashlib.sha256(decoded).hexdigest()
    settings = ghidraproject.settings_for("DSP", "02-05")
    headless = ghidraproject.headless()

    temp = localfiles.private_parent(Path(tempfile.gettempdir()))
    with tempfile.TemporaryDirectory(prefix="ft891-dsp-sys-", dir=temp) as tmp:
        workspace = Path(tmp)
        proj_dir = workspace / "ghidra"
        xdg_dir = workspace / "xdg"
        proj_dir.mkdir(mode=0o700)
        xdg_dir.mkdir(mode=0o700)
        out_json = workspace / "metrics.json"

        script_args: list[str | Path] = [
            "--entry",
            entry,
            "--min-int5",
            str(min_int5),
            "--max-cycles",
            str(max_cycles),
            "--timer2-prescale",
            str(timer2_prescale),
            "--expected-sha256",
            digest,
            "--out-json",
            out_json,
        ]
        if tx_toggle:
            script_args.extend(["--tx-toggle", tx_toggle])
        if resolved_dat is not None:
            script_args.extend(["--stock-dat", resolved_dat])
        for patch_path in resolved_patches:
            script_args.extend(["--patch-json", patch_path])

        env = {
            **os.environ,
            "XDG_CONFIG_HOME": str(xdg_dir),
            "XDG_CACHE_HOME": str(xdg_dir),
        }
        subprocess.run(
            [
                headless,
                proj_dir,
                "DspSysEmu",
                "-import",
                image,
                "-loader",
                "BinaryLoader",
                "-loader-baseAddr",
                hex(settings.image_base),
                "-processor",
                settings.language,
                "-noanalysis",
                "-log",
                proj_dir / "headless.log",
                "-scriptlog",
                proj_dir / "script.log",
                "-scriptPath",
                SCRIPTS,
                "-postScript",
                "C674xSysEmu.java",
                *script_args,
                "-deleteProject",
            ],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.STDOUT,
            timeout=300,
            check=True,
        )
        if not out_json.is_file():
            raise RuntimeError("C674xSysEmu did not produce metrics.json")
        return json.loads(out_json.read_text(encoding="utf-8"))


def run_sys_emu(
    image: Path,
    *,
    backend: str = DEFAULT_BACKEND,
    entry: str = DEFAULT_ENTRY,
    min_int5: int = DEFAULT_MIN_INT5,
    max_cycles: int = DEFAULT_MAX_CYCLES,
    timer2_prescale: int = DEFAULT_TIMER2_PRESCALE,
    tx_toggle: str | None = DEFAULT_TX_TOGGLE,
    patch_jsons: list[Path] | None = None,
    stock_dat: Path | None = None,
    verify_stock: bool = True,
    aot: bool = True,
    wav_in: Path | None = None,
    wav_out: Path | None = None,
    wav_bits: int = 16,
    cmds: list[str] | None = None,
    fail_on_overrun: bool = False,
    allow_dvs_flash: bool = False,
    no_uart_script: bool = False,
) -> dict[str, Any]:
    """Run C674x DSP system emulation via the native C99 core or Ghidra Java oracle."""
    image = image.resolve(strict=True)
    decoded = stock.read_decoded(image, "DSP") if verify_stock else image.read_bytes()
    resolved_patches = [p.resolve(strict=True) for p in (patch_jsons or [])]
    resolved_dat = stock_dat.resolve(strict=True) if stock_dat is not None else None
    resolved_wav_in = wav_in.resolve(strict=True) if wav_in is not None else None

    if backend == "native":
        return _run_sys_emu_native(
            decoded,
            entry=entry,
            min_int5=min_int5,
            max_cycles=max_cycles,
            timer2_prescale=timer2_prescale,
            tx_toggle=tx_toggle,
            resolved_patches=resolved_patches,
            resolved_dat=resolved_dat,
            aot=aot,
            wav_in=resolved_wav_in,
            wav_out=wav_out,
            wav_bits=wav_bits,
            cmds=cmds,
            fail_on_overrun=fail_on_overrun,
            allow_dvs_flash=allow_dvs_flash,
            no_uart_script=no_uart_script,
        )
    if backend == "ghidra":
        return _run_sys_emu_ghidra(
            image,
            decoded,
            entry=entry,
            min_int5=min_int5,
            max_cycles=max_cycles,
            timer2_prescale=timer2_prescale,
            tx_toggle=tx_toggle,
            resolved_patches=resolved_patches,
            resolved_dat=resolved_dat,
        )
    raise ValueError(f"unknown backend: {backend!r} (expected 'native' or 'ghidra')")


def main(argv: list[str] | None = None) -> int:
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("decoded_image", type=Path)
    cli.add_argument(
        "--backend",
        choices=("native", "ghidra"),
        default=DEFAULT_BACKEND,
        help="execution backend: native freestanding C99 (default) or ghidra Java oracle",
    )
    cli.add_argument("--entry", default=DEFAULT_ENTRY)
    cli.add_argument("--min-int5", type=int, default=DEFAULT_MIN_INT5)
    cli.add_argument("--max-cycles", type=int, default=DEFAULT_MAX_CYCLES)
    cli.add_argument("--timer2-prescale", type=int, default=DEFAULT_TIMER2_PRESCALE)
    cli.add_argument(
        "--tx-toggle",
        default=DEFAULT_TX_TOGGLE,
        help="INT5 frame start:end window to drive GPIO bit 28 low for TX (empty to disable)",
    )
    cli.add_argument(
        "--patch-json",
        action="append",
        type=Path,
        default=[],
        help="optional DSP patch JSON (dat-l2 or dat) to overlay in memory",
    )
    cli.add_argument(
        "--stock-dat",
        type=Path,
        default=None,
        help="raw stock AH065_V0205.dat (only required if overlaying a legacy format='dat' patch)",
    )
    cli.add_argument(
        "--aot",
        dest="aot",
        action="store_true",
        default=True,
        help="enable Tier 3 static AOT accelerator on native backend (default)",
    )
    cli.add_argument(
        "--no-aot",
        dest="aot",
        action="store_false",
        help="disable static AOT accelerator on native backend (use C99 interpreter)",
    )
    cli.add_argument(
        "--wav-in",
        type=Path,
        default=None,
        help="inject PCM16/24/32 or float32 RIFF WAV into McASP0 RX (native backend)",
    )
    cli.add_argument(
        "--wav-out",
        type=Path,
        default=None,
        help="capture McASP0 TX AF samples to RIFF WAV (native backend)",
    )
    cli.add_argument(
        "--wav-bits",
        type=int,
        choices=(16, 24),
        default=16,
        help="bit depth for --wav-out PCM WAV (default 16)",
    )
    cli.add_argument(
        "--cmd",
        action="append",
        default=[],
        help="inject UART0 DSP command packet as <ms>:<hex> (repeatable, native backend)",
    )
    cli.add_argument(
        "--fail-on-overrun",
        "--budget-fail",
        dest="fail_on_overrun",
        action="store_true",
        help="fail if audio_frame, INT5, or 4 ms AF-frame budget overruns occur",
    )
    cli.add_argument(
        "--allow-dvs-flash",
        action="store_true",
        help="disable DVS NOR/writer/state fail-loudly guards for explicit DVS tests",
    )
    cli.add_argument("--out-json", type=Path, default=None)
    cli.add_argument("--json", action="store_true", help="emit raw JSON metrics")
    cli.add_argument(
        "--skip-stock-assertions",
        action="store_true",
        help="skip stock-only invariants (for patched experiments)",
    )
    args = cli.parse_args(argv)

    tx_toggle = args.tx_toggle.strip() or None
    try:
        metrics = run_sys_emu(
            args.decoded_image,
            backend=args.backend,
            entry=args.entry,
            min_int5=args.min_int5,
            max_cycles=args.max_cycles,
            timer2_prescale=args.timer2_prescale,
            tx_toggle=tx_toggle,
            patch_jsons=args.patch_json,
            stock_dat=args.stock_dat,
            verify_stock=True,
            aot=args.aot,
            wav_in=args.wav_in,
            wav_out=args.wav_out,
            wav_bits=args.wav_bits,
            cmds=args.cmd,
            fail_on_overrun=args.fail_on_overrun,
            allow_dvs_flash=args.allow_dvs_flash,
        )
        validate_completion_metrics(metrics, min_int5=args.min_int5)
        if not args.skip_stock_assertions and not args.patch_json:
            validate_stock_metrics(metrics, tx_toggle=tx_toggle is not None)
    except OSError, subprocess.SubprocessError:
        cli.error("DSP system emulator file access or subprocess failed")
    except (ValueError, RuntimeError) as error:
        cli.error(str(error))

    if args.out_json is not None:
        args.out_json.write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")

    if args.json:
        print(json.dumps(metrics, indent=2))
    else:
        print(
            f"DSP 02-05 sys-emu OK ({args.backend}): {metrics['simulated_ms']:.3f} ms "
            f"({metrics['total_cycles']} cycles, active={metrics['active_cycles']}, "
            f"idle={metrics['idle_cycles']}, megpd={metrics['megpd_sleep_cycles']}), "
            f"INT5={metrics['int5_frames']}, SPI1={metrics['spi1_transfers']} "
            f"({metrics['spi1_rate_hz']:.1f} Hz), overruns={metrics['audio_frame_overruns']}, "
            f"emifa_writes={metrics['emifa_writes']}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
