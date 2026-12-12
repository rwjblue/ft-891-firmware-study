// Apply a validated map and write address-keyed C, indexes and byte accounting.
// @category FT891Study
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

import ghidra.app.cmd.disassemble.DisassembleCommand;
import ghidra.app.cmd.function.CreateFunctionCmd;
import ghidra.app.decompiler.ClangTokenGroup;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileOptions;
import ghidra.app.script.GhidraScript;
import ghidra.framework.Application;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressRange;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.data.ArrayDataType;
import ghidra.program.model.data.ByteDataType;
import ghidra.program.model.data.StringDataInstance;
import ghidra.program.model.listing.Function;
import ghidra.program.model.pcode.PcodeOp;
import ghidra.program.model.symbol.SourceType;

public class ExportDecomp extends GhidraScript {
    private static final int MIN_ASCII_STRING = 4;
    private static final Set<String> TRUNCATION_HALTS = Set.of("halt_baddata", "halt_unimplemented");

    private record Row(Address address, int size, String kind, String name, String note) {}

    private record SymbolMatch(String name, String source) {}

    private record CallKey(long caller, long site, long callee) implements Comparable<CallKey> {
        @Override
        public int compareTo(CallKey o) {
            int c = Long.compare(caller, o.caller);
            if (c != 0) return c;
            c = Long.compare(site, o.site);
            return c != 0 ? c : Long.compare(callee, o.callee);
        }
    }

    private record DataRefKey(long function, long site, long address) implements Comparable<DataRefKey> {
        @Override
        public int compareTo(DataRefKey o) {
            int c = Long.compare(function, o.function);
            if (c != 0) return c;
            c = Long.compare(site, o.site);
            return c != 0 ? c : Long.compare(address, o.address);
        }
    }

    private static final class DataAccess {
        boolean read;
        boolean write;
        String region;

        String label() {
            if (read && write) return "read_write";
            if (write) return "write";
            return "read";
        }
    }

    private record StringEntry(long address, int size, String value) {}

    @Override
    protected void run() throws Exception {
        var positional = new ArrayList<String>();
        var configuredNoReturn = new LinkedHashSet<Address>();
        Path bytesReport = null;
        for (var arg : getScriptArgs()) {
            if (arg.startsWith("--non-returning=")) {
                parseAddresses(arg.substring("--non-returning=".length()), configuredNoReturn);
            } else if (arg.startsWith("--bytes-report=")) {
                bytesReport = Path.of(arg.substring("--bytes-report=".length()));
            } else {
                positional.add(arg);
            }
        }
        if (positional.size() == 2 && positional.get(0).equals("map")) {
            applyMap(readMap(Path.of(positional.get(1))));
            return;
        }
        if (!positional.isEmpty() && positional.get(0).equals("apply")) {
            if (positional.size() != 4 && positional.size() != 7) {
                throw new IllegalArgumentException(
                    "apply mode expects 4 or 7 positional arguments, got " + positional.size()
                );
            }
            var inlineDispatchers = new LinkedHashSet<Address>();
            if (positional.size() == 7) {
                parseAddresses(positional.get(4), inlineDispatchers);
                runScript("InlineH8sx.java", new String[] {
                    "recover", positional.get(4), positional.get(5), positional.get(2), positional.get(6)
                });
            }
            var allowedNoReturn = new LinkedHashSet<Address>(configuredNoReturn);
            allowedNoReturn.addAll(inlineDispatchers);
            if (currentProgram.getLanguageID().toString().startsWith("C6000:")) {
                runScript("C674xFlow.java", new String[] { positional.get(1) });
            }
            var rows = readMap(Path.of(positional.get(1)));
            enforceNoReturn(allowedNoReturn);
            nameFunctions(rows);
            Files.writeString(Path.of(positional.get(3)), "PASS\n");
            return;
        }
        var inlineDispatchers = new LinkedHashSet<Address>();
        if (positional.size() > 4) {
            parseAddresses(positional.get(4), inlineDispatchers);
            runScript("InlineH8sx.java", new String[] {
                "recover", positional.get(4), positional.get(5), positional.get(2), positional.get(6)
            });
        }
        var allowedNoReturn = new LinkedHashSet<Address>(configuredNoReturn);
        allowedNoReturn.addAll(inlineDispatchers);
        if (currentProgram.getLanguageID().toString().startsWith("C6000:")) {
            runScript("C674xFlow.java", new String[] { positional.get(0) });
        }

        var rows = readMap(Path.of(positional.get(0)));
        enforceNoReturn(allowedNoReturn);
        var named = nameFunctions(rows);
        var dir = Path.of(positional.get(1));
        writeNoReturn(dir, named, allowedNoReturn, inlineDispatchers);
        writeExport(dir, Integer.parseInt(positional.get(2)), named);
        var usedAndCode = writeByteAccounting(dir, rows, bytesReport);
        writeCalls(dir, named);
        var flashRefCounts = writeDataRefs(dir, rows, usedAndCode[2]);
        writeStrings(dir, rows, usedAndCode[0], usedAndCode[1], flashRefCounts);
        Files.writeString(Path.of(positional.get(3)), Application.getApplicationVersion() + "\n");
    }

