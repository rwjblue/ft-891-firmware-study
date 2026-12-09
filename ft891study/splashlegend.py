"""CPU-only reconstruction of the second logo presentation. Never encode an SFL."""

import re
import subprocess

from . import splashproof as proof
from .h8cc import ROOT, compile_c

START, END = 0x21C4, 0x2292
SIZE = 184
SHA = "94d1effcc4432e8a430750074c5d8891a46bb52ca1ee84aa34bc41d89c57d01d"
UNIT, HEADER, LINKER = (
    "c/panel_legend_h8.c",
    "c/panel_splash.h",
    "c/panel_legend_h8.x",
)
RAM_START, RAM_SIZE = 0xFF2002, 0x9FDE
ROM = {
    ".before_legend": (0x1A00, START, 0),
    ".after_legend": (END, 0x5A72, 0),
    ".render_tables": (0x5B88, 0x7C72, 0),
    ".copy_helper": (0x7E22, 0x7E46, 0),
    ".finish_message": (0x8114, 0x8132, 0),
    ".message_caller": (0x8F92, 0x8FB0, 0),
    ".art_tables": (0x96A0, 0x60000, 0),
}


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def build(t, b, docker):
    root = t / "legend-source"
    hashes = {}
    for name in (UNIT, HEADER, LINKER):
        data = (ROOT / name).read_bytes()
        dest = root / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        hashes[name] = proof.digest(data)
    obj = t / "legend.o"
    compile_c(UNIT, obj, b, docker, root=root, headers=(HEADER,))
    obj_sha = proof.digest(obj.read_bytes())
    subprocess.run(
        [
            b / "h8300-elf-ld",
            "-m",
            "h8300sxelf",
            "--relax",
            "-Map",
            "legend.map",
            "-T",
            root / LINKER,
            "-o",
            "legend.elf",
            obj.name,
        ],
        cwd=t,
        check=True,
    )
    parts = proof.sections(b, t / "legend.elf")
    rows = re.findall(
        r"^\s+\.legend\s+(0x[\da-f]+)\s+(0x[\da-f]+)\s+legend\.o[ \t]*$",
        (t / "legend.map").read_text(),
        re.M,
    )
    require(
        set(parts) == {".legend"}
        and [(int(a, 16), int(n, 16)) for a, n in rows] == [(START, SIZE)],
        "unexpected legend object contribution",
    )
    stage = parts[".legend"]
    require(
        (stage.address, len(stage.data), proof.digest(stage.data)) == (START, SIZE, SHA)
        and proof.digest(obj.read_bytes()) == obj_sha,
        "unexpected linked text preparation",
    )
    return stage, {
        "sources": hashes,
        "object_sha256": obj_sha,
        "stage_sha256": SHA,
        "bytes": SIZE,
    }


def cases():
    # Exercise every registered-name length, both kinds of trailing padding,
    # each BCD nibble value and both branches of the stock hold selection.
    for n in range(32):
        length = n % 11
        text = bytearray(b"A BCD7WXYZ"[:length])
        if text and text[-1] == 32:
            text[-1] = ord("Z")
        yield (
            bytes(text).ljust(10, b"\0" if n & 1 else b" "),
            n & 15,
            (n & 15) * 16 + (15 - n % 16),
            (n & 15) + (128 if n >= 16 else 0),
        )
    # Identical contexts, changing only the name and then the voltage.
    yield b" " * 10, 1, 0x38, 0
    yield b"N1RWJ     ", 1, 0x38, 0
    yield b"N1RWJ     ", 0, 0x97, 0


def verify_message(original, ram, actual, result, fb, logo, mode):
    require(
        original == actual and ram == result,
        "C differs from complete stock message presentation",
    )
    require(
        len(ram) == len(original) == 3 and all(len(data) == RAM_SIZE for data in ram),
        "truncated application RAM observation",
    )
    require(
        original[0].frame == fb
        and original[0].state == 255
        and original[0].guards == (0x91, 0x69)
        and original[1].frame == original[2].frame
        and original[1].frame[:640] == logo[:640],
        "wrong stock message framebuffer boundary",
    )
    offset = 0xFF2D1E - RAM_START
    ticks = int.from_bytes(ram[-1][offset : offset + 2])
    require(
        ticks == (500 if mode & 128 else 100 * (mode & 15)),
        "wrong stock message countdown",
    )


