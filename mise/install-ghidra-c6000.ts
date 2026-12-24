/** Backport study fixes to geepot/ghidra-c6000 v1.3.0 (Apache-2.0). */
// Runs in mise.toml postinstall before npm ci: Node 24 built-in modules ONLY.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

export const GHIDRA_BUILD = "12.2-c6000.1.3.0-h8.1.1.0-cpkt.10";
export const MANUAL_SHA256 = "1c7b010e4b63dd599641d4a348f670a77257d116ed95938aba01e517ae15772c";
export const COMPILER_SOURCE_SHA256 =
  "36f167792a21f7a96c90a2b998da844aec98269534cc668fe4b9496caae3726e";
export const SOURCE_ZIP_SHA256 =
  "4615e4d619ea9d06aa2ab7fff944f34a9bac7b547b9e85c591a1b98aea9f71da";
export const MODULE_JAR_SHA256 =
  "4dee97b37bb60310502ea11a04558408fbb400fb2c0447e7550bfdaced027acd";

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const ZIP64_LIMIT_32 = 0xffffffff;
const ZIP64_LIMIT_16 = 0xffff;

interface ZipEntry {
  filename: string;
  rawFilename: Buffer;
  versionMadeBy: number;
  versionNeeded: number;
  flags: number;
  method: number;
  dosTime: number;
  dosDate: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  internalAttr: number;
  externalAttr: number;
  localHeaderOffset: number;
  cdExtra: Buffer;
  comment: Buffer;
}

interface ParsedZip {
  entries: ZipEntry[];
  archiveComment: Buffer;
}

function parseZip(buf: Buffer): ParsedZip {
  const minPos = Math.max(0, buf.length - 22 - 0xffff);
  let eocdPos = -1;
  for (let pos = buf.length - 22; pos >= minPos; pos--) {
    if (buf.readUInt32LE(pos) === EOCD_SIG && pos + 22 + buf.readUInt16LE(pos + 20) === buf.length) {
      eocdPos = pos;
      break;
    }
  }
  if (eocdPos === -1) throw new Error("File is not a ZIP archive");

  const diskNum = buf.readUInt16LE(eocdPos + 4);
  const cdDisk = buf.readUInt16LE(eocdPos + 6);
  const diskEntries = buf.readUInt16LE(eocdPos + 8);
  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  const commentLen = buf.readUInt16LE(eocdPos + 20);
  if (
    totalEntries === ZIP64_LIMIT_16 ||
    cdSize === ZIP64_LIMIT_32 ||
    cdOffset === ZIP64_LIMIT_32
  ) {
    throw new Error("ZIP64 archives are not supported");
  }
  if (diskNum !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
    throw new Error("Multi-disk ZIP archives are not supported");
  }
  if (cdOffset + cdSize > eocdPos) {
    throw new Error("Corrupt ZIP central directory offset");
  }

  const archiveComment = buf.subarray(eocdPos + 22, eocdPos + 22 + commentLen);
  const entries: ZipEntry[] = [];
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdEnd || buf.readUInt32LE(cursor) !== CD_SIG) {
      throw new Error("Corrupt ZIP central directory header");
    }
    const versionMadeBy = buf.readUInt16LE(cursor + 4);
    const versionNeeded = buf.readUInt16LE(cursor + 6);
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const dosTime = buf.readUInt16LE(cursor + 12);
    const dosDate = buf.readUInt16LE(cursor + 14);
    const crc = buf.readUInt32LE(cursor + 16);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const entryCommentLen = buf.readUInt16LE(cursor + 32);
    const entryDisk = buf.readUInt16LE(cursor + 34);
    const internalAttr = buf.readUInt16LE(cursor + 36);
    const externalAttr = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    if (
      compressedSize === ZIP64_LIMIT_32 ||
      uncompressedSize === ZIP64_LIMIT_32 ||
      localHeaderOffset === ZIP64_LIMIT_32
    ) {
      throw new Error("ZIP64 entries are not supported");
    }
    if (entryDisk !== 0) throw new Error("Multi-disk ZIP entries are not supported");
    if (flags & 0x01) throw new Error("Encrypted ZIP entries are not supported");
    if (method !== 0 && method !== 8) {
      throw new Error(`Unsupported ZIP compression method: ${method}`);
    }

    const nameStart = cursor + 46;
    const extraStart = nameStart + nameLen;
    const commentStart = extraStart + extraLen;
    cursor = commentStart + entryCommentLen;
    if (cursor > cdEnd) throw new Error("Truncated ZIP central directory entry");

    const rawFilename = buf.subarray(nameStart, extraStart);
    const filename = rawFilename.toString("utf8");
    const cdExtra = buf.subarray(extraStart, commentStart);
    const comment = buf.subarray(commentStart, cursor);
    entries.push({
      filename,
      rawFilename,
      versionMadeBy,
      versionNeeded,
      flags,
      method,
      dosTime,
      dosDate,
      crc,
      compressedSize,
      uncompressedSize,
      internalAttr,
      externalAttr,
      localHeaderOffset,
      cdExtra,
      comment,
    });
  }
  return { entries, archiveComment };
}

