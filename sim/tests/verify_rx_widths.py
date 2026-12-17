"""Generate same-VFO WIDTH cases for stock MAIN 01-10 + PANEL 01-01.

Run with python -m sim.tests.verify_rx_widths DECODED_DIR. No saved FRAM,
DSP execution or measured audio. All inputs go through the simulated CAT port.
"""

import argparse
from dataclasses import dataclass
from pathlib import Path

from ft891study import cw, stock
from ft891study.radiosim import RadioSim
from ft891study.scriptsim import run_script


@dataclass(frozen=True)
class Mode:
    name: str
    request: str
    op: int
    boundary: int  # shared by narrow and normal
    last: int


MODES = (
    Mode("CW", "3", 0x34, 9, cw.WIDTHS - 1),
    Mode("LSB", "1", 0x32, 8, 20),
    Mode("USB", "2", 0x33, 8, 20),
    Mode("RTTY", "6", 0x35, 9, 16),
    Mode("DATA", "8", 0x36, 9, 16),
)


def select(code):
    # CAT counts from one; the command and MAIN's display lookup count from zero.
    return f"SH01{code + 1:02d};"


def cases(mode, narrow, previous):
    """Try rejections first so a clamp to the shared boundary cannot pass."""
    allowed = (
        range(mode.boundary + 1) if narrow else range(mode.boundary, mode.last + 1)
    )
    # Include CAT numbers 18–21 even for the 17-entry modes.
    for code in sorted(range(21), key=lambda i: i in allowed):
        accepted = code in allowed
        selected = code if accepted else previous
        changed = selected != previous
        step = [
            {"action": "snapshot_dsp", "name": "selection"},
            {
                "action": "assert_cat",
                "cmd": select(code),
                "equals": "" if accepted else "?;",
            },
            {"action": "assert_cat", "cmd": "SH0;", "equals": select(selected)},
            {
                "action": "assert_dsp_commands",
                "since": "selection",
                "ops": list(range(0x31, 0x39)),
                "equals": [[mode.op, selected]] if changed else [],
                "rx_rebuilds": int(changed),
            },
        ]
        if accepted and mode.name == "CW":
            step.extend(
                [
                    {"action": "snapshot_dsp", "name": "detour"},
                    {"action": "cat", "cmd": "MD01;", "wait_ms": 150},
                    {"action": "assert_dsp", "rx_mode_name": "LSB"},
                    {"action": "cat", "cmd": "MD03;", "wait_ms": 150},
                    {"action": "assert_cat", "cmd": "SH0;", "equals": select(selected)},
                    {
                        "action": "assert_dsp_commands",
                        "since": "detour",
                        "ops": [0x31, 0x34],
                        "equals": [[0x31, 1], [0x31, 7]],
                        "rx_rebuilds": 2,
                    },
                ]
            )
        step.extend(
            [
                {"action": "assert_cat", "cmd": "NA0;", "equals": f"NA0{int(narrow)};"},
                {
                    "action": "assert_dsp",
                    "rx_width_op": mode.op,
                    "rx_width_code": selected,
                },
            ]
        )
        yield {"name": f"NAR={int(narrow)} {mode.name} code {code}", "step": step}
        previous = selected


def verify(main, panel):
    with RadioSim(main, panel) as sim:
        boot = run_script(
            sim, {"name": "boot stock radio", "step": [{"action": "boot"}]}
        )
        if not boot.passed:
            raise AssertionError(f"{boot.name}: {boot.error}")
        baseline = sim.snapshot()
        for mode in MODES:
            for narrow in (False, True):
                sim.restore(baseline)
                check_vfo(sim, mode, narrow, boot=False)
    print(f"PASS RX WIDTH: {len(MODES)} modes × 21 CAT numbers × 2 NAR settings")


def check_vfo(sim, mode, narrow, *, boot=True):
    # Neither the shared boundary nor the WDH-off fallback.
    seed = 4 if narrow else 11
    steps = [{"action": "boot"}] if boot else []
    if mode.name == "USB":
        # Force USB on 40 m: a USB CAT request alone would leave LSB active.
        steps.append({"action": "assert_cat", "cmd": "EX11070;", "equals": ""})
    setup = {
        "name": f"fresh {mode.name} VFO",
        "step": steps
        + [
            {"action": "cat", "cmd": f"MD0{mode.request};", "wait_ms": 200},
            {"action": "cat", "cmd": f"NA0{int(narrow)};"},
            {"action": "cat", "cmd": select(seed)},
            {"action": "assert_cat", "cmd": "SH0;", "equals": select(seed)},
            {
                "action": "assert_dsp",
                "rx_width_op": mode.op,
                "rx_width_code": seed,
            },
        ],
    }
    for script in (setup, *cases(mode, narrow, seed)):
        result = run_script(sim, script)
        if not result.passed:
            raise AssertionError(f"{result.name}: {result.error}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("decoded", type=Path)
    root = parser.parse_args().decoded
    verify(
        stock.read_main(root / "AH065_M_V0110.bin"),
        stock.read_decoded(root / "AH065_P_V0101.bin", "PANEL"),
    )
