"""Compose and execute stacked H8SX firmware patches on real or synthetic images."""

import argparse
import hashlib
import re
import shutil
import struct
import subprocess
import tempfile
import tomllib
from dataclasses import dataclass
from pathlib import Path

from . import h8cc, patchbuild, stock

FIXTURE = h8cc.ROOT / "tests/h8/patch_sim"
ROM_SECTIONS = (".text", ".rodata")
HOOK_SIZE = 4
PTR_SIZE = 4
MAIN_MARKER = b"PSIMMDONE!\n"
PANEL_MARKER = b"PSIMPDONE!\n"
SYNTH_MARKER = b"PSIMSDONE!\n"


@dataclass(frozen=True)
class PtrEntry:
    address: int
    symbol: str
    erased: bool


@dataclass(frozen=True)
class AllocSpan:
    kind: str
    start: int
    end: int
    patch: str


@dataclass(frozen=True)
class StackTarget:
    board: str
    base_name: str
    base_size: int
    base_sha256: str
    places: tuple[patchbuild.Place, ...]
    hooks: tuple[patchbuild.Hook, ...]
    ptrs: tuple[PtrEntry, ...]
    edits: tuple[patchbuild.Region, ...]
    symbols: dict[str, int]


@dataclass(frozen=True)
class StackSpec:
    id: str
    root: Path
    name: str
    version: str
    note: str
    requires: tuple[str, ...]
    conflicts: tuple[str, ...]
    allocations: tuple[AllocSpan, ...]
    targets: dict[str, StackTarget]


@dataclass(frozen=True)
class AppliedRegion:
    patch: str
    kind: str
    address: int
    data: bytes
    erased: bool


@dataclass(frozen=True)
class StackResult:
    images: dict[str, bytes]
    regions: dict[str, tuple[AppliedRegion, ...]]
    specs: tuple[StackSpec, ...]


def _parse_allocations(value, patch_id):
    if value is None:
        return ()
    if not isinstance(value, dict):
        raise ValueError(f"{patch_id}: allocations must be a table")
    allowed = {"main_ram", "panel_ram", "fram", "main_slots", "panel_slots"}
    if unknown := value.keys() - allowed:
        raise ValueError(
            f"{patch_id}: unknown allocations keys: {', '.join(sorted(unknown))}"
        )
    spans = []
    # main_slots/panel_slots declare shared pointer tables populated by other patches'
    # [[target.*.ptr]] entries, whose byte-level overlaps are enforced by apply_regions.
    for kind in ("main_ram", "panel_ram", "fram"):
        entries = value.get(kind, [])
        if not isinstance(entries, list):
            raise ValueError(f"{patch_id}: allocations.{kind} must be an array")
        for i, item in enumerate(entries):
            if not isinstance(item, dict):
                raise ValueError(f"{patch_id}: allocations.{kind}[{i}] must be a table")
            start = item.get("start")
            end = item.get("end")
            if (
                type(start) is not int
                or type(end) is not int
                or start < 0
                or end <= start
            ):
                raise ValueError(
                    f"{patch_id}: allocations.{kind}[{i}] requires 0 <= start < end"
                )
            spans.append(AllocSpan(kind, start, end, patch_id))
    return tuple(spans)


def _parse_ptr(value, where):
    patchbuild._table(value, "address symbol over", where)
    address = patchbuild._address(value.get("address"), where, even=True)
    symbol = patchbuild._symbol(value.get("symbol"), where)
    over = value.get("over", "erased")
    if over not in ("erased", "stock"):
        raise ValueError(f'{where}: over must be "erased" or "stock"')
    return PtrEntry(address, symbol, over == "erased")