function readLocalEntrySlice(buf: Buffer, entry: ZipEntry): { localExtra: Buffer; compressed: Buffer } {
  const off = entry.localHeaderOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== LOCAL_SIG) {
    throw new Error(`Bad local ZIP header for ${entry.filename}`);
  }
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const extraStart = off + 30 + nameLen;
  const dataStart = extraStart + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) {
    throw new Error(`Truncated ZIP member data for ${entry.filename}`);
  }
  return {
    localExtra: buf.subarray(extraStart, dataStart),
    compressed: buf.subarray(dataStart, dataEnd),
  };
}

export function listZipMembers(archivePath: string): string[] {
  return parseZip(readFileSync(archivePath)).entries.map(entry => entry.filename);
}

export function readZipMember(archivePath: string, memberName: string): Buffer {
  const buf = readFileSync(archivePath);
  const { entries } = parseZip(buf);
  const entry = entries.find(e => e.filename === memberName);
  if (!entry) throw new Error(`ZIP member not found: ${memberName}`);
  const { compressed } = readLocalEntrySlice(buf, entry);
  const data = entry.method === 8 ? inflateRawSync(compressed) : Buffer.from(compressed);
  if (data.length !== entry.uncompressedSize) {
    throw new Error(`ZIP uncompressed size mismatch for ${memberName}`);
  }
  if (crc32(data) !== entry.crc) {
    throw new Error(`ZIP CRC-32 mismatch for ${memberName}`);
  }
  return data;
}