    private void parseAddresses(String spec, Set<Address> out) {
        if (spec.isEmpty()) return;
        for (var token : spec.split(",")) {
            if (!token.isEmpty()) out.add(toAddr(Long.decode(token)));
        }
    }

    private List<Row> readMap(Path map) throws Exception {
        var rows = new ArrayList<Row>();
        for (String line : Files.readAllLines(map)) {
            if (line.isEmpty()) continue;
            var fields = line.split("\t", -1);
            String note = fields.length > 4 ? fields[4] : "";
            rows.add(new Row(toAddr(Long.decode(fields[0])),
                fields[1].isEmpty() ? 0 : Integer.parseInt(fields[1]), fields[2], fields[3], note));
        }
        return rows;
    }

    private void applyMap(List<Row> rows) throws Exception {
        var symbols = currentProgram.getSymbolTable();
        var global = currentProgram.getGlobalNamespace();
        // Label-only and free addresses must not accidentally name an auto-created
        // function at the same address (including aliases in erased flash).
        var landmarks = symbols.createNameSpace(global, "MapLabels", SourceType.USER_DEFINED);
        Address dataEnd = null;
        for (var row : rows) {
            monitor.checkCancelled();
            boolean landmark = row.kind().equals("label") || row.kind().equals("free");
            symbols.createLabel(row.address(), row.name(),
                landmark ? landmarks : global, SourceType.USER_DEFINED);
            // Top-level byte arrays protect the whole data range; nested rows
            // add names, not overlapping Ghidra data items.
            if (row.kind().equals("data") && row.size() > 0 &&
                (dataEnd == null || row.address().compareTo(dataEnd) > 0)) {
                var bytes = new ArrayDataType(ByteDataType.dataType, row.size(), 1);
                dataEnd = createData(row.address(), bytes).getMaxAddress();
            }
        }
    }

    private ghidra.program.model.mem.MemoryBlock primaryImageBlock() {
        ghidra.program.model.mem.MemoryBlock found = null;
        for (var block : currentProgram.getMemory().getBlocks()) {
            if (!block.isInitialized()) continue;
            if (found != null) {
                throw new IllegalStateException("Expected a single initialized image block");
            }
            found = block;
        }
        if (found == null) {
            throw new IllegalStateException("Missing initialized image block");
        }
        return found;
    }

    private void enforceNoReturn(Set<Address> allowedNoReturn) throws Exception {
        var rom = primaryImageBlock();
        var codeStart = rom.getStart().getOffset() == 0L ? toAddr(0x400) : rom.getStart();
        var romCode = new AddressSet(codeStart, rom.getEnd());
        var listing = currentProgram.getListing();
        var repairCallers = new TreeSet<Address>();

        for (var addr : allowedNoReturn) {
            var f = getFunctionAt(addr);
            if (f != null && !f.hasNoReturn()) f.setNoReturn(true);
        }

        // Undo any discovered or stale non-returning flags outside the settings allowlist.
        // Skip thunks whose ultimate target is allowed: clearing noReturn on a Ghidra
        // thunk clears it on the thunked target as well.
        var functions = currentProgram.getFunctionManager().getFunctions(true);
        while (functions.hasNext()) {
            monitor.checkCancelled();
            var f = functions.next();
            if (!f.hasNoReturn() || isAllowedNoReturn(f, allowedNoReturn)) continue;
            f.setNoReturn(false);
            for (var ref : currentProgram.getReferenceManager().getReferencesTo(f.getEntryPoint())) {
                if (!ref.getReferenceType().isCall()) continue;
                repairCallSite(ref.getFromAddress(), romCode, repairCallers);
            }
        }

        // Also clear any stray no-fallthrough override on a call to an allowed-to-return target.
        var insns = listing.getInstructions(romCode, true);
        while (insns.hasNext()) {
            monitor.checkCancelled();
            var insn = insns.next();
            if (!insn.getFlowType().isCall() || !insn.isFallThroughOverridden() ||
                insn.getFallThrough() != null) continue;
            boolean allowed = false;
            for (var ref : currentProgram.getReferenceManager().getReferencesFrom(insn.getAddress())) {
                if (!ref.getReferenceType().isCall()) continue;
                var target = getFunctionAt(ref.getToAddress());
                if (allowedNoReturn.contains(ref.getToAddress()) ||
                    (target != null && isAllowedNoReturn(target, allowedNoReturn))) {
                    allowed = true;
                    break;
                }
            }
            if (!allowed) repairCallSite(insn.getAddress(), romCode, repairCallers);
        }

        for (var callerAddr : repairCallers) {
            monitor.checkCancelled();
            var caller = getFunctionAt(callerAddr);
            if (caller != null) CreateFunctionCmd.fixupFunctionBody(currentProgram, caller, monitor);
        }
    }