def read_stack_spec(path, *, profile=None):
    """Read a patch.toml spec, supporting ptr entries and stack metadata."""
    path = Path(path)
    if path.is_dir():
        path = path / "patch.toml"
    path = path.resolve(strict=True)
    with path.open("rb") as f:
        value = tomllib.load(f)
    patchbuild._table(
        value,
        "name version note target requires conflicts allocations",
        f"{path.parent.name}:spec",
    )
    patch_id = path.parent.name
    name = patchbuild._text(value.get("name"), "name")
    version = patchbuild._text(value.get("version"), "version")
    note = patchbuild._text(value.get("note"), "note")
    requires = tuple(
        patchbuild._text(v, "requires")
        for v in patchbuild._array(value.get("requires", []), "requires")
    )
    conflicts = tuple(
        patchbuild._text(v, "conflicts")
        for v in patchbuild._array(value.get("conflicts", []), "conflicts")
    )
    allocs = _parse_allocations(value.get("allocations"), patch_id)

    raw_targets = value.get("target")
    if not isinstance(raw_targets, dict) or not raw_targets:
        raise ValueError(f"{patch_id}: expected at least one target table")
    if profile is None:
        profile = stock.profile()

    targets = {}
    for board, raw in raw_targets.items():
        where = f"{patch_id}:target.{board}"
        if board not in ("main", "panel"):
            raise ValueError(f"{where}: unsupported target; use main or panel")
        patchbuild._table(raw, "release place hook ptr bytes symbols", where)
        release = patchbuild._text(raw.get("release"), f"{where}.release")
        comp = next(
            (
                c
                for c in profile["component"]
                if (c["board"], c["version"]) == (board.upper(), release)
            ),
            None,
        )
        if comp is None:
            raise ValueError(f"{where}: unknown release {release!r}")

        def entries(key, _raw=raw, _where=where):
            return patchbuild._array(_raw.get(key, []), f"{_where}.{key}")

        places = tuple(
            patchbuild._place(path.parent, v, f"{where}.place[{i}]")
            for i, v in enumerate(entries("place"))
        )
        hooks = tuple(
            patchbuild._hook(v, f"{where}.hook[{i}]")
            for i, v in enumerate(entries("hook"))
        )
        ptrs = tuple(
            _parse_ptr(v, f"{where}.ptr[{i}]") for i, v in enumerate(entries("ptr"))
        )
        edits = tuple(
            patchbuild._edit(v, f"{where}.bytes[{i}]")
            for i, v in enumerate(entries("bytes"))
        )
        if not (places or hooks or ptrs or edits):
            raise ValueError(f"{where}: no regions")

        symbols = raw.get("symbols", {})
        if not isinstance(symbols, dict):
            raise ValueError(f"{where}.symbols: expected a table")
        for sname, saddr in symbols.items():
            patchbuild._symbol(sname, f"{where}.symbols")
            if (
                not 0
                <= patchbuild._address(saddr, f"{where}.symbols.{sname}")
                <= 0xFFFFFF
            ):
                raise ValueError(f"{where}.symbols.{sname}: expected a 24-bit address")

        for hook in hooks:
            if not places or hook.symbol in symbols:
                raise ValueError(f"{where}.hook: {hook.symbol} must be a placed symbol")
        for ptr in ptrs:
            if not places or ptr.symbol in symbols:
                raise ValueError(f"{where}.ptr: {ptr.symbol} must be a placed symbol")

        limit = comp["decoded_bytes"]
        patchbuild._check_spans(
            [
                *((p.address, p.size or 1) for p in places),
                *((h.address, HOOK_SIZE) for h in hooks),
                *((pt.address, PTR_SIZE) for pt in ptrs),
                *((e.address, len(e.data)) for e in edits),
            ],
            limit,
            where,
        )
        targets[board] = StackTarget(
            board=board,
            base_name=Path(comp["name"]).with_suffix(".bin").name,
            base_size=limit,
            base_sha256=comp["decoded_sha256"],
            places=places,
            hooks=hooks,
            ptrs=ptrs,
            edits=edits,
            symbols=symbols,
        )

    return StackSpec(
        id=patch_id,
        root=path.parent,
        name=name,
        version=version,
        note=note,
        requires=requires,
        conflicts=conflicts,
        allocations=allocs,
        targets=targets,
    )


def validate_stack_metadata(specs):
    """Check requires, conflicts, and RAM/FRAM allocation overlap across a stack."""
    ids = [s.id for s in specs]
    if len(set(ids)) != len(ids):
        raise ValueError("duplicate patch IDs in stack")
    id_set = set(ids)
    for spec in specs:
        for req in spec.requires:
            if req not in id_set:
                raise ValueError(f"patch {spec.id!r} requires missing patch {req!r}")
        for conf in spec.conflicts:
            if conf in id_set:
                raise ValueError(f"patch {spec.id!r} conflicts with {conf!r}")

    by_kind = {}
    for spec in specs:
        for alloc in spec.allocations:
            by_kind.setdefault(alloc.kind, []).append(alloc)
    for kind, spans in by_kind.items():
        spans.sort(key=lambda a: (a.start, a.end))
        for prev, curr in zip(spans, spans[1:], strict=False):
            if curr.start < prev.end:
                raise ValueError(
                    f"allocation overlap in {kind}: {prev.patch} "
                    f"[{prev.start:#x}..{prev.end:#x}) overlaps {curr.patch} "
                    f"[{curr.start:#x}..{curr.end:#x})"
                )


