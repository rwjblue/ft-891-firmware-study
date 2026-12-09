"""Read-only comparisons of the *finished* PANEL decodes. No encoder or delivery."""

import re
import subprocess
from collections import defaultdict

from . import splashcallsign as title
from . import splashlegend as legend
from . import splashproof as proof
from . import splashrequest as request
from .h8cc import ROOT

FIXTURE = ROOT / "tests/h8/splash"
# All executable stock allocations reconsidered by the two source variants.
GROUPS = {
    "logo": (0x219C, 0x21C4),
    "message_text": (0x21C4, 0x22A2),
    "indicator_on": (0x22DC, 0x2300),
    "indicator_off": (0x2300, 0x2324),
    "black_entry": (0x5B88, 0x5B98),
    "shared_fill": (0x5BA6, 0x5BBA),
}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def image_inputs(runner):
    """Recheck all three file identities, not just filenames or CPU fixtures."""
    images = {"stock": (runner.folder, runner.stock_image)}
    for name, (obj, data) in runner.installed.items():
        images[name] = (obj.parent, data)
    require(
        set(images) == {"stock", "baseline", "callsign"},
        "two decoded wrappers required",
    )
    for folder, data in images.values():
        require(
            (folder / "panel.bin").read_bytes() == data,
            "decoded PANEL changed before CPU test",
        )
    return images


def linker_script(path, places):
    path.write_text(
        "SECTIONS {\n"
        + "".join(
            f" {k} {a:#x} : {{ *({k}) }}\n"
            for k, a in sorted(places.items(), key=lambda v: v[1])
        )
        + "}\n"
    )


def imports(spans):
    return ".h8300sx\n" + "".join(
        f'.section {k},"ax"\n.incbin "panel.bin",{a},{z - a}\n'
        for k, (a, z, _) in spans.items()
    )


def cpu(runner, elf, *options):
    return subprocess.run(
        [runner.sim, "--h8300sx", *options, elf],
        cwd=runner.folder,
        capture_output=True,
        timeout=30,
        check=False,
    )


def trap(runner, elf, pc, full):
    run = cpu(runner, elf, "--watch-pc-int", hex(pc))
    if run.returncode == 37 and run.stdout == full:
        return False
    require(
        run.returncode == 5
        and b"signal 5" in run.stderr
        and len(run.stdout) < len(full)
        and full.startswith(run.stdout),
        "ambiguous PANEL PC observation",
    )
    return True


def stock_instructions(runner):
    # Derive instruction lengths in bounded stock functions; never export the listing.
    rows = {}
    for name, (a, z) in GROUPS.items():
        result = subprocess.check_output(
            [
                runner.b / "h8300-elf-objdump",
                "-D",
                "-b",
                "binary",
                "-m",
                "h8300sx",
                "--no-show-raw-insn",
                f"--start-address={a}",
                f"--stop-address={z}",
                runner.folder / "panel.bin",
            ],
            text=True,
        )
        pcs = [
            int(m[1], 16)
            for line in result.splitlines()
            if (m := re.match(r"^\s*([\da-f]+):\s+[a-z]", line))
        ]
        require(
            pcs and pcs[0] == a and all(a <= v < z for v in pcs),
            "unexpected stock display instruction bounds",
        )
        for pc, end in zip(pcs, [*pcs[1:], z], strict=True):
            require(
                2 <= end - pc <= 12 and not (end - pc) % 2,
                "undecoded stock display instruction",
            )
            rows[pc] = (name, end - pc)
    return rows