    private void repairCallSite(Address site, AddressSet romCode, Set<Address> repairCallers) {
        var insn = getInstructionAt(site);
        if (insn == null) return;
        if (insn.isFallThroughOverridden() && insn.getFallThrough() == null) {
            insn.clearFallThroughOverride();
        }
        var after = insn.getMaxAddress().next();
        if (after != null && romCode.contains(after) &&
            getInstructionContaining(after) == null &&
            currentProgram.getListing().getDefinedDataContaining(after) == null) {
            new DisassembleCommand(after, romCode, true).applyTo(currentProgram, monitor);
        }
        var caller = getFunctionContaining(site);
        if (caller != null) repairCallers.add(caller.getEntryPoint());
    }

    private boolean isAllowedNoReturn(Function f, Set<Address> allowedNoReturn) {
        if (allowedNoReturn.contains(f.getEntryPoint())) return true;
        if (f.isThunk()) {
            var target = f.getThunkedFunction(true);
            return target != null && allowedNoReturn.contains(target.getEntryPoint());
        }
        return false;
    }

    private Map<Address, Row> nameFunctions(List<Row> rows) throws Exception {
        var named = new HashMap<Address, Row>();
        for (var row : rows) {
            monitor.checkCancelled();
            var address = row.address();
            if (!row.kind().equals("code") || named.containsKey(address)) continue;
            var f = getFunctionAt(address);
            var insn = getInstructionContaining(address);
            if (f == null && getFunctionContaining(address) == null &&
                (insn == null || address.equals(insn.getAddress())) &&
                currentProgram.getListing().getDefinedDataContaining(address) == null) {
                if (getInstructionAt(address) == null) disassemble(address);
                if (getInstructionAt(address) != null) f = createFunction(address, null);
            }
            // An interior call site or branch destination remains a label.
            if (f != null) {
                f.setName(row.name(), SourceType.USER_DEFINED);
                named.put(address, row);
            }
        }
        return named;
    }

    private void writeNoReturn(
        Path dir,
        Map<Address, Row> named,
        Set<Address> allowedNoReturn,
        Set<Address> inlineDispatchers
    ) throws Exception {
        try (var out = Files.newBufferedWriter(dir.resolve("noreturn.tsv"))) {
            out.write("address\tname\tname_source\treason\n");
            var functions = currentProgram.getFunctionManager().getFunctions(true);
            while (functions.hasNext()) {
                monitor.checkCancelled();
                var f = functions.next();
                if (!f.hasNoReturn()) continue;
                var entry = f.getEntryPoint();
                String reason;
                if (inlineDispatchers.contains(entry)) {
                    reason = "inline_dispatcher";
                } else if (allowedNoReturn.contains(entry)) {
                    reason = "settings";
                } else if (f.isThunk() && f.getThunkedFunction(true) != null &&
                    allowedNoReturn.contains(f.getThunkedFunction(true).getEntryPoint())) {
                    reason = "thunk:" + hex(f.getThunkedFunction(true).getEntryPoint().getOffset());
                } else {
                    throw new IllegalStateException("Unexpected non-returning function at " + entry);
                }
                out.write(String.join("\t",
                    hex(entry.getOffset()),
                    f.getName(),
                    named.containsKey(entry) ? "map" : "ghidra",
                    reason) + "\n");
            }
        }
    }

