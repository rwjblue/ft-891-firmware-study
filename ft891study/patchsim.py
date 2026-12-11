"""Compose and execute stacked H8SX firmware patches on real or synthetic images."""

import argparse
import hashlib
import json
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
class PatchEdit:
    address: int
    data: bytes
    expect: bytes | None = None


@dataclass(frozen=True)
class StackTarget:
    board: str
    base_name: str
    base_size: int
    base_sha256: str
    places: tuple[patchbuild.Place, ...]
    hooks: tuple[patchbuild.Hook, ...]
    ptrs: tuple[PtrEntry, ...]
    edits: tuple[PatchEdit, ...]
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
    expect: bytes | None = None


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


def _parse_hex_field(value, where):
    if not isinstance(value, str) or not value or len(value) % 2 != 0:
        raise ValueError(f"{where}: expected a non-empty even-length hex string")
    try:
        return bytes.fromhex(value)
    except ValueError as err:
        raise ValueError(f"{where}: invalid hex") from err


def read_json_patch_spec(path):
    """Read an 891flash-format .patch.json specification."""
    path = Path(path).resolve(strict=True)
    with path.open("rb") as f:
        value = json.load(f)
    if not isinstance(value, dict):
        raise ValueError(f"{path.name}: expected a JSON object")
    patch_id = (
        path.name[: -len(".patch.json")]
        if path.name.endswith(".patch.json")
        else path.stem
    )
    name = patchbuild._text(value.get("name"), f"{patch_id}:name")
    version = patchbuild._text(value.get("version"), f"{patch_id}:version")
    note = patchbuild._text(value.get("note", ""), f"{patch_id}:note")
    raw_targets = value.get("targets")
    if not isinstance(raw_targets, dict) or not raw_targets:
        raise ValueError(f"{patch_id}: expected a non-empty targets object")

    targets = {}
    for board, raw in raw_targets.items():
        where = f"{patch_id}:targets.{board}"
        if board not in ("main", "panel"):
            raise ValueError(f"{where}: unsupported target; use main or panel")
        if not isinstance(raw, dict):
            raise ValueError(f"{where}: expected a JSON object")
        base_name = patchbuild._text(raw.get("base_name"), f"{where}.base_name")
        base_size = raw.get("base_size")
        if type(base_size) is not int or base_size <= 0:
            raise ValueError(f"{where}.base_size: expected a positive integer")
        base_sha256 = patchbuild._text(raw.get("base_sha256"), f"{where}.base_sha256")
        raw_regions = raw.get("regions")
        if not isinstance(raw_regions, list) or not raw_regions:
            raise ValueError(f"{where}.regions: expected a non-empty array")
        edits = []
        for i, item in enumerate(raw_regions):
            rwhere = f"{where}.regions[{i}]"
            if not isinstance(item, dict):
                raise ValueError(f"{rwhere}: expected a JSON object")
            off = item.get("offset")
            if not isinstance(off, str):
                raise ValueError(f"{rwhere}.offset: expected a hex string")
            try:
                address = int(off, 16)
            except ValueError as err:
                raise ValueError(f"{rwhere}.offset: invalid hex offset") from err
            if address < 0:
                raise ValueError(f"{rwhere}.offset: expected a non-negative offset")
            data = _parse_hex_field(item.get("hex"), f"{rwhere}.hex")
            expect_raw = item.get("expect")
            expect = (
                _parse_hex_field(expect_raw, f"{rwhere}.expect")
                if expect_raw is not None
                else None
            )
            if expect is not None and len(expect) != len(data):
                raise ValueError(f"{rwhere}: expect length must match hex length")
            edits.append(PatchEdit(address, data, expect))
        patchbuild._check_spans(
            [(e.address, len(e.data)) for e in edits],
            base_size,
            where,
        )
        targets[board] = StackTarget(
            board=board,
            base_name=base_name,
            base_size=base_size,
            base_sha256=base_sha256,
            places=(),
            hooks=(),
            ptrs=(),
            edits=tuple(edits),
            symbols={},
        )

    return StackSpec(
        id=patch_id,
        root=path.parent,
        name=name,
        version=version,
        note=note,
        requires=(),
        conflicts=(),
        allocations=(),
        targets=targets,
    )


