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


def patch_once(source, anchor, replacement):
    if source.count(anchor) != 1:
        raise ValueError(f"expected one C6000 compiler anchor: {anchor!r}")
    return source.replace(anchor, replacement)


def patch_mpy32u(source):
    # SPRUFE8B p.372 and Tables 3-8, 4-3: use the pinned decoder's unsigned
    # p-code, the E1 snapshot and ordinary E4 commit of its single 8-byte Dest.
    anchor = b"    private final boolean crossPathStalls;"
    source = patch_once(
        source, anchor, anchor + b"\n    private final boolean mpy32uSupported;"
    )
    anchor = b"        program=p;"
    source = patch_once(
        source,
        anchor,
        anchor
        + b"""
        mpy32uSupported=p.getLanguageID().getIdAsString().equals("C6000:LE:32:default");""",
    )
    anchor = b"        // SPRUFE8B INTSPU p.278: four-cycle, dst in E4."
    source = patch_once(
        source,
        anchor,
        b"""        // FT-891 study FD-62: C674x MPY32U samples E1 and writes one pair in E4.
        else if(name.equals("MPY32U")&&mpy32uSupported&&ins.getLength()==4)latency=4;
"""
        + anchor,
    )

    # Include even proved-disabled peers in this scheduling check. Leave the
    # existing MPYLI-only behavior alone when MPY32U is not involved.
    anchor = (
        b"    private record MultiplyPortWrite(int owner,Insn instruction,int age) {}"
    )
    source = patch_once(
        source,
        anchor,
        b"""    private void validateMpy32uWritePorts(State state,List<Insn> packet){
        int pairUnits=0,otherUnits=0;
        for(var flight:state.flights()){
            var instruction=decodeKnown(flight.pc());
            if(!instruction.outputs().stream().anyMatch(d->d.phase()==flight.age()+1&&!d.flags()&&d.offset()<0x2000))continue;
            int unit=unit(instruction);
            if(instruction.name().equals("MPY32U")){
                if((pairUnits&unit)!=0)throw fail("MPY32U result write-port conflict: two pairs on one unit");
                pairUnits|=unit;
            }else otherUnits|=unit;
        }
        if(pairUnits==0)return;
        for(var instruction:packet)if(instruction.outputs().stream().anyMatch(d->d.phase()==1&&!d.flags()&&d.offset()<0x2000))otherUnits|=unit(instruction);
        if((pairUnits&otherUnits)!=0)throw fail("MPY32U result write-port conflict: coincident writes on one unit");
    }

"""
        + anchor,
    )
    anchor = b"            validateMpyliWritePorts(s,pack);"
    source = patch_once(
        source,
        anchor,
        b"            if(mpy32uInFlight)validateMpy32uWritePorts(s,pack);\n" + anchor,
    )
    anchor = b"            if(left.destination().sourceWrite()<0&&right.destination().sourceWrite()<0)continue;"
    source = patch_once(
        source,
        anchor,
        b"""            boolean mpy32u=left.instruction().name().equals("MPY32U")||right.instruction().name().equals("MPY32U");
            if(!mpy32u&&left.destination().sourceWrite()<0&&right.destination().sourceWrite()<0)continue;""",
    )
    anchor = b'            throw fail("potential simultaneous memory/register writes between "'
    source = patch_once(
        source,
        anchor,
        b"""            if(mpy32u)throw fail("potential simultaneous MPY32U register writes between "+left.instruction().instruction()+" and "+right.instruction().instruction());
"""
        + anchor,
    )

    # Remember late writes for one advance only, separately from the pinned
    # E1 stall machinery. A true value marks a write from MPY32U. Load data
    # is explicitly exempt (SPRUFE8B 3.8.4); other late producers are unresolved.
    anchor = b"    private boolean usesAmr(Insn instruction){"
    source = patch_once(
        source,
        anchor,
        b"""    // Join possible predecessors separately so the legacy state keys, stalls
    // and emitted timing do not change. Check once all edges are known.
    private final Map<State,Map<Long,Boolean>> delayedWritesAtEntry=new HashMap<>();
    // A true read tag marks the entire advance (issue or live MPY32U), not
    // the specific reader: a peer's X hold can affect this advance too.
    private final Map<State,Map<Long,Boolean>> crossReadsAtEntry=new HashMap<>();
    private final Set<State> opaqueTraceEndpoints=new HashSet<>();

    private Map<Long,Boolean> delayedWrites(State state){
        Map<Long,Boolean> writes=new HashMap<>();
        for(var flight:state.flights()){
            var instruction=decodeKnown(flight.pc());
            if(instruction.load())continue;
            boolean mpy32u=instruction.name().equals("MPY32U");
            for(var dest:instruction.outputs())if(dest.phase()==flight.age()+1&&!dest.flags()&&dest.offset()<0x2000)
                for(long word=dest.offset()&~3L;word<dest.offset()+dest.size();word+=4)
                    writes.merge(word,mpy32u,Boolean::logicalOr);
        }
        return writes;
    }

    private void validateMpy32uDelayedDependencies(){
        for(var entry:delayedWritesAtEntry.entrySet()){
            var state=entry.getKey();var writes=entry.getValue();
            if(opaqueTraceEndpoints.contains(state)&&writes.containsValue(true))throw fail("MPY32U E4 write at opaque trace endpoint");
            var reads=crossReadsAtEntry.get(state);
            if(reads==null)continue;
            for(var read:reads.entrySet()){
                var writer=writes.get(read.getKey());
                if(writer!=null&&(writer||read.getValue()))throw fail("uncertain MPY32U cross-path dependency after a delayed write at "+Long.toHexString(state.pc()));
            }
        }
    }

    private void validateMpy32uCrossPorts(State state,List<Insn> packet,Insn multiply,Set<Long> ports){
        if(ports.isEmpty())return;
        long source=ports.iterator().next();int users=1;
        for(var peer:packet)if(peer!=multiply){
            var reads=crossStallReads(List.of(peer));
            for(var read:peer.reads())if(read.first()>1)reads.remove(read.offset());
            reads.removeIf(word->(word<0x1000)!=(source<0x1000));
            if(!reads.isEmpty()&&(reads.size()!=1||!reads.contains(source)||++users>2))
                throw fail("MPY32U cross-path port conflict: "+multiply.instruction());
        }
        // An aged reader uses the same direction if its cross source is in
        // the same bank. Count only this advance's reads, once per flight.
        for(var flight:state.flights()){
            var peer=decodeKnown(flight.pc());
            if(peer.reads().isEmpty())continue;
            var reads=crossStallReads(List.of(peer));
            boolean usesPath=false;
            for(var read:peer.reads()){
                long word=read.offset();
                if((read.phases()&(1<<flight.age()))==0||(word<0x1000)!=(source<0x1000)||!reads.contains(word))continue;
                if(word!=source)throw fail("MPY32U cross-path port conflict with aged read: different words: "+multiply.instruction());
                usesPath=true;
            }
            if(usesPath&&++users>2)throw fail("MPY32U cross-path port conflict with aged read: more than two users: "+multiply.instruction());
        }
    }

    private void recordCrossRead(State state,long word,boolean mpy32uPhase){
        crossReadsAtEntry.computeIfAbsent(state,k->new HashMap<>()).put(word,mpy32uPhase);
    }

    private void validateMpy32uIssueCrossRead(State state,Insn reader,long word){
        // Only the documented unguarded E1 ALU-to-X case can reuse the stall.
        int writers=0;
        for(var hazard:state.hazards())if(hazard.registers().contains(word)){
            var writer=instructions.get(hazard.pc());
            if(++writers>1||writer==null||writer.predicate()!=null||reader.predicate()!=null||
                !SINGLE.contains(writer.name())||(unit(writer)&15)==0||word>=0x2000||
                !state.flights().isEmpty()||!state.branches().isEmpty())
                throw fail("uncertain MPY32U cross-path dependency after E1: "+reader.instruction());
        }
    }

"""
        + anchor,
    )
    anchor = b"            if(!pack.isEmpty())packets++;"
    source = patch_once(
        source,
        anchor,
        b"""            boolean mpy32uIssue=mpy32uSupported&&pack.stream().anyMatch(i->i.name().equals("MPY32U"));
            boolean mpy32uInFlight=mpy32uSupported&&s.flights().stream().anyMatch(f->decodeKnown(f.pc()).name().equals("MPY32U"));
            boolean mpy32uPhase=mpy32uIssue||mpy32uInFlight;
            if((loop!=null||loopStart!=null)&&mpy32uPhase)
                throw fail("MPY32U software-loop schedule is not supported");
"""
        + anchor,
    )
    anchor = b"                for(var read:instruction.reads())if((read.phases()&(1<<flight.age()))!=0&&ports.contains(read.offset())){"
    source = patch_once(
        source,
        anchor,
        anchor
        + b"""
                    if(mpy32uSupported)recordCrossRead(s,read.offset(),mpy32uPhase);
                    if(mpy32uIssue&&!mpy32uInFlight)validateMpy32uIssueCrossRead(s,instruction,read.offset());""",
    )
    anchor = b"                if(fetchedPcs.contains(instruction.instruction().getAddress().getOffset())){if(amrRead)crosses.add(amr);continue;}"
    source = patch_once(
        source,
        anchor,
        b"""                // A drained start excludes pending flights, not writes that
                // already completed one advance before the opaque entry.
                if(mpy32uIssue&&s==start&&!ports.isEmpty())
                    throw fail("unknown previous late-write history for MPY32U issue at opaque entry: "+instruction.instruction());
                if(instruction.name().equals("MPY32U"))validateMpy32uCrossPorts(s,pack,instruction,ports);
                if(mpy32uSupported)for(long word:ports)recordCrossRead(s,word,mpy32uPhase);
                if(mpy32uIssue&&!mpy32uInFlight){
                    for(long word:ports)validateMpy32uIssueCrossRead(s,instruction,word);
                    if(amrRead)validateMpy32uIssueCrossRead(s,instruction,amr);
                }
"""
        + anchor,
    )
    anchor = b'                String target="node"+state(new State(s.pc(),s.idle(),s.flights(),s.branches(),List.of(),s.loop(),s.facts(),s.returns()));'
    source = patch_once(
        source,
        anchor,
        b"""                if(mpy32uInFlight)throw fail("uncertain X-path stall with MPY32U in flight");
"""
        + anchor,
    )
    anchor = b"        State target=new State(pc,idle,List.copyOf(captured),List.copyOf(branches),List.copyOf(hazards),loop,facts.canonical(),returnFlow);"
    source = patch_once(
        source,
        anchor,
        anchor
        + b"""
        if(mpy32uSupported){
            var delayed=delayedWrites(source);
            if(!delayed.isEmpty()){
                var previous=delayedWritesAtEntry.computeIfAbsent(target,k->new HashMap<>());
                delayed.forEach((word,mpy32u)->previous.merge(word,mpy32u,Boolean::logicalOr));
            }
        }""",
    )
    anchor = b'        b.label("exit");'
    source = patch_once(
        source, anchor, b"        validateMpy32uDelayedDependencies();\n" + anchor
    )
    # An opaque return or section endpoint cannot hand the next packet a
    # known previous-E1 history if it actually just committed an E4 MPY32U.
    anchor = b"                    else if(traceContract!=null)nextPc=continueReturn(landing,nextFlights,nextBranches,issueBranch,loop);"
    source = patch_once(
        source,
        anchor,
        b"""                    else if(mpy32uSupported&&traceContract==null&&delayedWrites(s).containsValue(true))throw fail("MPY32U E4 write at opaque return");
"""
        + anchor,
    )
    for endpoint in (b"closeTrace", b"closeClosedTrace"):
        anchor = b"    private void " + endpoint + b"(State state)throws Exception {"
        source = patch_once(
            source,
            anchor,
            anchor + b"\n        if(mpy32uSupported)opaqueTraceEndpoints.add(state);",
        )
    return source


def patch_packet_compiler(ghidra, extension):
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

    patched = patch_mpy32u(patched)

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
        print(f"C6000 packet compiler patch {path.name} sha256:{sha256(path)}")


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
    patch_packet_compiler(ghidra, extension)


if __name__ == "__main__":
    install()