    // Ghidra links artificial halts to RETURN ops at the stopped PC. Missing
    // location metadata must not change the partial C or its truncated status.
    private static Map<Address, String> truncationSites(ClangTokenGroup markup) {
        var sites = new TreeMap<Address, String>();
        if (markup == null) return sites;
        var tokens = markup.tokenIterator(true);
        while (tokens.hasNext()) {
            var token = tokens.next();
            if (token.getText() == null || !TRUNCATION_HALTS.contains(token.getText())) continue;
            var op = token.getPcodeOp();
            if (op != null && op.getOpcode() == PcodeOp.RETURN) {
                var seq = op.getSeqnum();
                if (seq == null) continue;
                var target = seq.getTarget();
                if (target != null && !target.equals(Address.NO_ADDRESS)) {
                    sites.put(target, token.getText());
                }
            }
        }
        return sites;
    }

    private void writeExport(Path dir, int timeout, Map<Address, Row> named) throws Exception {
        var decompiler = new DecompInterface();
        decompiler.setOptions(new DecompileOptions());
        try (var index = Files.newBufferedWriter(dir.resolve("functions.tsv"));
             var truncations = Files.newBufferedWriter(dir.resolve("truncations.tsv"))) {
            if (!decompiler.openProgram(currentProgram)) {
                throw new IllegalStateException("Could not start the native decompiler");
            }
            index.write("address\tsize\tname\tname_source\tcallers\tstatus\tfile\n");
            truncations.write("function\tsite\tkind\n");
            var functions = currentProgram.getFunctionManager().getFunctions(true);
            while (functions.hasNext()) {
                monitor.checkCancelled();
                var f = functions.next();
                long offset = f.getEntryPoint().getOffset();
                String address = hex(offset);
                String file = String.format(Locale.ROOT, "0x%02x/%s.c", offset >>> 16, address);
                var result = decompiler.decompileFunction(f, timeout, monitor);
                monitor.checkCancelled();
                var decompiled = result.getDecompiledFunction();
                String status = result.isTimedOut() ? "timeout" : decompiled == null ? "failed" : "ok";
                var body = status.equals("ok") ? decompiled.getC() :
                    "/* Decompilation " + status + " at " + address + ". */\n";
                if (status.equals("ok") && TRUNCATION_HALTS.stream().anyMatch(halt -> body.contains(halt + "("))) {
                    status = "truncated";
                    for (var site : truncationSites(result.getCCodeMarkup()).entrySet()) {
                        truncations.write(String.join("\t",
                            address, hex(site.getKey().getOffset()), site.getValue()) + "\n");
                    }
                }
                var row = named.get(f.getEntryPoint());
                String header = "";
                if (row != null && !row.note().isEmpty()) {
                    var safe = row.note().replace("*/", "* /").replace('\r', ' ').replace('\n', ' ').trim();
                    if (!safe.isEmpty()) header = "/* Map note: " + safe + " */\n\n";
                }
                var destination = dir.resolve(file);
                Files.createDirectories(destination.getParent());
                Files.writeString(destination, header + body);
                index.write(String.join("\t", address, Long.toString(f.getBody().getNumAddresses()),
                    f.getName(), row != null ? "map" : "ghidra",
                    Integer.toString(f.getCallingFunctions(monitor).size()), status, file) + "\n");
            }
        } finally {
            decompiler.dispose();
        }
    }

