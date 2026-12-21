"""Run continuous C674x DSP system emulation via tests/ghidra/C674xSysEmu.java.

Optional private check:
  mise exec -- python -m tools.check_dsp_sys_emu /path/to/AH065_V0205.bin
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from ft891study import ghidraproject, localfiles, stock

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "tests" / "ghidra"

DEFAULT_ENTRY = "0x11816f00"
DEFAULT_MIN_INT5 = 40
DEFAULT_MAX_CYCLES = 12_000_000
DEFAULT_TIMER2_PRESCALE = 100
DEFAULT_TX_TOGGLE = "32:36"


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


def run_sys_emu(
    image: Path,
    *,
    entry: str = DEFAULT_ENTRY,
    min_int5: int = DEFAULT_MIN_INT5,
    max_cycles: int = DEFAULT_MAX_CYCLES,
    timer2_prescale: int = DEFAULT_TIMER2_PRESCALE,
    tx_toggle: str | None = DEFAULT_TX_TOGGLE,
    patch_jsons: list[Path] | None = None,
    stock_dat: Path | None = None,
    verify_stock: bool = True,
) -> dict[str, Any]:
    """Run C674xSysEmu.java headless on a decoded DSP L2 RAM image."""
    image = image.resolve(strict=True)
    decoded = stock.read_decoded(image, "DSP") if verify_stock else image.read_bytes()
    digest = hashlib.sha256(decoded).hexdigest()
    settings = ghidraproject.settings_for("DSP", "02-05")
    headless = ghidraproject.headless()

    resolved_patches = [p.resolve(strict=True) for p in (patch_jsons or [])]
    resolved_dat = stock_dat.resolve(strict=True) if stock_dat is not None else None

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


def main(argv: list[str] | None = None) -> int:
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("decoded_image", type=Path)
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
            entry=args.entry,
            min_int5=args.min_int5,
            max_cycles=args.max_cycles,
            timer2_prescale=args.timer2_prescale,
            tx_toggle=tx_toggle,
            patch_jsons=args.patch_json,
            stock_dat=args.stock_dat,
            verify_stock=True,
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
            f"DSP 02-05 sys-emu OK: {metrics['simulated_ms']:.3f} ms "
            f"({metrics['total_cycles']} cycles, active={metrics['active_cycles']}, "
            f"idle={metrics['idle_cycles']}, megpd={metrics['megpd_sleep_cycles']}), "
            f"INT5={metrics['int5_frames']}, SPI1={metrics['spi1_transfers']} "
            f"({metrics['spi1_rate_hz']:.1f} Hz), overruns={metrics['audio_frame_overruns']}, "
            f"emifa_writes={metrics['emifa_writes']}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
