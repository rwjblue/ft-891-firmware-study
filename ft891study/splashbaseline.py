"""Rebuild only the three original-size PANEL 01-01 display spans, with stock behavior.

No external objects, patch descriptions, destinations, alternate addresses, or
hardware interfaces. All wrapper work takes place in the private CPU scratch.
"""

import os
import re
import subprocess

from . import splashproof as proof
from . import stock
from .h8cc import ROOT, compile_c

# Original entry, exact size, and expected *relocated* baseline C. Nothing
# outside these functions may change, including their two stock callers.
LAYOUT = {
    ".panel_logo": (
        0x219C,
        40,
        "ab2398a57fad50a3d07935129c0cd02efcd2c36967f88f5e5f05f83f40e0f3ef",
    ),
    ".panel_black": (
        0x5B88,
        16,
        "db5aca03533b0f23c099b8367f6fbf002c8428871168d45f126ea1a6fa7dbdde",
    ),
    ".panel_fill": (
        0x5BA6,
        20,
        "5afeea2231529fe41e4e58404990b315caa33e94f19956324921e3653f63bc9a",
    ),
}
UNIT = "c/panel_boot_h8.c"
HEADER = "c/panel_splash.h"
LINKER = "c/panel_boot_h8.x"
FILENAME = "AH065_P_V0101.SFL"
DECODED = "8ed905896709beaaf9071207400e406d35ef091f039203b28d6d81d7c4de962a"
PACKED = "454a2de8595a57842e9e68d9134e52cb7287764e13c11f18f93ff56e3d40f549"
META = re.compile(rb"\[([^]\r\n]+)\][ \t]+([^\r\n]*?)[ \t]+\*\*\r?$", re.M)
CHECKSUM = re.compile(rb"(\[CHECK SUM\][ \t]+)([0-9A-F]{8})(\(00000-5FFFF\))")


def must(ok, msg):
    if not ok:
        raise ValueError(msg)


def panel_profile():
    (panel,) = (c for c in stock.profile()["component"] if c["board"] == "PANEL")
    must(
        (panel["name"], panel["version"]) == (FILENAME, "01-01"),
        "wrong board/revision for bounded baseline",
    )
    return panel


def build(t, bindir, docker):
    snapshot = t / "source"
    sources = {}
    for path in (UNIT, HEADER, LINKER):
        data = (ROOT / path).read_bytes()
        dest = snapshot / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        sources[path] = proof.digest(data)
    gcc = ["h8300-linux-gnu-gcc", "-dumpfullversion"]
    if docker:
        gcc = [
            "docker",
            "run",
            "--pull=never",
            "--rm",
            "--network",
            "none",
            "--read-only",
            docker,
            *gcc,
        ]
    version = subprocess.check_output(gcc, text=True).strip()
    must(version == "16.2.1", "bounded baseline requires H8 GCC 16.2.1")
    obj = t / "boot.o"
    compile_c(UNIT, obj, bindir, docker, root=snapshot, headers=(HEADER,))
    obj_hash = proof.digest(obj.read_bytes())
    linker = bindir / "h8300-elf-ld"
    subprocess.run(
        [
            linker,
            "-m",
            "h8300sxelf",
            "--relax",
            "-Map",
            "boot.map",
            "-T",
            snapshot / LINKER,
            "-o",
            "boot.elf",
            "boot.o",
        ],
        cwd=t,
        check=True,
    )
    must(
        proof.digest(obj.read_bytes()) == obj_hash, "bounded object changed during link"
    )
    elf = t / "boot.elf"
    parts = proof.sections(bindir, elf)
    link_map = (t / "boot.map").read_text()
    mapping = re.findall(
        r"^[ \t]+(\.\S+)[ \t]+(0x[\da-f]+)[ \t]+(0x[\da-f]+)[ \t]+boot\.o[ \t]*$",
        link_map,
        re.M,
    )
    mapped = [(n, int(a, 16), int(z, 16)) for n, a, z in mapping if n in LAYOUT]
    must(
        sorted(mapped) == sorted((n, a, b) for n, (a, b, _) in LAYOUT.items()),
        "bounded C map disagrees with original function layout",
    )
    must(set(parts) == set(LAYOUT), "unexpected loadable output in bounded C link")
    for name, (addr, size, sha) in LAYOUT.items():
        part = parts[name]
        must(
            (part.address, len(part.data), proof.digest(part.data))
            == (addr, size, sha),
            f"bounded baseline does not match fixed C build: {name}",
        )
    return parts, {
        "sources": sources,
        "object_sha256": obj_hash,
        "linker_script": LINKER,
        "link_map_sections": mapped,
        "gcc": version,
        "binutils": subprocess.check_output(
            [linker, "--version"], text=True
        ).splitlines()[0],
        "assembler": subprocess.check_output(
            [bindir / "h8300-elf-as", "--version"], text=True
        ).splitlines()[0],
    }


def bounds(layout, image_size):
    edges = sorted((off, off + size, n) for n, (off, size, _) in layout.items())
    prior = 0
    for off, end, _ in edges:
        must(
            prior <= off < end <= image_size,
            "overlapping or out-of-range display extent",
        )
        prior = end
    return edges


