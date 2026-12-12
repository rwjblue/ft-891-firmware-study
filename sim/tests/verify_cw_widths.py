"""Generate same-VFO CW WIDTH cases for stock MAIN 01-10 + PANEL 01-01.

Run with python -m sim.tests.verify_cw_widths DECODED_DIR. No saved FRAM,
DSP execution or measured audio. All inputs go through the simulated CAT port.
"""

import argparse
from pathlib import Path

from ft891study import cw, stock
from ft891study.radiosim import RadioSim
from ft891study.scriptsim import run_script


def select(code):
    # CAT counts from one; the command and MAIN's display lookup count from zero.
    return f"SH01{code + 1:02d};"


def cases(narrow, previous):
    """Try rejections first so a clamp to the shared 500 Hz boundary cannot pass."""
    allowed = range(10) if narrow else range(9, cw.WIDTHS)
    for code in sorted(range(cw.WIDTHS), key=lambda i: i in allowed):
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
                "ops": [0x34],
                "equals": [[0x34, selected]] if changed else [],
                "rx_rebuilds": int(changed),
            },
        ]
        if accepted:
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
                    "rx_width_op": 0x34,
                    "rx_width_code": selected,
                },
            ]
        )
        yield {"name": f"NAR={int(narrow)} CW code {code}", "step": step}
        previous = selected


def verify(main, panel):
    for narrow in (False, True):
        with RadioSim(main, panel) as sim:
            # Neither the shared boundary nor the WDH-off fallback.
            seed = 4 if narrow else 11
            setup = {
                "name": "fresh CW VFO",
                "step": [
                    {"action": "boot"},
                    {"action": "cat", "cmd": "MD03;", "wait_ms": 200},
                    {"action": "cat", "cmd": f"NA0{int(narrow)};"},
                    {"action": "cat", "cmd": select(seed)},
                    {"action": "assert_cat", "cmd": "SH0;", "equals": select(seed)},
                    {
                        "action": "assert_dsp",
                        "rx_width_op": 0x34,
                        "rx_width_code": seed,
                    },
                ],
            }
            for script in (setup, *cases(narrow, seed)):
                result = run_script(sim, script)
                if not result.passed:
                    raise AssertionError(f"{result.name}: {result.error}")
    print(
        f"PASS CW WIDTH: {cw.WIDTHS} codes × 2 NAR settings (CAT, SCI2 and RX IF model)"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("decoded", type=Path)
    root = parser.parse_args().decoded
    verify(
        stock.read_main(root / "AH065_M_V0110.bin"),
        stock.read_decoded(root / "AH065_P_V0101.bin", "PANEL"),
    )
