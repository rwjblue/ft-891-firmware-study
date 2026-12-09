"""Build an 891flash patch from original H8 sources; never write to a radio."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import tempfile
import tomllib
from dataclasses import dataclass
from pathlib import Path

from . import h8cc, stock
from .localfiles import private_parent

HOOK_SIZE = 4
ROM_SECTIONS = (".text", ".rodata")
SYMBOL = re.compile(r"[A-Za-z_][A-Za-z_0-9]*")


@dataclass(frozen=True)
class Region:
    address: int
    data: bytes
    erased: bool = False


@dataclass(frozen=True)
class Place:
    address: int
    sources: tuple[str, ...]
    headers: tuple[str, ...]
    over: str
    size: int | None

    def region(self, data):
        if self.size is not None and len(data) != self.size:
            raise ValueError(
                f"place {self.address:#x}: expected {self.size} bytes, got {len(data)}"
            )
        return Region(self.address, data, self.over == "erased")


@dataclass(frozen=True)
class Hook:
    address: int
    insn: str
    symbol: str


@dataclass(frozen=True)
class Target:
    base_name: str
    base_size: int
    base_sha256: str
    places: tuple[Place, ...]
    hooks: tuple[Hook, ...]
    edits: tuple[Region, ...]
    symbols: dict[str, int]


@dataclass(frozen=True)
class Spec:
    root: Path
    name: str
    version: str
    note: str
    targets: dict[str, Target]


def _table(value, keys, where):
    if not isinstance(value, dict):
        raise ValueError(f"{where}: expected a table")
    if unknown := value.keys() - set(keys.split()):
        raise ValueError(f"{where}: unknown fields: {', '.join(sorted(unknown))}")


def _text(value, where):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{where}: expected a nonempty string")
    return value


def _array(value, where):
    if not isinstance(value, list):
        raise ValueError(f"{where}: expected an array")
    return value


def _address(value, where, *, even=False):
    if type(value) is not int:
        raise ValueError(f"{where}: address must be an integer")
    if even and value % 2:
        raise ValueError(f"{where}: address must be even")
    return value


def _check_spans(spans, limit, where):
    end = 0
    for start, length in sorted(spans):
        if length <= 0:
            raise ValueError(f"{where}: empty region at {start:#x}")
        if start < 0 or start + length > limit:
            raise ValueError(f"{where}: region at {start:#x} is outside the image")
        if start < end:
            raise ValueError(f"{where}: overlapping regions at {start:#x}")
        end = start + length


def _files(root, values, extensions, where):
    paths = []
    for value in _array(values, where):
        path = Path(_text(value, where))
        if path.suffix not in extensions:
            raise ValueError(f"{where}: expected a {' or '.join(extensions)} file")
        if (
            path.is_absolute()
            or ".." in path.parts
            or path.parts[0].startswith(("-", "@"))
        ):
            raise ValueError(f"{where}: use relative paths within the spec directory")
        full = root / path
        if full.resolve() != full:
            raise ValueError(f"{where}: symlink paths are not supported: {path}")
        if not full.is_file():
            raise ValueError(f"{where}: missing file {path}")
        paths.append(path.as_posix())
    return tuple(paths)


def _place(root, value, where):
    _table(value, "address sources headers over size", where)
    address = _address(value.get("address"), where, even=True)
    over = value.get("over", "erased")
    if over not in ("erased", "stock"):
        raise ValueError(f'{where}: over must be "erased" or "stock"')
    size = value.get("size")
    if size is not None and (type(size) is not int or size <= 0):
        raise ValueError(f"{where}: size must be a positive integer")
    sources = _files(root, value.get("sources"), (".s", ".c"), f"{where}.sources")
    if not sources:
        raise ValueError(f"{where}: sources must not be empty")
    headers = _files(root, value.get("headers", []), (".h",), f"{where}.headers")
    return Place(address, sources, headers, over, size)


def _symbol(value, where):
    if not isinstance(value, str) or not SYMBOL.fullmatch(value):
        raise ValueError(f"{where}: expected a symbol identifier")
    return value


def _hook(value, where):
    _table(value, "address insn symbol", where)
    address = _address(value.get("address"), where, even=True)
    insn = value.get("insn")
    if insn not in ("jsr", "jmp"):
        raise ValueError(f"{where}: insn must be jsr or jmp")
    return Hook(address, insn, _symbol(value.get("symbol"), where))


def _edit(value, where):
    _table(value, "address hex", where)
    address = _address(value.get("address"), where)
    raw = value.get("hex")
    if not isinstance(raw, str) or not re.fullmatch(r"(?:[0-9a-fA-F]{2})+", raw):
        raise ValueError(f"{where}: hex must be nonempty pairs of hex digits")
    return Region(address, bytes.fromhex(raw))


def _target(root, board, value, profile):
    where = f"target.{board}"
    if board not in ("main", "panel"):
        raise ValueError(f"{where}: unsupported target; use main or panel")
    _table(value, "release place hook bytes symbols", where)
    release = _text(value.get("release"), f"{where}.release")
    component = next(
        (
            c
            for c in profile["component"]
            if (c["board"], c["version"]) == (board.upper(), release)
        ),
        None,
    )
    if component is None:
        raise ValueError(f"{where}: unknown release {release!r}")

    def entries(key):
        return _array(value.get(key, []), f"{where}.{key}")

    places = tuple(
        _place(root, v, f"{where}.place[{i}]") for i, v in enumerate(entries("place"))
    )
    hooks = tuple(_hook(v, f"{where}.hook[{i}]") for i, v in enumerate(entries("hook")))
    edits = tuple(
        _edit(v, f"{where}.bytes[{i}]") for i, v in enumerate(entries("bytes"))
    )
    if not (places or hooks or edits):
        raise ValueError(f"{where}: no regions")
    symbols = value.get("symbols", {})
    if not isinstance(symbols, dict):
        raise ValueError(f"{where}.symbols: expected a table")
    for name, address in symbols.items():
        _symbol(name, f"{where}.symbols")
        if not 0 <= _address(address, f"{where}.symbols.{name}") <= 0xFFFFFF:
            raise ValueError(f"{where}.symbols.{name}: expected a 24-bit address")
    for hook in hooks:
        if not places or hook.symbol in symbols:
            raise ValueError(f"{where}.hook: {hook.symbol} must be a placed symbol")
    limit = component["decoded_bytes"]
    _check_spans(
        [
            *((p.address, p.size or 1) for p in places),
            *((h.address, HOOK_SIZE) for h in hooks),
            *((e.address, len(e.data)) for e in edits),
        ],
        limit,
        where,
    )
    return Target(
        Path(component["name"]).with_suffix(".bin").name,
        limit,
        component["decoded_sha256"],
        places,
        hooks,
        edits,
        symbols,
    )


def read_spec(path, *, profile=None):
    path = path.resolve(strict=True)
    with path.open("rb") as f:
        value = tomllib.load(f)
    _table(value, "name version note target", "spec")
    targets = value.get("target")
    if not isinstance(targets, dict) or not targets:
        raise ValueError("spec: expected at least one target table")
    if profile is None:
        profile = stock.profile()
    return Spec(
        path.parent,
        *(_text(value.get(k), k) for k in ("name", "version", "note")),
        {k: _target(path.parent, k, v, profile) for k, v in targets.items()},
    )


def read_images(paths, spec):
    if not paths:
        return {}
    limit = max(t.base_size for t in spec.targets.values())
    images = {}
    for path in paths:
        with path.open("rb") as f:
            image = f.read(limit + 1)
        identity = len(image), hashlib.sha256(image).hexdigest()
        matches = [
            board
            for board, t in spec.targets.items()
            if identity == (t.base_size, t.base_sha256)
        ]
        if len(matches) != 1:
            raise ValueError(
                f"{path}: size and SHA-256 must match exactly one decoded stock target"
            )
        (board,) = matches
        if board in images:
            raise ValueError(f"{path}: duplicate image for {board}")
        images[board] = image
    if missing := spec.targets.keys() - images.keys():
        raise ValueError(f"missing decoded image for {', '.join(sorted(missing))}")
    return images


def patch_document(spec, linked, images):
    """Turn linked sections and literal edits into 891flash's JSON fields."""
    targets = {}
    for board, target in spec.targets.items():
        regions = sorted([*linked[board], *target.edits], key=lambda r: r.address)
        _check_spans(
            ((r.address, len(r.data)) for r in regions), target.base_size, board
        )
        rows = []
        out = targets[board] = {
            "base_name": target.base_name,
            "base_size": target.base_size,
            "base_sha256": target.base_sha256,
            "regions": rows,
        }
        if images:
            image = images[board]
            result = bytearray(image)
        for region in regions:
            row = {"offset": f"{region.address:#x}", "hex": region.data.hex()}
            if images:
                span = slice(region.address, region.address + len(region.data))
                original = image[span]
                if region.erased and original != b"\xff" * len(region.data):
                    raise ValueError(
                        f"{board}: place {region.address:#x} is not erased (0xff)"
                    )
                row["expect"] = original.hex()
                result[span] = region.data
            rows.append(row)
        if images:
            out["result_sha256"] = hashlib.sha256(result).hexdigest()
    return {
        "name": spec.name,
        "version": spec.version,
        "note": spec.note,
        "targets": targets,
    }