def _symbol_addresses(listing):
    out = {}
    for line in listing.splitlines():
        fields = line.split()
        if len(fields) >= 5 and fields[1][0] in "gwu":
            if re.fullmatch(r"[0-9a-fA-F]+", fields[0]):
                out[fields[-1]] = int(fields[0], 16)
    return out


def link_stack_target(target, patch_id, root, bindir, gcc_image, work):
    """Link one patch target into AppliedRegion blobs (places, hooks, ptrs, edits)."""
    applied = []
    if target.places:
        work.mkdir(parents=True, exist_ok=True)
        # Reuse patchbuild.link_target by passing a compatible Target (ptrs resolved from linked.elf).
        pb_target = patchbuild.Target(
            base_name=target.base_name,
            base_size=target.base_size,
            base_sha256=target.base_sha256,
            places=target.places,
            hooks=target.hooks,
            edits=(),
            symbols=target.symbols,
        )
        subwork = work / "pb"
        pb_regions = patchbuild.link_target(pb_target, root, bindir, gcc_image, subwork)

        n_places = len(target.places)
        for region in pb_regions[:n_places]:
            applied.append(
                AppliedRegion(
                    patch_id, "place", region.address, region.data, region.erased
                )
            )
        for region in pb_regions[n_places:]:
            applied.append(
                AppliedRegion(patch_id, "hook", region.address, region.data, False)
            )

        if target.ptrs:
            listing = subprocess.check_output(
                [bindir / "h8300-elf-objdump", "-t", subwork / "linked.elf"],
                text=True,
            )
            # Verify every ptr symbol is an even placed symbol.
            fake_hooks = [
                patchbuild.Hook(pt.address, "jmp", pt.symbol) for pt in target.ptrs
            ]
            patchbuild.check_hook_symbols(fake_hooks, pb_regions[:n_places], listing)
            sym_addrs = _symbol_addresses(listing)
            for pt in target.ptrs:
                addr = sym_addrs[pt.symbol]
                data = struct.pack(">I", addr)
                applied.append(
                    AppliedRegion(patch_id, "ptr", pt.address, data, pt.erased)
                )

    for edit in target.edits:
        applied.append(AppliedRegion(patch_id, "bytes", edit.address, edit.data, False))
    return applied


def apply_regions(board, base_image, regions):
    """Apply non-overlapping regions onto base_image, checking erased slots & bounds."""
    limit = len(base_image)
    out = bytearray(base_image)
    claimed = []
    for r in sorted(regions, key=lambda x: (x.address, len(x.data))):
        end = r.address + len(r.data)
        if r.address < 0 or end > limit:
            raise ValueError(
                f"{board}: {r.patch} {r.kind} at {r.address:#x} exceeds image size {limit:#x}"
            )
        if claimed and r.address < claimed[-1][1]:
            prev = claimed[-1][2]
            raise ValueError(
                f"{board}: flash overlap at {r.address:#x} between "
                f"{prev.patch} ({prev.kind}) and {r.patch} ({r.kind})"
            )
        if r.erased and base_image[r.address : end] != b"\xff" * len(r.data):
            raise ValueError(
                f"{board}: {r.patch} {r.kind} at {r.address:#x} is not erased (0xff)"
            )
        out[r.address : end] = r.data
        claimed.append((r.address, end, r))
    return bytes(out)


def compose_stack(spec_paths, images, *, bindir, gcc_image=None, profile=None):
    """Parse, validate, link, and apply a multi-patch stack onto base board images."""
    specs = tuple(read_stack_spec(p, profile=profile) for p in spec_paths)
    validate_stack_metadata(specs)

    needed_boards = {b for s in specs for b in s.targets}
    for board in sorted(needed_boards):
        if board not in images:
            raise ValueError(f"missing decoded base image for board {board!r}")
        img = images[board]
        sha = hashlib.sha256(img).hexdigest()
        for spec in specs:
            if board in spec.targets:
                t = spec.targets[board]
                if (len(img), sha) != (t.base_size, t.base_sha256):
                    raise ValueError(
                        f"{board}: base image does not match {spec.id} release expectations"
                    )

    regions_by_board = {b: [] for b in images}
    with tempfile.TemporaryDirectory(prefix="ft891-patchstack-") as tmp:
        work = Path(tmp)
        for i, spec in enumerate(specs):
            for board, target in spec.targets.items():
                linked = link_stack_target(
                    target,
                    spec.id,
                    spec.root,
                    bindir,
                    gcc_image,
                    work / f"{i}_{spec.id}_{board}",
                )
                regions_by_board[board].extend(linked)

    patched = {}
    frozen_regions = {}
    for board, base_img in images.items():
        regs = tuple(sorted(regions_by_board[board], key=lambda r: r.address))
        patched[board] = apply_regions(board, base_img, regs)
        frozen_regions[board] = regs

    return StackResult(images=patched, regions=frozen_regions, specs=specs)