def preboot(runner, art, expected, images):
    """Start before RAM init, including the real pre-draw flush that selects zero.

    The only new terminal is the caller's first instruction AFTER the shared
    draw. Observe the return context, stack guards and application RAM there.
    """
    t = runner.folder
    spans = {
        **request.ROM,
        ".before_wait": (0x113A, 0x11C2, 0),
        ".after_return": (0x11C6, 0x1686, 0),
        ".draw_code": (0x219C, 0x21C4, 0),
    }
    places = {k: a for k, (a, _, _) in spans.items()}
    places.update({k: v for k, v in request.HARNESS.items() if k != ".draw_boundary"})
    places.update(
        {".draw_boundary": 0x11C2, ".low_guard": 0x7E000, ".high_guard": 0x80000}
    )
    linker_script(t / "preboot.x", places)
    # Reuse precisely the dirty tag, gated ready bits, nonzero old countdown,
    # elapsed-time/ADC/watchdog models of the independent selector experiment.
    driver = (
        (FIXTURE / "request.s").read_text().replace("jmp @at_draw", "jmp @after_draw")
    )
    driver += (FIXTURE / "after-draw.s").read_text()
    for name, (folder, _) in images.items():
        src = folder / "preboot-rom.s"
        src.write_text(imports(spans))
        runner.assemble(src, "preboot-rom.o", cwd=folder)
    # Fault control: one original glyph pixel in a CPU-only copy. It cannot
    # enter image_inputs(), the encoder, a delivered file or its hash check.
    mutant = t / "glyph-control"
    mutant.mkdir()
    wrong = bytearray(images["callsign"][1])
    wrong[title.LAYOUT[".ink"][0]] ^= 4
    (mutant / "panel.bin").write_bytes(wrong)
    src = mutant / "preboot-rom.s"
    src.write_text(imports(spans))
    runner.assemble(src, "preboot-rom.o", cwd=mutant)
    compared = 0
    for seed, step in ((0xA5, 1), (1, 7)):
        s = t / "preboot.s"
        s.write_text(
            f".set CASE,0\n.set SEED,{seed}\n.set STEP,{step}\n.set COUNT,257\n"
            + driver
        )
        runner.assemble(s, "preboot.o")
        ref = None
        rows = {
            **images,
            **({"wrong_pixel": (mutant, bytes(wrong))} if step == 1 else {}),
        }
        for name, (folder, image) in rows.items():
            elf = t / "preboot.elf"
            subprocess.run(
                [
                    runner.b / "h8300-elf-ld",
                    "-m",
                    "h8300sxelf",
                    "-T",
                    t / "preboot.x",
                    "-e",
                    "_start",
                    "-o",
                    elf,
                    t / "preboot.o",
                    folder / "preboot-rom.o",
                ],
                check=True,
                cwd=t,
            )
            loaded = proof.sections(runner.b, elf)
            require(
                {k: v.address for k, v in loaded.items()} == places,
                "unexpected pre-flush test layout",
            )
            proof.compare_stock(loaded, image, spans)
            run = cpu(runner, elf, "--watch-cycles-int", "9000000")
            raw = run.stdout
            require(
                run.returncode == 37
                and raw.endswith(b"RETURN-OK")
                and len(raw) == 34 + 16 + legend.RAM_SIZE + 9,
                "missing real startup return observation",
            )
            regs, guards, ram = raw[:34], raw[34:50], raw[50:-9]
            f = 0xFF24F6 - legend.RAM_START
            tag = 0xFF28C1 - legend.RAM_START
            require(
                guards == bytes(range(16))
                and int.from_bytes(regs[28:32]) == 0x80000
                and ram[tag] == 0,
                "startup stack guard, SP or stock request differs",
            )
            base = expected(art, False)
            ink = expected(art, True)
            frame = ram[f : f + 960]
            if name == "stock":
                require(
                    frame == base, "actual initialized startup did not draw stock logo"
                )
                ref = (regs, ram[:f], ram[f + 960 :])
            require(
                ref == (regs, ram[:f], ram[f + 960 :]),
                "startup return ABI or non-frame RAM differs",
            )
            if name == "wrong_pixel":
                differences = [
                    (i, x ^ y)
                    for i, (x, y) in enumerate(zip(frame, ink, strict=True))
                    if x != y
                ]
                require(
                    differences == [(4 * 160 + 65, 4)],
                    "one-pixel fault did not reach the installed draw",
                )
            else:
                require(
                    frame == (ink if name == "callsign" else base),
                    "incorrect initialized startup pixels",
                )
                compared += name != "stock"
    return {
        "post_return_comparisons": compared,
        "dirty_request_seeds": [165, 1],
        "stack_guards_bytes": 16,
        "application_ram_bytes": legend.RAM_SIZE,
        "one_pixel_control": [65, 34],
    }