    private AddressSet[] writeByteAccounting(Path dir, List<Row> rows, Path bytesReport) throws Exception {
        var rom = primaryImageBlock();
        var romSet = new AddressSet(rom.getStart(), rom.getEnd());
        var freeSet = new AddressSet();
        for (var row : rows) {
            if (row.kind().equals("free") && row.size() > 0) {
                var end = row.address().add(row.size() - 1L);
                freeSet.add(row.address(), end);
            }
        }
        freeSet = freeSet.intersect(romSet);
        var usedSet = romSet.subtract(freeSet);

        var funcSet = new AddressSet();
        var functions = currentProgram.getFunctionManager().getFunctions(true);
        while (functions.hasNext()) {
            monitor.checkCancelled();
            funcSet.add(functions.next().getBody());
        }
        funcSet = funcSet.intersect(usedSet);

        var listing = currentProgram.getListing();
        var insnSet = new AddressSet();
        var insns = listing.getInstructions(usedSet, true);
        while (insns.hasNext()) {
            monitor.checkCancelled();
            var insn = insns.next();
            insnSet.add(insn.getMinAddress(), insn.getMaxAddress());
        }
        var otherCodeSet = insnSet.subtract(funcSet);

        var dataSet = new AddressSet();
        var dataIter = listing.getDefinedData(usedSet, true);
        while (dataIter.hasNext()) {
            monitor.checkCancelled();
            var item = dataIter.next();
            dataSet.add(item.getMinAddress(), item.getMaxAddress());
        }
        dataSet = dataSet.intersect(usedSet).subtract(funcSet).subtract(otherCodeSet);

        var undefinedSet = usedSet.subtract(funcSet).subtract(otherCodeSet).subtract(dataSet);
        try (var out = Files.newBufferedWriter(dir.resolve("undefined.tsv"))) {
            out.write("address\tend\tsize\n");
            for (AddressRange range : undefinedSet.getAddressRanges(true)) {
                monitor.checkCancelled();
                long start = range.getMinAddress().getOffset();
                long size = range.getLength();
                out.write(String.join("\t", hex(start), hex(start + size), Long.toString(size)) + "\n");
            }
        }

        if (bytesReport != null) {
            Files.writeString(bytesReport, String.format(Locale.ROOT,
                "defined_data = %d%nfree = %d%nfunctions = %d%nother_code = %d%ntotal = %d%nundefined = %d%nused = %d%n",
                dataSet.getNumAddresses(),
                freeSet.getNumAddresses(),
                funcSet.getNumAddresses(),
                otherCodeSet.getNumAddresses(),
                romSet.getNumAddresses(),
                undefinedSet.getNumAddresses(),
                usedSet.getNumAddresses()));
        }
        return new AddressSet[] {usedSet, insnSet, freeSet};
    }

    private void writeCalls(Path dir, Map<Address, Row> named) throws Exception {
        var listing = currentProgram.getListing();
        var refs = currentProgram.getReferenceManager();
        var symbols = currentProgram.getSymbolTable();
        var calls = new TreeMap<CallKey, String[]>();

        var functions = currentProgram.getFunctionManager().getFunctions(true);
        while (functions.hasNext()) {
            monitor.checkCancelled();
            var caller = functions.next();
            long callerOff = caller.getEntryPoint().getOffset();
            var insns = listing.getInstructions(caller.getBody(), true);
            while (insns.hasNext()) {
                var insn = insns.next();
                long siteOff = insn.getAddress().getOffset();
                for (var ref : refs.getReferencesFrom(insn.getAddress())) {
                    if (!ref.isMemoryReference()) continue;
                    var rt = ref.getReferenceType();
                    var to = ref.getToAddress();
                    if (!to.isMemoryAddress()) continue;
                    var callee = getFunctionAt(to);
                    boolean isCall = rt.isCall();
                    boolean isTailJump = rt.isJump() && callee != null && !to.equals(caller.getEntryPoint());
                    if (!isCall && !isTailJump) continue;
                    String calleeName;
                    if (callee != null) {
                        calleeName = callee.getName();
                    } else {
                        var sym = symbols.getPrimarySymbol(to);
                        calleeName = sym != null ? sym.getName() : hex(to.getOffset());
                    }
                    String calleeSource = named.containsKey(to) ? "map" : "ghidra";
                    calls.putIfAbsent(new CallKey(callerOff, siteOff, to.getOffset()),
                        new String[] {caller.getName(), calleeName, calleeSource});
                }
            }
        }

        try (var out = Files.newBufferedWriter(dir.resolve("calls.tsv"))) {
            out.write("caller\tsite\tcallee\tcaller_name\tcallee_name\tcallee_source\n");
            for (var entry : calls.entrySet()) {
                var k = entry.getKey();
                var v = entry.getValue();
                out.write(String.join("\t",
                    hex(k.caller()), hex(k.site()), hex(k.callee()), v[0], v[1], v[2]) + "\n");
            }
        }
    }