def inject_stubs(image, stubs, protected_regions):
    """Write 4-byte H8SX jmp @target:24 stubs at unpatched boundary addresses."""
    buf = bytearray(image)
    protected = [(r.address, r.address + len(r.data), r) for r in protected_regions]
    for addr, target in stubs.items():
        if addr % 2 != 0 or target % 2 != 0 or not (0 <= target <= 0xFFFFFF):
            raise ValueError(f"invalid stub mapping {addr:#x} -> {target:#x}")
        end = addr + 4
        for p_start, p_end, r in protected:
            if addr < p_end and p_start < end:
                raise ValueError(
                    f"stub at {addr:#x} collides with patch {r.patch} ({r.kind} at {p_start:#x})"
                )
        buf[addr:end] = bytes([0x5A]) + target.to_bytes(3, "big")
    return bytes(buf)


def _assemble_and_run_patched(
    sim_bin,
    bindir,
    patched_image,
    protected_regions,
    runner_s,
    stub_map,
    expected_marker,
    expected_bytes,
    *,
    image_base=0x000000,
    fixture_base=0x060000,
    data_base=0x068000,
):
    """Link full patched image + H8SX runner, resolve stub addresses, and execute."""
    with tempfile.TemporaryDirectory(prefix="ft891-patchsim-") as tmp:
        wd = Path(tmp)
        # First pass: assemble runner and link against raw patched_image to obtain
        # exact addresses of _stub_* symbols in .fixture.
        img_file = wd / "image.local"
        img_file.write_bytes(patched_image)
        img_s = wd / "image.s"
        img_s.write_text(
            '    .h8300sx\n    .section .image,"ax"\n    .incbin "image.local"\n'
        )
        ld_x = wd / "sim.x"
        ld_x.write_text(
            f'OUTPUT_FORMAT("elf32-h8300")\n'
            f"OUTPUT_ARCH(h8300sx)\n"
            f"ENTRY(_start)\n"
            f"SECTIONS {{\n"
            f"  .image {image_base:#x} : {{ *(.image) }}\n"
            f"  .fixture {fixture_base:#x} : {{ *(.fixture .text .text.* .rodata .rodata.*) }}\n"
            f"  .fixture.data {data_base:#x} : {{ *(.fixture.data .data .bss) }}\n"
            f"  /DISCARD/ : {{ *(.comment .note.GNU-stack) }}\n"
            f"}}\n"
        )
        as_bin = bindir / "h8300-elf-as"
        ld_bin = bindir / "h8300-elf-ld"
        objdump_bin = bindir / "h8300-elf-objdump"

        runner_o = wd / "runner.o"
        subprocess.run(
            [as_bin, "-I", str(wd), str(runner_s), "-o", str(runner_o)], check=True
        )

        def build_elf():
            img_o = wd / "image.o"
            subprocess.run(
                [as_bin, "-I", str(wd), str(img_s), "-o", str(img_o)], check=True
            )
            elf = wd / "sim.elf"
            subprocess.run(
                [
                    ld_bin,
                    "-m",
                    "h8300sxelf",
                    "-T",
                    str(ld_x),
                    str(img_o),
                    str(runner_o),
                    "-o",
                    str(elf),
                ],
                check=True,
            )
            return elf

        elf = build_elf()
        if stub_map:
            syms = _symbol_addresses(
                subprocess.check_output([objdump_bin, "-t", elf], text=True)
            )
            resolved = {}
            for addr, sym_name in stub_map.items():
                if sym_name not in syms:
                    raise ValueError(f"runner missing stub symbol {sym_name!r}")
                resolved[addr] = syms[sym_name]
            img_file.write_bytes(
                inject_stubs(patched_image, resolved, protected_regions)
            )
            elf = build_elf()

        res = subprocess.run(
            [str(sim_bin), "--h8300sx", str(elf)], capture_output=True, check=False
        )
        if res.returncode != 37:
            raise AssertionError(
                f"simulator exited with {res.returncode}, expected 37\n"
                f"stdout={res.stdout!r}\nstderr={res.stderr!r}"
            )
        if not res.stdout.endswith(expected_marker):
            raise AssertionError(
                f"simulator missing marker {expected_marker!r}: got {res.stdout!r}"
            )
        body = res.stdout[: -len(expected_marker)]
        if len(body) != expected_bytes:
            raise AssertionError(
                f"expected {expected_bytes} result bytes, got {len(body)}"
            )
        return body