def linker_script(target, place_objects, hook_objects):
    sections = []
    for i, (place, objects) in enumerate(
        zip(target.places, place_objects, strict=True)
    ):
        inputs = [f"{obj}({kind} {kind}.*)" for kind in ROM_SECTIONS for obj in objects]
        sections.append((place.address, f".place{i}", inputs))
    for i, (hook, obj) in enumerate(zip(target.hooks, hook_objects, strict=True)):
        sections.append((hook.address, f".hook{i}", [f"{obj}(.text)"]))

    lines = ['OUTPUT_FORMAT("elf32-h8300")', "OUTPUT_ARCH(h8300sx)"]
    lines.extend(
        f'"{name}" = {address:#x};' for name, address in target.symbols.items()
    )
    lines.append("SECTIONS {")
    for address, section, inputs in sorted(sections):
        lines.append(f"  {section} {address:#x} : {{ {' '.join(inputs)} }}")
    # The assembler emits empty .data/.bss sections even for ROM-only inputs.
    # Explicitly account for metadata; nothing else may go missing at extraction.
    lines.extend(
        [
            "  /DISCARD/ : { *(.comment .note.GNU-stack) }",
            "  .unsupported (NOLOAD) : { *(COMMON) *(*) }",
            '  ASSERT(SIZEOF(.unsupported) == 0, "patch cannot contain .data, .bss, common or other unsupported sections")',
            "}",
        ]
    )
    return "\n".join(lines) + "\n"