def compare(runner, stage, logo, parse_events, marker):
    t, b, image = runner.folder, runner.b, runner.stock_image
    fixture = ROOT / "tests/h8/splash"
    obs = t / "legend-observer.s"
    obs.write_text(".set LEGEND_RAM,1\n" + (fixture / "observe.s").read_text())
    for alt in (False, True):
        runner.assemble(obs, f"legend-observer{int(alt)}.o", alt_abi=alt)

    places = {
        **{k: a for k, (a, _, _) in ROM.items()},
        ".legend": START,
        ".watchdog": 0x83C6,
        ".lcd": 0x5A72,
        ".fixture": 0x70000,
        ".seed": 0xFF24F5,
        ".state": 0xFF2D59,
        ".request_ram": 0xFF28BA,
    }
    (t / "legend-case.x").write_text(
        "SECTIONS {\n"
        + "".join(
            f" {k} {a:#x} : {{ *({k}) }}\n"
            for k, a in sorted(places.items(), key=lambda row: row[1])
        )
        + "}\n"
    )
    (t / "legend-stage.bin").write_bytes(stage.data)
    imports = (
        ".h8300sx\n"
        + "".join(
            f'.section {k},"ax"\n.incbin "panel.bin",{a},{z - a}\n'
            for k, (a, z, _) in ROM.items()
        )
        + '.section .legend,"ax"\n'
    )
    for label, body in (
        ("stock", f'.incbin "panel.bin",{START},{END - START}\n'),
        (
            "study",
            f'.incbin "legend-stage.bin"\n.incbin "panel.bin",{START + SIZE},{END - START - SIZE}\n',
        ),
    ):
        src = t / f"legend-{label}.s"
        src.write_text(imports + body)
        runner.assemble(src, f"legend-{label}.o")

    def execute(label, alt, probes=False):
        elf = t / "legend-case.elf"
        subprocess.run(
            [
                b / "h8300-elf-ld",
                "-m",
                "h8300sxelf",
                "-T",
                "legend-case.x",
                "-e",
                "_start",
                "-o",
                elf,
                f"legend-observer{int(alt)}.o",
                "legend-input.o",
                f"legend-{label}.o",
            ],
            cwd=t,
            check=True,
        )
        parts = proof.sections(b, elf)
        require(
            {k: v.address for k, v in parts.items()} == places,
            "wrong complete message fixture sections",
        )
        proof.compare_stock(parts, image, ROM)
        want = (
            image[START:END]
            if label == "stock"
            else stage.data + image[START + SIZE : END]
        )
        require(
            parts[".legend"].data == want, "wrong text-stage bytes in final CPU link"
        )
        pr = subprocess.run(
            [runner.sim, "--h8300sx", "--watch-cycles-int", "3000000", elf],
            cwd=t,
            capture_output=True,
            timeout=15,
            check=False,
        )
        require(
            pr.returncode == 37 and pr.stdout.endswith(marker),
            "missing complete message exit/marker",
        )
        stride = 998 + RAM_SIZE
        if probes:
            # Both the C entry and its original continuation occur after the
            # two protocol controls and the logo watchdog, before the flush.
            for pc, hit in ((START, True), (END, True), (START + SIZE, False)):
                probe = subprocess.run(
                    [runner.sim, "--h8300sx", "--watch-pc-int", hex(pc), elf],
                    cwd=t,
                    capture_output=True,
                    timeout=15,
                    check=False,
                )
                ok = (
                    (
                        probe.returncode == 5
                        and b"signal 5" in probe.stderr
                        and probe.stdout == pr.stdout[: 3 * stride]
                    )
                    if hit
                    else (probe.returncode == 37 and probe.stdout == pr.stdout)
                )
                require(ok, "missing text preparation PC boundary")
        payload = pr.stdout[: -len(marker)]
        require(len(payload) == 5 * stride, "wrong complete message observation count")
        rows = [payload[i : i + stride] for i in range(0, len(payload), stride)]
        events = parse_events(37, b"".join(r[:998] for r in rows) + marker, alt_abi=alt)
        require(
            rows[0] == rows[1] and [e.kind for e in events] == [2, 3, 5],
            "unexpected complete message service order",
        )
        return events, [r[998:] for r in rows[2:]]

    fingerprints = []
    inputs = list(cases())
    for index, (name, tens, bcd, mode) in enumerate(inputs):
        fields = bytearray(90)
        fields[:6] = bytes(range(21, 27))
        fields[48:61] = bytes([mode]) + name + bytes([tens, bcd])
        (t / "legend-input.bin").write_bytes(fields)
        fb = (
            bytes(960)
            if index & 1 or index >= len(inputs) - 3
            else bytes((17 * x + 73) % 256 for x in range(960))
        )
        (t / "frame.bin").write_bytes(b"\x91" + fb + b"\x69")
        runner.assemble(fixture / "legend.s", "legend-input.o")
        for alt in (False, True):
            original, ram = execute("stock", alt)
            actual, result = execute("study", alt, probes=index == 0 and not alt)
            verify_message(original, ram, actual, result, fb, logo, mode)
        fingerprints.append(proof.digest(original[-1].frame))
    require(len(set(fingerprints[-3:])) == 3, "inert stock name or voltage draw")
    return len(inputs) * 2