# --- Synthetic stacked-patch H8SX proof (runs offline with zero Yaesu firmware) ---

SYNTH_BASE_S = """\
    .h8300sx
    .text
    .global _stock_dispatch
    .global _stock_fallback
    .global _stock_tail_entry
    .global _stock_tail_callee
_stock_dispatch:
    /* Hook site at 0x000010 (4 bytes): jmp @_stock_fallback:24 */
    .org 0x0010
    jmp     @_stock_fallback:24
    .org 0x0020
_stock_fallback:
    mov.b   #0x11, r0l
    mov.b   r0l, @0xff2000:32
    rts
    .org 0x0040
_stock_tail_entry:
    jsr     @_stock_tail_callee:24
    mov.b   #0x22, r0l
    mov.b   r0l, @0xff2002:32
    rts
    .org 0x0060
_stock_tail_callee:
    mov.b   #0x33, r0l
    mov.b   r0l, @0xff2001:32
    rts
"""

SYNTH_BUS_S = """\
    .h8300sx
    .text
    .global _bus_dispatch
_bus_dispatch:
    xor.l   er0, er0
    mov.b   @0xff2010:32, r0l
    shll.l  #2, er0
    add.l   #bus_table, er0
    mov.l   @er0, er1
    cmp.l   #0xffffffff, er1
    beq     .fallback
    jmp     @er1
.fallback:
    jmp     @stock_fallback:24
"""

SYNTH_CONSUMER_S = """\
    .h8300sx
    .text
    .global _consumer_handler
_consumer_handler:
    mov.b   #0x77, r0l
    mov.b   r0l, @0xff2000:32
    rts
"""

SYNTH_TAIL_S = """\
    .h8300sx
    .text
    .global _tail_hook
_tail_hook:
    jsr     @stock_tail_callee:24
    mov.b   #0x99, r0l
    mov.b   r0l, @0xff2003:32
    rts
"""

SYNTH_RUNNER_S = """\
    .h8300sx
    .section .fixture,"ax"
    .global _start
_start:
    mov.l   #0x80000, er7
    mov.l   #0x55667788, er5
    mov.l   #0x99aabbcc, er6
    mov.l   er7, @saved_sp

    /* 1. Unregistered key=0 -> bus sees 0xFFFFFFFF -> stock_fallback writes 0x11 */
    xor.b   r0l, r0l
    mov.b   r0l, @0xff2000:32
    mov.b   r0l, @0xff2010:32
    jsr     @0x000010:24
    mov.b   @0xff2000:32, r0l
    mov.b   r0l, @(out_buf + 0)

    /* 2. Registered key=2 -> bus loads ptr[2] at 0x40008 -> consumer writes 0x77 */
    xor.b   r0l, r0l
    mov.b   r0l, @0xff2000:32
    mov.b   #2, r0l
    mov.b   r0l, @0xff2010:32
    jsr     @0x000010:24
    mov.b   @0xff2000:32, r0l
    mov.b   r0l, @(out_buf + 1)

    /* 3. Tail jsr hook at 0x000040 -> calls stock_tail_callee (0x33), sets 0x99, then stock sets 0x22 */
    xor.b   r0l, r0l
    mov.b   r0l, @0xff2001:32
    mov.b   r0l, @0xff2002:32
    mov.b   r0l, @0xff2003:32
    jsr     @0x000040:24
    mov.b   @0xff2001:32, r0l
    mov.b   r0l, @(out_buf + 2)
    mov.b   @0xff2002:32, r0l
    mov.b   r0l, @(out_buf + 3)
    mov.b   @0xff2003:32, r0l
    mov.b   r0l, @(out_buf + 4)

    /* Verify ER5, ER6, ER7 preserved across all 3 calls. */
    mov.b   #1, r0l
    cmp.l   #0x55667788, er5
    bne     .bad_regs
    cmp.l   #0x99aabbcc, er6
    bne     .bad_regs
    mov.l   @saved_sp, er1
    cmp.l   er1, er7
    beq     .ok_regs
.bad_regs:
    xor.b   r0l, r0l
.ok_regs:
    mov.b   r0l, @(out_buf + 5)

    mov.l   #1, er0
    mov.l   #out_buf, er1
    mov.l   #6, er2
    jsr     @0xc7:24

    mov.l   #1, er0
    mov.l   #done_marker, er1
    mov.l   #11, er2
    jsr     @0xc7:24

    mov.b   #37, r0h
    xor.b   r0l, r0l
    mov.w   #0xdead, r1
    mov.w   #0xbeef, r2
    sleep

    .section .fixture.data,"aw"
    .balign 4
saved_sp:    .long 0
out_buf:     .space 8
done_marker: .ascii "PSIMSDONE!\\n"
"""


