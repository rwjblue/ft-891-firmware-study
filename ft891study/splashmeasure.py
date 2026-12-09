"""Count inline ABI assembly after relocation/relaxation, without estimating op sizes."""

import re
import subprocess

from . import splashproof as proof


def measure(folder, bindir, parts, objects, script, executable):
    check = folder / "abi-measure"
    check.mkdir(mode=0o700)
    labels = []
    for index, obj in enumerate(objects):
        source = folder / (obj[:-2] + ".s")
        result = []
        opened = None
        for line in source.read_text().splitlines(keepends=True):
            if line.strip() == "; #APP":
                if opened:
                    raise ValueError("nested assembly attribution region")
                opened = f"panel_abi_{index}_{len(labels)}"
                result.append(opened + "_start:\n")
            if line.strip() == "; #NO_APP":
                if not opened:
                    raise ValueError("unknown assembly attribution end")
                result.append(opened + "_end:\n")
                labels.append(opened)
                opened = None
            result.append(line)
        if opened:
            raise ValueError("unclosed assembly attribution region")
        asm = check / source.name
        asm.write_text("".join(result))
        subprocess.run([bindir / "h8300-elf-as", "-o", check / obj, asm], check=True)
    elf = check / "measure.elf"
    subprocess.run(
        [
            bindir / "h8300-elf-ld",
            "-m",
            "h8300sxelf",
            "--relax",
            "-T",
            script,
            "-o",
            elf,
            *objects,
        ],
        cwd=check,
        check=True,
    )
    if proof.sections(bindir, elf) != parts:
        raise ValueError("assembly attribution changed the final linked component")
    text = subprocess.check_output([bindir / "h8300-elf-nm", "-n", elf], text=True)
    addresses = {
        symbol: int(pos, 16)
        for pos, symbol in re.findall(r"^([0-9a-f]+) \w (panel_abi_\w+)$", text, re.M)
    }
    counted = {k: set() for k in executable}
    for tag in labels:
        a, b = (addresses[tag + suffix] for suffix in ("_start", "_end"))
        if a == b:
            continue
        owners = [
            n
            for n in counted
            if parts[n].address <= a < b <= parts[n].address + len(parts[n].data)
        ]
        if len(owners) != 1:
            raise ValueError("assembly attribution outside fixed functions")
        seen = counted[owners[0]]
        interval = set(range(a, b))
        if seen & interval:
            raise ValueError("duplicate assembly attribution")
        seen.update(interval)
    total = sum(len(parts[n].data) for n in executable)
    assembly = sum(map(len, counted.values()))
    return {
        "executable_bytes": total,
        "compiler_generated_bytes": total - assembly,
        "inline_abi_assembly_bytes": assembly,
        "inline_bytes_per_section": {k: len(v) for k, v in counted.items()},
        "readonly_data_bytes": sum(
            len(v.data) for n, v in parts.items() if n not in executable
        ),
    }
