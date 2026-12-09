"""Build H8 objects from an explicit list of public C sources, without host mounts."""

import hashlib
import io
import subprocess
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FLAGS = [
    "-msx",
    "-std=c99",
    "-Os",
    "-ffreestanding",
    "-fomit-frame-pointer",
    "-fno-jump-tables",
]


def compile_c(source, obj, bindir, docker_image, *, root=ROOT, headers=(), defines=()):
    assembler = obj.with_suffix(".s")
    command = [
        "h8300-linux-gnu-gcc",
        *FLAGS,
        *[f"-D{d}" for d in defines],
        "-Ic",
        "-S",
        source,
        "-o",
        "-",
    ]
    if docker_image:
        # Whitelist files: a compiler container never receives the stock image,
        # the fixture slice, local traces, or the checkout as a mounted volume.
        bundle = io.BytesIO()
        with tarfile.open(fileobj=bundle, mode="w") as tar:
            for path in (source, *headers):
                tar.add(root / path, arcname=path)
        command = [
            "docker",
            "run",
            "--pull=never",
            "--rm",
            "-i",
            "--network",
            "none",
            "--read-only",
            "--tmpfs",
            "/tmp",
            docker_image,
            "sh",
            "-ec",
            'cd /tmp; tar xf -; exec "$@"',
            "sh",
            *command,
        ]
        inputs = bundle.getvalue()
    else:
        inputs = None
    with assembler.open("wb") as out:
        subprocess.run(command, cwd=root, input=inputs, stdout=out, check=True)
    subprocess.run([bindir / "h8300-elf-as", "-o", obj, assembler], check=True)


def binutils():
    return (
        Path(
            subprocess.check_output(
                ["mise", "where", "http:h8300-elf@2.47"], text=True
            ).strip()
        )
        / "bin"
    )


def display_objects(tmp, upstream_src, bindir, docker):
    """Build both renderers. Only font data crosses from the reference into ours."""
    reference = tmp / "reference.o"
    compile_c("panel_volt.c", reference, bindir, docker, root=upstream_src)
    source = "c/voltmeter_display.c"
    # Compile and fingerprint the same private snapshot, including for a
    # native compiler if the working copy changes while the build runs.
    body = (ROOT / source).read_bytes()
    snapshot = tmp / "study-src"
    snapshot.mkdir()
    filename = Path(source).name
    (snapshot / filename).write_bytes(body)
    code = tmp / "display-code.o"
    compile_c(filename, code, bindir, docker, root=snapshot)
    oc = bindir / "h8300-elf-objcopy"
    font = tmp / "font.o"
    subprocess.run(
        [oc, "-j", ".rodata", "--globalize-symbol=_font", reference, font], check=True
    )
    study = tmp / "study-display.o"
    subprocess.run(
        [bindir / "h8300-elf-ld", "-m", "h8300sxelf", "-r", "-o", study, code, font],
        check=True,
    )

    def size(obj, section):
        raw = tmp / "section.bin"
        subprocess.run([oc, "-j", section, "-O", "binary", obj, raw], check=True)
        return raw.stat().st_size

    info = {
        "source": source,
        "source_sha256": hashlib.sha256(body).hexdigest(),
        "study_text_bytes": size(code, ".text"),
        "upstream_font_bytes": size(font, ".rodata"),
    }
    if (info["study_text_bytes"], info["upstream_font_bytes"]) != (206, 36):
        raise ValueError(
            "unexpected renderer code or font size for the fixed voltmeter release"
        )
    return reference, study, info
