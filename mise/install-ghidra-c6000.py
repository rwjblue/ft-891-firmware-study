"""Backport study fixes to geepot/ghidra-c6000 v1.3.0 (Apache-2.0)."""

import hashlib
import os
import subprocess
import tempfile
import tomllib
from pathlib import Path
from zipfile import ZipFile

MANUAL_SHA256 = "1c7b010e4b63dd599641d4a348f670a77257d116ed95938aba01e517ae15772c"
COMPILER_SOURCE_SHA256 = (
    "36f167792a21f7a96c90a2b998da844aec98269534cc668fe4b9496caae3726e"
)
SOURCE_ZIP_SHA256 = "4615e4d619ea9d06aa2ab7fff944f34a9bac7b547b9e85c591a1b98aea9f71da"
MODULE_JAR_SHA256 = "4dee97b37bb60310502ea11a04558408fbb400fb2c0447e7550bfdaced027acd"


def require_regular_files(*paths):
    for path in paths:
        if path.resolve(strict=True) != path or not path.is_file():
            raise ValueError(f"expected a regular file in the Ghidra install: {path}")


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def replace_zip_members(archive, staged, replacements):
    # Preserve pinned member order, metadata and all unrelated member contents.
    with ZipFile(archive) as original, ZipFile(staged, "w") as output:
        output.comment = original.comment
        for entry in original.infolist():
            name = entry.filename
            output.writestr(
                entry,
                replacements[name] if name in replacements else original.read(entry),
            )
    staged.chmod(archive.stat().st_mode & 0o777)


def patch_direct_return_guard(ghidra, extension):
    lib = extension / "lib"
    sources = lib / "C6000-src.zip"
    module = lib / "C6000.jar"
    require_regular_files(
        sources, module, extension / "LICENSE", extension / "NOTICE.md"
    )
    for archive, digest in ((sources, SOURCE_ZIP_SHA256), (module, MODULE_JAR_SHA256)):
        if sha256(archive) != digest:
            raise ValueError(f"unexpected ghidra-c6000 archive: {archive.name}")

    compiler = "C6000PipelineCompiler"
    member = f"src/main/java/c6000/{compiler}.java"
    with ZipFile(sources) as archive:
        source = archive.read(member)
    if hashlib.sha256(source).hexdigest() != COMPILER_SOURCE_SHA256:
        raise ValueError("unexpected C6000 pipeline compiler source")
    guard = (
        b"                        if(!nextFlights.isEmpty()||!nextBranches.isEmpty()||issueBranch!=null)"
        b'throw fail("return leaves architectural pipeline effects pending;'
    )
    if source.count(guard) != 1:
        raise ValueError("expected one C6000 direct-return guard")
    # Original study delta, following the principle in geepot/ghidra-c6000
    # commit 7598072a59978f9bdb82bab737d87f5d14fce504. The upstream change
    # handles more opcodes and boundaries; do not backport that wider behavior.
    patched = source.replace(
        guard,
        b"                        // FT-891 study modification (FD-61), after upstream 7598072a5997.\n"
        b"                        boolean pendingFlight=!nextFlights.isEmpty();\n"
        b"                        if(pendingFlight&&closedCall==null&&loop==null&&loopStart==null)\n"
        b"                            pendingFlight=nextFlights.stream().anyMatch(f->{\n"
        b"                                var instruction=decodeKnown(f.pc());\n"
        b'                                if(instruction.name().equals("INTSP")&&f.predicateTruth()==0)return false;\n'
        b"                                // Local FT-891 study addition: pinned SUBSP writes only GPR and sticky FADCR at E4.\n"
        b"                                // Terminal return skips fact transfer; use packet-old E1 facts only for a fresh issue.\n"
        b'                                return !instruction.name().equals("SUBSP")||f.age()!=1||!pack.contains(instruction)\n'
        b"                                    ||predicateTruth(instruction,s.facts())!=0;\n"
        b"                            });\n"
        + guard.replace(b"!nextFlights.isEmpty()", b"pendingFlight"),
    )

    javac = Path(os.environ["JAVA_HOME"]) / "bin/javac"
    classpath = [module]
    for category in ("Framework", "Features", "Processors"):
        classpath.extend(sorted((ghidra / "Ghidra" / category).glob("*/lib/*.jar")))
    with tempfile.TemporaryDirectory(dir=lib) as tmp:
        work = Path(tmp)
        java = work / f"{compiler}.java"
        java.write_bytes(patched)
        classes = work / "classes"
        javac_env = os.environ.copy()
        javac_env.pop("JDK_JAVAC_OPTIONS", None)
        subprocess.run(
            [
                javac,
                "--release",
                "25",
                "-encoding",
                "UTF-8",
                "-proc:none",
                "-classpath",
                os.pathsep.join(map(str, classpath)),
                "-d",
                classes,
                java,
            ],
            env=javac_env,
            check=True,
        )
        with ZipFile(module) as archive:
            expected = {
                name
                for name in archive.namelist()
                if name == f"c6000/{compiler}.class"
                or (name.startswith(f"c6000/{compiler}$") and name.endswith(".class"))
            }
        rebuilt = {
            path.relative_to(classes).as_posix(): path.read_bytes()
            for path in classes.rglob("*.class")
        }
        if f"c6000/{compiler}.class" not in expected or rebuilt.keys() != expected:
            raise ValueError(
                "rebuilt C6000 pipeline compiler class set does not match the module"
            )

        staged_module, staged_sources = work / module.name, work / sources.name
        replace_zip_members(module, staged_module, rebuilt)
        replace_zip_members(sources, staged_sources, {member: patched})
        staged_module.replace(module)
        staged_sources.replace(sources)
    for path in (module, sources):
        print(f"C6000 direct-return patch {path.name} sha256:{sha256(path)}")