def messages(runner, art, expected, parse_events, marker, images, *, count_pcs):
    t = runner.folder
    spans = {
        **legend.ROM,
        ".legend": (legend.START, legend.END, 0),
        ".phase": (0x7EF8, 0x7F28, 0),
    }
    places = {
        **{n: a for n, (a, _, _) in spans.items()},
        ".watchdog": 0x83C6,
        ".lcd": 0x5A72,
        ".fixture": 0x70000,
        ".seed": 0xFF24F5,
        ".state": 0xFF2D59,
        ".request_ram": 0xFF28BA,
    }
    linker_script(t / "installed-msg.x", places)
    obs = t / "message-observe.s"
    obs.write_text(".set LEGEND_RAM,1\n" + (FIXTURE / "observe.s").read_text())
    for alt in (False, True):
        runner.assemble(obs, f"msg-observe{int(alt)}.o", alt_abi=alt)
    poisoned = t / "off-control"
    poisoned.mkdir()
    bad = bytearray(images["callsign"][1])
    bad[title.FONT_VIEW] ^= 1
    (poisoned / "panel.bin").write_bytes(bad)
    samples = {**images, "off_control": (poisoned, bytes(bad))}
    for folder, _ in samples.values():
        src = folder / "installed-msg.s"
        src.write_text(imports(spans))
        runner.assemble(src, "msg-image.o", cwd=folder)
    instructions = stock_instructions(runner) if count_pcs else {}
    visited = set()
    entries = set()
    fingerprints = []
    logo = expected(art, False)
    counts = defaultdict(int)
    ordinary = list(legend.cases())
    blinks = [(b"N1RWJ     ", 1, 0x38, m) for m in (0, 128)]
    for i, (name, tens, bcd, mode) in enumerate([*ordinary, *blinks]):
        blinking = i >= len(ordinary)
        fb = (
            bytes((j * 17 + 73) % 256 for j in range(960))
            if i % 2 == 0 and i < len(ordinary) - 3 or blinking
            else bytes(960)
        )
        fields = bytearray(90)
        fields[:6] = bytes(range(21, 27))
        fields[48:61] = bytes([mode]) + name + bytes([tens, bcd])
        (t / "legend-input.bin").write_bytes(fields)
        (t / "frame.bin").write_bytes(b"\x91" + fb + b"\x69")
        src = t / "installed-input.s"
        src.write_text(
            (".set POLL_INDICATOR,1\n" if blinking else "")
            + (FIXTURE / "legend.s").read_text()
        )
        runner.assemble(src, "msg-input.o")
        for alt in (False, True):
            ref = None
            for which, (folder, image) in samples.items():
                if which == "off_control" and not (blinking and mode and not alt):
                    continue
                elf = t / "installed-message.elf"
                subprocess.run(
                    [
                        runner.b / "h8300-elf-ld",
                        "-m",
                        "h8300sxelf",
                        "-T",
                        t / "installed-msg.x",
                        "-e",
                        "_start",
                        "-o",
                        elf,
                        f"msg-observe{int(alt)}.o",
                        "msg-input.o",
                        folder / "msg-image.o",
                    ],
                    cwd=t,
                    check=True,
                )
                loaded = proof.sections(runner.b, elf)
                require(
                    {k: v.address for k, v in loaded.items()} == places,
                    "unexpected complete message fixture",
                )
                proof.compare_stock(loaded, image, spans)
                run = cpu(runner, elf, "--watch-cycles-int", "4000000")
                stride = 998 + legend.RAM_SIZE
                require(
                    run.returncode == 37 and run.stdout.endswith(marker),
                    "missing message exit/marker",
                )
                body = run.stdout[: -len(marker)]
                require(not len(body) % stride, "truncated message")
                rows = [body[k : k + stride] for k in range(0, len(body), stride)]
                seq = parse_events(
                    37, b"".join(row[:998] for row in rows) + marker, alt_abi=alt
                )
                mem = [row[998:] for row in rows[2:]]
                require(rows[0] == rows[1], "observer controls disagree")
                if which == "stock":
                    ref = (seq, mem)
                    if not blinking:
                        legend.verify_message(seq, mem, seq, mem, fb, logo, mode)
                        if not alt:
                            fingerprints.append(proof.digest(seq[-1].frame))
                    else:
                        frames = [e.frame for e in seq if e.kind == 3]
                        n = 5 if mode else 1
                        require(
                            [e.kind for e in seq] == [2] + [3] * n + [5]
                            and len(set(frames)) == (2 if mode else 1)
                            and all(f == frames[j % 2] for j, f in enumerate(frames))
                            and seq[-1].frame == frames[-1],
                            "inert or incorrect stock indicator cycle",
                        )
                        if mode:
                            pix = [
                                (j % 160, 8 * (j // 160) + bit)
                                for j, (x, y) in enumerate(
                                    zip(frames[0], frames[1], strict=True)
                                )
                                for bit in range(8)
                                if (x ^ y) & (1 << bit)
                            ]
                            require(
                                len(pix) == 251
                                and all(2 <= x <= 42 and 38 <= y <= 45 for x, y in pix),
                                "wrong indicator area",
                            )
                    if count_pcs and not alt and (i in (0, 1, 10) or blinking and mode):
                        for pc in instructions.keys() - visited:
                            if trap(runner, elf, pc, run.stdout):
                                visited.add(pc)
                elif which == "off_control":
                    # First off presentation must actually fetch the blank graphic.
                    mask = [
                        (j, x ^ y)
                        for j, (x, y) in enumerate(
                            zip(ref[0][2].frame, seq[2].frame, strict=True)
                        )
                        if x != y
                    ]
                    require(
                        mask == [(4 * 160 + 2, 64)] and ref[0][1].frame == seq[1].frame,
                        "inert blank-font negative control",
                    )
                else:
                    require(
                        (seq, mem) == ref,
                        f"{which} changed the complete second presentation",
                    )
                    counts["phase" if blinking else "message"] += 1
                    if which == "callsign" and blinking and mode and not alt:
                        for section in (
                            ".legend",
                            ".volts",
                            ".hide",
                            ".show",
                            ".phase_render",
                            ".phase_flush",
                        ):
                            require(
                                trap(runner, elf, title.LAYOUT[section][0], run.stdout),
                                f"missing executed {section}",
                            )
                            entries.add(section)
    require(len(set(fingerprints[-3:])) == 3, "registered name or voltage is inert")
    coverage = (
        {
            k: sum(
                size
                for pc, (name, size) in instructions.items()
                if pc in visited and name == k
            )
            for k in GROUPS
        }
        if count_pcs
        else {}
    )
    require(
        counts == {"message": 140, "phase": 8}, "missing packaged message comparisons"
    )
    if count_pcs:
        require(
            coverage == {k: z - a for k, (a, z) in GROUPS.items()},
            "stock PC evidence incomplete",
        )
    return {
        "full_message_comparisons_both_variants": counts["message"],
        "200_poll_comparisons_both_variants": counts["phase"],
        "nonframe_and_frame_ram_bytes_per_event": legend.RAM_SIZE,
        "observed_indicator_pixels": 251,
        "off_control_pixel": [2, 38],
        "callsign_entry_pc_probes": sorted(entries),
        "stock_executed_bytes_by_routine": coverage,
    }