    private Map<Long, Integer> writeDataRefs(Path dir, List<Row> rows, AddressSet freeSet) throws Exception {
        var listing = currentProgram.getListing();
        var memory = currentProgram.getMemory();
        var rom = primaryImageBlock();
        var refs = currentProgram.getReferenceManager();
        var dataRefs = new TreeMap<DataRefKey, DataAccess>();
        var flashRefCounts = new HashMap<Long, Integer>();

        var functions = currentProgram.getFunctionManager().getFunctions(true);
        while (functions.hasNext()) {
            monitor.checkCancelled();
            var f = functions.next();
            long funcOff = f.getEntryPoint().getOffset();
            var insns = listing.getInstructions(f.getBody(), true);
            while (insns.hasNext()) {
                var insn = insns.next();
                long siteOff = insn.getAddress().getOffset();
                for (var ref : refs.getReferencesFrom(insn.getAddress())) {
                    if (!ref.isMemoryReference()) continue;
                    var rt = ref.getReferenceType();
                    if (rt.isFlow()) continue;
                    recordDataRef(dataRefs, memory, rom, freeSet, listing, funcOff, siteOff,
                        ref.getToAddress(), rt.isRead() || (!rt.isWrite() && rt.isData()), rt.isWrite());
                }
                // H8SX absolute stores (such as mov.b Rs,@aa:32) carry direct RAM
                // varnodes in pcode even when the reference analyzer attaches no ref.
                for (var op : insn.getPcode()) {
                    int opcode = op.getOpcode();
                    if (opcode == PcodeOp.BRANCH || opcode == PcodeOp.CBRANCH || opcode == PcodeOp.CALL) {
                        continue;
                    }
                    var out = op.getOutput();
                    if (out != null && out.isAddress()) {
                        recordDataRef(dataRefs, memory, rom, freeSet, listing, funcOff, siteOff,
                            out.getAddress(), false, true);
                    }
                    for (var in : op.getInputs()) {
                        if (in != null && in.isAddress()) {
                            recordDataRef(dataRefs, memory, rom, freeSet, listing, funcOff, siteOff,
                                in.getAddress(), true, false);
                        }
                    }
                }
            }
        }

        try (var out = Files.newBufferedWriter(dir.resolve("data-refs.tsv"))) {
            out.write("function\tsite\taddress\taccess\tregion\tname\tname_source\n");
            for (var entry : dataRefs.entrySet()) {
                var k = entry.getKey();
                var acc = entry.getValue();
                if (acc.region.equals("flash")) {
                    flashRefCounts.merge(k.address(), 1, Integer::sum);
                }
                var match = resolveDataSymbol(rows, k.address(), acc.region);
                out.write(String.join("\t",
                    hex(k.function()), hex(k.site()), hex(k.address()),
                    acc.label(), acc.region, match.name(), match.source()) + "\n");
            }
        }
        return flashRefCounts;
    }

    private void recordDataRef(
        Map<DataRefKey, DataAccess> dataRefs,
        ghidra.program.model.mem.Memory memory,
        ghidra.program.model.mem.MemoryBlock rom,
        AddressSet freeSet,
        ghidra.program.model.listing.Listing listing,
        long funcOff,
        long siteOff,
        Address to,
        boolean read,
        boolean write
    ) {
        if (to == null || !to.isMemoryAddress()) return;
        var block = memory.getBlock(to);
        if (block == null) return;
        String region;
        if (block.equals(rom)) {
            if (listing.getInstructionContaining(to) != null) return;
            region = (block.isWrite() && freeSet.contains(to)) ? "ram" : "flash";
        } else if (block.isVolatile()) {
            region = "io";
        } else {
            region = "ram";
        }
        var key = new DataRefKey(funcOff, siteOff, to.getOffset());
        var acc = dataRefs.computeIfAbsent(key, ignored -> {
            var a = new DataAccess();
            a.region = region;
            return a;
        });
        if (read) acc.read = true;
        if (write) acc.write = true;
    }