def validate_image(pristine, decoded, parts, *, callsign=False):
    from . import splashcallsign

    layout = splashcallsign.LAYOUT if callsign else LAYOUT
    must(
        len(pristine) == len(decoded) and set(parts) == set(layout),
        "wrong bounded PANEL extent or length",
    )
    records = []
    cursor = 0
    for start, end, name in bounds(layout, len(pristine)):
        p = parts[name]
        must(
            pristine[cursor:start] == decoded[cursor:start],
            "difference outside the three display spans",
        )
        must(
            p.address == start
            and len(p.data) == end - start
            and proof.digest(p.data) == layout[name][2]
            and decoded[start:end] == p.data,
            f"finished PANEL differs from bounded C link: {name}",
        )
        records.append(
            {
                "section": name,
                "start": start,
                "end": end,
                "sha256": proof.digest(p.data),
                "stock_sha256": proof.digest(pristine[start:end]),
                "bytes_different_from_stock": sum(
                    a != b for a, b in zip(p.data, pristine[start:end], strict=True)
                ),
            }
        )
        cursor = end
    must(
        pristine[cursor:] == decoded[cursor:],
        "difference outside the three display spans",
    )
    return records


def metadata(packed):
    header, separator, _ = packed[:2048].partition(b"\r\nVS")
    must(
        separator and CHECKSUM.search(header),
        "unrecognized stock PANEL wrapper metadata",
    )
    fields = META.findall(header)
    values = {k.decode("ascii"): v.decode("ascii").strip() for k, v in fields}
    must(
        len(fields) == len(values)
        and set(values)
        == {
            "FILENAME",
            "DATE",
            "CPU",
            "PRODUCT NAME",
            "FIRM Version",
            "R code",
            "CHECK SUM",
        }
        and values["FILENAME"] == FILENAME,
        "unexpected PANEL header field set",
    )
    return header, values


def prepare(t, bindir, docker, pristine, *, callsign=False):
    """Encode one fixed source link in temporary storage. Never deliver it here."""
    from . import splashcallsign

    layout = splashcallsign.LAYOUT if callsign else LAYOUT
    board = panel_profile()
    must(
        len(pristine) == board["decoded_bytes"]
        and proof.digest(pristine) == board["decoded_sha256"],
        "baseline requires the exact stock PANEL image",
    )
    work = t / ("bounded-callsign" if callsign else "bounded-baseline")
    work.mkdir(mode=0o700)
    packed = (t / "panel.SFL").read_bytes()
    must(
        proof.digest(packed) == board["sha256"],
        "expected the exact stock PANEL wrapper",
    )
    header, meta = metadata(packed)
    if callsign:
        assets = splashcallsign.audit_assets(pristine)
        parts, report = splashcallsign.build(work, bindir, docker)
        report["data_ownership"] = assets
    else:
        parts, report = build(work, bindir, docker)
    from .splashmeasure import measure

    objects = tuple(splashcallsign.UNITS) if callsign else ("boot.o",)
    executable = [
        n for n in layout if not callsign or splashcallsign.OWNERS[n] != "tiles.o"
    ]
    report["source_bytes"] = measure(
        work,
        bindir,
        parts,
        objects,
        work / "source" / report["linker_script"],
        executable,
    )
    # Compose from fixed function contributions, not a user-provided patch.
    pieces = []
    cursor = 0
    for start, end, name in bounds(layout, len(pristine)):
        pieces.extend((pristine[cursor:start], parts[name].data))
        cursor = end
    image = b"".join((*pieces, pristine[cursor:]))
    validate_image(pristine, image, parts, callsign=callsign)
    linker_image = work / "link.bin"
    linker_image.write_bytes(image)
    sfl = work / FILENAME
    decoder = t / "decoder"

    def codec(*args):
        proc = subprocess.run(
            [decoder, *args], capture_output=True, timeout=20, check=False
        )
        must(proc.returncode == 0, f"offline PANEL {args[0]} failed")

    codec(
        "encode",
        "-in",
        linker_image,
        "-out",
        sfl,
        "-firm",
        meta["FIRM Version"],
        "-rcode",
        meta["R code"],
        "-date",
        meta["DATE"],
    )
    linker_image.unlink()
    finished = sfl.read_bytes()
    output_header, _ = metadata(finished)
    expected_header = CHECKSUM.sub(
        lambda m: m[1] + f"{sum(image) & 0xFFFFFFFF:08X}".encode() + m[3], header
    )
    must(
        output_header == expected_header,
        "finished PANEL wrapper changed stock metadata",
    )
    audit = work / "decoded"
    audit.mkdir(mode=0o700)
    path = audit / "panel.bin"
    must(not os.path.lexists(path), "unexpected preexisting decoded result")
    codec("decode", "-in", sfl, "-out", path)
    data = path.read_bytes()
    report["installed_ranges"] = validate_image(
        pristine, data, parts, callsign=callsign
    )
    report["decoded_sha256"] = proof.digest(data)
    report["sfl_sha256"] = proof.digest(finished)
    report["stock_panel_sha256"] = board["decoded_sha256"]
    report["stock_sfl_sha256"] = board["sha256"]
    must(
        (report["decoded_sha256"], report["sfl_sha256"])
        == (
            (splashcallsign.DECODED, splashcallsign.PACKED)
            if callsign
            else (DECODED, PACKED)
        ),
        "complete bounded display fingerprints differ",
    )
    report["metadata_preserved_except_checksum"] = True
    report["wrapper_fields"] = meta
    report["wrapper_name"] = FILENAME
    return audit, report