export function replaceZipMembers(
  archivePath: string,
  stagedPath: string,
  replacements: ReadonlyMap<string, Buffer>,
  methodReferenceMember = "c6000/C6000PipelineCompiler.class",
): void {
  // Preserve pinned member order, metadata and all unrelated member contents.
  const archiveBuf = readFileSync(archivePath);
  const { entries, archiveComment } = parseZip(archiveBuf);
  const existingNames = new Set(entries.map(entry => entry.filename));
  const addedNames = [...replacements.keys()].filter(name => !existingNames.has(name)).sort();
  let addedMethod = 8;
  if (addedNames.length > 0) {
    const ref = entries.find(entry => entry.filename === methodReferenceMember);
    if (!ref) {
      throw new Error(`missing reference ZIP member: ${methodReferenceMember}`);
    }
    addedMethod = ref.method;
  }

  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;

  function emitEntry(
    meta: {
      versionMadeBy: number;
      versionNeeded: number;
      flags: number;
      method: number;
      dosTime: number;
      dosDate: number;
      internalAttr: number;
      externalAttr: number;
      rawFilename: Buffer;
      localExtra: Buffer;
      cdExtra: Buffer;
      comment: Buffer;
    },
    compressed: Buffer,
    uncompressedSize: number,
    crc: number,
  ): void {
    const flags = meta.flags & ~0x08;
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(LOCAL_SIG, 0);
    localHeader.writeUInt16LE(meta.versionNeeded, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(meta.method, 8);
    localHeader.writeUInt16LE(meta.dosTime, 10);
    localHeader.writeUInt16LE(meta.dosDate, 12);
    localHeader.writeUInt32LE(crc >>> 0, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(meta.rawFilename.length, 26);
    localHeader.writeUInt16LE(meta.localExtra.length, 28);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(CD_SIG, 0);
    cdHeader.writeUInt16LE(meta.versionMadeBy, 4);
    cdHeader.writeUInt16LE(meta.versionNeeded, 6);
    cdHeader.writeUInt16LE(flags, 8);
    cdHeader.writeUInt16LE(meta.method, 10);
    cdHeader.writeUInt16LE(meta.dosTime, 12);
    cdHeader.writeUInt16LE(meta.dosDate, 14);
    cdHeader.writeUInt32LE(crc >>> 0, 16);
    cdHeader.writeUInt32LE(compressed.length, 20);
    cdHeader.writeUInt32LE(uncompressedSize, 24);
    cdHeader.writeUInt16LE(meta.rawFilename.length, 28);
    cdHeader.writeUInt16LE(meta.cdExtra.length, 30);
    cdHeader.writeUInt16LE(meta.comment.length, 32);
    cdHeader.writeUInt16LE(0, 34);
    cdHeader.writeUInt16LE(meta.internalAttr, 36);
    cdHeader.writeUInt32LE(meta.externalAttr >>> 0, 38);
    cdHeader.writeUInt32LE(offset, 42);

    localChunks.push(localHeader, meta.rawFilename, meta.localExtra, compressed);
    cdChunks.push(cdHeader, meta.rawFilename, meta.cdExtra, meta.comment);
    offset += localHeader.length + meta.rawFilename.length + meta.localExtra.length + compressed.length;
  }

  for (const entry of entries) {
    const { localExtra, compressed: origCompressed } = readLocalEntrySlice(archiveBuf, entry);
    const replacement = replacements.get(entry.filename);
    if (replacement !== undefined) {
      const compressed = entry.method === 8 ? deflateRawSync(replacement) : replacement;
      emitEntry({ ...entry, localExtra }, compressed, replacement.length, crc32(replacement));
    } else {
      emitEntry({ ...entry, localExtra }, origCompressed, entry.uncompressedSize, entry.crc);
    }
  }

  const empty = Buffer.alloc(0);
  for (const name of addedNames) {
    const raw = replacements.get(name)!;
    const rawFilename = Buffer.from(name, "utf8");
    const compressed = addedMethod === 8 ? deflateRawSync(raw) : raw;
    emitEntry(
      {
        versionMadeBy: 20,
        versionNeeded: 20,
        flags: 0x0800,
        method: addedMethod,
        dosTime: 0,
        dosDate: 0x0021,
        internalAttr: 0,
        externalAttr: (0o600 << 16) >>> 0,
        rawFilename,
        localExtra: empty,
        cdExtra: empty,
        comment: empty,
      },
      compressed,
      raw.length,
      crc32(raw),
    );
  }

  const totalCount = entries.length + addedNames.length;
  const cdBuffer = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(totalCount, 8);
  eocd.writeUInt16LE(totalCount, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(archiveComment.length, 20);

  writeFileSync(stagedPath, Buffer.concat([...localChunks, cdBuffer, eocd, archiveComment]));
  chmodSync(stagedPath, statSync(archivePath).mode & 0o777);
}

export function requireRegularFiles(...paths: string[]): void {
  for (const path of paths) {
    const lst = lstatSync(path, { throwIfNoEntry: false });
    if (!lst || !lst.isFile() || realpathSync.native(path) !== path) {
      throw new Error(`expected a regular file in the Ghidra install: ${path}`);
    }
  }
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function patchOnce(source: string, anchor: string, replacement: string): string {
  const first = source.indexOf(anchor);
  if (first === -1 || source.indexOf(anchor, first + 1) !== -1) {
    throw new Error(`expected one C6000 compiler anchor: ${JSON.stringify(anchor)}`);
  }
  return source.slice(0, first) + replacement + source.slice(first + anchor.length);
}

/** FD-62: C674x MPY32U support (SPRUFE8B p.372). */
function patchMpy32u(source: string): string {
  source = patchOnce(
    source,
    "    private final boolean crossPathStalls;",
    `    private final boolean crossPathStalls;
    private final boolean mpy32uSupported;`,
  );
  source = patchOnce(
    source,
    "        program=p;",
    `        program=p;
        mpy32uSupported=p.getLanguageID().getIdAsString().equals("C6000:LE:32:default");`,
  );
  source = patchOnce(
    source,
    "        // SPRUFE8B INTSPU p.278: four-cycle, dst in E4.",
    `        // FT-891 study FD-62: C674x MPY32U samples E1 and writes one pair in E4.
        else if(name.equals("MPY32U")&&mpy32uSupported&&ins.getLength()==4)latency=4;
        // SPRUFE8B INTSPU p.278: four-cycle, dst in E4.`,
  );
  source = patchOnce(
    source,
    "    private record MultiplyPortWrite(int owner,Insn instruction,int age) {}",
    `    private void validateMpy32uWritePorts(State state,List<Insn> packet){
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

    private record MultiplyPortWrite(int owner,Insn instruction,int age) {}`,
  );
  source = patchOnce(
    source,
    "            validateMpyliWritePorts(s,pack);",
    `            if(mpy32uInFlight)validateMpy32uWritePorts(s,pack);
            validateMpyliWritePorts(s,pack);`,
  );
  source = patchOnce(
    source,
    "            if(left.destination().sourceWrite()<0&&right.destination().sourceWrite()<0)continue;",
    `            boolean mpy32u=left.instruction().name().equals("MPY32U")||right.instruction().name().equals("MPY32U");
            if(!mpy32u&&left.destination().sourceWrite()<0&&right.destination().sourceWrite()<0)continue;`,
  );
  source = patchOnce(
    source,
    "            throw fail(\"potential simultaneous memory/register writes between \"",
    `            if(mpy32u)throw fail("potential simultaneous MPY32U register writes between "+left.instruction().instruction()+" and "+right.instruction().instruction());
            throw fail("potential simultaneous memory/register writes between "`,
  );
  source = patchOnce(
    source,
    "    private boolean usesAmr(Insn instruction){",
    `    // Join possible predecessors separately so the legacy state keys, stalls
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

    private boolean usesAmr(Insn instruction){`,
  );
  source = patchOnce(
    source,
    "            if(!pack.isEmpty())packets++;",
    `            boolean mpy32uIssue=mpy32uSupported&&pack.stream().anyMatch(i->i.name().equals("MPY32U"));
            boolean mpy32uInFlight=mpy32uSupported&&s.flights().stream().anyMatch(f->decodeKnown(f.pc()).name().equals("MPY32U"));
            boolean mpy32uPhase=mpy32uIssue||mpy32uInFlight;
            if((loop!=null||loopStart!=null)&&mpy32uPhase)
                throw fail("MPY32U software-loop schedule is not supported");
            if(!pack.isEmpty())packets++;`,
  );
  source = patchOnce(
    source,
    "                for(var read:instruction.reads())if((read.phases()&(1<<flight.age()))!=0&&ports.contains(read.offset())){",
    `                for(var read:instruction.reads())if((read.phases()&(1<<flight.age()))!=0&&ports.contains(read.offset())){
                    if(mpy32uSupported)recordCrossRead(s,read.offset(),mpy32uPhase);
                    if(mpy32uIssue&&!mpy32uInFlight)validateMpy32uIssueCrossRead(s,instruction,read.offset());`,
  );
  source = patchOnce(
    source,
    "                if(fetchedPcs.contains(instruction.instruction().getAddress().getOffset())){if(amrRead)crosses.add(amr);continue;}",
    `                // A drained start excludes pending flights, not writes that
                // already completed one advance before the opaque entry.
                if(mpy32uIssue&&s==start&&!ports.isEmpty())
                    throw fail("unknown previous late-write history for MPY32U issue at opaque entry: "+instruction.instruction());
                if(instruction.name().equals("MPY32U"))validateMpy32uCrossPorts(s,pack,instruction,ports);
                if(mpy32uSupported)for(long word:ports)recordCrossRead(s,word,mpy32uPhase);
                if(mpy32uIssue&&!mpy32uInFlight){
                    for(long word:ports)validateMpy32uIssueCrossRead(s,instruction,word);
                    if(amrRead)validateMpy32uIssueCrossRead(s,instruction,amr);
                }
                if(fetchedPcs.contains(instruction.instruction().getAddress().getOffset())){if(amrRead)crosses.add(amr);continue;}`,
  );
  source = patchOnce(
    source,
    "                String target=\"node\"+state(new State(s.pc(),s.idle(),s.flights(),s.branches(),List.of(),s.loop(),s.facts(),s.returns()));",
    `                if(mpy32uInFlight)throw fail("uncertain X-path stall with MPY32U in flight");
                String target="node"+state(new State(s.pc(),s.idle(),s.flights(),s.branches(),List.of(),s.loop(),s.facts(),s.returns()));`,
  );
  source = patchOnce(
    source,
    "        State target=new State(pc,idle,List.copyOf(captured),List.copyOf(branches),List.copyOf(hazards),loop,facts.canonical(),returnFlow);",
    `        State target=new State(pc,idle,List.copyOf(captured),List.copyOf(branches),List.copyOf(hazards),loop,facts.canonical(),returnFlow);
        if(mpy32uSupported){
            var delayed=delayedWrites(source);
            if(!delayed.isEmpty()){
                var previous=delayedWritesAtEntry.computeIfAbsent(target,k->new HashMap<>());
                delayed.forEach((word,mpy32u)->previous.merge(word,mpy32u,Boolean::logicalOr));
            }
        }`,
  );
  source = patchOnce(
    source,
    "        b.label(\"exit\");",
    `        validateMpy32uDelayedDependencies();
        b.label("exit");`,
  );
  source = patchOnce(
    source,
    "                    else if(traceContract!=null)nextPc=continueReturn(landing,nextFlights,nextBranches,issueBranch,loop);",
    `                    else if(mpy32uSupported&&traceContract==null&&delayedWrites(s).containsValue(true))throw fail("MPY32U E4 write at opaque return");
                    else if(traceContract!=null)nextPc=continueReturn(landing,nextFlights,nextBranches,issueBranch,loop);`,
  );
  source = patchOnce(
    source,
    "    private void closeTrace(State state)throws Exception {",
    `    private void closeTrace(State state)throws Exception {
        if(mpy32uSupported)opaqueTraceEndpoints.add(state);`,
  );
  source = patchOnce(
    source,
    "    private void closeClosedTrace(State state)throws Exception {",
    `    private void closeClosedTrace(State state)throws Exception {
        if(mpy32uSupported)opaqueTraceEndpoints.add(state);`,
  );
  return source;
}

/** FD-82: terminal BNOP executor-only frame. */
function patchTerminalBnop(source: string): string {
  source = patchOnce(
    source,
    "    public record ReturnContinuation(",
    `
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

    public record ReturnContinuation(`,
  );
  source = patchOnce(
    source,
    `    private record Branch(long pc,int age,long target,boolean returns){
`,
    `    private record Branch(long pc,int age,Long target,boolean returns,boolean terminal){
        Branch(long pc,int age,long target,boolean returns){this(pc,age,target,returns,false);}
`,
  );
  source = patchOnce(
    source,
    "new Branch(branch.pc(),branch.age()+1,branch.target(),branch.returns())",
    "new Branch(branch.pc(),branch.age()+1,branch.target(),branch.returns(),branch.terminal())",
  );
  source = patchOnce(
    source,
    `        int physicalLength=!strictScope()?0:closedPhysicalLength(at);
`,
    `        PseudoInstruction ins;
        if(terminalPlan!=null)ins=terminalInstruction(at);
        else{
        int physicalLength=!strictScope()?0:closedPhysicalLength(at);
`,
  );
  source = patchOnce(
    source,
    `        var ins=new PseudoInstruction(program,at,prototype,memory,context);
        if(strictScope())`,
    `        ins=new PseudoInstruction(program,at,prototype,memory,context);
        if(strictScope())`,
  );
  source = patchOnce(
    source,
    `validateClosedInstruction(ins);}
        String name=base(ins);`,
    `validateClosedInstruction(ins);}
        }
        String name=base(ins);`,
  );
  source = patchOnce(
    source,
    "        instructions.put(pc,desc);",
    `        if(terminalPlan!=null)validateTerminalSlot(desc);
        instructions.put(pc,desc);`,
  );
  source = patchOnce(
    source,
    "        // SPRUFE8B BDEC/BPOS pp.159-160/170-171:",
    `        if(terminalPlan!=null&&age==null&&i.load())
            terminalLoadPredicate=new TerminalSample(b.code.size()-1,pc,predicate);
        // SPRUFE8B BDEC/BPOS pp.159-160/170-171:`,
  );
  source = patchOnce(
    source,
    "            if(opcode==PcodeOp.BRANCHIND||opcode==PcodeOp.RETURN||opcode==PcodeOp.CALL||opcode==PcodeOp.CALLIND)continue;",
    `            if(terminalPlan!=null&&pc==terminalPlan.branchSlot()&&opcode==PcodeOp.BRANCHIND){
                if(age!=null||n!=1||terminalTarget!=null)throw fail("terminal BNOP unexpected capture site");
                // The proved original COPY was just emitted from this packet's old image.
                terminalTarget=new TerminalSample(b.code.size()-1,pc,mapper.apply(op.getInput(0)));
            }
            if(opcode==PcodeOp.BRANCHIND||opcode==PcodeOp.RETURN||opcode==PcodeOp.CALL||opcode==PcodeOp.CALLIND)continue;`,
  );
  source = patchOnce(
    source,
    `        b.label("exit");
        b.op(PcodeOp.RETURN,null,new Varnode(program.getRegister("C6000_PIPE_RET").getAddress(),4));
        var code=b.finish();
        Map<Integer,Integer> stalls=new LinkedHashMap<>();
        for(var e:stallLabels.entrySet())stalls.put(e.getKey(),b.labels.get(e.getValue()));
        return new Result(code,states.size(),packets,covered,Map.copyOf(cycleStarts),Map.copyOf(stalls));
`,
    "",
  );
  source = patchOnce(
    source,
    `    private Result compileInternal()throws Exception{
`,
    `    private Result compileInternal()throws Exception{
        emitSchedule();
        b.label("exit");
        b.op(PcodeOp.RETURN,null,new Varnode(program.getRegister("C6000_PIPE_RET").getAddress(),4));
        var code=b.finish();
        Map<Integer,Integer> stalls=new LinkedHashMap<>();
        for(var e:stallLabels.entrySet())stalls.put(e.getKey(),b.labels.get(e.getValue()));
        return new Result(code,states.size(),packets,covered,Map.copyOf(cycleStarts),Map.copyOf(stalls));
    }

    private void emitSchedule()throws Exception{
`,
  );
  source = patchOnce(
    source,
    "            List<Insn> fetched=!fetch||s.idle()>0?List.of():sourceFetch?loop.cells().get(s.loop().time()).source():packet(s.pc());",
    `            List<Insn> fetched;
            if(terminalPlan!=null){
                fetched=terminalPackets.get(s.pc());
                if(fetched==null||s.idle()!=0||s.loop()!=null)throw fail("terminal BNOP entered an unproved advance");
            }else fetched=!fetch||s.idle()>0?List.of():sourceFetch?loop.cells().get(s.loop().time()).source():packet(s.pc());`,
  );
  source = patchOnce(
    source,
    `            if(stall!=null){
                if(mpy32uInFlight)`,
    `            if(stall!=null){
                if(terminalPlan!=null)throw fail("terminal BNOP possible X-path/AMR stall");
                if(mpy32uInFlight)`,
  );
  source = patchOnce(
    source,
    "            cycleStarts.put(b.code.size(),s.pc());",
    `            if(terminalPlan!=null)terminalIssues.add(new TerminalIssue(b.code.size(),pack.stream().map(i->
                new TerminalSlot(i.instruction().getAddress().getOffset(),i.instruction().getLength())).toList()));
            cycleStarts.put(b.code.size(),s.pc());`,
  );
  source = patchOnce(
    source,
    `            if(landing!=null){
                idle=0;`,
    `            if(landing!=null&&landing.terminal()){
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
                idle=0;`,
  );
  source = patchOnce(
    source,
    "        var instruction=issueBranch.instruction();long at=instruction.getAddress().getOffset();",
    `        if(terminalPlan!=null){
            if(terminalTarget==null||issueBranch.instruction().getAddress().getOffset()!=terminalPlan.branchSlot()||
                !branches.isEmpty()||idle!=0||loop!=null)throw fail("terminal BNOP invalid branch issue");
            emitFactTransfer(source,returnFlow,pack,pc,idle,flights,
                List.of(new Branch(terminalPlan.branchSlot(),1,null,false,true)),hazards,loop,source.facts());
            return;
        }
        var instruction=issueBranch.instruction();long at=instruction.getAddress().getOffset();`,
  );
  return source;
}

/** FD-93: full-width first transfer executor-only frame. */
function patchFirstTransfer(source: string): string {
  source = patchOnce(
    source,
    "    public record ReturnContinuation(",
    `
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

    public record ReturnContinuation(`,
  );
  source = patchOnce(
    source,
    "        if(terminalPlan!=null)ins=terminalInstruction(at);",
    `        if(firstTransferEnd!=0)ins=firstTransferInstruction(at);
        else if(terminalPlan!=null)ins=terminalInstruction(at);`,
  );
  source = patchOnce(
    source,
    "        if(terminalPlan!=null)validateTerminalSlot(desc);",
    `        if(firstTransferEnd!=0)validateFirstTransferSlot(desc);
        if(terminalPlan!=null)validateTerminalSlot(desc);`,
  );
  source = patchOnce(
    source,
    `        for(int n=0;n<raw.length;n++){
            b.label(prefix+n);`,
    `        int firstCopy=-1;
        for(int n=0;n<raw.length;n++){
            b.label(prefix+n);`,
  );
  source = patchOnce(
    source,
    "            if(terminalPlan!=null&&pc==terminalPlan.branchSlot()&&opcode==PcodeOp.BRANCHIND){",
    `            if(firstTransferEnd!=0&&op==firstTransferSource){
                var value=mapper.apply(op.getInput(0));
                if(age!=null||firstCopy<0||!firstUnique(value,4)||firstTransferCapture!=null||
                    !firstOp(b.code.get(firstCopy),PcodeOp.COPY,value,im(img,firstRegister("B4").getOffset(),4)))
                    throw fail("first transfer did not retain original E1 B4 capture");
                firstTransferCapture=new TerminalSample(firstCopy,pc,value);
            }
            if(terminalPlan!=null&&pc==terminalPlan.branchSlot()&&opcode==PcodeOp.BRANCHIND){`,
  );
  source = patchOnce(
    source,
    `            b.op(opcode,output,inputs);
            captureWrite(i,n,img,writes,written);`,
    `            if(firstTransferEnd!=0&&i.name().equals("B")&&n==0)firstCopy=b.code.size();
            b.op(opcode,output,inputs);
            captureWrite(i,n,img,writes,written);`,
  );
  source = patchOnce(
    source,
    `            if(terminalPlan!=null){
                fetched=terminalPackets.get(s.pc());`,
    `            if(firstTransferEnd!=0)fetched=firstTransferFetch(s);
            else if(terminalPlan!=null){
                fetched=terminalPackets.get(s.pc());`,
  );
  source = patchOnce(
    source,
    "            long fetchNext=fetched.isEmpty()?s.pc():",
    "            long fetchNext=firstTransferEnd!=0?s.pc()+4*fetched.size():fetched.isEmpty()?s.pc():",
  );
  source = patchOnce(
    source,
    `            if(stall!=null){
                if(terminalPlan!=null)`,
    `            if(stall!=null){
                if(firstTransferEnd!=0)throw fail("first transfer possible X-path/AMR stall");
                if(terminalPlan!=null)`,
  );
  source = patchOnce(
    source,
    "            cycleStarts.put(b.code.size(),s.pc());",
    `            int firstMarker=b.code.size();
            cycleStarts.put(b.code.size(),s.pc());`,
  );
  source = patchOnce(
    source,
    "            for(var i:pack)if(i.outputs().stream().anyMatch(d->d.phase()==1))commit(i,issued.get(i.instruction().getAddress().getOffset()),1);",
    `            int firstCommit=-1;
            for(var i:pack)if(i.outputs().stream().anyMatch(d->d.phase()==1)){
                commit(i,issued.get(i.instruction().getAddress().getOffset()),1);
                if(firstTransferEnd!=0){
                    if(firstCommit>=0)throw fail("first transfer has a second commit in one advance");
                    firstCommit=b.code.size()-1;
                }
            }`,
  );
  source = patchOnce(
    source,
    "            if(landing!=null&&landing.terminal()){",
    `            if(firstTransferEnd!=0){
                recordFirstTransferAdvance(s,pack,hazards,b.labels.get("node"+id),firstMarker,firstCommit);
                if(landing!=null){landFirstTransfer(landing,nextPc,idle,nextFlights,nextBranches,issueBranch,loop,loopStart,hazards);continue;}
            }
            if(landing!=null&&landing.terminal()){`,
  );
  source = patchOnce(
    source,
    `        if(terminalPlan!=null){
            if(terminalTarget==null||issueBranch`,
    `        if(firstTransferEnd!=0){
            if(firstTransferCapture==null||issueBranch.instruction().getAddress().getOffset()!=firstTransferCapture.slot()||
                !branches.isEmpty()||!flights.isEmpty()||idle!=0||loop!=null)
                throw fail("first transfer invalid E1 branch issue");
            emitFactTransfer(source,returnFlow,pack,pc,idle,flights,
                List.of(new Branch(firstTransferCapture.slot(),1,null,false,true)),hazards,loop,source.facts());
            return;
        }
        if(terminalPlan!=null){
            if(terminalTarget==null||issueBranch`,
  );
  return source;
}

/** Apply FD-61, FD-62 (MPY32U), FD-82 (terminal BNOP), and FD-93 (first transfer) patches to C6000PipelineCompiler.java. */
export function patchCompilerSource(sourceBytes: Buffer): Buffer {
  if (createHash("sha256").update(sourceBytes).digest("hex") !== COMPILER_SOURCE_SHA256) {
    throw new Error("unexpected C6000 pipeline compiler source");
  }
  let source = sourceBytes.toString("utf8");
  const guard = "                        if(!nextFlights.isEmpty()||!nextBranches.isEmpty()||issueBranch!=null)throw fail(\"return leaves architectural pipeline effects pending;";
  const first = source.indexOf(guard);
  if (first === -1 || source.indexOf(guard, first + 1) !== -1) {
    throw new Error("expected one C6000 direct-return guard");
  }
  // Original study delta, following the principle in geepot/ghidra-c6000
  // commit 7598072a59978f9bdb82bab737d87f5d14fce504. The upstream change
  // handles more opcodes and boundaries; do not backport that wider behavior.
  const replacement = `                        // FT-891 study modification (FD-61), after upstream 7598072a5997.
                        boolean pendingFlight=!nextFlights.isEmpty();
                        if(pendingFlight&&closedCall==null&&loop==null&&loopStart==null)
                            pendingFlight=nextFlights.stream().anyMatch(f->{
                                var instruction=decodeKnown(f.pc());
                                if(instruction.name().equals("INTSP")&&f.predicateTruth()==0)return false;
                                // Local FT-891 study addition: pinned SUBSP writes only GPR and sticky FADCR at E4.
                                // Terminal return skips fact transfer; use packet-old E1 facts only for a fresh issue.
                                return !instruction.name().equals("SUBSP")||f.age()!=1||!pack.contains(instruction)
                                    ||predicateTruth(instruction,s.facts())!=0;
                            });
                        if(pendingFlight||!nextBranches.isEmpty()||issueBranch!=null)throw fail("return leaves architectural pipeline effects pending;`;
  source = source.slice(0, first) + replacement + source.slice(first + guard.length);
  source = patchFirstTransfer(patchTerminalBnop(patchMpy32u(source)));
  return Buffer.from(source, "utf8");
}

/** Apply SLEIGH compact-header and predicated-BNOP patches to c6000_manual.sinc. */
export function patchManualSinc(sourceBytes: Buffer): Buffer {
  if (createHash("sha256").update(sourceBytes).digest("hex") !== MANUAL_SHA256) {
    throw new Error("unexpected ghidra-c6000 source; review the loop fix");
  }
  let patched = sourceBytes.toString("utf8");
  for (const name of ["SPLOOP", "SPLOOPD", "SPLOOPW"]) {
    const pattern = `:^Cond^"${name}" LoopII is c_is16=0 & Cond`;
    const first = patched.indexOf(pattern);
    if (first === -1 || patched.indexOf(pattern, first + 1) !== -1) {
      throw new Error(`expected exactly one ${name} constructor`);
    }
    const replacement =
      "# FT-891 study modification: exclude compact fetch-packet headers.\n" +
      pattern.replace("& Cond", "& c_isheader=0 & Cond");
    patched = patched.slice(0, first) + replacement + patched.slice(first + pattern.length);
  }
  // The scheduler sets c_branch_terminal for register branches. The
  // unconditional BNOP has its own terminal constructor, but a predicated
  // one still needs the existing predicate test and fallthrough path.
  const pattern = "& creg!=7 & c_branch_terminal=0 & Src2 & bnopc";
  const first = patched.indexOf(pattern);
  if (first === -1 || patched.indexOf(pattern, first + 1) !== -1) {
    throw new Error("expected one predicated BNOP register constructor");
  }
  patched =
    patched.slice(0, first) +
    "& creg!=7 & (c_branch_terminal=0 | creg!=0) & Src2 & bnopc" +
    patched.slice(first + pattern.length);
  return Buffer.from(patched, "utf8");
}

function collectJars(dir: string): string[] {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  const jars: string[] = [];
  for (const modName of readdirSync(dir).sort()) {
    const libDir = join(dir, modName, "lib");
    if (!statSync(libDir, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const file of readdirSync(libDir).sort()) {
      if (file.endsWith(".jar")) jars.push(join(libDir, file));
    }
  }
  return jars;
}

function collectClassFiles(root: string, current = root): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    if (entry.isDirectory()) {
      for (const [k, v] of collectClassFiles(root, full)) found.set(k, v);
    } else if (entry.isFile() && entry.name.endsWith(".class")) {
      found.set(relative(root, full).split(sep).join("/"), readFileSync(full));
    }
  }
  return found;
}

export function patchPacketCompiler(ghidra: string, extension: string): void {
  const lib = join(extension, "lib");
  const sources = join(lib, "C6000-src.zip");
  const moduleJar = join(lib, "C6000.jar");
  requireRegularFiles(sources, moduleJar, join(extension, "LICENSE"), join(extension, "NOTICE.md"));
  for (const [archive, digest] of [
    [sources, SOURCE_ZIP_SHA256],
    [moduleJar, MODULE_JAR_SHA256],
  ] as const) {
    if (sha256File(archive) !== digest) {
      throw new Error(`unexpected ghidra-c6000 archive: ${basename(archive)}`);
    }
  }

  const compiler = "C6000PipelineCompiler";
  const member = `src/main/java/c6000/${compiler}.java`;
  const sourceBytes = readZipMember(sources, member);
  const patched = patchCompilerSource(sourceBytes);

  const javaHome = process.env.JAVA_HOME;
  if (!javaHome) throw new Error("JAVA_HOME must be set to compile C6000PipelineCompiler");
  const javac = join(javaHome, "bin", "javac");
  const classpath: string[] = [moduleJar];
  for (const category of ["Framework", "Features", "Processors"]) {
    classpath.push(...collectJars(join(ghidra, "Ghidra", category)));
  }

  const work = mkdtempSync(join(lib, ".c6000-patch-"));
  try {
    const javaFile = join(work, `${compiler}.java`);
    writeFileSync(javaFile, patched);
    const classesDir = join(work, "classes");
    const javacEnv: NodeJS.ProcessEnv = { ...process.env };
    delete javacEnv.JDK_JAVAC_OPTIONS;
    const compileResult = spawnSync(
      javac,
      [
        "--release",
        "25",
        "-encoding",
        "UTF-8",
        "-proc:none",
        "-classpath",
        classpath.join(delimiter),
        "-d",
        classesDir,
        javaFile,
      ],
      { env: javacEnv, stdio: "inherit" },
    );
    if (compileResult.error) throw compileResult.error;
    if (compileResult.status !== 0) {
      throw new Error(`javac failed with status ${compileResult.status ?? compileResult.signal}`);
    }

    const expected = new Set(
      listZipMembers(moduleJar).filter(
        name =>
          name === `c6000/${compiler}.class` ||
          (name.startsWith(`c6000/${compiler}$`) && name.endsWith(".class")),
      ),
    );
    const rebuilt = collectClassFiles(classesDir);
    const additions = new Set(
      [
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
      ].map(name => `c6000/${compiler}$${name}.class`),
    );

    const overlap = [...additions].some(name => expected.has(name));
    const combined = new Set([...expected, ...additions]);
    const exactMatch =
      expected.has(`c6000/${compiler}.class`) &&
      !overlap &&
      rebuilt.size === combined.size &&
      [...rebuilt.keys()].every(name => combined.has(name));
    if (!exactMatch) {
      throw new Error("rebuilt C6000 pipeline compiler class set does not match the module");
    }

    const stagedModule = join(work, basename(moduleJar));
    const stagedSources = join(work, basename(sources));
    replaceZipMembers(moduleJar, stagedModule, rebuilt);
    replaceZipMembers(sources, stagedSources, new Map([[member, patched]]));
    renameSync(stagedModule, moduleJar);
    renameSync(stagedSources, sources);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  for (const path of [moduleJar, sources]) {
    console.log(`C6000 packet compiler patch ${basename(path)} sha256:${sha256File(path)}`);
  }
}

export function readGhidraBuildFromMiseToml(miseTomlPath: string): string {
  const text = readFileSync(miseTomlPath, "utf8");
  const lines = text.split(/\r?\n/);
  let section = "";
  let inMultiline: "'''" | '"""' | null = null;
  let version: string | undefined;

  for (const rawLine of lines) {
    if (inMultiline !== null) {
      if (rawLine.includes(inMultiline)) inMultiline = null;
      continue;
    }
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const sectionMatch = /^\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (sectionMatch) {
      section = sectionMatch[1].trim();
      continue;
    }
    if (line.includes("'''")) {
      const first = line.indexOf("'''");
      if (line.indexOf("'''", first + 3) === -1) inMultiline = "'''";
      continue;
    }
    if (line.includes('"""')) {
      const first = line.indexOf('"""');
      if (line.indexOf('"""', first + 3) === -1) inMultiline = '"""';
      continue;
    }
    if (section === 'tools."http:ft891-ghidra"' || section === "tools.'http:ft891-ghidra'") {
      const kvMatch = /^version\s*=\s*"([^"]+)"\s*(?:#.*)?$/.exec(line);
      if (kvMatch) {
        if (version !== undefined) {
          throw new Error(`duplicate http:ft891-ghidra version in ${miseTomlPath}`);
        }
        version = kvMatch[1];
      }
    }
  }
  if (version === undefined) {
    throw new Error(`missing [tools."http:ft891-ghidra"] version in ${miseTomlPath}`);
  }
  return version;
}

export function install(
  options: {
    installPath?: string;
    miseTomlPath?: string;
  } = {},
): void {
  const rawInstallPath = options.installPath ?? process.env.MISE_TOOL_INSTALL_PATH;
  if (!rawInstallPath) {
    throw new Error("MISE_TOOL_INSTALL_PATH is not set");
  }
  const ghidra = realpathSync.native(rawInstallPath);
  const miseToml = options.miseTomlPath ?? join(resolve(import.meta.dirname, ".."), "mise.toml");
  const version = readGhidraBuildFromMiseToml(miseToml);
  if (
    version !== GHIDRA_BUILD ||
    basename(dirname(ghidra)) !== "http-ft891-ghidra" ||
    basename(ghidra) !== version
  ) {
    throw new Error("expected the dedicated mise Ghidra install for this patch");
  }

  const extension = join(ghidra, "Ghidra", "Extensions", "C6000");
  const languages = join(extension, "data", "languages");
  const source = join(languages, "c6000_manual.sinc");
  const output = join(languages, "c6000_le.sla");
  const spec = join(languages, "c6000_le.slaspec");
  const compiler = join(ghidra, "support", "sleigh");
  requireRegularFiles(source, spec, compiler, output);

  // Each loop encoding can match a compact header. SLEIGH then fails
  // resolving Cond instead of trying CPKT, even with primed packet context.
  const patched = patchManualSinc(readFileSync(source));
  writeFileSync(source, patched);
  // A successful launch alone must not leave us using the packaged decoder.
  unlinkSync(output);

  const tmp = mkdtempSync(join(tmpdir(), "ft891-sleigh-"));
  try {
    const sleighResult = spawnSync(compiler, [spec], {
      env: { ...process.env, XDG_CONFIG_HOME: tmp, XDG_CACHE_HOME: tmp },
      stdio: "inherit",
    });
    if (sleighResult.error) throw sleighResult.error;
    if (sleighResult.status !== 0) {
      throw new Error(`SLEIGH failed with status ${sleighResult.status ?? sleighResult.signal}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  const outStat = statSync(output, { throwIfNoEntry: false });
  if (!outStat?.isFile() || outStat.size === 0) {
    throw new Error("SLEIGH did not build c6000_le.sla");
  }
  patchPacketCompiler(ghidra, extension);
}

if (import.meta.main) {
  install();
}