def run_synthetic_sim(sim_bin, *, bindir=None):
    """Build a synthetic H8SX image + 3 stacked patches and verify end-to-end execution."""
    if bindir is None:
        bindir = h8cc.binutils()
    with tempfile.TemporaryDirectory(prefix="ft891-patchsim-synth-") as tmp:
        wd = Path(tmp)
        base_s = wd / "base.s"
        base_o = wd / "base.o"
        base_elf = wd / "base.elf"
        base_bin = wd / "base.bin"
        base_s.write_text(SYNTH_BASE_S)
        subprocess.run(
            [bindir / "h8300-elf-as", "-mach=h8300sx", "-o", base_o, base_s], check=True
        )
        base_x = wd / "base.x"
        base_x.write_text(
            'OUTPUT_FORMAT("elf32-h8300")\nOUTPUT_ARCH(h8300sx)\n'
            "SECTIONS { .text 0x000000 : { *(.text) } /DISCARD/ : { *(.comment) } }\n"
        )
        subprocess.run(
            [
                bindir / "h8300-elf-ld",
                "-m",
                "h8300sxelf",
                "-T",
                base_x,
                "-o",
                base_elf,
                base_o,
            ],
            check=True,
        )
        subprocess.run(
            [bindir / "h8300-elf-objcopy", "-O", "binary", base_elf, base_bin],
            check=True,
        )
        raw = bytearray(b"\xff" * 0x41000)
        code = base_bin.read_bytes()
        raw[: len(code)] = code
        base_image = bytes(raw)
        profile = {
            "component": [
                {
                    "board": "MAIN",
                    "version": "01-10",
                    "name": "synth-main.SFL",
                    "decoded_bytes": len(base_image),
                    "decoded_sha256": hashlib.sha256(base_image).hexdigest(),
                }
            ]
        }

        bus_dir = wd / "bus"
        bus_dir.mkdir()
        (bus_dir / "bus.s").write_text(SYNTH_BUS_S)
        (bus_dir / "patch.toml").write_text(
            'name = "Synthetic Bus"\nversion = "0.1"\nnote = "Test"\n'
            '[target.main]\nrelease = "01-10"\n'
            '[[target.main.place]]\naddress = 0x40100\nsources = ["bus.s"]\nover = "erased"\n'
            '[[target.main.hook]]\naddress = 0x000010\ninsn = "jmp"\nsymbol = "_bus_dispatch"\n'
            "[target.main.symbols]\nbus_table = 0x40000\nstock_fallback = 0x000020\n"
        )

        cons_dir = wd / "consumer"
        cons_dir.mkdir()
        (cons_dir / "consumer.s").write_text(SYNTH_CONSUMER_S)
        (cons_dir / "patch.toml").write_text(
            'name = "Synthetic Consumer"\nversion = "0.1"\nnote = "Test"\n'
            'requires = ["bus"]\n'
            "[[allocations.main_ram]]\nstart = 0xff9000\nend = 0xff9002\n"
            '[target.main]\nrelease = "01-10"\n'
            '[[target.main.place]]\naddress = 0x40200\nsources = ["consumer.s"]\nover = "erased"\n'
            '[[target.main.ptr]]\naddress = 0x40008\nsymbol = "_consumer_handler"\nover = "erased"\n'
        )

        tail_dir = wd / "tail"
        tail_dir.mkdir()
        (tail_dir / "tail.s").write_text(SYNTH_TAIL_S)
        (tail_dir / "patch.toml").write_text(
            'name = "Synthetic Tail"\nversion = "0.1"\nnote = "Test"\n'
            "[[allocations.main_ram]]\nstart = 0xff9002\nend = 0xff9004\n"
            '[target.main]\nrelease = "01-10"\n'
            '[[target.main.place]]\naddress = 0x40300\nsources = ["tail.s"]\nover = "erased"\n'
            '[[target.main.hook]]\naddress = 0x000040\ninsn = "jsr"\nsymbol = "_tail_hook"\n'
            "[target.main.symbols]\nstock_tail_callee = 0x000060\n"
        )

        result = compose_stack(
            [bus_dir, cons_dir, tail_dir],
            {"main": base_image},
            bindir=bindir,
            profile=profile,
        )
        runner_s = wd / "runner.s"
        runner_s.write_text(SYNTH_RUNNER_S)
        body = _assemble_and_run_patched(
            sim_bin,
            bindir,
            result.images["main"],
            result.regions["main"],
            runner_s,
            {},
            SYNTH_MARKER,
            6,
        )
        expected = bytes([0x11, 0x77, 0x33, 0x22, 0x99, 0x01])
        if body != expected:
            raise AssertionError(
                f"synthetic patched-stack mismatch: expected {expected.hex()}, got {body.hex()}"
            )
    return 3