    private void writeStrings(
        Path dir,
        List<Row> rows,
        AddressSet usedSet,
        AddressSet insnSet,
        Map<Long, Integer> flashRefCounts
    ) throws Exception {
        var listing = currentProgram.getListing();
        var memory = currentProgram.getMemory();
        var nonCodeUsed = usedSet.subtract(insnSet);
        var covered = new AddressSet();
        var found = new ArrayList<StringEntry>();

        // 1. Defined Ghidra string data inside used flash.
        var dataIter = listing.getDefinedData(nonCodeUsed, true);
        while (dataIter.hasNext()) {
            monitor.checkCancelled();
            var data = dataIter.next();
            if (!StringDataInstance.isString(data)) continue;
            var sdi = StringDataInstance.getStringDataInstance(data);
            var value = sdi.getStringValue();
            if (value == null || value.isEmpty()) continue;
            int length = data.getLength();
            if (length <= 0) continue;
            found.add(new StringEntry(data.getMinAddress().getOffset(), length, value));
            covered.add(data.getMinAddress(), data.getMaxAddress());
        }

        // 2. Printable ASCII runs in remaining non-code used flash (including raw byte arrays).
        var scanSet = nonCodeUsed.subtract(covered);
        for (AddressRange range : scanSet.getAddressRanges(true)) {
            monitor.checkCancelled();
            long base = range.getMinAddress().getOffset();
            int len = (int)range.getLength();
            byte[] buf = new byte[len];
            memory.getBytes(range.getMinAddress(), buf);
            int start = -1;
            for (int i = 0; i <= len; ++i) {
                boolean printable = i < len && (buf[i] & 0xff) >= 0x20 && (buf[i] & 0xff) <= 0x7e;
                if (printable) {
                    if (start < 0) start = i;
                } else if (start >= 0) {
                    int runLen = i - start;
                    if (runLen >= MIN_ASCII_STRING) {
                        var value = new String(buf, start, runLen, StandardCharsets.US_ASCII);
                        found.add(new StringEntry(base + start, runLen, value));
                    }
                    start = -1;
                }
            }
        }

        found.sort(Comparator.comparingLong(StringEntry::address));
        try (var out = Files.newBufferedWriter(dir.resolve("strings.tsv"))) {
            out.write("address\tsize\trefs\tname\tname_source\tvalue\n");
            for (var s : found) {
                int refCount = 0;
                for (long p = s.address(); p < s.address() + s.size(); ++p) {
                    refCount += flashRefCounts.getOrDefault(p, 0);
                }
                var match = resolveDataSymbol(rows, s.address(), "flash");
                out.write(String.join("\t",
                    hex(s.address()),
                    Integer.toString(s.size()),
                    Integer.toString(refCount),
                    match.name(),
                    match.source(),
                    escapeTsv(s.value())) + "\n");
            }
        }
    }

    private SymbolMatch resolveDataSymbol(List<Row> rows, long address, String region) {
        Row exactPrimary = null;
        Row exactLabel = null;
        Row enclosing = null;
        for (var row : rows) {
            if (row.kind().equals("free")) continue;
            boolean primaryKind = switch (region) {
                case "ram" -> row.kind().equals("ram");
                case "io" -> row.kind().equals("io");
                case "flash" -> row.kind().equals("data");
                default -> false;
            };
            boolean labelKind = (region.equals("flash") || region.equals("ram")) &&
                row.kind().equals("label");
            if (!primaryKind && !labelKind) continue;

            long start = row.address().getOffset();
            if (start == address) {
                if (primaryKind) {
                    if (exactPrimary == null || (row.size() > 0 &&
                        (exactPrimary.size() == 0 || row.size() < exactPrimary.size()))) {
                        exactPrimary = row;
                    }
                } else if (exactLabel == null) {
                    exactLabel = row;
                }
            } else if ((primaryKind || (region.equals("ram") && labelKind)) &&
                row.size() > 0 && start < address && address < start + row.size()) {
                if (enclosing == null || row.size() < enclosing.size()) {
                    enclosing = row;
                }
            }
        }
        if (exactPrimary != null) return new SymbolMatch(exactPrimary.name(), "map");
        if (exactLabel != null) return new SymbolMatch(exactLabel.name(), "map");
        if (enclosing != null) return new SymbolMatch(enclosing.name(), "map");
        return new SymbolMatch("", "unnamed");
    }

    private static String escapeTsv(String value) {
        var sb = new StringBuilder(value.length());
        for (int i = 0; i < value.length(); ++i) {
            char c = value.charAt(i);
            switch (c) {
                case '\\' -> sb.append("\\\\");
                case '\t' -> sb.append("\\t");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                default -> {
                    if (c < 0x20 || c == 0x7f) {
                        sb.append(String.format(Locale.ROOT, "\\x%02x", (int)c));
                    } else {
                        sb.append(c);
                    }
                }
            }
        }
        return sb.toString();
    }

    private static String hex(long offset) {
        return offset > 0xffffffL
            ? String.format(Locale.ROOT, "0x%08x", offset)
            : String.format(Locale.ROOT, "0x%06x", offset);
    }
}