def check_rom_sections(source, listing):
    # Inspect the input before ld merges section types and permissions.
    rows = re.findall(
        r"^[ \t]*\d+[ \t]+(.+?)[ \t]+([0-9a-fA-F]+)(?:[ \t]+[0-9a-fA-F]+){3}"
        r"[ \t]+2\*\*\d+[ \t]*(.*)$",
        listing,
        flags=re.M,
    )
    if not rows:
        raise ValueError(f"{source}: could not read input section headers")
    for name, size, attributes in rows:
        if int(size, 16) and any(
            name == kind or name.startswith(kind + ".") for kind in ROM_SECTIONS
        ):
            flags = {flag.strip() for flag in attributes.split(",")}
            if (
                not {"CONTENTS", "ALLOC", "LOAD", "READONLY"} <= flags
                or "THREAD_LOCAL" in flags
            ):
                raise ValueError(
                    f"{source}: {name} must contain read-only, loadable ROM bytes"
                )


def check_hook_symbols(hooks, places, listing):
    # objdump -t identifies the defining section. An absolute symbol whose
    # value happens to fall in a place is not a label in that section.
    sections = {f".place{i}": place for i, place in enumerate(places)}
    wanted = {hook.symbol for hook in hooks}
    found = set()
    for line in listing.splitlines():
        fields = line.split()
        if len(fields) < 5 or fields[-1] not in wanted or fields[1][0] not in "gwu":
            continue
        for field in fields[2:-1]:
            if field in sections:
                region = sections[field]
                address = int(fields[0], 16)
                if (
                    address % 2 == 0
                    and region.address <= address < region.address + len(region.data)
                ):
                    found.add(fields[-1])
    if missing := wanted - found:
        raise ValueError(
            f"hook target must be an even placed symbol: {', '.join(sorted(missing))}"
        )