def install():
    ghidra = Path(os.environ["MISE_TOOL_INSTALL_PATH"]).resolve(strict=True)
    with (Path(__file__).resolve().parents[1] / "mise.toml").open("rb") as config:
        version = tomllib.load(config)["tools"]["http:ft891-ghidra"]["version"]
    if ghidra.parent.name != "http-ft891-ghidra" or ghidra.name != version:
        raise ValueError("expected the dedicated mise Ghidra install")
    extension = ghidra / "Ghidra/Extensions/C6000"
    languages = extension / "data/languages"
    source = languages / "c6000_manual.sinc"
    output = languages / "c6000_le.sla"
    spec = languages / "c6000_le.slaspec"
    compiler = ghidra / "support/sleigh"
    require_regular_files(source, spec, compiler, output)

    # Each loop encoding can match a compact header. SLEIGH then fails
    # resolving Cond instead of trying CPKT, even with primed packet context.
    patched = source.read_bytes()
    if hashlib.sha256(patched).hexdigest() != MANUAL_SHA256:
        raise ValueError("unexpected ghidra-c6000 source; review the loop fix")
    for name in ("SPLOOP", "SPLOOPD", "SPLOOPW"):
        pattern = f':^Cond^"{name}" LoopII is c_is16=0 & Cond'.encode("ascii")
        if patched.count(pattern) != 1:
            raise ValueError(f"expected exactly one {name} constructor")
        replacement = (
            b"# FT-891 study modification: exclude compact fetch-packet headers.\n"
            + pattern.replace(b"& Cond", b"& c_isheader=0 & Cond")
        )
        patched = patched.replace(pattern, replacement)
    # The scheduler sets c_branch_terminal for register branches. The
    # unconditional BNOP has its own terminal constructor, but a predicated
    # one still needs the existing predicate test and fallthrough path.
    pattern = b"& creg!=7 & c_branch_terminal=0 & Src2 & bnopc"
    if patched.count(pattern) != 1:
        raise ValueError("expected one predicated BNOP register constructor")
    patched = patched.replace(
        pattern, b"& creg!=7 & (c_branch_terminal=0 | creg!=0) & Src2 & bnopc"
    )
    source.write_bytes(patched)
    # A successful launch alone must not leave us using the packaged decoder.
    output.unlink()
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(
            [compiler, spec],
            env={**os.environ, "XDG_CONFIG_HOME": tmp, "XDG_CACHE_HOME": tmp},
            check=True,
        )
    if not output.is_file() or not output.stat().st_size:
        raise RuntimeError("SLEIGH did not build c6000_le.sla")
    patch_direct_return_guard(ghidra, extension)


if __name__ == "__main__":
    install()
