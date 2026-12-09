"""Observe the PANEL request at draw entry. Read-only; no application link or SFL."""

import struct
import subprocess
from dataclasses import dataclass

from . import splashproof as proof
from .h8cc import ROOT

# The normal application begins before the call to initialize RAM. Import
# immutable ROM from that call onward, except the three excluded hardware/time
# services and two test terminal boundaries. These are not coverage counts.
ROM = {
    ".before_wait": (0x113A, 0x1686, 0),
    ".before_draw": (0x16AA, 0x219C, 0),
    ".before_adc": (0x21C4, 0x825E, 0),
    ".before_watch": (0x8298, 0x83C6, 0),
    ".before_action": (0x83D6, 0x92B4, 0),
    ".remaining_rom": (0x92B8, 0x60000, 0),
}
HARNESS = {
    ".time_wait": 0x1686,
    ".draw_boundary": 0x219C,
    ".adc": 0x825E,
    ".watchdog": 0x83C6,
    ".action_boundary": 0x92B4,
    ".fixture": 0x70000,
    ".request_record": 0x78000,
}
RECORD = struct.Struct(">4sBBBBHHI2s")
DRAW, ACTION, NO_ACTION = 1, 2, 3


@dataclass(frozen=True)
class Observation:
    boundary: int
    initial: int
    tag: int
    ready: int
    countdown: int
    clock_visits: int
    stack: int


def parse(rc, data):
    if rc != 37 or len(data) != RECORD.size:
        raise ValueError("missing display request record or CPU exit 37")
    begin, *fields, end = RECORD.unpack(data)
    if (begin, end) != (b"SREQ", b"OK"):
        raise ValueError("wrong display request marker")
    return Observation(*fields)


def verify(case, seed, count, obs):
    if case == 0:  # Startup after initialization and the real ready handler.
        expected = (DRAW, seed, 0, 0, 0x7FFFC)
        if obs.ready & 0xA0 != 0x20 or obs.clock_visits < 2:
            raise ValueError("startup did not pass stock LCD readiness")
    elif case == 1:  # The message caller, including its assignment.
        expected = (DRAW, seed, 1, count, 0x7FFFC)
    elif case == 2 and count == 1:  # Stock delayed writer really fires.
        expected = (ACTION, seed, 1, 0, 0x7FFF8)
    elif case == 2:  # Not yet due (or not armed).
        expected = (NO_ACTION, seed, seed, max(0, count - 1), 0x80000)
    elif case == 3:  # Omitting the assignment must preserve the dirty seed.
        expected = (DRAW, seed, seed, count, 0x7FFFC)
    else:
        raise ValueError("unknown display request test")
    if (obs.boundary, obs.initial, obs.tag, obs.countdown, obs.stack) != expected:
        raise ValueError("stock display request context differs")


def check(runner):
    t = runner.folder
    # The assembler receives only data from the same authenticated scratch used
    # by the stock oracle. Compare those ranges AGAIN in each final CPU ELF.
    imports = t / "request-rom.s"
    imports.write_text(
        ".h8300sx\n"
        + "".join(
            f'.section {name},"ax"\n.incbin "panel.bin",{a},{z - a}\n'
            for name, (a, z, _) in ROM.items()
        )
    )
    runner.assemble(imports, "request-rom.o")
    layout = t / "request.x"
    placements = {**{k: a for k, (a, _, _) in ROM.items()}, **HARNESS}
    layout.write_text(
        "SECTIONS {\n"
        + "".join(
            f" {k} {a:#x} : {{ *({k}) }}\n"
            for k, a in sorted(placements.items(), key=lambda item: item[1])
        )
        + "}\n"
    )
    template = (ROOT / "tests/h8/splash/request.s").read_text()
    elf = t / "request.elf"

    def run(*args):
        return subprocess.run(
            [runner.sim, "--h8300sx", *args, elf],
            cwd=t,
            capture_output=True,
            timeout=30,
            check=False,
        )

    def sample(case, seed, count=257, step=1, *, probes=False):
        src = t / "request.s"
        src.write_text(
            f".set CASE,{case}\n.set SEED,{seed}\n.set COUNT,{count}\n.set STEP,{step}\n"
            + template
        )
        runner.assemble(src, "request.o")
        subprocess.run(
            [
                runner.b / "h8300-elf-ld",
                "-m",
                "h8300sxelf",
                "-T",
                layout,
                "-e",
                "_start",
                "-o",
                elf,
                "request.o",
                "request-rom.o",
            ],
            cwd=t,
            check=True,
        )
        loaded = proof.sections(runner.b, elf)
        if {k: v.address for k, v in loaded.items()} != placements:
            raise ValueError("unexpected display request fixture sections")
        proof.compare_stock(loaded, runner.stock_image, ROM)
        result = run("--watch-cycles-int", "9000000")
        obs = parse(result.returncode, result.stdout)
        verify(case, seed, count, obs)
        if probes:
            # Re-run the SAME ELF with a PC trap only (no ambiguous cycle
            # trap). Test the actual clock service, pre-draw flush, call site,
            # and the negative: delayed action is not visited in startup.
            for pc, hit in (
                (0x7E46, True),
                (0x5ACE, True),
                (0x11BE, True),
                (0x7E8C, False),
            ):
                p = run("--watch-pc-int", hex(pc))
                if hit:
                    ok = p.returncode == 5 and b"signal 5" in p.stderr and not p.stdout
                else:
                    ok = p.returncode == 37 and p.stdout == result.stdout
                if not ok:
                    raise ValueError("stock pre-draw path observation failed")
        return obs

    samples = []
    for seed in (0, 1, 165):
        for step in (1, 7):
            samples.append(sample(0, seed, step=step, probes=seed == 165 and step == 1))
        samples.append(sample(1, seed))
    for count in (0, 1, 2):
        samples.append(sample(2, 165, count=count))
    samples.append(sample(3, 165))
    return len(samples)