def link_target(target, root, bindir, gcc_image, work):
    """Link one board and extract one blob per explicitly addressed section."""
    work.mkdir()

    def tool(name):
        return bindir / f"h8300-elf-{name}"

    def assemble(source, obj):
        subprocess.run(
            [tool("as"), "-mach=h8300sx", "-o", obj, source], cwd=root, check=True
        )

    places = []
    for i, place in enumerate(target.places):
        objects = []
        for j, source in enumerate(place.sources):
            obj = work / f"place{i}_{j}.o"
            if source.endswith(".c"):
                h8cc.compile_c(
                    source, obj, bindir, gcc_image, root=root, headers=place.headers
                )
            else:
                assemble(root / source, obj)
            headers = subprocess.check_output([tool("objdump"), "-hw", obj], text=True)
            check_rom_sections(source, headers)
            # Check common symbols before the link can resolve one to a strong
            # definition in another object. Nothing will initialize patch RAM.
            defined = subprocess.check_output(
                [tool("nm"), "-P", "--defined-only", obj], text=True
            )
            for line in defined.splitlines():
                name, kind, *_ = line.split()
                if kind == "C":
                    raise ValueError(f"{source}: common symbol {name} requires RAM")
                if name in target.symbols:
                    raise ValueError(f"{source}: {name} also defined as a stock symbol")
            objects.append(obj.name)
        places.append(objects)

    hooks = []
    for i, hook in enumerate(target.hooks):
        source = work / f"hook{i}.s"
        obj = source.with_suffix(".o")
        source.write_text(
            f".h8300sx\n.text\n\t{hook.insn} @{hook.symbol}:24\n", encoding="ascii"
        )
        assemble(source, obj)
        hooks.append(obj.name)

    (work / "patch.x").write_text(
        linker_script(target, places, hooks), encoding="ascii"
    )
    subprocess.run(
        [
            tool("ld"),
            "-m",
            "h8300sxelf",
            "--no-relax",
            "--no-demangle",  # Keep H8 ELF symbol names in the map.
            "-T",
            "patch.x",
            "-Map",
            "linked.map",
            "-o",
            "linked.elf",
            *(obj for group in places for obj in group),
            *hooks,
        ],
        cwd=work,
        check=True,
    )

    def extract(section):
        raw = work / f"{section[1:]}.bin"
        subprocess.run(
            [tool("objcopy"), "-j", section, "-O", "binary", "linked.elf", raw],
            cwd=work,
            check=True,
        )
        return raw.read_bytes()

    regions = [p.region(extract(f".place{i}")) for i, p in enumerate(target.places)]
    if target.hooks:
        listing = subprocess.check_output(
            [tool("objdump"), "-t", work / "linked.elf"], text=True
        )
        check_hook_symbols(target.hooks, regions, listing)
    for i, hook in enumerate(target.hooks):
        data = extract(f".hook{i}")
        if len(data) != HOOK_SIZE:
            raise ValueError(
                f"hook {hook.address:#x}: expected {HOOK_SIZE} bytes, got {len(data)}"
            )
        regions.append(Region(hook.address, data))
    return regions


def _output_path(path, private):
    if os.path.lexists(path):
        raise ValueError("choose a new output file; refusing an existing path")
    parent = (
        private_parent(path.parent) if private else path.parent.resolve(strict=True)
    )
    return parent / path.name


def write_patch(path, document, *, private):
    out = _output_path(path, private)
    # Stage in the same directory with mode 0600. The final file appears
    # complete, and link() fails if another writer claimed the path first.
    with tempfile.NamedTemporaryFile(
        mode="w", dir=out.parent, encoding="utf-8"
    ) as temp:
        json.dump(document, temp, indent=2)
        temp.write("\n")
        temp.flush()
        os.link(temp.name, out)
    return out


def build_patch(spec_path, path, *, images=(), gcc_image=None):
    # Refuse unsafe destinations before reading any image or invoking tools.
    private = bool(images)
    out = _output_path(path, private)
    spec = read_spec(spec_path)
    matched = read_images(images, spec)
    linked = {board: [] for board in spec.targets}
    if any(t.places for t in spec.targets.values()):
        bindir = h8cc.binutils()
        with tempfile.TemporaryDirectory(prefix="ft891-patch-") as temp:
            for board, target in spec.targets.items():
                if target.places:
                    linked[board] = link_target(
                        target, spec.root, bindir, gcc_image, Path(temp) / board
                    )
    return write_patch(out, patch_document(spec, linked, matched), private=private)


def main():
    cli = argparse.ArgumentParser(prog="mise run build-patch", description=__doc__)
    cli.add_argument("spec", type=Path, help="patch TOML beside its .c/.s sources")
    cli.add_argument("--out", type=Path, required=True, help="new 891flash JSON file")
    cli.add_argument(
        "--image",
        type=Path,
        action="append",
        default=[],
        help="decoded stock image (once per target); requires output outside Git/jj",
    )
    cli.add_argument(
        "--gcc-image", help="local H8 GCC Docker image; otherwise use GCC on PATH"
    )
    args = cli.parse_args()
    try:
        print(
            build_patch(
                args.spec, args.out, images=args.image, gcc_image=args.gcc_image
            )
        )
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        cli.exit(1, f"build-patch: {error}\n")


if __name__ == "__main__":
    main()
