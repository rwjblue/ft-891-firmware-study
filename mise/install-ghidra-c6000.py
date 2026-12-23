"""Backport study fixes to geepot/ghidra-c6000 v1.3.0 (Apache-2.0)."""

import hashlib
import os
import subprocess
import tempfile
import tomllib
from pathlib import Path
from zipfile import ZipFile

GHIDRA_BUILD = "12.2-c6000.1.3.0-h8.1.1.0-cpkt.10"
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
        for name in sorted(replacements.keys() - set(original.namelist())):
            output.writestr(
                name,
                replacements[name],
                compress_type=original.getinfo(
                    "c6000/C6000PipelineCompiler.class"
                ).compress_type,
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


def patch_terminal_bnop(source):
    # FD-82: the terminal frame is not a callable/activatable schedule.
    anchor = b"    public record ReturnContinuation("
    source = patch_once(
        source,
        anchor,
        b"""
    /** Fixture-owned, immutable source window. The digest is over [entry-4, roundUp32(end)). */
    public record TerminalBnopPlan(String languageId,long ownerEntry,long end,long branchSlot,
            String fetchBytesSha256,TraceEntry entry,String evidence) {
        public TerminalBnopPlan {
            if(!"C6000:LE:32:default".equals(languageId)||ownerEntry<4||(ownerEntry&31)!=0||
                end<=ownerEntry||end>0xffffffe0L||end-ownerEntry>64||branchSlot<ownerEntry||branchSlot>=end||
                fetchBytesSha256==null||!fetchBytesSha256.matches("[0-9a-f]{64}")||
                entry==null||!entry.drained()||!entry.previousE1Writes().isEmpty()||evidence==null||evidence.isBlank())
                throw new IllegalArgumentException("terminal BNOP requires a fetch-aligned bounded owner and drained entry with empty previous E1");
        }
    }
    public record TerminalSlot(long pc,int width) {}
    public record TerminalIssue(int index,List<TerminalSlot> slots) {}
    public record TerminalSample(int index,long slot,Varnode value) {}
    /** The isolated source COPY and BRANCHIND are raw ops zero and one respectively. */
    public record TerminalBranchProof(long slot,String register,TerminalSample target,int transferIndex) {}
    /** Executor-only single frame. Neither the resulting PC nor its hazards authorize resumption. */
    public record TerminalBnopTrace(List<PcodeOp> code,TerminalBnopPlan plan,List<TerminalIssue> issues,
            TerminalBranchProof branch,Optional<TerminalSample> loadPredicate,Set<String> outgoingE1Writes) {}

    private TerminalBnopPlan terminalPlan;
    private byte[] terminalCover;
    private final List<TerminalIssue> terminalIssues=new ArrayList<>();
    private final Map<Long,List<Insn>> terminalPackets=new LinkedHashMap<>();
    private TerminalSample terminalTarget,terminalLoadPredicate;
    private TerminalBranchProof terminalBranch;
    private Set<String> terminalWrites;

    /** Read-only. The caller must keep the program stable, including its fixture owner, during compilation. */
    public static TerminalBnopTrace compileTerminalBnopTrace(Program program,Function owner,
            TerminalBnopPlan plan,TaskMonitor monitor)throws Exception {
        var compiler=new C6000PipelineCompiler(program,owner,Set.of());
        compiler.terminalPlan=Objects.requireNonNull(plan);
        compiler.monitor=Objects.requireNonNull(monitor);
        compiler.prepareTerminalBnop();
        compiler.emitSchedule();
        return compiler.finishTerminalBnop();
    }

    private byte[] terminalBytes()throws Exception {
        var first=entry.subtract(4);
        long end=(terminalPlan.end()+31)&~31L;
        var bytes=new byte[(int)(end-first.getOffset())];
        if(!program.getMemory().getAllInitializedAddressSet().contains(first,first.add(bytes.length-1))||
            program.getMemory().getBytes(first,bytes)!=bytes.length)throw fail("terminal BNOP cover is not initialized and readable");
        return bytes;
    }

    private void prepareTerminalBnop()throws Exception {
        monitor.checkCancelled();
        var plan=terminalPlan;
        if(!plan.languageId().equals(program.getLanguageID().getIdAsString())||function.getProgram()!=program||
            !entry.getAddressSpace().equals(program.getAddressFactory().getDefaultAddressSpace())||
            entry.getOffset()!=plan.ownerEntry()||!function.equals(program.getFunctionManager().getFunctionAt(entry))||
            function.getSymbol().getSource()!=ghidra.program.model.symbol.SourceType.USER_DEFINED)
            throw fail("terminal BNOP requires the declared live fixture owner and language");
        terminalCover=terminalBytes();
        var hash=java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(terminalCover));
        if(!hash.equals(plan.fetchBytesSha256()))throw fail("terminal BNOP cover digest mismatch");
        int predecessor=java.nio.ByteBuffer.wrap(terminalCover).order(java.nio.ByteOrder.LITTLE_ENDIAN).getInt();
        if((predecessor>>>28)==14||(predecessor&1)!=0)throw fail("terminal BNOP predecessor does not prove an empty packet prefix");
        if(terminalPhysicalLength(entry.getNewAddress(plan.branchSlot()))!=2)
            throw fail("terminal BNOP branch slot must be compact");
        long pc=plan.ownerEntry();int branchPacket=-1,loads=0;
        var body=new AddressSet();
        while(pc<plan.end()){
            if(branchPacket>=0&&terminalPackets.size()-branchPacket==6)throw fail("terminal BNOP end is not after exactly five delay packets");
            var pack=packet(pc);
            if(pack.size()==8)for(var i:pack)if(C6000PacketContext.physicalDecodeFields(program,
                i.instruction().getAddress()).get("c_hdrpkt")==1)throw fail("terminal BNOP oversized header-based execute packet");
            var last=pack.getLast();
            long close=last.instruction().getAddress().getOffset();
            var e1=new HashSet<Long>();
            int[] crossUsers=new int[2];long[] crossWords={-1,-1};
            for(var i:pack){
                long slot=i.instruction().getAddress().getOffset();
                if(slot==plan.branchSlot()){
                    if(slot!=close||branchPacket>=0)throw fail("terminal BNOP branch must close its original packet");
                    branchPacket=terminalPackets.size();
                }
                if(i.load()&&(branchPacket<0||++loads>1))throw fail("terminal BNOP permits only one load in its delay window");
                for(long word:e1Outputs(i))if(!e1.add(word))throw fail("terminal BNOP overlapping packet E1 writes");
                for(long word:crossStallReads(List.of(i))){
                    int side=word<0x1000?0:1;
                    if(++crossUsers[side]>2||crossWords[side]>=0&&crossWords[side]!=word)
                        throw fail("terminal BNOP cross-path port conflict");
                    crossWords[side]=word;
                }
                body.add(i.instruction().getMinAddress(),i.instruction().getMaxAddress());
            }
            terminalPackets.put(pc,List.copyOf(pack));
            pc=after(last);
        }
        if(pc!=plan.end()||branchPacket<0||terminalPackets.size()-branchPacket!=6)throw fail("terminal BNOP end is not after exactly five delay packets");
        if(!function.getBody().hasSameAddresses(body))throw fail("terminal BNOP fixture body is not exactly the issued bytes");
        if(!Arrays.equals(terminalCover,terminalBytes()))throw fail("terminal BNOP cover changed after decode");
    }

    private int terminalPhysicalLength(Address at){
        try{return C6000ExecutionPackets.instructionLengthAt(program,at);}
        catch(ghidra.program.model.mem.MemoryAccessException invalid){throw fail("terminal BNOP invalid physical slot: "+invalid.getMessage());}
    }

    private PseudoInstruction terminalInstruction(Address at)throws Exception {
        long pc=at.getOffset();
        if(pc<terminalPlan.ownerEntry()||pc>=terminalPlan.end())throw fail("terminal BNOP window cuts an execute packet");
        int length=terminalPhysicalLength(at);
        if(pc+length>terminalPlan.end())throw fail("terminal BNOP window cuts an instruction");
        for(int k=0;k<length;k++){
            var here=at.add(k);
            if(!function.equals(program.getFunctionManager().getFunctionContaining(here)))throw fail("terminal BNOP slot lacks exact fixture ownership");
            if(program.getListing().getDefinedDataContaining(here)!=null||program.getListing().getInstructionContaining(here)!=null)
                throw fail("terminal BNOP requires unlisted instruction bytes");
        }
        var context=new ProcessorContextImpl(program.getLanguage());
        var fields=C6000PacketContext.physicalDecodeFields(program,at);
        for(String field:List.of("c_rs","c_dsz","c_br","c_sat"))if(fields.get(field)!=0)
            throw fail("terminal BNOP unsupported compact header field "+field);
        for(var field:fields.entrySet())context.setRegisterValue(new RegisterValue(program.getRegister(field.getKey()),BigInteger.valueOf(field.getValue())));
        for(String field:List.of("c_flow_delay","c_schedule_entry","c_branch_terminal"))
            context.setRegisterValue(new RegisterValue(program.getRegister(field),field.equals("c_branch_terminal")?BigInteger.ONE:BigInteger.ZERO));
        int offset=(int)(pc-terminalPlan.ownerEntry())+4;
        var memory=new ghidra.program.model.mem.ByteMemBufferImpl(at,Arrays.copyOfRange(terminalCover,offset,offset+length),false);
        var prototype=program.getLanguage().parse(memory,context,false);
        if(prototype.getLength()!=length||prototype.getDelaySlotByteCount()!=0||prototype.hasNext2Dependency()||prototype.isInDelaySlot())
            throw fail("terminal BNOP slot requires isolated original width and zero native delay bytes");
        var ins=new PseudoInstruction(program.getAddressFactory(),at,prototype,memory,context);
        String name=base(ins);
        if(pc==terminalPlan.branchSlot()?!name.equals("BNOP")||length!=2:
            !Set.of("ADD","CMPEQ","MV","MVK","MVKH","OR","NOP","LDW").contains(name))
            throw fail("terminal BNOP unsupported slot shape or second control edge");
        return ins;
    }

    private static boolean terminalSame(Varnode a,Varnode b){
        return a!=null&&b!=null&&a.getSize()==b.getSize()&&a.getAddress().equals(b.getAddress());
    }
    private static boolean terminalConstant(Varnode v,long n){return v.isConstant()&&v.getOffset()==n;}
    private static boolean terminalOverlaps(Varnode a,Varnode b){
        return a!=null&&b!=null&&a.getSpace()==b.getSpace()&&a.getOffset()<b.getOffset()+b.getSize()&&b.getOffset()<a.getOffset()+a.getSize();
    }
    private static PcodeOp terminalDefinition(PcodeOp[] ops,int before,Varnode v){
        if(v.isUnique())for(int k=before-1;k>=0;k--)if(terminalOverlaps(ops[k].getOutput(),v))
            return terminalSame(ops[k].getOutput(),v)?ops[k]:null;
        return null;
    }
    private static Varnode terminalComparedWithZero(PcodeOp op,int opcode){
        if(op==null||op.getOpcode()!=opcode||op.getNumInputs()!=2)return null;
        if(terminalConstant(op.getInput(0),0))return op.getInput(1);
        return terminalConstant(op.getInput(1),0)?op.getInput(0):null;
    }
    private boolean terminalGuard(Insn i,int index){
        var raw=i.raw();var op=raw[index];var end=op.getInput(0);var skip=op.getInput(1);
        if(op.getOutput()!=null||skip.getSize()!=1||!(terminalConstant(end,raw.length-index)||
            end.isAddress()&&end.getAddress().equals(i.instruction().getMaxAddress().add(1))))return false;
        var def=terminalDefinition(raw,index,skip);
        if(i.predicate()==null){
            var nonzero=terminalComparedWithZero(def,PcodeOp.INT_EQUAL);
            return terminalConstant(skip,0)||nonzero!=null&&terminalConstant(nonzero,1);
        }
        var predicate=new Varnode(i.predicate().getAddress(),4);
        int inverted=i.inverted()?PcodeOp.INT_NOTEQUAL:PcodeOp.INT_EQUAL;
        if(terminalSame(terminalComparedWithZero(def,inverted),predicate))return true;
        if(def==null)return false;
        var enabled=def.getOpcode()==PcodeOp.BOOL_NEGATE?def.getInput(0):terminalComparedWithZero(def,PcodeOp.INT_EQUAL);
        return enabled!=null&&enabled.getSize()==1&&terminalSame(predicate,terminalComparedWithZero(
            terminalDefinition(raw,Arrays.asList(raw).indexOf(def),enabled),i.inverted()?PcodeOp.INT_EQUAL:PcodeOp.INT_NOTEQUAL));
    }

    private Register terminalGpr(Varnode v){
        var reg=v!=null&&v.isRegister()&&v.getSize()==4?program.getRegister(v.getAddress(),4):null;
        return reg!=null&&reg.getAddress().equals(v.getAddress())&&reg.getMinimumByteSize()==4&&
            reg.getName().matches("[AB]([0-9]|[12][0-9]|3[01])")?reg:null;
    }
    private void validateTerminalSlot(Insn i)throws Exception {
        var ins=i.instruction();var raw=i.raw();long pc=ins.getAddress().getOffset();
        for(int n=0;n<raw.length;n++)if(!raw[n].getSeqnum().getTarget().equals(ins.getAddress())||raw[n].getSeqnum().getTime()!=n)
            throw fail("terminal BNOP lost isolated raw sequence provenance");
        if(pc==terminalPlan.branchSlot()){
            int encoded=ins.getLength()==2?C6000PacketContext.halfword(program,ins.getAddress()):0;
            var reg=program.getRegister("B"+((encoded>>>7)&15));
            if((encoded&0x187f)!=0x006f||(encoded>>>13)!=0||!ins.getMnemonicString().equals("BNOP.S2")||
                i.predicate()!=null||ins.getNumOperands()!=2||!reg.equals(ins.getRegister(0))||
                ins.getScalar(1)==null||ins.getScalar(1).getUnsignedValue()!=0||raw.length!=2||
                raw[0].getOpcode()!=PcodeOp.COPY||raw[0].getNumInputs()!=1||!reg.equals(terminalGpr(raw[0].getInput(0)))||
                raw[0].getOutput()==null||!raw[0].getOutput().isUnique()||raw[0].getOutput().getSize()!=4||
                raw[1].getOpcode()!=PcodeOp.BRANCHIND||raw[1].getNumInputs()!=1||raw[1].getOutput()!=null||
                !terminalSame(raw[0].getOutput(),raw[1].getInput(0)))
                throw fail("terminal BNOP requires original unconditional compact register BNOP.S2 count zero and exact COPY/BRANCHIND");
            return;
        }
        if(i.name().equals("NOP")&&i.predicate()==null&&i.span()==1&&raw.length==0)return;
        if(i.load()&&i.span()>1)throw fail("terminal BNOP protected load is unsupported");
        boolean load=i.load();
        if(i.ready()!=1||i.span()!=1||i.outputs().size()!=1||i.latency()!=(load?5:1)||unit(i)==0||
            !(load?i.name().equals("LDW")&&ins.getLength()==4&&i.predicate()!=null&&!usesAmr(i):SINGLE.contains(i.name())))
            throw fail("terminal BNOP unsupported peer or second control edge");
        var dest=i.outputs().getFirst();
        if(dest.size()!=4||dest.flags()||dest.mask()!=-1||dest.phase()!=(load?5:1)||load!=(dest.sourceWrite()>=0))
            throw fail("terminal BNOP requires one exact scalar destination in its original phase");
        int guard=-1,loads=0,writes=0;
        for(int n=0;n<raw.length;n++){
            var op=raw[n];var out=op.getOutput();
            if(op.getOpcode()==PcodeOp.CBRANCH){
                if(guard>=0||writes!=0||loads!=0||!terminalGuard(i,n))throw fail("terminal BNOP unproved raw guard");
                guard=n;continue;
            }
            if(load&&op.getOpcode()==PcodeOp.LOAD){
                if(guard<0||++loads!=1||out==null||out.getSize()!=4||op.getInput(1).getSize()!=4||
                    !terminalConstant(op.getInput(0),entry.getAddressSpace().getSpaceID()))throw fail("terminal BNOP requires one guarded word RAM load");
            }else if(!switch(op.getOpcode()){
                case PcodeOp.COPY,PcodeOp.INT_EQUAL,PcodeOp.INT_NOTEQUAL,PcodeOp.INT_ZEXT,PcodeOp.INT_SEXT,
                    PcodeOp.BOOL_NEGATE,PcodeOp.INT_LEFT,PcodeOp.INT_SRIGHT,PcodeOp.INT_AND,PcodeOp.INT_OR,
                    PcodeOp.INT_NEGATE,PcodeOp.INT_ADD,PcodeOp.INT_SUB -> true;
                default -> false;
            })throw fail("terminal BNOP unsupported raw peer effect");
            if(out==null||!out.isUnique()){
                var reg=terminalGpr(out);
                if(reg==null||Set.of("A15","B3","B14","B15").contains(reg.getName())||out.getOffset()!=dest.offset()||
                    ++writes!=1||i.predicate()!=null&&guard<0)throw fail("terminal BNOP unsupported raw architectural write");
            }
            for(var in:op.getInputs())if(!in.isConstant()&&terminalGpr(in)==null&&terminalDefinition(raw,n,in)==null)
                throw fail("terminal BNOP unsupported raw operand");
        }
        if(writes!=1||load&&loads!=1||i.predicate()!=null&&guard<0)throw fail("terminal BNOP incomplete scalar peer shape");
    }

    private TerminalBnopTrace finishTerminalBnop()throws Exception {
        if(terminalBranch==null||terminalIssues.size()!=terminalPackets.size()||states.size()!=terminalPackets.size()||
            !stallLabels.isEmpty()||!Arrays.equals(terminalCover,terminalBytes()))throw fail("terminal BNOP did not close the immutable single path");
        var code=b.finish();int transfer=terminalBranch.transferIndex();var sample=terminalBranch.target();
        if(transfer!=code.length-1||code[sample.index()].getOpcode()!=PcodeOp.COPY||
            !terminalSame(code[sample.index()].getOutput(),sample.value())||!terminalSame(code[transfer].getInput(0),sample.value()))
            throw fail("terminal BNOP lost emitted target def/use");
        for(int n=0;n<transfer;n++){
            var op=code[n];int opcode=op.getOpcode();
            if(n!=sample.index()&&terminalOverlaps(op.getOutput(),sample.value()))throw fail("terminal BNOP target unique is overwritten");
            if(opcode==PcodeOp.BRANCH||opcode==PcodeOp.CBRANCH){
                var delta=op.getInput(0);
                if(!delta.isConstant()||delta.getOffset()<=0||delta.getOffset()>transfer-n)throw fail("terminal BNOP nonlocal or backward frame edge");
            }else if(Set.of(PcodeOp.BRANCHIND,PcodeOp.RETURN,PcodeOp.CALL,PcodeOp.CALLIND,PcodeOp.CALLOTHER).contains(opcode))
                throw fail("terminal BNOP unexpected external frame edge");
        }
        return new TerminalBnopTrace(List.of(code),terminalPlan,List.copyOf(terminalIssues),terminalBranch,
            Optional.ofNullable(terminalLoadPredicate),terminalWrites);
    }

"""
        + anchor,
    )
    source = patch_once(
        source,
        b"    private record Branch(long pc,int age,long target,boolean returns){\n",
        b"""    private record Branch(long pc,int age,Long target,boolean returns,boolean terminal){
        Branch(long pc,int age,long target,boolean returns){this(pc,age,target,returns,false);}
""",
    )
    source = patch_once(
        source,
        b"new Branch(branch.pc(),branch.age()+1,branch.target(),branch.returns())",
        b"new Branch(branch.pc(),branch.age()+1,branch.target(),branch.returns(),branch.terminal())",
    )
    normal_decode = (
        b"        int physicalLength=!strictScope()?0:closedPhysicalLength(at);\n"
    )
    source = patch_once(
        source,
        normal_decode,
        b"""        PseudoInstruction ins;
        if(terminalPlan!=null)ins=terminalInstruction(at);
        else{
"""
        + normal_decode,
    )
    source = patch_once(
        source,
        b"        var ins=new PseudoInstruction(program,at,prototype,memory,context);\n        if(strictScope())",
        b"        ins=new PseudoInstruction(program,at,prototype,memory,context);\n        if(strictScope())",
    )
    source = patch_once(
        source,
        b"validateClosedInstruction(ins);}\n        String name=base(ins);",
        b"validateClosedInstruction(ins);}\n        }\n        String name=base(ins);",
    )
    source = patch_once(
        source,
        b"        instructions.put(pc,desc);",
        b"        if(terminalPlan!=null)validateTerminalSlot(desc);\n        instructions.put(pc,desc);",
    )
    source = patch_once(
        source,
        b"        // SPRUFE8B BDEC/BPOS pp.159-160/170-171:",
        b"""        if(terminalPlan!=null&&age==null&&i.load())
            terminalLoadPredicate=new TerminalSample(b.code.size()-1,pc,predicate);
        // SPRUFE8B BDEC/BPOS pp.159-160/170-171:""",
    )
    source = patch_once(
        source,
        b"            if(opcode==PcodeOp.BRANCHIND||opcode==PcodeOp.RETURN||opcode==PcodeOp.CALL||opcode==PcodeOp.CALLIND)continue;",
        b"""            if(terminalPlan!=null&&pc==terminalPlan.branchSlot()&&opcode==PcodeOp.BRANCHIND){
                if(age!=null||n!=1||terminalTarget!=null)throw fail("terminal BNOP unexpected capture site");
                // The proved original COPY was just emitted from this packet's old image.
                terminalTarget=new TerminalSample(b.code.size()-1,pc,mapper.apply(op.getInput(0)));
            }
            if(opcode==PcodeOp.BRANCHIND||opcode==PcodeOp.RETURN||opcode==PcodeOp.CALL||opcode==PcodeOp.CALLIND)continue;""",
    )
    start = b"    private Result compileInternal()throws Exception{\n"
    tail = b"""        b.label("exit");
        b.op(PcodeOp.RETURN,null,new Varnode(program.getRegister("C6000_PIPE_RET").getAddress(),4));
        var code=b.finish();
        Map<Integer,Integer> stalls=new LinkedHashMap<>();
        for(var e:stallLabels.entrySet())stalls.put(e.getKey(),b.labels.get(e.getValue()));
        return new Result(code,states.size(),packets,covered,Map.copyOf(cycleStarts),Map.copyOf(stalls));
"""
    source = patch_once(source, tail, b"")
    source = patch_once(
        source,
        start,
        start
        + b"        emitSchedule();\n"
        + tail
        + b"    }\n\n    private void emitSchedule()throws Exception{\n",
    )
    source = patch_once(
        source,
        b"            List<Insn> fetched=!fetch||s.idle()>0?List.of():sourceFetch?loop.cells().get(s.loop().time()).source():packet(s.pc());",
        b"""            List<Insn> fetched;
            if(terminalPlan!=null){
                fetched=terminalPackets.get(s.pc());
                if(fetched==null||s.idle()!=0||s.loop()!=null)throw fail("terminal BNOP entered an unproved advance");
            }else fetched=!fetch||s.idle()>0?List.of():sourceFetch?loop.cells().get(s.loop().time()).source():packet(s.pc());""",
    )
    source = patch_once(
        source,
        b"            if(stall!=null){\n                if(mpy32uInFlight)",
        b'            if(stall!=null){\n                if(terminalPlan!=null)throw fail("terminal BNOP possible X-path/AMR stall");\n                if(mpy32uInFlight)',
    )
    source = patch_once(
        source,
        b"            cycleStarts.put(b.code.size(),s.pc());",
        b"""            if(terminalPlan!=null)terminalIssues.add(new TerminalIssue(b.code.size(),pack.stream().map(i->
                new TerminalSlot(i.instruction().getAddress().getOffset(),i.instruction().getLength())).toList()));
            cycleStarts.put(b.code.size(),s.pc());""",
    )
    source = patch_once(
        source,
        b"            if(landing!=null){\n                idle=0;",
        b"""            if(landing!=null&&landing.terminal()){
                if(!nextFlights.isEmpty()||!nextBranches.isEmpty()||issueBranch!=null)
                    throw fail("terminal BNOP landing leaves pending effects");
                if(terminalTarget==null||nextPc!=terminalPlan.end()||idle!=0||loop!=null||loopStart!=null||
                    landing.pc()!=terminalPlan.branchSlot()||terminalBranch!=null)throw fail("terminal BNOP invalid landing");
                if(hazards.size()!=1||hazards.getFirst().registers().size()!=1||decodeKnown(hazards.getFirst().pc()).predicate()!=null)
                    throw fail("terminal BNOP final packet requires one unconditional E1 writer");
                terminalWrites=closedHazards(hazards);
                var sourceBranch=decodeKnown(landing.pc());
                var raw=sourceBranch.raw()[1];
                terminalBranch=new TerminalBranchProof(landing.pc(),sourceBranch.instruction().getRegister(0).getName(),terminalTarget,b.code.size());
                // Preserve the native source address space for normal indirect execution.
                b.code.add(new PcodeOp(raw.getSeqnum().getTarget(),raw.getSeqnum().getTime(),raw.getOpcode(),
                    new Varnode[]{terminalTarget.value()},null));
                continue;
            }
            if(landing!=null){
                idle=0;""",
    )
    issue = b"        var instruction=issueBranch.instruction();long at=instruction.getAddress().getOffset();"
    source = patch_once(
        source,
        issue,
        b"""        if(terminalPlan!=null){
            if(terminalTarget==null||issueBranch.instruction().getAddress().getOffset()!=terminalPlan.branchSlot()||
                !branches.isEmpty()||idle!=0||loop!=null)throw fail("terminal BNOP invalid branch issue");
            emitFactTransfer(source,returnFlow,pack,pc,idle,flights,
                List.of(new Branch(terminalPlan.branchSlot(),1,null,false,true)),hazards,loop,source.facts());
            return;
        }
"""
        + issue,
    )
    return source


def patch_first_transfer(source):
    # FD-93: full-width first transfer only; never install a schedule or return a continuation.
    anchor = b"    public record ReturnContinuation("
    source = patch_once(
        source,
        anchor,
        b"""
    /** Prepared direct entry. Evidence declares valid FP controls, linear AMR,
     * drained effects, empty previous E1, and no loop or interrupt intervention. */
    public record FirstTransferPlan(long ownerEntry,long end,String fetchBytesSha256,
            TraceEntry entry,String preparedEntryEvidence) {
        public FirstTransferPlan {
            int bodyBytes=switch((int)ownerEntry){case 0x7400 -> 56;case 0x7500,0x7600 -> 44;default -> 0;};
            if(ownerEntry<0||ownerEntry>0xffff||bodyBytes==0||end!=ownerEntry+bodyBytes||
                fetchBytesSha256==null||!fetchBytesSha256.matches("[0-9a-f]{64}")||entry==null||
                !entry.drained()||!entry.previousE1Writes().isEmpty()||preparedEntryEvidence==null||preparedEntryEvidence.isBlank())
                throw new IllegalArgumentException("first transfer requires a reviewed synthetic extent and prepared entry");
        }
    }
    /** A stepped marker denotes one advance, including an empty advance with no issued slot. */
    public record FirstTransferAdvance(int marker,long nextIssue,Optional<TerminalSlot> issue,
            int delay,int idleDebt,Set<String> incomingE1,Set<String> outgoingE1) {}
    /** Executor-only; no continuation or activatable schedule. */
    public record FirstTransferTrace(List<PcodeOp> code,List<FirstTransferAdvance> advances,
            TerminalSample capture,int transferIndex) {}

    private record FirstTransferSlot(String mnemonic,String destination) {}
    private static final List<FirstTransferSlot> FIRST_TRANSFER_PREFIX=List.of(
        new FirstTransferSlot("MVK.S2","B15"),new FirstTransferSlot("MVKH.S2","B15"),
        new FirstTransferSlot("AND.D2","B15"),new FirstTransferSlot("MVK.S2","B14"),
        new FirstTransferSlot("MVKH.S2","B14"));
    private static final List<FirstTransferSlot> FIRST_TRANSFER_TARGET=List.of(
        new FirstTransferSlot("MVK.L2","B4"),new FirstTransferSlot("MVC.S2","FADCR"),
        new FirstTransferSlot("MVC.S2","FMCR"),new FirstTransferSlot("MVK.S2","B4"),
        new FirstTransferSlot("MVKH.S2","B4"));
    private long firstTransferStart,firstTransferEnd;
    private boolean preparedStartupRedirect;
    private List<FirstTransferSlot> firstTransferSlots;
    private byte[] firstTransferCover;
    private List<RegisterValue> firstTransferContext;
    private final List<FirstTransferAdvance> firstTransferAdvances=new ArrayList<>();
    private final List<Integer> firstTransferNodes=new ArrayList<>(),firstTransferCommits=new ArrayList<>();
    private TerminalSample firstTransferCapture;
    private PcodeOp firstTransferSource;
    private long firstTransferNext;
    private int firstTransferConsume=-1;

    /** Read-only. The caller must keep the disposable Program and owner stable during this call. */
    public static FirstTransferTrace compileFirstTransferTrace(Program program,Function owner,
            FirstTransferPlan plan,TaskMonitor monitor)throws Exception {
        var compiler=new C6000PipelineCompiler(program,owner,Set.of());
        compiler.firstTransferStart=Objects.requireNonNull(plan).ownerEntry();
        compiler.firstTransferEnd=plan.end();
        compiler.monitor=Objects.requireNonNull(monitor);
        var trace=compiler.observeFirstTransferSource(plan.fetchBytesSha256());
        compiler.verifyApprovedSyntheticCover(plan);
        return trace;
    }

    private static final long STARTUP_REDIRECT_ENTRY=0x11816f00L;
    private static final long STARTUP_IMAGE_BASE=0x11800000L;
    private static final int STARTUP_IMAGE_BYTES=262144;
    private static final String STARTUP_IMAGE_SHA256="158d8fa0f207fd201089e72b8bdfca383b5acc7690d8af38e1007b2b23ec68ba";
    private static final String STARTUP_COVER_SHA256="386b10155693cff1629f52ffa1ee57ea5b49b959f43fb6c35d75ce4fe36e038a";
    private static final Map<String,Integer> STARTUP_REDIRECT_REGISTERS=Map.ofEntries(
        Map.entry("A4",0x648abdab),Map.entry("B3",0x34000080),Map.entry("B4",0x45000240),
        Map.entry("B14",0x82990840),Map.entry("B15",0xb456b014),Map.entry("PCE1",0x56000140),
        Map.entry("FADCR",0),Map.entry("FMCR",0),Map.entry("FAUCR",0),Map.entry("AMR",0),
        Map.entry("ILC",5),Map.entry("RILC",7));

    /** Fixture assumptions only. Initialized architectural counters do not activate a loop. */
    public record PreparedStartupEntry(int registerFlights,int controlFlights,int memoryFlights,int pendingBranches,
            int idleDebt,Set<String> previousE1Writes,boolean loopActive,boolean externalIntervention,
            Map<String,Integer> registers,int modelPc) {
        public PreparedStartupEntry {
            if(registerFlights!=0||controlFlights!=0||memoryFlights!=0||pendingBranches!=0||idleDebt!=0||
                previousE1Writes==null||!previousE1Writes.isEmpty()||loopActive||externalIntervention)
                throw new IllegalArgumentException("prepared startup redirect history is not drained");
            previousE1Writes=Set.copyOf(previousE1Writes);
            if(registers==null||!STARTUP_REDIRECT_REGISTERS.equals(registers)||modelPc!=0x78234540)
                throw new IllegalArgumentException("prepared startup redirect seed mismatch");
            registers=Map.copyOf(registers);
        }
    }

    /** Fixed unlisted DSP 02-05 source. The caller owns disposable import and executor state. */
    public static FirstTransferTrace compilePreparedStartupRedirect(Program program,Function owner,
            PreparedStartupEntry prepared,TaskMonitor monitor)throws Exception {
        Objects.requireNonNull(monitor).checkCancelled();
        if(prepared==null)throw new IllegalArgumentException("prepared startup redirect declaration missing");
        verifyStartupRedirectMapping(program);
        var at=program.getAddressFactory().getDefaultAddressSpace().getAddress(STARTUP_REDIRECT_ENTRY);
        if(owner==null||owner.getProgram()!=program||owner!=program.getFunctionManager().getFunctionAt(at))
            throw new IllegalArgumentException("prepared startup redirect requires its exact live owner");
        var compiler=new C6000PipelineCompiler(program,owner,prepared.previousE1Writes());
        compiler.firstTransferStart=STARTUP_REDIRECT_ENTRY;
        compiler.firstTransferEnd=STARTUP_REDIRECT_ENTRY+56;
        compiler.preparedStartupRedirect=true;
        compiler.monitor=monitor;
        var trace=compiler.observeFirstTransferSource(STARTUP_COVER_SHA256);
        verifyStartupRedirectMapping(program);
        monitor.checkCancelled();
        return trace;
    }

    private static void verifyStartupRedirectMapping(Program program){
        if(program==null||!program.getLanguageID().getIdAsString().equals("C6000:LE:32:default")||
            program.getLanguage().isBigEndian()||!"default".equals(program.getCompilerSpec().getCompilerSpecID().getIdAsString())||
            !"Raw Binary".equals(program.getExecutableFormat())||!STARTUP_IMAGE_SHA256.equals(program.getExecutableSHA256()))
            throw new IllegalArgumentException("prepared startup redirect executable identity mismatch");
        var space=program.getAddressFactory().getDefaultAddressSpace();
        var start=space.getAddress(STARTUP_IMAGE_BASE);var end=start.add(STARTUP_IMAGE_BYTES-1);
        var blocks=program.getMemory().getBlocks();
        if(!"ram".equals(space.getName())||!space.getAddress(0).equals(program.getImageBase())||
            !start.equals(program.getMinAddress())||!end.equals(program.getMaxAddress())||blocks.length!=1||
            !start.equals(blocks[0].getStart())||!end.equals(blocks[0].getEnd())||blocks[0].getSize()!=STARTUP_IMAGE_BYTES||
            !blocks[0].isInitialized()||!blocks[0].isLoaded()||blocks[0].isOverlay()||!blocks[0].isRead())
            throw new IllegalArgumentException("prepared startup redirect mapped image mismatch");
    }

    private FirstTransferTrace observeFirstTransferSource(String expectedCover)throws Exception {
        monitor.checkCancelled();verifyFirstTransferOwner();
        firstTransferCover=firstTransferBytes();
        var hash=java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(firstTransferCover));
        if(!hash.equals(expectedCover))throw fail("first transfer cover digest mismatch");
        prepareFirstTransfer();
        emitSchedule();
        return finishFirstTransfer();
    }

    private byte[] firstTransferBytes()throws Exception {
        var bytes=new byte[68];var start=entry.subtract(4);
        if(!program.getMemory().getAllInitializedAddressSet().contains(start,start.add(67))||
            program.getMemory().getBytes(start,bytes)!=bytes.length)throw fail("first transfer cover is not initialized and readable");
        return bytes;
    }

    private List<RegisterValue> firstTransferContextSnapshot(){
        var context=new ArrayList<RegisterValue>(68);
        var base=program.getLanguage().getContextBaseRegister();
        for(int k=-4;k<64;k++)context.add(program.getProgramContext().getRegisterValue(base,entry.add(k)));
        return context;
    }

    private void verifyFirstTransferOwner(){
        if(!mpy32uSupported||function.getProgram()!=program||
            !entry.getAddressSpace().equals(program.getAddressFactory().getDefaultAddressSpace())||
            entry.getOffset()!=firstTransferStart||!function.equals(program.getFunctionManager().getFunctionAt(entry))||
            function.getSymbol().getSource()!=ghidra.program.model.symbol.SourceType.USER_DEFINED)
            throw fail("first transfer requires the declared live fixture owner and language");
        if(!function.getBody().hasSameAddresses(new AddressSet(entry,entry.getNewAddress(firstTransferEnd-1))))
            throw fail("first transfer owner body is not exactly the issued bytes");
        for(int k=-4;k<64;k++){
            var at=entry.add(k);var owner=program.getFunctionManager().getFunctionContaining(at);
            if(k>=0&&entry.getOffset()+k<firstTransferEnd?!function.equals(owner):owner!=null)
                throw fail("first transfer cover has conflicting byte ownership");
            if(preparedStartupRedirect&&k!=0&&program.getFunctionManager().getFunctionAt(at)!=null)
                throw fail("prepared startup redirect cover has another entry");
            if(program.getListing().getInstructionContaining(at)!=null||program.getListing().getDefinedDataContaining(at)!=null)
                throw fail("first transfer requires an unlisted cover");
        }
    }

    private int firstTransferWord(long slot){
        return java.nio.ByteBuffer.wrap(firstTransferCover).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            .getInt((int)(slot-firstTransferStart)+4);
    }

    private void prepareFirstTransfer()throws Exception {
        int predecessor=firstTransferWord(firstTransferStart-4);
        if((predecessor>>>28)==14||(predecessor&1)!=0)throw fail("first transfer predecessor is not closed");
        for(int offset:List.of(28,60))if((firstTransferWord(firstTransferStart+offset)>>>28)==14)
            throw fail("first transfer compact fetch header");
        boolean longer=firstTransferEnd-firstTransferStart==56;
        var slots=new ArrayList<FirstTransferSlot>(longer?FIRST_TRANSFER_PREFIX:List.of(FIRST_TRANSFER_PREFIX.getFirst()));
        slots.addAll(FIRST_TRANSFER_TARGET);
        var a4Low=new FirstTransferSlot("MVK.S1","A4");
        if(!longer)slots.add(a4Low);
        slots.add(new FirstTransferSlot("B.S2",null));
        slots.add(longer?a4Low:new FirstTransferSlot("MVK.S2","B4"));
        slots.add(new FirstTransferSlot("ADDKPC.S2","B3"));
        slots.add(new FirstTransferSlot("MVKH.S1","A4"));
        firstTransferSlots=List.copyOf(slots);
        firstTransferContext=firstTransferContextSnapshot();
        firstTransferNext=firstTransferStart;
        if(preparedStartupRedirect)for(long pc=firstTransferNext;pc<firstTransferEnd;pc+=4)
            checkFirstTransferPhysicalSlot(pc);
        for(long pc=firstTransferNext;pc<firstTransferEnd;pc+=4){
            monitor.checkCancelled();
            if(!preparedStartupRedirect)checkFirstTransferPhysicalSlot(pc);
            decode(pc);
        }
    }

    private void checkFirstTransferPhysicalSlot(long pc)throws Exception {
        monitor.checkCancelled();
        int word=firstTransferWord(pc);
        if((word&1)!=0)throw fail("first transfer requires singleton p=0 slots");
        if(preparedStartupRedirect&&(word>>>28)!=0)throw fail("first transfer requires an unpredicated slot");
        if(C6000ExecutionPackets.instructionLengthAt(program,entry.getNewAddress(pc))!=4)
            throw fail("first transfer requires full-width physical slots");
    }

    private PseudoInstruction firstTransferInstruction(Address at)throws Exception {
        long pc=at.getOffset();
        if(pc<firstTransferStart||pc>=firstTransferEnd||(pc&3)!=0)throw fail("first transfer decode outside the source slots");
        if((firstTransferWord(pc)>>>28)!=0)throw fail("first transfer requires an unpredicated slot");
        var context=new ProcessorContextImpl(program.getLanguage());
        for(var field:C6000PacketContext.physicalDecodeFields(program,at).entrySet())
            context.setRegisterValue(new RegisterValue(program.getRegister(field.getKey()),BigInteger.valueOf(field.getValue())));
        for(String field:List.of("c_flow_delay","c_schedule_entry","c_branch_terminal"))
            context.setRegisterValue(new RegisterValue(program.getRegister(field),field.equals("c_branch_terminal")?BigInteger.ONE:BigInteger.ZERO));
        int offset=(int)(pc-firstTransferStart)+4;
        var memory=new ghidra.program.model.mem.ByteMemBufferImpl(at,Arrays.copyOfRange(firstTransferCover,offset,offset+4),false);
        var prototype=program.getLanguage().parse(memory,context,false);
        if(prototype.getLength()!=4||prototype.getDelaySlotByteCount()!=0||prototype.hasNext2Dependency()||prototype.isInDelaySlot())
            throw fail("first transfer slot did not lift in original isolated scheduled context");
        var ins=preparedStartupRedirect?new StartupRedirectInstruction(program,at,prototype,memory,context):
            new PseudoInstruction(program.getAddressFactory(),at,prototype,memory,context);
        var expected=firstTransferSlots.get(offset/4-1);
        if(!ins.getMnemonicString().equals(expected.mnemonic()))throw fail("first transfer unexpected slot effect or second control edge at "+at);
        return ins;
    }

    private static final class StartupRedirectInstruction extends PseudoInstruction {
        StartupRedirectInstruction(Program program,Address slot,ghidra.program.model.lang.InstructionPrototype prototype,
                ghidra.program.model.mem.MemBuffer bytes,ghidra.program.model.lang.ProcessorContext context)throws AddressOverflowException {
            super(program.getAddressFactory(),slot,prototype,bytes,context);
        }
        @Override public ghidra.program.model.lang.ParserContext getParserContext(Address address)throws
                ghidra.program.model.mem.MemoryAccessException {
            if(!getAddress().equals(address))throw new ghidra.program.model.mem.MemoryAccessException("startup redirect adjacent parse denied");
            return getParserContext();
        }
    }

    private static boolean firstConstant(Varnode v,int size,long value){
        return v.getSize()==size&&terminalConstant(v,value);
    }
    private static boolean firstOp(PcodeOp op,int opcode,Varnode out,Varnode... inputs){
        if(op.getOpcode()!=opcode||op.getNumInputs()!=inputs.length||
            (out==null?op.getOutput()!=null:!terminalSame(out,op.getOutput())))return false;
        for(int k=0;k<inputs.length;k++)if(!terminalSame(inputs[k],op.getInput(k)))return false;
        return true;
    }
    private static boolean firstUnique(Varnode node,int size){return node!=null&&node.isUnique()&&node.getSize()==size;}
    private Varnode firstRegister(String name){return new Varnode(program.getRegister(name).getAddress(),4);}

    private int firstTransferBody(Insn ins){
        var ops=ins.raw();int skip=0;Varnode test=null;
        if(ops.length>1&&ops[0].getOpcode()==PcodeOp.INT_EQUAL){
            test=ops[0].getOutput();
            if(!firstUnique(test,1)||!firstOp(ops[0],PcodeOp.INT_EQUAL,test,c(1,1),c(0,1)))
                throw fail("first transfer non-inert predicate producer");
            skip=1;
        }
        if(skip<ops.length&&ops[skip].getOpcode()==PcodeOp.CBRANCH){
            var op=ops[skip];var end=op.getInput(0);
            if(op.getNumInputs()!=2||op.getOutput()!=null||
                !(test==null?firstConstant(op.getInput(1),1,0):terminalSame(test,op.getInput(1)))||
                !terminalConstant(end,ops.length-skip))throw fail("first transfer non-inert predicate skip");
            return skip+1;
        }
        if(test!=null)throw fail("first transfer unexpected predicate producer");
        return 0;
    }

    private void validateFirstTransferSlot(Insn i){
        var ins=i.instruction();var at=ins.getAddress();long pc=at.getOffset();int word=firstTransferWord(pc);
        var slot=firstTransferSlots.get((int)(pc-firstTransferStart)/4);
        var ops=i.raw();
        for(int n=0;n<ops.length;n++)if(!ops[n].getSeqnum().getTarget().equals(at)||ops[n].getSeqnum().getTime()!=n)
            throw fail("first transfer raw sequence provenance mismatch");
        if(i.predicate()!=null||i.ready()!=1||i.latency()!=1||i.load()||i.store()||!i.reads().isEmpty()||
            unit(i)==0||usesAmr(i)||!crossStallReads(List.of(i)).isEmpty())throw fail("first transfer unsupported resources or phase");
        int body=firstTransferBody(i);
        var raw=Arrays.copyOfRange(ops,body,ops.length);
        if(slot.destination()==null){
            var target=raw.length==2?raw[0].getOutput():null;
            if(word!=((4<<18)|0x362)||ins.getNumOperands()!=1||!program.getRegister("B4").equals(ins.getRegister(0))||
                !i.outputs().isEmpty()||i.span()!=1||body!=0||!firstUnique(target,4)||
                !firstOp(raw[0],PcodeOp.COPY,target,firstRegister("B4"))||!firstOp(raw[1],PcodeOp.BRANCHIND,null,target))
                throw fail("first transfer requires the original local B4 COPY/BRANCHIND");
            firstTransferSource=raw[1];return;
        }
        var dest=firstRegister(slot.destination());
        if(!i.outputs().equals(List.of(new Dest(dest.getOffset(),4,false,1,dest.getOffset(),-1,-1))))
            throw fail("first transfer wrong addressed E1 destination at "+at);
        for(int n=body;n<ops.length;n++)if(body==2&&terminalOverlaps(ops[0].getOutput(),ops[n].getOutput()))
            throw fail("first transfer semantic temporary aliases its predicate");
        boolean valid=switch(i.name()){
            case "ADDKPC" -> {
                int disp=word<<9>>25,count=(word>>>13)&7;
                long relocated=((pc&0xffffffe0L)+4L*disp)&0xffffffffL;
                var basis=raw.length==3?raw[0].getOutput():null;
                var scaled=raw.length==3?raw[1].getOutput():null;
                if(ins.getNumOperands()!=3||ins.getScalar(0)==null||
                    (ins.getScalar(0).getUnsignedValue()&0xffffffffL)!=relocated||
                    !program.getRegister("B3").equals(ins.getRegister(1))||ins.getScalar(2)==null||
                    ins.getScalar(2).getUnsignedValue()!=count||i.span()!=1+count||
                    !firstUnique(basis,4)||!firstUnique(scaled,4)||terminalOverlaps(basis,scaled)||
                    !firstOp(raw[0],PcodeOp.INT_AND,basis,c(pc,4),c(0xffffffe0L,4))||
                    !firstOp(raw[1],PcodeOp.INT_LEFT,scaled,c(Integer.toUnsignedLong(disp),4),c(2,4))||
                    !firstOp(raw[2],PcodeOp.INT_ADD,dest,basis,scaled))
                    throw fail("first transfer ADDKPC requires exact typed B3 link def/use and encoded count");
                yield true;
            }
            case "MVC" -> {
                int selector=slot.destination().equals("FADCR")?18:20;
                yield word==((selector<<23)|(4<<18)|0x3a2)&&ins.getNumOperands()==2&&
                    program.getRegister("B4").equals(ins.getRegister(0))&&program.getRegister(slot.destination()).equals(ins.getRegister(1))&&
                    raw.length==1&&firstOp(raw[0],PcodeOp.COPY,dest,firstRegister("B4"));
            }
            case "MVK" -> {
                boolean clear=slot.mnemonic().equals("MVK.L2");int shift=clear?27:16;
                int field=clear?((word>>>18)&31):((word>>>7)&0xffff);
                int value=field<<shift>>shift;
                var upper=raw.length==2?raw[0].getOutput():null;
                yield (!clear||field==0)&&(raw.length==1&&firstOp(raw[0],PcodeOp.COPY,dest,c(Integer.toUnsignedLong(value),4))||
                    firstUnique(upper,4)&&firstOp(raw[0],PcodeOp.INT_LEFT,upper,c(clear?Integer.toUnsignedLong(value):field,4),c(shift,4))&&
                    firstOp(raw[1],PcodeOp.INT_SRIGHT,dest,upper,c(shift,4)));
            }
            case "MVKH" -> {
                int field=(word>>>7)&0xffff;
                var low=raw.length==2||raw.length==3?raw[0].getOutput():null;
                var high=raw.length==3?raw[1].getOutput():c((long)field<<16,4);
                yield firstUnique(low,4)&&firstOp(raw[0],PcodeOp.INT_AND,low,dest,c(0xffff,4))&&
                    (raw.length==2||firstUnique(high,4)&&!terminalOverlaps(low,high)&&
                        firstOp(raw[1],PcodeOp.INT_LEFT,high,c(field,4),c(16,4)))&&
                    firstOp(raw[raw.length-1],PcodeOp.INT_OR,dest,low,high);
            }
            case "AND" -> word==((15<<23)|(15<<18)|(24<<13)|0x9f2)&&raw.length==1&&
                firstOp(raw[0],PcodeOp.INT_AND,dest,c(0xfffffff8L,4),dest);
            default -> false;
        };
        if(!valid||!i.name().equals("ADDKPC")&&i.span()!=1)throw fail("first transfer wrong original "+i.name()+" effect at "+at);
    }

    private List<Insn> firstTransferFetch(State s)throws Exception {
        if(s.pc()!=firstTransferNext||!s.flights().isEmpty()||s.loop()!=null||s.returns().activeCall()!=NO_CALL||
            s.branches().size()>1||s.branches().stream().anyMatch(branch->!branch.terminal()||branch.returns()||branch.target()!=null))
            throw fail("first transfer entered an unproved advance");
        if(preparedStartupRedirect){
            int ordinal=firstTransferAdvances.size(),age=Math.max(0,ordinal-10);
            int debt=age==3||age==4?5-age:0;
            var previous=ordinal==0?Set.<String>of():firstTransferAdvances.getLast().outgoingE1();
            var branch=s.branches().isEmpty()?null:s.branches().getFirst();
            if(ordinal>=16||s.idle()!=debt||!closedHazards(s.hazards()).equals(previous)||
                (age==0?branch!=null:branch==null||branch.age()!=age||firstTransferCapture==null||
                    branch.pc()!=firstTransferCapture.slot()))throw fail("prepared startup redirect scheduler state mismatch");
        }
        if(s.idle()>0){
            if(s.branches().isEmpty())throw fail("first transfer idle outside branch delay");
            return List.of();
        }
        if(s.pc()==firstTransferEnd)throw fail("first transfer ended before five delay advances");
        return List.of(decodeKnown(s.pc()));
    }

    private void recordFirstTransferAdvance(State s,List<Insn> pack,List<Hazard> hazards,int node,int marker,int commit)throws Exception {
        Optional<TerminalSlot> slot=Optional.empty();
        if(s.idle()==0){
            if(pack.size()!=1||pack.getFirst()!=decodeKnown(s.pc()))throw fail("first transfer lost cached singleton issue");
            var issued=pack.getFirst().instruction();
            var at=issued.getAddress();
            if(at.getAddressSpace()!=program.getAddressFactory().getDefaultAddressSpace()||
                at.getOffset()!=s.pc()||issued.getLength()!=4)
                throw fail("first transfer actual packet member address or width mismatch");
            slot=Optional.of(new TerminalSlot(at.getOffset(),issued.getLength()));
        }else if(!pack.isEmpty())throw fail("first transfer issued work during an idle");
        int delay=s.branches().isEmpty()?0:s.branches().getFirst().age();
        var incoming=closedHazards(s.hazards());var outgoing=closedHazards(hazards);
        firstTransferAdvances.add(new FirstTransferAdvance(marker,s.pc(),slot,delay,s.idle(),incoming,outgoing));
        firstTransferNodes.add(node);firstTransferCommits.add(commit);
        if(slot.isPresent())firstTransferNext+=slot.orElseThrow().width();
    }

    private void landFirstTransfer(Branch landing,long nextPc,int idle,List<Flight> flights,List<Branch> branches,
            Insn issued,LoopPlan loop,Insn loopStart,List<Hazard> hazards)throws Exception {
        if(!landing.terminal()||landing.returns()||landing.target()!=null||
            !flights.isEmpty()||!branches.isEmpty()||issued!=null||loop!=null||loopStart!=null)
            throw fail("first transfer landing leaves pending effects");
        var last=firstTransferAdvances.getLast();
        if(nextPc!=firstTransferEnd||firstTransferNext!=nextPc||idle!=0||last.issue().isEmpty()||last.delay()!=5)
            throw fail("first transfer fifth delay did not issue final A4");
        if(firstTransferCapture==null||firstTransferSource==null||firstTransferConsume>=0||
            landing.pc()!=firstTransferCapture.slot()||firstTransferCommits.getLast()<=last.marker()||
            !closedHazards(hazards).equals(Set.of("A4")))
            throw fail("first transfer landing lost capture or final A4 hazard");
        firstTransferConsume=b.code.size();
        var seq=firstTransferSource.getSeqnum();
        b.code.add(new PcodeOp(seq.getTarget(),seq.getTime(),firstTransferSource.getOpcode(),
            new Varnode[]{firstTransferCapture.value()},null));
    }

    private void verifyFirstTransferLedger(PcodeOp[] code)throws Exception {
        int issues=0,branch=-1;
        Set<String> history=Set.of();
        for(int k=0;k<firstTransferAdvances.size();k++){
            var advance=firstTransferAdvances.get(k);int delay=branch<0?0:k-branch;
            boolean idle=delay==3||delay==4;
            if(advance.delay()!=delay||advance.issue().isEmpty()!=idle||advance.idleDebt()!=(idle?5-delay:0)||
                advance.nextIssue()!=firstTransferStart+4L*issues||!advance.incomingE1().equals(history))
                throw fail("first transfer delay/issue ledger mismatch");
            var slot=idle?null:firstTransferSlots.get(issues++);
            var dest=slot==null?null:slot.destination();
            history=dest!=null&&dest.matches("[AB][0-9]+")?Set.of(dest):Set.of();
            if(!advance.outgoingE1().equals(history))throw fail("first transfer hazard aging mismatch");
            if(slot!=null&&dest==null){
                if(branch>=0||firstTransferCapture.slot()!=advance.nextIssue())throw fail("first transfer capture issue mismatch");
                branch=k;
            }
            int node=firstTransferNodes.get(k),mark=advance.marker(),commit=firstTransferCommits.get(k);
            boolean last=k==firstTransferAdvances.size()-1;
            int end=last?firstTransferConsume:firstTransferNodes.get(k+1);
            if(node>mark||mark>=end||!firstUnique(code[mark].getOutput(),1)||
                !firstOp(code[mark],PcodeOp.COPY,code[mark].getOutput(),c(0,1))||
                (dest==null?commit!=-1:commit<=mark||commit>=end))throw fail("first transfer missing advance marker or E1 commit");
            if(preparedStartupRedirect&&(mark!=node+1||!firstUnique(code[node].getOutput(),4)||
                !firstOp(code[node],PcodeOp.COPY,code[node].getOutput(),firstRegister("C6000_PIPE_ILC"))))
                throw fail("prepared startup redirect missing advance shadow COPY");
            if(slot!=null&&dest==null&&(firstTransferCapture.index()<=mark||firstTransferCapture.index()>=end))
                throw fail("first transfer E1 sample outside the branch advance");
            for(int n=node;n<end;n++){
                var op=code[n];var output=op.getOutput();
                if(preparedStartupRedirect&&idle&&n>mark&&op.getOpcode()!=PcodeOp.BRANCH)
                    throw fail("prepared startup redirect idle has issued work");
                if(n==commit){
                    if(!terminalSame(firstRegister(dest),output)||op.getOpcode()!=PcodeOp.COPY||
                        !firstUnique(op.getInput(0),4))throw fail("first transfer wrong addressed commit");
                }else if(output!=null&&!output.isUnique())throw fail("first transfer unexpected addressed write");
                if(op.getOpcode()==PcodeOp.BRANCH){
                    if(last||n!=end-1||!firstConstant(op.getInput(0),4,1))throw fail("first transfer skips an advance");
                }else if(op.getOpcode()==PcodeOp.CBRANCH){
                    var target=op.getInput(0);var condition=op.getInput(1);
                    if(!target.isConstant()||target.getOffset()<=0||target.getOffset()>=end-n||
                        !firstTransferFalseGuard(code,n,condition))throw fail("first transfer edge may skip a required effect");
                }else if(Set.of(PcodeOp.BRANCHIND,PcodeOp.RETURN,PcodeOp.CALL,PcodeOp.CALLIND,PcodeOp.CALLOTHER,
                    PcodeOp.LOAD,PcodeOp.STORE,PcodeOp.UNIMPLEMENTED).contains(op.getOpcode()))throw fail("first transfer unexpected frame effect");
            }
        }
        if(branch<0||firstTransferAdvances.size()!=branch+6||issues!=firstTransferSlots.size()||
            !history.equals(Set.of("A4")))throw fail("first transfer incomplete five-delay ledger");
    }

    private boolean firstTransferFalseGuard(PcodeOp[] code,int before,Varnode value){
        if(firstConstant(value,1,0))return true;
        var def=terminalDefinition(code,before,value);
        if(def==null||value.getSize()!=1)return false;
        if(firstOp(def,PcodeOp.INT_EQUAL,value,c(1,1),c(0,1)))return true;
        if(def.getOpcode()!=PcodeOp.BOOL_NEGATE||def.getNumInputs()!=1)return false;
        var input=def.getInput(0);
        var source=terminalDefinition(code,Arrays.asList(code).indexOf(def),input);
        return source!=null&&input.getSize()==1&&firstOp(source,PcodeOp.COPY,input,c(1,1));
    }

    private FirstTransferTrace finishFirstTransfer()throws Exception {
        monitor.checkCancelled();verifyFirstTransferOwner();
        if(!Arrays.equals(firstTransferCover,firstTransferBytes())||!firstTransferContext.equals(firstTransferContextSnapshot())||
            !stallLabels.isEmpty()||states.size()!=firstTransferAdvances.size()||instructions.size()!=firstTransferSlots.size())
            throw fail("first transfer immutable closure mismatch");
        if(firstTransferConsume<0||firstTransferCapture==null)throw fail("first transfer did not land");
        var code=b.finish();var sample=firstTransferCapture;int transfer=firstTransferConsume;
        if(transfer!=code.length-1||!firstOp(code[transfer],PcodeOp.BRANCHIND,null,sample.value())||
            !code[transfer].getSeqnum().equals(firstTransferSource.getSeqnum())||
            code[sample.index()].getOpcode()!=PcodeOp.COPY||!terminalSame(code[sample.index()].getOutput(),sample.value())||
            terminalDefinition(code,transfer,sample.value())!=code[sample.index()])throw fail("first transfer lost emitted target def/use");
        for(int n=0;n<transfer;n++){
            if(n!=sample.index()&&terminalOverlaps(code[n].getOutput(),sample.value()))throw fail("first transfer capture was overwritten");
            for(var in:code[n].getInputs())if(terminalOverlaps(in,sample.value()))throw fail("first transfer has an extra capture consumer");
        }
        if(firstTransferNodes.getFirst()!=2)throw fail("first transfer unexpected model prologue");
        for(int n=0;n<2;n++){
            String counter=n==0?"ILC":"RILC";
            if(!firstOp(code[n],PcodeOp.COPY,firstRegister("C6000_PIPE_"+counter),firstRegister(counter)))
                throw fail("first transfer unexpected model counter shadow");
        }
        verifyFirstTransferLedger(code);
        return new FirstTransferTrace(List.of(code),List.copyOf(firstTransferAdvances),sample,transfer);
    }

    private void verifyApprovedSyntheticCover(FirstTransferPlan plan){
        // Only the three independently authored packet-smoke covers can return a synthetic frame.
        // Mutable synthetic negative controls still reach the physical/semantic guards above.
        String approved=switch((int)plan.ownerEntry()){
            case 0x7400 -> "4141499e8a34f856f8963eb1886440875188bf477ebdde4be79b3416c9e76e13";
            case 0x7500 -> "36dac7f19c1ad9a675fa5e5bb2ffc1bbc9efa9f84d49177b0b27ea3ee80643e3";
            case 0x7600 -> "4fa6d0a726249eddbb1205c1a8950ff51ebb4a79987dbcaeb424357c2bb9e111";
            default -> throw fail("first transfer unreviewed synthetic entry");
        };
        if(!approved.equals(plan.fetchBytesSha256()))throw fail("first transfer unreviewed synthetic cover");
    }

"""
        + anchor,
    )
    source = patch_once(
        source,
        b"        if(terminalPlan!=null)ins=terminalInstruction(at);",
        b"""        if(firstTransferEnd!=0)ins=firstTransferInstruction(at);
        else if(terminalPlan!=null)ins=terminalInstruction(at);""",
    )
    source = patch_once(
        source,
        b"        if(terminalPlan!=null)validateTerminalSlot(desc);",
        b"""        if(firstTransferEnd!=0)validateFirstTransferSlot(desc);
        if(terminalPlan!=null)validateTerminalSlot(desc);""",
    )
    anchor = b"        for(int n=0;n<raw.length;n++){\n            b.label(prefix+n);"
    source = patch_once(
        source,
        anchor,
        b"        int firstCopy=-1;\n" + anchor,
    )
    anchor = b"            if(terminalPlan!=null&&pc==terminalPlan.branchSlot()&&opcode==PcodeOp.BRANCHIND){"
    source = patch_once(
        source,
        anchor,
        b"""            if(firstTransferEnd!=0&&op==firstTransferSource){
                var value=mapper.apply(op.getInput(0));
                if(age!=null||firstCopy<0||!firstUnique(value,4)||firstTransferCapture!=null||
                    !firstOp(b.code.get(firstCopy),PcodeOp.COPY,value,im(img,firstRegister("B4").getOffset(),4)))
                    throw fail("first transfer did not retain original E1 B4 capture");
                firstTransferCapture=new TerminalSample(firstCopy,pc,value);
            }
"""
        + anchor,
    )
    anchor = b"            b.op(opcode,output,inputs);\n            captureWrite(i,n,img,writes,written);"
    source = patch_once(
        source,
        anchor,
        b"""            if(firstTransferEnd!=0&&i.name().equals("B")&&n==0)firstCopy=b.code.size();
"""
        + anchor,
    )
    anchor = b"            if(terminalPlan!=null){\n                fetched=terminalPackets.get(s.pc());"
    source = patch_once(
        source,
        anchor,
        b"""            if(firstTransferEnd!=0)fetched=firstTransferFetch(s);
            else if(terminalPlan!=null){
                fetched=terminalPackets.get(s.pc());""",
    )
    anchor = b"            long fetchNext=fetched.isEmpty()?s.pc():"
    source = patch_once(
        source,
        anchor,
        b"            long fetchNext=firstTransferEnd!=0?s.pc()+4*fetched.size():fetched.isEmpty()?s.pc():",
    )
    anchor = b"            if(stall!=null){\n                if(terminalPlan!=null)"
    source = patch_once(
        source,
        anchor,
        b"""            if(stall!=null){
                if(firstTransferEnd!=0)throw fail("first transfer possible X-path/AMR stall");
                if(terminalPlan!=null)""",
    )
    anchor = b"            cycleStarts.put(b.code.size(),s.pc());"
    source = patch_once(
        source, anchor, b"            int firstMarker=b.code.size();\n" + anchor
    )
    anchor = b"            for(var i:pack)if(i.outputs().stream().anyMatch(d->d.phase()==1))commit(i,issued.get(i.instruction().getAddress().getOffset()),1);"
    source = patch_once(
        source,
        anchor,
        b"""            int firstCommit=-1;
            for(var i:pack)if(i.outputs().stream().anyMatch(d->d.phase()==1)){
                commit(i,issued.get(i.instruction().getAddress().getOffset()),1);
                if(firstTransferEnd!=0){
                    if(firstCommit>=0)throw fail("first transfer has a second commit in one advance");
                    firstCommit=b.code.size()-1;
                }
            }""",
    )
    anchor = b"            if(landing!=null&&landing.terminal()){"
    source = patch_once(
        source,
        anchor,
        b"""            if(firstTransferEnd!=0){
                recordFirstTransferAdvance(s,pack,hazards,b.labels.get("node"+id),firstMarker,firstCommit);
                if(landing!=null){landFirstTransfer(landing,nextPc,idle,nextFlights,nextBranches,issueBranch,loop,loopStart,hazards);continue;}
            }
"""
        + anchor,
    )
    anchor = b"        if(terminalPlan!=null){\n            if(terminalTarget==null||issueBranch"
    source = patch_once(
        source,
        anchor,
        b"""        if(firstTransferEnd!=0){
            if(firstTransferCapture==null||issueBranch.instruction().getAddress().getOffset()!=firstTransferCapture.slot()||
                !branches.isEmpty()||!flights.isEmpty()||idle!=0||loop!=null)
                throw fail("first transfer invalid E1 branch issue");
            emitFactTransfer(source,returnFlow,pack,pc,idle,flights,
                List.of(new Branch(firstTransferCapture.slot(),1,null,false,true)),hazards,loop,source.facts());
            return;
        }
"""
        + anchor,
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

    patched = patch_first_transfer(patch_terminal_bnop(patch_mpy32u(patched)))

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
        additions = {
            f"c6000/{compiler}${name}.class"
            for name in (
                "TerminalBnopPlan",
                "TerminalSlot",
                "TerminalIssue",
                "TerminalSample",
                "TerminalBranchProof",
                "TerminalBnopTrace",
                "FirstTransferPlan",
                "FirstTransferAdvance",
                "FirstTransferTrace",
                "FirstTransferSlot",
                "PreparedStartupEntry",
                "StartupRedirectInstruction",
            )
        }
        if (
            f"c6000/{compiler}.class" not in expected
            or additions & expected
            or rebuilt.keys() != expected | additions
        ):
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
    if (
        version != GHIDRA_BUILD
        or ghidra.parent.name != "http-ft891-ghidra"
        or ghidra.name != version
    ):
        raise ValueError("expected the dedicated mise Ghidra install for this patch")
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
