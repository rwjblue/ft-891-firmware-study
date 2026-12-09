"""Compare PANEL graphics in H8 simulation. No device access or final output pair."""

import argparse
import hashlib
import os
import struct
import subprocess
import sys
import tempfile
from dataclasses import dataclass, replace
from itertools import product
from pathlib import Path, PurePosixPath
from zipfile import BadZipFile, ZipFile

from . import (
    splashbaseline,
    splashcallsign,
    splashlegend,
    splashproof,
    splashrequest,
    stock,
)
from .h8cc import ROOT, binutils, compile_c
from .voltmeter import pinned_file

FIXTURE = ROOT / "tests/h8/splash"
CONTROL, WATCH, FLUSH, TICK, END = range(1, 6)
MARKER = b"SPLASH-DONE\n"
GUARDS = (0x91, 0x69)
SEEDED = tuple(0x11111111 * i for i in range(1, 8))
ALTERNATE = (
    0x817392AF,
    0xAB7813CC,
    0x31BC7051,
    0x983FCF0B,
    0x52AB2991,
    0xE0273D61,
    0xAC1E513B,
)
# Independent pixel-space specification. The target renderer uses column masks.
LETTERS = (
    ("#...#", "##..#", "##..#", "#.#.#", "#..##", "#..##", "#...#"),
    ("..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."),
    ("####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"),
    ("#...#", "#...#", "#...#", "#.#.#", "#.#.#", "#.#.#", ".#.#."),
    ("..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.."),
)


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def expected(art, custom, *, glyph_y=34):
    require(len(art) == 184, "expected 92 two-byte columns")
    frame = bytearray(960)
    frame[354:446] = art[1::2]
    frame[514:606] = art[0::2]
    if custom:
        for n, letter in enumerate(LETTERS):
            for row, line in enumerate(letter, glyph_y):
                for x, dot in enumerate(line, 65 + 6 * n):
                    if dot == "#":
                        frame[row // 8 * 160 + x] |= 1 << (row % 8)
    return bytes(frame)


@dataclass(frozen=True, repr=False)
class Event:
    kind: int
    regs: tuple
    ccr: int
    state: int
    guards: tuple
    frame: bytes


def events(rc, stdout, *, alt_abi=False):
    size = 998
    require(rc == 37 and stdout.endswith(MARKER), "missing H8 exit 37 or end marker")
    data = stdout[: -len(MARKER)]
    require(len(data) % size == 0, "truncated H8 observer record")
    result = []
    for off in range(0, len(data), size):
        row = data[off : off + size]
        result.append(
            Event(
                row[34],
                struct.unpack(">8I", row[:32]),
                row[32],
                row[-1],
                (row[35], row[996]),
                row[36:996],
            )
        )
    seeded = ALTERNATE if alt_abi else SEEDED
    require(
        len(result) >= 3
        and result[0] == result[1]
        and result[0].kind == CONTROL
        and result[0].ccr == (0xA1 if alt_abi else 0x84)
        and result[0].regs == (*seeded, 0x7FFFC)
        and result[-1].kind == END
        and result[-1].regs[7] == 0x7FFFC,
        "observer register/flags/stack control failed",
    )
    return result[2:]


def safe_temp():
    parent = Path(tempfile.gettempdir()).resolve()
    require(
        not any(
            os.path.lexists(p / mark)
            for p in (parent, *parent.parents)
            for mark in (".git", ".jj")
        ),
        "private scratch must be outside Git/jj",
    )
    # Probe the actual directory, not an inherited GIT_DIR, ceiling or worktree.
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    check = subprocess.run(
        ["git", "-C", parent, "rev-parse", "--git-dir"],
        env={**env, "LC_ALL": "C", "GIT_DISCOVERY_ACROSS_FILESYSTEM": "1"},
        capture_output=True,
        check=False,
    )
    require(
        check.returncode == 128
        and check.stderr.rstrip(b"\n")
        == b"fatal: not a git repository (or any of the parent directories): .git",
        "could not confirm private scratch is outside Git",
    )
    return tempfile.TemporaryDirectory(prefix="ft891-splash-", dir=parent)


# fventuri/ft891-internals at 156933cc63c55f244a45c2d22953d5cfb19d82d6.
REFERENCE_DECODER_SHA256 = (
    "1caf2c7af9c506218fe08c13c27c0b2a85d6f4568c779bc68097e1684769ab9d"
)


def corroborate_panel(folder, reference_decoder, authenticated, *, packed=None):
    with reference_decoder.open("rb") as source:
        body = source.read(4836 + 1)
    require(
        splashproof.digest(body) == REFERENCE_DECODER_SHA256,
        "expected the pinned FT-891 Internals read-only decoder",
    )
    # Execute precisely the authenticated snapshot, never the supplied pathname.
    snapshot = folder / "reference-decoder.py"
    out = folder / "reference-panel.bin"
    require(not os.path.lexists(out), "unexpected existing reference result")
    with snapshot.open("xb") as saved:
        saved.write(body)
    check = subprocess.run(
        [sys.executable, "-I", "-B", snapshot, packed or folder / "panel.SFL", out],
        cwd=folder,
        capture_output=True,
        timeout=20,
        check=False,
    )
    require(check.returncode == 0, "reference PANEL decode failed")
    with out.open("rb") as stream:
        require(
            stream.read(len(authenticated) + 1) == authenticated,
            "reference PANEL decode disagrees with authenticated image",
        )


def private_panel(folder, checkout, stock_zip, reference_decoder=None):
    reference = stock.profile()
    with stock_zip.open("rb") as src:
        body = src.read(reference["archive"]["bytes"] + 1)
    require(
        len(body) == reference["archive"]["bytes"]
        and hashlib.sha256(body).hexdigest() == reference["archive"]["sha256"],
        "expected the exact December 2022 stock ZIP",
    )
    archive = folder / "release.zip"
    archive.write_bytes(body)
    require(
        all(ok for ok, _ in stock.inventory(archive, reference)),
        "stock member mismatch",
    )
    entry = next(e for e in reference["component"] if e["board"] == "PANEL")
    with ZipFile(archive) as z:
        (member,) = [
            m for m in z.infolist() if PurePosixPath(m.filename).name == entry["name"]
        ]
        packed = folder / "panel.SFL"
        packed.write_bytes(z.read(member))
    # Use only the audited host decoder's source and module. No radio tool is invoked.
    for name in ("go.mod", "cmd/ft891patch/main.go"):
        dest = folder / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(pinned_file(checkout, name))
    go = Path(
        subprocess.check_output(["mise", "where", "go@1.21.13"], text=True).strip()
    )
    decoder = folder / "decoder"
    subprocess.run(
        [go / "bin/go", "build", "-o", decoder, "./cmd/ft891patch"],
        cwd=folder,
        env={
            **os.environ,
            "GOROOT": str(go),
            "CGO_ENABLED": "0",
            "GOENV": "off",
            "GOWORK": "off",
            "GOFLAGS": "",
            "GOPROXY": "off",
            "GOTOOLCHAIN": "local",
        },
        check=True,
    )
    panel = folder / "panel.bin"
    decoded = subprocess.run(
        [decoder, "decode", "-in", packed, "-out", panel],
        capture_output=True,
        check=False,
    )
    require(decoded.returncode == 0, "could not decode authenticated stock PANEL")
    image = panel.read_bytes()
    require(
        len(image) == entry["decoded_bytes"]
        and hashlib.sha256(image).hexdigest() == entry["decoded_sha256"],
        "wrong decoded PANEL",
    )
    if reference_decoder is not None:
        corroborate_panel(folder, reference_decoder, image)
    return image[0x9AE8 : 0x9AE8 + 184]


class Fixture:
    def __init__(self, folder, docker, private):
        self.folder = folder
        self.b = binutils()
        self.sim = (
            Path(
                subprocess.check_output(
                    ["mise", "where", "http:ft891-h8-sim@17.2-cw1"], text=True
                ).strip()
            )
            / "bin/h8300-elf-run"
        )
        self.assemble(FIXTURE / "observe.s", "observe.o")
        self.stock_image = None
        self.installed = {}
        if private:
            panel = next(
                c for c in stock.profile()["component"] if c["board"] == "PANEL"
            )
            data = (folder / "panel.bin").read_bytes()
            require(
                len(data) == panel["decoded_bytes"]
                and splashproof.digest(data) == panel["decoded_sha256"],
                "stock oracle requires the exact decoded PANEL",
            )
            self.stock_image = data  # immutable reference for every later ELF check
            self.assemble(FIXTURE / "stock.s", "stock.o")
            self.assemble(FIXTURE / "tiles.s", "tiles.o")
            self.assemble(FIXTURE / "observe.s", "observe-alt.o", alt_abi=True)
        snapshot = folder / "model-source"
        self.sources = {}
        self.objects = {}
        self.model_ranges = None
        for path in (
            "c/panel_splash.c",
            "c/panel_splash.h",
            "c/panel_letters.h",
            "tests/h8/splash/model.c",
        ):
            body = (ROOT / path).read_bytes()
            dest = snapshot / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(body)
            self.sources[path] = splashproof.digest(body)
        for path, obj in (
            ("c/panel_splash.c", "display.o"),
            ("tests/h8/splash/model.c", "model.o"),
        ):
            compile_c(
                path,
                folder / obj,
                self.b,
                docker,
                root=snapshot,
                headers=("c/panel_splash.h", "c/panel_letters.h"),
            )
            self.objects[obj] = splashproof.digest((folder / obj).read_bytes())
        self.display_parts = splashproof.sections(
            self.b, folder / "display.o", executable=False
        )

    def attach(self, variant, audit):
        """Accept only a pinned fresh decode; import it, never its build objects."""
        digest = {
            "baseline": splashbaseline.DECODED,
            "callsign": splashcallsign.DECODED,
        }[variant]
        image = (audit / "panel.bin").read_bytes()
        require(splashproof.digest(image) == digest, "wrong finished PANEL decode")
        obj = audit / "installed.o"
        self.assemble(FIXTURE / "stock.s", obj, cwd=audit)
        self.installed[variant] = (obj, image)

    def assemble(self, source, obj, *, cwd=None, alt_abi=False):
        # The three simulator-only write traps use an odd magic address, which
        # binutils warns about. Do not suppress unexpected assembler diagnostics.
        p = subprocess.run(
            [
                self.b / "h8300-elf-as",
                *(["--defsym", "ALT_ABI=1"] if alt_abi else []),
                "-o",
                obj,
                source,
            ],
            cwd=cwd or self.folder,
            capture_output=True,
            check=False,
        )
        if p.returncode:
            raise ValueError(
                f"assembly failed: {Path(source).name} (status {p.returncode})"
            )
        unexpected = [
            s
            for s in p.stderr.decode().splitlines()
            if s.strip()
            and not (
                s.endswith(("Assembler messages:", "Info: macro invoked from here"))
                or "Warning: branch operand has odd offset (c7)" in s
            )
        ]
        require(
            not unexpected, f"unexpected assembler diagnostics: {Path(source).name}"
        )

    def run(
        self,
        name,
        fb,
        state,
        art,
        callsign=False,
        *,
        at_first_flush=None,
        packaged=False,
        pc_checks=False,
        alt_abi=False,
    ):
        require(len(fb) == 960 and len(art) == 184, "invalid fixture data")
        private = name not in {"model", "wrong_pixel"}
        sprite = name in {"sprite_logo", "sprite_caption", "sprite_wrong_shift"}
        starts = {
            "boot": "jmp @0x11be:24",
            "other": "jmp @0x8f92:24",
            # A preceding draw in the same CPU run; then enter the untouched stock caller.
            "redraw": "jsr @0x219c:24\njmp @0x11be:24",
            "fill": "jsr @0x5b98:24",
            "postdraw": "jmp @0x11c2:24",  # resume the unmodified caller before its flush
            "model": "jsr @_run_model",
            "wrong_pixel": "jsr @_run_wrong_pixel",
        }
        t = self.folder
        (t / "frame.bin").write_bytes(bytes([GUARDS[0]]) + fb + bytes([GUARDS[1]]))
        (t / "asset.bin").write_bytes(art + bytes([bool(callsign)]))
        src = '.h8300sx\n.section .fixture,"ax"\n.global _scenario\n_scenario:\n'
        if name == "postdraw":
            # Replay the known stock flush entry context; this is deliberately
            # NOT a claim that the separate C fixture returns via the stock ABI.
            require(
                at_first_flush is not None
                and at_first_flush.kind == FLUSH
                and at_first_flush.regs[7] == 0x7FFFC,
                "missing stock handoff context",
            )
            (t / "handoff.bin").write_bytes(
                struct.pack(
                    ">7IBB",
                    *at_first_flush.regs[:7],
                    at_first_flush.ccr,
                    at_first_flush.ccr,
                )
            )
            src += "".join(f"mov.l @handoff+{4 * i}:32,er{i}\n" for i in range(7))
            src += "ldc.w @handoff+28:32,ccr\n"
        start = "jsr @_test_resident_sprite" if sprite else starts[name]
        src += start + "\njmp @_finish\n"
        if name == "postdraw":
            src += '.balign 2\nhandoff:\n.incbin "handoff.bin"\n'
        src += (
            '.section .seed,"aw"\n.incbin "frame.bin"\n.section .state,"aw"\n.byte '
            + str(state)
            + "\n"
        )
        if not private:
            src += '.section .test_asset,"a"\n.incbin "asset.bin"\n'
        if sprite:
            # Take the independent original columns from the compiled C's data.
            # Only gaps and an empty lower page are supplied; the stock renderer
            # performs the vertical shift. No composite or substitute logo.
            glyphs = self.display_parts[".rodata"].data
            require(len(glyphs) == 25, "unexpected model lettering")
            columns = b"\0".join(glyphs[n : n + 5] for n in range(0, 25, 5))
            (t / "tiles.bin").write_bytes(b"".join(bytes((0, v)) for v in columns))
            # These few immutable bytes live in the test fixture section.
            src += (
                '.section .fixture,"ax"\n.global _test_tiles, _test_with_tiles, _test_tile_shift\n'
                '_test_tiles: .incbin "tiles.bin"\n_test_with_tiles: .byte '
                + str(int(name != "sprite_logo"))
                + "\n_test_tile_shift: .byte "
                + str(0 if name == "sprite_wrong_shift" else 2)
                + "\n"
            )
        (t / "scenario.s").write_text(src)
        self.assemble(t / "scenario.s", "scenario.o")
        image = self.stock_image
        if packaged:
            require(
                packaged in self.installed
                and name in {"boot", "redraw", "other", "fill"},
                "packaged run must enter a real stock path",
            )
            obj, image = self.installed[packaged]
            objects = [obj]  # Only .incbin data from the finished SFL. No C objects.
        else:
            objects = ["stock.o"] if private else ["display.o", "model.o"]
            if sprite:
                objects.append("tiles.o")
        layout = "stock.x" if private else "model.x"
        elf = t / "fixture.elf"
        link_map = t / "model.map"
        if not private:
            require(
                all(
                    splashproof.digest((t / obj).read_bytes()) == self.objects[obj]
                    for obj in objects
                ),
                "model object differs from source snapshot build",
            )
            link_map.unlink(missing_ok=True)
        subprocess.run(
            [
                self.b / "h8300-elf-ld",
                "-m",
                "h8300sxelf",
                "-T",
                FIXTURE / layout,
                "-e",
                "_start",
                *([] if private else ["-Map", link_map]),
                "-o",
                elf,
                "observe-alt.o" if alt_abi else "observe.o",
                "scenario.o",
                *objects,
            ],
            cwd=t,
            check=True,
        )
        loaded = splashproof.sections(self.b, elf)
        if private:
            require(
                image is not None, "display fixture requires an authenticated decode"
            )
            splashproof.compare_stock(loaded, image)
        else:
            ranges = splashproof.model_contributions(
                link_map.read_text(), loaded, self.display_parts
            )
            require(
                self.model_ranges is None or self.model_ranges == ranges,
                "model renderer changed between test links",
            )
            self.model_ranges = ranges
        # Never send the framebuffer/trace to the terminal, including on failure.
        p = subprocess.run(
            [self.sim, "--h8300sx", "--watch-cycles-int", "4000000", elf],
            cwd=t,
            capture_output=True,
            timeout=10,
            check=False,
        )
        seen = events(p.returncode, p.stdout, alt_abi=alt_abi)
        if pc_checks:
            require(
                packaged and name == "boot", "PC probes require a packaged startup run"
            )
            self.check_pcs(elf, p.stdout, callsign=packaged == "callsign")
        return seen

    def check_pcs(self, elf, full, *, callsign=False):
        # Separate processes, same unmodified ELF. A PC trap before and after the
        # first watchdog is distinguishable by the complete emitted output prefix.
        for address, prefix_events in (
            (0x219C, 2),
            (0x5B88, 2),
            (0x5BA6, 3),
            *([(splashcallsign.LAYOUT[".caption"][0], 3)] if callsign else []),
            (0x91000, None),
        ):
            probe = subprocess.run(
                [self.sim, "--h8300sx", "--watch-pc-int", hex(address), elf],
                check=False,
                cwd=self.folder,
                capture_output=True,
                timeout=10,
            )
            if prefix_events is None:  # Off-path control must run to the real marker.
                require(
                    probe.returncode == 37 and probe.stdout == full,
                    "off-path PC probe did not finish normally",
                )
            else:
                require(
                    probe.returncode == 5
                    and b"signal 5" in probe.stderr
                    and probe.stdout == full[: prefix_events * 998],
                    "missing installed display PC observation",
                )


def check_model(run, initial, state, art, custom, *, wrong_pixel=False):
    seen = run("wrong_pixel" if wrong_pixel else "model", initial, state, art, custom)
    require([s.kind for s in seen] == [WATCH, END], "C watchdog call order")
    require(
        seen[0].frame == initial and seen[0].state == state, "C watchdog after clear"
    )
    end = seen[-1]
    require(end.guards == GUARDS and end.state == state & 0xFE, "C clear state/guards")
    require(end.regs[4:7] == SEEDED[4:7], "C test-call ABI")
    require(
        end.frame == expected(art, custom),
        "C framebuffer differs from pixel specification",
    )
    return end.frame


def check_ordinary(event, baseline, custom):
    require(event.guards == (0x91, 0), "ordinary stock neighboring bytes differ")
    ink = bytes(a ^ b for a, b in zip(baseline, custom, strict=True))
    lit = sum(b.bit_count() for b in ink)
    remaining = sum((b & m).bit_count() for b, m in zip(event.frame, ink, strict=True))
    require(
        (lit, remaining) == (75, 43),
        "ordinary screen retained unexpected callsign pixels",
    )
    # Regression fingerprint for this one neutral operating message, not a
    # physical LCD reference. The stock screen is not blank below the logo.
    require(
        hashlib.sha256(event.frame).hexdigest()
        == "27891383c71e3840d65a4b81f8ecff7ce29c0c5d7f446cebdf7c4976e579ec84",
        "ordinary stock frame fingerprint differs",
    )


def check_private(run, initial, state, art, baseline, custom):
    seq = run("boot", initial, state, art)
    require(
        [s.kind for s in seq]
        == [WATCH, FLUSH] + [TICK] * 37 + [WATCH, WATCH, FLUSH, END],
        "unexpected stock startup service order",
    )
    require(
        seq[0].frame == initial and seq[0].state == state, "stock service order/state"
    )
    require(
        all(
            e.frame == baseline and e.guards == GUARDS and e.state == state & 0xFE
            for e in seq[1:39]
        ),
        "stock startup frame/hold differs from C",
    )
    ordinary = seq[-2]
    check_ordinary(ordinary, baseline, custom)
    require(
        ordinary.frame != baseline
        and (ordinary.frame, ordinary.state, ordinary.guards)
        == (seq[-1].frame, seq[-1].state, seq[-1].guards),
        "did not reach a distinct ordinary display",
    )
    for frame in (baseline, custom):
        result = run("postdraw", frame, seq[1].state, art, at_first_flush=seq[1])
        # Except for the deliberate framebuffer substitution at first flush,
        # all observed CPU registers, CCR, state, neighboring bytes and ordered
        # events must rejoin the same stock sequence.
        require(len(result) == len(seq) - 1, "stock continuation event count")
        for i, (actual, original) in enumerate(zip(result, seq[1:], strict=True)):
            require(
                (actual.kind, actual.regs, actual.ccr, actual.state, actual.guards)
                == (
                    original.kind,
                    original.regs,
                    original.ccr,
                    original.state,
                    original.guards,
                ),
                "stock continuation context or service order differs",
            )
            # Initial flush, 37 ready calls, and the first watchdog visit
            # (immediately before ordinary rendering clears the buffer).
            required_frame = frame if i <= 38 else original.frame
            require(
                actual.frame == required_frame,
                "stock hold or ordinary redraw left a difference",
            )
    other = run("other", initial, state, art)
    require(
        [s.kind for s in other] == [WATCH, END]
        and other[-1].frame == baseline
        and other[-1].guards == GUARDS
        and other[-1].state == state & 0xFE,
        "other stock drawing caller",
    )
    fill = run("fill", initial, state, art)
    require(
        [s.kind for s in fill] == [WATCH, END]
        and fill[-1].frame == bytes([255]) * 960
        and fill[-1].guards == GUARDS
        and fill[-1].state == state & 0xFE,
        "alternate stock fill",
    )
    return ordinary.guards


def check_native_sprite(runner, art):
    """Read-only interface experiment, not execution of an installed composition."""
    seed = bytes((n * 17 + 73) % 256 for n in range(960))
    for case in ("sprite_logo", "sprite_caption", "sprite_wrong_shift"):
        observed = runner.run(case, seed, 255, art)
        require(
            [e.kind for e in observed] == [WATCH, END]
            and observed[0].frame == seed
            and observed[0].state == 255
            and observed[0].guards == observed[-1].guards == GUARDS
            and observed[-1].state == 254,
            "native sprite probe changed its clear/guard boundary",
        )
        want = expected(art, case != "sprite_logo")
        distance = sum(
            (a ^ b).bit_count() for a, b in zip(observed[-1].frame, want, strict=True)
        )
        if case == "sprite_wrong_shift":
            require(
                observed[-1].frame == expected(art, True, glyph_y=32),
                "unshifted sprite control did not draw at row 32",
            )
        require(
            distance == (82 if case == "sprite_wrong_shift" else 0),
            "native sprite pixel contract differs",
        )


def check_installed(runner, art, variant):
    baseline, custom = expected(art, False), expected(art, True)
    comparisons = 0
    seeds = ((bytes(960), 0), (bytes((j * 17 + 73) % 256 for j in range(960)), 255))
    for (initial, state), alt_abi in product(seeds, (False, True)):
        for case in ("boot", "redraw", "other", "fill"):
            reference = runner.run(case, initial, state, art, alt_abi=alt_abi)
            actual = runner.run(
                case,
                initial,
                state,
                art,
                packaged=variant,
                pc_checks=(state == 0 and not alt_abi and case == "boot"),
                alt_abi=alt_abi,
            )
            want = reference.copy()
            if case in {"boot", "redraw"}:
                again = int(case == "redraw")
                require(
                    [e.kind for e in reference]
                    == [WATCH] * (1 + again)
                    + [FLUSH]
                    + [TICK] * 37
                    + [WATCH, WATCH, FLUSH, END],
                    "wrong stock display/hold service order",
                )
                for i in range(1, 40 + again):
                    require(reference[i].frame == baseline, "wrong stock logo on hold")
                    if variant == "callsign":
                        want[i] = replace(reference[i], frame=custom)
                check_ordinary(actual[-2], baseline, custom)
            else:
                require(
                    [e.kind for e in reference] == [WATCH, END]
                    and reference[-1].frame
                    == (baseline if case == "other" else b"\xff" * 960),
                    "wrong second caller or shared white fill",
                )
            require(
                actual == want,
                f"packaged {variant} differs at a stock boundary: {case}",
            )
            comparisons += len(actual)
    return comparisons


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "--tools",
        type=Path,
        help="891flash checkout containing the pinned host decoder",
    )
    p.add_argument(
        "--stock-zip", type=Path, help="authorized private December 2022 stock ZIP"
    )
    p.add_argument(
        "--gcc-image",
        help="local H8 GCC container, run offline with only original C inputs",
    )
    p.add_argument(
        "--reference-decoder",
        type=Path,
        help="also compare the stock Go decode with pinned ft891-internals/decode_sfl.py (offline)",
    )
    args = p.parse_args()
    if args.reference_decoder and not args.stock_zip:
        p.error("--reference-decoder requires --stock-zip and --tools")
    if bool(args.tools) != bool(args.stock_zip):
        p.error(
            "supply --tools and --stock-zip together, or omit both for synthetic inputs"
        )
    try:
        with safe_temp() as folder:
            t = Path(folder)
            private = args.stock_zip is not None
            art = (
                private_panel(t, args.tools, args.stock_zip, args.reference_decoder)
                if private
                else bytes((i * 37 + 13) % 256 for i in range(184))
            )
            runner = Fixture(t, args.gcc_image, private)
            text_stage, _ = splashlegend.build(t, runner.b, args.gcc_image)
            if not private:
                build_dir = t / "bounded-public"
                build_dir.mkdir()
                splashbaseline.build(build_dir, runner.b, args.gcc_image)
                callsign_dir = t / "callsign-public"
                callsign_dir.mkdir()
                splashcallsign.build(callsign_dir, runner.b, args.gcc_image)
                print(
                    "Fixed callsign C: all 13 section and object bindings matched (no vendor input)"
                )
                print(
                    "Bounded C source link: all three stock-behavior section fingerprints matched (no vendor input)"
                )
            try:
                check_model(runner.run, bytes(960), 0xFF, art, True, wrong_pixel=True)
            except ValueError as error:
                if str(error) != "C framebuffer differs from pixel specification":
                    raise
            else:
                raise ValueError("undetected H8 one-pixel mutation")
            for initial, state in (
                (bytes(960), 0),
                (bytes((i * 17 + 73) % 256 for i in range(960)), 255),
            ):
                baseline = check_model(runner.run, initial, state, art, False)
                custom = check_model(runner.run, baseline, state, art, True)
                check_model(runner.run, custom, state, art, False)
                if private:
                    guards = check_private(
                        runner.run, initial, state, art, baseline, custom
                    )
            print(
                "H8: baseline, callsign and redraw passed; one-pixel control rejected; exit 37, stack and ER4–6 checked"
            )
            print(
                f"Test ELF: renderer {runner.model_ranges['.text']['bytes']} bytes, "
                f"SHA-256 {runner.model_ranges['.text']['sha256']}; "
                f"source SHA-256 {runner.sources['c/panel_splash.c']}"
            )
            if private:
                print(
                    f"Stock oracle: all {len(splashproof.STOCK_INPUTS)} imported slices matched the authenticated PANEL before execution"
                )
                if args.reference_decoder:
                    print(
                        "FT-891 Internals and 891flash decoded the entire stock PANEL identically"
                    )
                print(
                    "Stock vs C: full startup frame matched; 37 seeded ready-handler calls; other logo caller and alternate fill passed"
                )
                print(
                    f"Stock continuation replay: callsign survived the seeded hold; both ordinary frames and neighbors {guards} matched"
                )
                messages = splashlegend.compare(
                    runner, text_stage, baseline, events, MARKER
                )
                print(
                    f"Second logo presentation: {messages} full stock/C message comparisons; "
                    f"{len(text_stage.data)} linked text-preparation bytes (CPU fixture only)"
                )
                request_cases = splashrequest.check(runner)
                print(
                    f"Stock request: tag 0 at startup, 1 at the message draw; {request_cases} CPU cases including countdown and late-entry controls"
                )
                check_native_sprite(runner, art)
                print(
                    "Resident sprite probe: exact stock and N1RWJ frames; unshifted negative differed at 82 pixels (test composition only)"
                )
                audit, report = splashbaseline.prepare(
                    t, runner.b, args.gcc_image, runner.stock_image
                )
                if args.reference_decoder:
                    corroborate_panel(
                        audit,
                        args.reference_decoder,
                        (audit / "panel.bin").read_bytes(),
                        packed=audit.parent / splashbaseline.FILENAME,
                    )
                runner.attach("baseline", audit)
                count = check_installed(runner, art, "baseline")
                print(
                    f"Bounded baseline decoded from finished SFL: {count} full event records matched; "
                    "PC probes reached all three original spans through the unchanged startup caller"
                )
                print(
                    f"Temporary baseline: decoded SHA-256 {report['decoded_sha256']}; SFL SHA-256 {report['sfl_sha256']}"
                )
            print(
                "No finished callsign pair, published output, updater or hardware test"
            )
    except (
        ValueError,
        OSError,
        RuntimeError,
        subprocess.SubprocessError,
        BadZipFile,
    ) as e:
        p.exit(1, f"panel-splash: {e}\n")


if __name__ == "__main__":
    main()