def read_stack_spec(path, *, profile=None):
    """Read a patch.toml or 891flash .patch.json spec for stack composition."""
    path = Path(path)
    if path.is_file() and path.suffix == ".json":
        return read_json_patch_spec(path)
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
            PatchEdit(reg.address, reg.data)
            for i, v in enumerate(entries("bytes"))
            for reg in (patchbuild._edit(v, f"{where}.bytes[{i}]"),)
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
        applied.append(
            AppliedRegion(
                patch_id, "bytes", edit.address, edit.data, False, edit.expect
            )
        )
    return applied


def apply_regions(board, base_image, regions):
    """Apply non-overlapping regions onto base_image, checking expect/erased & bounds."""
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
        if r.expect is not None and base_image[r.address : end] != r.expect:
            raise ValueError(
                f"{board}: {r.patch} {r.kind} at {r.address:#x} base bytes do not match expect"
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
    as_defs=None,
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
        as_cmd = [as_bin, "-I", str(wd)]
        for k, v in (as_defs or {}).items():
            as_cmd.extend(["--defsym", f"{k}={int(v)}"])
        as_cmd.extend([str(runner_s), "-o", str(runner_o)])
        subprocess.run(as_cmd, check=True)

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
    .global _stock_flush_entry
    .global _stock_watchdog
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
    .org 0x0080
_stock_flush_entry:
    /* Hook site at 0x000080 (4 bytes): jsr @_stock_watchdog:24 (mirrors PANEL 0x5a72) */
    jsr     @_stock_watchdog:24
    mov.b   #0x44, r0l
    mov.b   r0l, @0xff2005:32
    rts
    .org 0x00a0
_stock_watchdog:
    mov.b   #0x66, r0l
    mov.b   r0l, @0xff2006:32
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

SYNTH_JSON_OVERLAY_S = """\
    .h8300sx
    .text
    .global _json_overlay_entry
_json_overlay_entry:
    mov.b   #0x55, r0l
    mov.b   r0l, @0xff2004:32
    jsr     @0x0000a0:24
    jmp     @0x000084:24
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

    /* 4. Prebuilt .patch.json hook at 0x000080 -> overlay (0x55), watchdog (0x66), cont (0x44) */
    xor.b   r0l, r0l
    mov.b   r0l, @0xff2004:32
    mov.b   r0l, @0xff2005:32
    mov.b   r0l, @0xff2006:32
    jsr     @0x000080:24
    mov.b   @0xff2004:32, r0l
    mov.b   r0l, @(out_buf + 5)
    mov.b   @0xff2005:32, r0l
    mov.b   r0l, @(out_buf + 6)
    mov.b   @0xff2006:32, r0l
    mov.b   r0l, @(out_buf + 7)

    /* Verify ER5, ER6, ER7 preserved across all 4 calls. */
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
    mov.b   r0l, @(out_buf + 8)

    mov.l   #1, er0
    mov.l   #out_buf, er1
    mov.l   #9, er2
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
out_buf:     .space 12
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

        # 4th patch: 891flash-style .patch.json stacked alongside patch.toml patches.
        ov_s = wd / "overlay.s"
        ov_o = wd / "overlay.o"
        ov_elf = wd / "overlay.elf"
        ov_bin = wd / "overlay.bin"
        ov_x = wd / "overlay.x"
        ov_s.write_text(SYNTH_JSON_OVERLAY_S)
        subprocess.run(
            [bindir / "h8300-elf-as", "-mach=h8300sx", "-o", ov_o, ov_s], check=True
        )
        ov_x.write_text(
            'OUTPUT_FORMAT("elf32-h8300")\nOUTPUT_ARCH(h8300sx)\n'
            "SECTIONS { .text 0x040400 : { *(.text) } /DISCARD/ : { *(.comment) } }\n"
        )
        subprocess.run(
            [
                bindir / "h8300-elf-ld",
                "-m",
                "h8300sxelf",
                "-T",
                ov_x,
                "-o",
                ov_elf,
                ov_o,
            ],
            check=True,
        )
        subprocess.run(
            [bindir / "h8300-elf-objcopy", "-O", "binary", ov_elf, ov_bin],
            check=True,
        )
        ov_bytes = ov_bin.read_bytes()
        json_patch = wd / "synth_overlay.patch.json"
        json_patch.write_text(
            json.dumps(
                {
                    "name": "Synthetic JSON Overlay",
                    "version": "1.0",
                    "note": "Test 891flash-format JSON coexistence",
                    "targets": {
                        "main": {
                            "base_name": "synth-main.bin",
                            "base_size": len(base_image),
                            "base_sha256": hashlib.sha256(base_image).hexdigest(),
                            "regions": [
                                {
                                    "offset": "0x80",
                                    "expect": base_image[0x80:0x84].hex(),
                                    "hex": (
                                        bytes([0x5A]) + (0x40400).to_bytes(3, "big")
                                    ).hex(),
                                },
                                {
                                    "offset": "0x40400",
                                    "expect": ("ff" * len(ov_bytes)),
                                    "hex": ov_bytes.hex(),
                                },
                            ],
                        }
                    },
                }
            )
        )

        result = compose_stack(
            [bus_dir, cons_dir, tail_dir, json_patch],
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
            9,
        )
        expected = bytes([0x11, 0x77, 0x33, 0x22, 0x99, 0x55, 0x44, 0x66, 0x01])
        if body != expected:
            raise AssertionError(
                f"synthetic patched-stack mismatch: expected {expected.hex()}, got {body.hex()}"
            )
    return 4


# Boundary stub addresses in stock MAIN 01-10 (never patched by key/multi/toast/meter/volt mods).
MAIN_BOUNDARY_STUBS = {
    0x002736: "_stub_fram_16e",
    0x002744: "_stub_fram_170",
    0x00379C: "_stub_fram_read_block",
    0x00387C: "_stub_fram_write_block",
    0x004E38: "_stub_menu_save_if_dirty",
    0x00570C: "_stub_func_press",
    0x0057BE: "_stub_func_release",
    0x00A182: "_stub_txw_clear",
    0x00A5E6: "_stub_cw_spot_stop",
    0x00B8CE: "_stub_multi_enc_read",
    0x00BD20: "_stub_multi_adjust",
    0x00BE0A: "_stub_clear_temp_toast",
    0x00D014: "_stub_key_debounce",
    0x00D0BC: "_stub_key_edge_scan",
    0x00D23C: "_stub_key_press",
    0x00D2C8: "_stub_key_short_rel",
    0x00D354: "_stub_key_long_hold",
    0x00D3E0: "_stub_key_repeat",
    0x00D46C: "_stub_key_multi",
    0x00D4F8: "_stub_key_final_rel",
    0x00FE20: "_stub_menu_edit_step",
    0x0129FE: "_stub_menu_item_fmt",
    0x01E566: "_stub_atas_stop",
    0x01E7F4: "_stub_beep_click",
    0x01E83A: "_stub_beep_confirm",
    0x0225A2: "_stub_stage_operating_frame",
    0x0230FE: "_stub_fmt_func_label",
    0x0234C8: "_stub_build_toast",
    0x0242B0: "_stub_fmt_242b0",
    0x024328: "_stub_fmt_status_badge",
    0x02AC44: "_stub_cw_beacon_stop",
    0x02AFD8: "_stub_apo_reset",
    0x02B360: "_stub_meter_vdd",
}

# PANEL 01-01 stubs leave 0x005a72 (lcd_flush) unpatched so voltmeter or other flush hooks run live.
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
    0x005A76: "_stub_lcd_flush_cont",
    0x005B88: "_stub_lcd_clear",
    0x0083C6: "_stub_watchdog",
}


def _touches_address(regions, addr):
    return any(r.address <= addr < r.address + len(r.data) for r in regions)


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
    patch_ids = {s.id for s in result.specs}
    has_main_volt = _touches_address(result.regions["main"], 0x022282)
    has_panel_volt = "panel" in result.regions and _touches_address(
        result.regions["panel"], 0x005A72
    )
    has_panel_dtm = "panel" in result.regions and _touches_address(
        result.regions["panel"], 0x0024C6
    )

    main_body = _assemble_and_run_patched(
        sim_bin,
        bindir,
        result.images["main"],
        result.regions["main"],
        FIXTURE / "main_runner.s",
        MAIN_BOUNDARY_STUBS,
        MAIN_MARKER,
        40,
    )
    sp_ok = main_body[0]
    unhooked_press = main_body[1]
    f_hold_ext_flag = main_body[2]
    f_hold_ext_timer = main_body[3]
    f_hold_ext_stock_lh = main_body[4]
    f_rel_cancel_flag = main_body[5]
    f_rel_cancel_stock_sr = main_body[6]
    f_2s_stock_lh = main_body[7]
    f_preview_sk3 = main_body[8:12]
    f_preview_sub = main_body[12:16]
    fav_fram_magic = main_body[16]
    fav_fram_slot0 = main_body[17]
    fav_recalled_menu = main_body[18]
    fav_recalled_mode = main_body[19]
    skp_page1 = tuple(main_body[20:23])
    skp_page0_restored = tuple(main_body[23:26])
    idle_multi_d1_adj = main_body[26]
    idle_multi_d2_edit = main_body[27]
    idle_multi_d2_fmt = main_body[28]
    idle_multi_d2_suppress = main_body[29]
    rx_aux168, rx_aux169 = main_body[30], main_body[31]
    tx_aux168, tx_aux169 = main_body[32], main_body[33]
    volt180, volt181 = main_body[34], main_body[35]
    main_stage_op_calls = main_body[36]
    main_tail_badges = main_body[37]

    if sp_ok != 1:
        raise AssertionError(
            f"patched MAIN corrupted stack pointer (ER7): {main_body.hex()}"
        )
    if unhooked_press != 1:
        raise AssertionError(
            f"patched MAIN failed unhooked key press pass-through: {main_body.hex()}"
        )
    if main_stage_op_calls != 1:
        raise AssertionError(
            f"patched MAIN 0x022280 hook failed to invoke panel_stage_operating_frame: {main_body.hex()}"
        )

    # Behavioral assertions conditioned on which patches are stacked.
    if "key-bus" in patch_ids:
        if (f_hold_ext_flag, f_hold_ext_timer, f_hold_ext_stock_lh) != (1, 200, 0):
            raise AssertionError(
                f"key-bus [F] 1.0 s hold extension failed: flag={f_hold_ext_flag} "
                f"timer={f_hold_ext_timer} stock_lh={f_hold_ext_stock_lh}"
            )
        if (f_rel_cancel_flag, f_rel_cancel_stock_sr) != (0, 0):
            raise AssertionError(
                f"key-bus [F] preview release cancel failed: flag={f_rel_cancel_flag} "
                f"stock_sr={f_rel_cancel_stock_sr}"
            )
        if f_2s_stock_lh != 1:
            raise AssertionError(
                f"key-bus [F] 2.0 s long-hold pass-through failed: stock_lh={f_2s_stock_lh}"
            )

    if "menu-favorites" in patch_ids:
        if (fav_fram_magic, fav_fram_slot0) != (0x46, 0x42):
            raise AssertionError(
                f"menu-favorites FRAM save failed: magic={fav_fram_magic:#x} slot0={fav_fram_slot0:#x}"
            )
        if (fav_recalled_menu, fav_recalled_mode) != (0x42, 0x08):
            raise AssertionError(
                f"menu-favorites reboot+recall failed: menu={fav_recalled_menu:#x} mode={fav_recalled_mode:#x}"
            )

    if "softkey-pages" in patch_ids:
        if skp_page1 != (10, 12, 3):
            raise AssertionError(
                f"softkey-pages Page 1 swap failed: got {skp_page1}, expected (10, 12, 3)"
            )
        if skp_page0_restored != (1, 2, 3):
            raise AssertionError(
                f"softkey-pages FRAM reboot round-trip failed: got {skp_page0_restored}, expected (1, 2, 3)"
            )
        if "key-bus" in patch_ids and f_preview_sk3 != bytes([0x83, 0x50, 0x47, 0x32]):
            raise AssertionError(
                f"softkey-pages [F]-preview label mismatch: got {f_preview_sk3.hex()}"
            )

    if "idle-multi" in patch_ids:
        if idle_multi_d1_adj != 1:
            raise AssertionError(
                f"idle-multi Dial 1 (plain idle MULTI) failed: adj_calls={idle_multi_d1_adj}"
            )
        if (idle_multi_d2_edit, idle_multi_d2_fmt, idle_multi_d2_suppress) != (1, 1, 1):
            raise AssertionError(
                f"idle-multi Dial 2 ([F]+MULTI menu edit+toast) failed: "
                f"edit={idle_multi_d2_edit} fmt={idle_multi_d2_fmt} suppress={idle_multi_d2_suppress}"
            )
        if "key-bus" in patch_ids and f_preview_sub != b"MLT:":
            raise AssertionError(
                f"idle-multi [F]-preview sub-line mismatch: got {f_preview_sub!r}"
            )

    if "dual-tx-meter" in patch_ids:
        if (rx_aux168, rx_aux169) != (0x00, 0x00):
            raise AssertionError(
                f"dual-tx-meter RX aux bytes not cleared: ({rx_aux168:#x}, {rx_aux169:#x})"
            )
        if (tx_aux168, tx_aux169) != (0x82, 0x77):
            raise AssertionError(
                f"dual-tx-meter TX aux bytes mismatch: ({tx_aux168:#x}, {tx_aux169:#x})"
            )

    if has_main_volt and (volt180, volt181) != (0x01, 0x38):
        raise AssertionError(
            f"voltmeter MAIN 0x022280 BCD mismatch for 13.8 V: ({volt180:#x}, {volt181:#x})"
        )

    summary = {
        "patches": [s.id for s in result.specs],
        "main_regions": len(result.regions["main"]),
        "main_sp_ok": sp_ok,
        "main_unhooked_press": unhooked_press,
        "main_f_hold_ext": (f_hold_ext_flag, f_hold_ext_timer, f_hold_ext_stock_lh),
        "main_f_rel_cancel": (f_rel_cancel_flag, f_rel_cancel_stock_sr),
        "main_f_2s_long_hold": f_2s_stock_lh,
        "main_fav_recalled": (fav_recalled_menu, fav_recalled_mode),
        "main_skp_pages": (skp_page1, skp_page0_restored),
        "main_idle_multi": (
            idle_multi_d1_adj,
            idle_multi_d2_edit,
            idle_multi_d2_fmt,
            idle_multi_d2_suppress,
        ),
        "main_rx_aux168": rx_aux168,
        "main_rx_aux169": rx_aux169,
        "main_tx_aux168": tx_aux168,
        "main_tx_aux169": tx_aux169,
        "main_volt180": volt180,
        "main_volt181": volt181,
        "main_tail_badges": main_tail_badges,
    }

    if "panel" in result.images and result.regions["panel"]:
        # Pipe MAIN's actual computed 0x20 wire bytes directly into PANEL's RX payload RAM.
        panel_body = _assemble_and_run_patched(
            sim_bin,
            bindir,
            result.images["panel"],
            result.regions["panel"],
            FIXTURE / "panel_runner.s",
            PANEL_BOUNDARY_STUBS,
            PANEL_MARKER,
            24,
            as_defs={
                "CFG_RX_AUX168": rx_aux168,
                "CFG_RX_AUX169": rx_aux169,
                "CFG_TX_AUX168": tx_aux168,
                "CFG_TX_AUX169": tx_aux169,
                "CFG_VOLT180": volt180,
                "CFG_VOLT181": volt181,
            },
        )
        p_sp_ok = panel_body[0]
        rx_seq = list(panel_body[2 : 2 + panel_body[1]])
        tx_seq = list(panel_body[7 : 7 + panel_body[6]])
        rx_p0_volt_nz = panel_body[11]
        rx_p0_other_nz = panel_body[12]
        rx_p4_nz = panel_body[13]
        tx_p0_volt_nz = panel_body[14]
        tx_p0_other_nz = panel_body[15]
        tx_p4_nz = panel_body[16]
        nonop_p0_volt_nz = panel_body[17]
        nonop_wd_ok = panel_body[18]

        if p_sp_ok != 1:
            raise AssertionError(
                f"patched PANEL corrupted stack pointer (ER7): {panel_body.hex()}"
            )
        if rx_seq != [1, 2, 3, 4]:
            raise AssertionError(
                f"patched PANEL RX order must be [sub(1), overlays(2), watchdog(3), flush(4)], got {rx_seq}"
            )
        expected_tx_seq = [2, 3, 4] if has_panel_dtm else [1, 2, 3, 4]
        if tx_seq != expected_tx_seq:
            raise AssertionError(
                f"patched PANEL TX order mismatch: expected {expected_tx_seq}, got {tx_seq}"
            )
        if rx_p0_other_nz != 0 or tx_p0_other_nz != 0:
            raise AssertionError(
                f"patched PANEL spilled into Page 0 [0..140): rx={rx_p0_other_nz} tx={tx_p0_other_nz}"
            )
        if nonop_wd_ok != 1 or nonop_p0_volt_nz != 0:
            raise AssertionError(
                f"patched PANEL non-operating flush guard failed: wd_ok={nonop_wd_ok} volt_nz={nonop_p0_volt_nz}"
            )
        if has_panel_dtm and (rx_p4_nz != 0 or tx_p4_nz == 0):
            raise AssertionError(
                f"dual-tx-meter PANEL Page 4 mismatch: rx={rx_p4_nz} tx={tx_p4_nz}"
            )
        if has_panel_volt and (rx_p0_volt_nz == 0 or tx_p0_volt_nz == 0):
            raise AssertionError(
                f"voltmeter PANEL Page 0 [140..160) empty: rx={rx_p0_volt_nz} tx={tx_p0_volt_nz}"
            )

        summary.update(
            {
                "panel_regions": len(result.regions["panel"]),
                "panel_sp_ok": p_sp_ok,
                "panel_rx_seq": rx_seq,
                "panel_tx_seq": tx_seq,
                "panel_rx_page0_volt_nz": rx_p0_volt_nz,
                "panel_tx_page0_volt_nz": tx_p0_volt_nz,
                "panel_tx_page4_nonzero": tx_p4_nz,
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
        help="run the self-contained 4-patch synthetic H8SX stack proof (no firmware required)",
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
        help="patch directory, patch.toml, or 891flash .patch.json (repeat to stack)",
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
            f"H8SX: synthetic {n}-patch stacked image (patch.toml + .patch.json) verified end-to-end (ER5/ER6/ER7 preserved)"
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
            f"tx_aux=({summary['main_tx_aux168']:#04x},{summary['main_tx_aux169']:#04x}) "
            f"volt=({summary['main_volt180']:#04x},{summary['main_volt181']:#04x})"
            + (
                f"; PANEL regions={summary['panel_regions']} sp_ok={summary['panel_sp_ok']} "
                f"rx_seq={summary['panel_rx_seq']} tx_seq={summary['panel_tx_seq']} "
                f"page0_volt=({summary['panel_rx_page0_volt_nz']},{summary['panel_tx_page0_volt_nz']}) "
                f"page4_tx={summary['panel_tx_page4_nonzero']}"
                if "panel_regions" in summary
                else ""
            )
        )


if __name__ == "__main__":
    main()