# Boundary stub addresses in stock MAIN 01-10 (never patched by key/multi/toast/meter mods).
MAIN_BOUNDARY_STUBS = {
    0x002736: "_stub_fram_16e",
    0x002744: "_stub_fram_170",
    0x00379C: "_stub_fram_read_block",
    0x00387C: "_stub_fram_write_block",
    0x004E38: "_stub_menu_save_if_dirty",
    0x00570C: "_stub_func_press",
    0x0057BE: "_stub_func_release",
    0x00B8CE: "_stub_multi_enc_read",
    0x00BD20: "_stub_multi_adjust",
    0x00D014: "_stub_key_debounce",
    0x00D0BC: "_stub_key_edge_scan",
    0x00D23C: "_stub_key_press",
    0x00D2C8: "_stub_key_short_rel",
    0x00D354: "_stub_key_long_hold",
    0x00D3E0: "_stub_key_repeat",
    0x00D46C: "_stub_key_multi",
    0x00D4F8: "_stub_key_final_rel",
    0x00FE20: "_stub_menu_edit_step",
    0x01E7F4: "_stub_beep_click",
    0x01E83A: "_stub_beep_confirm",
    0x0230FE: "_stub_fmt_func_label",
    0x0234C8: "_stub_build_toast",
    0x0242B0: "_stub_fmt_242b0",
    0x024328: "_stub_fmt_status_badge",
}

PANEL_BOUNDARY_STUBS = {
    0x0024E4: "_stub_draw_24e4",
    0x0027B0: "_stub_draw_27b0",
    0x0034C6: "_stub_draw_overlays",
    0x004820: "_stub_draw_4820",
    0x0049C8: "_stub_draw_49c8",
    0x004A0E: "_stub_draw_4a0e",
    0x004AA4: "_stub_draw_4aa4",
    0x004B9C: "_stub_draw_4b9c",
    0x004D84: "_stub_draw_4d84",
    0x004DF6: "_stub_draw_4df6",
    0x004E18: "_stub_draw_sub",
    0x004EE2: "_stub_draw_meter",
    0x005A72: "_stub_lcd_flush",
    0x005B88: "_stub_lcd_clear",
}


def run_stock_patch_sim(
    sim_bin, *, main_bin, panel_bin=None, patch_dirs, gcc_image=None, bindir=None
):
    """Compose real patches onto decoded stock MAIN (+ optional PANEL) and simulate in H8SX."""
    if bindir is None:
        bindir = h8cc.binutils()
    images = {"main": stock.read_main(main_bin)}
    if panel_bin is not None:
        images["panel"] = stock.read_decoded(panel_bin, "PANEL")

    result = compose_stack(patch_dirs, images, bindir=bindir, gcc_image=gcc_image)

    main_body = _assemble_and_run_patched(
        sim_bin,
        bindir,
        result.images["main"],
        result.regions["main"],
        FIXTURE / "main_runner.s",
        MAIN_BOUNDARY_STUBS,
        MAIN_MARKER,
        16,
    )
    # Check stack pointer (ER7) balance across all 5 MAIN scenarios + unhooked key press reached stock.
    sp_ok = main_body[0]
    unhooked_press_count = main_body[1]
    if sp_ok != 1:
        raise AssertionError(
            f"patched MAIN corrupted stack pointer (ER7): {main_body.hex()}"
        )
    if unhooked_press_count != 1:
        raise AssertionError(
            f"patched MAIN failed unhooked key press pass-through: {main_body.hex()}"
        )

    summary = {
        "patches": [s.id for s in result.specs],
        "main_regions": len(result.regions["main"]),
        "main_sp_ok": sp_ok,
        "main_unhooked_press": unhooked_press_count,
        "main_f_a_stock_multi": main_body[2],
        "main_f_clar_stock_multi": main_body[3],
        "main_multi_calls": main_body[4],
        "main_rx_aux168": main_body[5],
        "main_rx_aux169": main_body[6],
        "main_tx_aux168": main_body[7],
        "main_tx_aux169": main_body[8],
        "main_tail_badges": main_body[9],
    }

    if "panel" in result.images and result.regions["panel"]:
        panel_body = _assemble_and_run_patched(
            sim_bin,
            bindir,
            result.images["panel"],
            result.regions["panel"],
            FIXTURE / "panel_runner.s",
            PANEL_BOUNDARY_STUBS,
            PANEL_MARKER,
            16,
        )
        p_sp_ok = panel_body[0]
        rx_seq = list(panel_body[2 : 2 + panel_body[1]])
        tx_seq = list(panel_body[7 : 7 + panel_body[6]])
        tx_page4_nonzero = struct.unpack(">H", panel_body[12:14])[0]
        if p_sp_ok != 1:
            raise AssertionError(
                f"patched PANEL corrupted stack pointer (ER7): {panel_body.hex()}"
            )
        if rx_seq != [1, 2, 3]:
            raise AssertionError(
                f"patched PANEL RX callback order must be [sub(1), overlays(2), flush(3)], got {rx_seq}"
            )
        if tx_seq not in ([2, 3], [1, 2, 3]):
            raise AssertionError(
                f"patched PANEL TX callback order must end with [overlays(2), flush(3)], got {tx_seq}"
            )
        summary.update(
            {
                "panel_regions": len(result.regions["panel"]),
                "panel_sp_ok": p_sp_ok,
                "panel_rx_seq": rx_seq,
                "panel_tx_seq": tx_seq,
                "panel_tx_page4_nonzero": tx_page4_nonzero,
            }
        )

    return summary


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "--sim",
        type=Path,
        default=shutil.which("h8300-elf-run"),
        help="GNU H8 simulator (default: mise -E sim)",
    )
    p.add_argument(
        "--synthetic",
        action="store_true",
        help="run the self-contained 3-patch synthetic H8SX stack proof (no firmware required)",
    )
    p.add_argument("--main", type=Path, help="decoded stock MAIN 01-10 binary")
    p.add_argument(
        "--panel", type=Path, help="optional decoded stock PANEL 01-01 binary"
    )
    p.add_argument(
        "--patch",
        type=Path,
        action="append",
        default=[],
        help="patch directory or patch.toml (repeat to stack multiple patches)",
    )
    p.add_argument(
        "--gcc-image", help="optional H8 GCC container image for .c patch sources"
    )
    args = p.parse_args()

    if not args.sim:
        p.error("use mise -E sim or supply --sim /path/to/h8300-elf-run")
    sim_bin = args.sim.resolve()

    if args.synthetic or not args.patch:
        n = run_synthetic_sim(sim_bin)
        print(
            f"H8SX: synthetic {n}-patch stacked image verified end-to-end (ER5/ER6/ER7 preserved)"
        )

    if args.patch:
        if not args.main:
            p.error("--main is required when simulating real patches")
        summary = run_stock_patch_sim(
            sim_bin,
            main_bin=args.main,
            panel_bin=args.panel,
            patch_dirs=args.patch,
            gcc_image=args.gcc_image,
        )
        print(
            f"H8SX: patched stock stack ({', '.join(summary['patches'])}) verified cleanly: "
            f"MAIN regions={summary['main_regions']} sp_ok={summary['main_sp_ok']} "
            f"tx_aux=({summary['main_tx_aux168']:#04x},{summary['main_tx_aux169']:#04x})"
            + (
                f"; PANEL regions={summary['panel_regions']} sp_ok={summary['panel_sp_ok']} "
                f"rx_seq={summary['panel_rx_seq']} tx_seq={summary['panel_tx_seq']} "
                f"tx_page4_nonzero={summary['panel_tx_page4_nonzero']}"
                if "panel_regions" in summary
                else ""
            )
        )


if __name__ == "__main__":
    main()
