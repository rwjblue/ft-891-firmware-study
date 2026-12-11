// Recover code reached by checked H8SX calls with inline absolute-address tables.
// @category FT891Study
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

import ghidra.app.cmd.disassemble.DisassembleCommand;
import ghidra.app.cmd.function.CreateFunctionCmd;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileOptions;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.script.GhidraScript;
import ghidra.app.util.PseudoDisassembler;
import ghidra.program.database.SpecExtension;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.data.ArrayDataType;
import ghidra.program.model.data.DWordDataType;
import ghidra.program.model.data.UnsignedShortDataType;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.pcode.JumpTable;
import ghidra.program.model.symbol.RefType;
import ghidra.program.model.symbol.SourceType;

public class InlineH8sx extends GhidraScript {
    private static final String FIXUP = "ft891_inline_dispatch";
    private static final int CALL_BYTES = 4;
    private static final int HEADER_BYTES = 2;
    private static final int ENTRY_BYTES = 4;
    private static final int INDEX_VALUES = 256;

    private record Site(Address call, Address header, Address end, List<Address> slots) {
        List<Address> targets() { return List.copyOf(new LinkedHashSet<>(slots)); }
    }

    private AddressSet tables;
    private AddressSet code;

    @Override protected void run() throws Exception {
        var args = getScriptArgs();
        var dispatchers = new ArrayList<Address>();
        for (var token : args[1].split(",")) dispatchers.add(toAddr(Long.decode(token)));
        check(dispatchers.size() <= 2, "Expected byte and optional word dispatcher");
        var sites = scan(dispatchers, Integer.parseInt(args[2]));
        if (args[0].equals("protect")) {
            protect(sites, dispatchers, args[3]);
        } else if (args[0].equals("recover")) {
            recover(sites, Integer.parseInt(args[3]), Path.of(args[4]));
        } else {
            throw new IllegalArgumentException("Unknown inline table step");
        }
    }

    private List<Site> scan(List<Address> dispatchers, int expected) throws Exception {
        var memory = currentProgram.getMemory();
        var rom = memory.getBlock(dispatchers.getFirst());
        var first = currentProgram.getImageBase().add(0x400); // after the vectors
        check(rom != null && rom.isInitialized() && rom.contains(first) &&
            memory.isBigEndian() && rom.getEnd().getOffset() <= 0xffffffL,
            "Expected initialized H8SX ROM");
        var stockCode = new AddressSet(first, rom.getEnd());
        var jsrs = new ArrayList<Integer>();
        for (var dispatcher : dispatchers) {
            check(stockCode.contains(dispatcher), "Dispatcher outside ROM");
            jsrs.add(0x5e000000 | (int)dispatcher.getOffset());
        }
        var sites = new ArrayList<Site>();
        tables = new AddressSet();
        for (long offset = first.getOffset(); offset + CALL_BYTES - 1 <= rom.getEnd().getOffset(); offset += 2) {
            monitor.checkCancelled();
            var call = toAddr(offset);
            int variant = jsrs.indexOf(memory.getInt(call));
            if (variant < 0) continue;
            var header = call.add(CALL_BYTES);
            check(rom.contains(header.add(HEADER_BYTES - 1)), "Truncated table at " + call);
            int count = Short.toUnsignedInt(memory.getShort(header)) + 1;
            var end = header.add(HEADER_BYTES + ENTRY_BYTES * (long)count);
            check((variant == 1 || count <= INDEX_VALUES) && rom.contains(end.previous()), "Invalid table size at " + call);
            check(!tables.intersects(call, end.previous()), "Overlapping tables at " + call);
            var slots = new ArrayList<Address>();
            for (int i = 0; i < count; ++i) {
                long target = Integer.toUnsignedLong(memory.getInt(header.add(HEADER_BYTES + ENTRY_BYTES * (long)i)));
                var address = toAddr(target);
                check((target & 1) == 0 && stockCode.contains(address), "Invalid handler at " + call);
                slots.add(address);
            }
            sites.add(new Site(call, header, end, slots));
            tables.add(header, end.previous());
        }
        check(sites.size() == expected, "Expected " + expected + " inline calls, found " + sites.size());
        for (var dispatcher : dispatchers) check(!tables.contains(dispatcher), "Dispatcher points into an inline table");
        for (var site : sites) {
            check(!tables.contains(site.call()), "Inline call inside another table: " + site.call());
            for (var target : site.targets()) check(!tables.contains(target), "Handler inside table: " + target);
        }
        code = stockCode.subtract(tables);
        return sites;
    }

    private void protect(List<Site> sites, List<Address> dispatchers, String outOfRange) throws Exception {
        for (var site : sites) {
            // Deliberately use integers, not pointer-typed data. The verified
            // computed edges below are not evidence of standalone functions.
            createData(site.header(), UnsignedShortDataType.dataType);
            createData(site.header().add(HEADER_BYTES),
                new ArrayDataType(DWordDataType.dataType, site.slots().size(), ENTRY_BYTES));
        }
        // Seed the shared word entry first so the byte prefix cannot absorb it.
        for (int i = dispatchers.size() - 1; i >= 0; --i) {
            var dispatcher = dispatchers.get(i);
            String name = i == 0 ? FIXUP : FIXUP + "_u16";
            disassembleAt(dispatcher, true);
            var function = getFunctionAt(dispatcher);
            if (function == null) function = createFunction(dispatcher, null);
            check(function != null, "Cannot seed dispatcher at " + dispatcher);
            function.setNoReturn(true); // neither path returns to the table bytes
            new SpecExtension(currentProgram).addReplaceCompilerSpecExtension(fixup(outOfRange, name, i == 1), monitor);
            function.setCallFixup(name);
        }
        for (var site : sites) addEdges(site);
        for (var target : allTargets(sites)) disassembleAt(target, true);
    }

    private String fixup(String outOfRange, String name, boolean wide) {
        String bounds = switch (outOfRange) {
            case "return-to-parent" -> """
                r2 = last - selector;
                if (selector <= last) goto <dispatch>;
                r0 = selector;
                local parent:4 = *:4 er7;
                er7 = er7 + 4;
                return [parent];
                <dispatch>
                """;
            case "last-entry" -> """
                if (selector <= last) goto <dispatch>;
                selector = last;
                <dispatch>
                """;
            default -> throw new IllegalArgumentException("Unknown out-of-range behavior");
        };
        return """
            <callfixup name="%s">
              <pcode><body><![CDATA[
                local table:4 = *:4 er7;
                er7 = er7 + 4;
                er1 = table;
                local selector:2 = %s;
                local last:2 = *:2 table;
            """.formatted(name, wide ? "r0" : "zext(r0l)") + bounds + """
                er0 = zext(selector) * 4;
                er1 = *:4 (table + 2 + er0);
                goto [er1];
              ]]></body></pcode>
            </callfixup>
            """;
    }

    private void addEdges(Site site) throws Exception {
        var call = disassembleAt(site.call(), false);
        check(call != null && call.getFlowType().isCall() && call.getLength() == CALL_BYTES,
            "Missing inline call at " + site.call());
        call.setFallThrough(null);
        var refs = currentProgram.getReferenceManager();
        for (var target : site.targets()) {
            refs.addMemoryReference(site.call(), target, RefType.COMPUTED_JUMP, SourceType.ANALYSIS, -1);
        }
        for (int i = 0; i < site.slots().size(); ++i) {
            var word = site.header().add(HEADER_BYTES + ENTRY_BYTES * (long)i);
            refs.addMemoryReference(word, site.slots().get(i), RefType.DATA, SourceType.ANALYSIS, 0);
        }
    }

    private Set<Address> allTargets(List<Site> sites) {
        var targets = new TreeSet<Address>();
        for (var site : sites) targets.addAll(site.slots());
        return targets;
    }

    private Instruction disassembleAt(Address address, boolean flow) {
        if (getInstructionAt(address) == null) {
            new DisassembleCommand(address, code, flow).applyTo(currentProgram, monitor);
        }
        return getInstructionAt(address);
    }

    private void recoverInstruction(Address target) throws Exception {
        if (disassembleAt(target, true) != null) return;

        // Auto-analysis can type an operand as data when it missed the
        // instruction enclosing it. Replace only inferred data at a verified
        // handler, never one of our inline tables or a named map data item.
        var listing = currentProgram.getListing();
        var instruction = new PseudoDisassembler(currentProgram).disassemble(target);
        check(instruction != null && code.contains(target, instruction.getMaxAddress()),
            "Cannot decode handler at " + target);
        for (var p = target; p.compareTo(instruction.getMaxAddress()) <= 0; p = p.next()) {
            var data = listing.getDefinedDataContaining(p);
            if (data == null) continue;
            check(!tables.intersects(data.getMinAddress(), data.getMaxAddress()) &&
                !Arrays.stream(currentProgram.getSymbolTable().getSymbols(data.getMinAddress()))
                    .anyMatch(s -> s.getSource() == SourceType.USER_DEFINED), "Handler overlaps protected data at " + target);
            listing.clearCodeUnits(data.getMinAddress(), data.getMaxAddress(), false);
        }
        check(disassembleAt(target, true) != null, "Missing handler instruction at " + target);
    }

    private void recover(List<Site> sites, int timeout, Path report) throws Exception {
        var targets = allTargets(sites);
        for (var target : targets) recoverInstruction(target);
        for (var site : sites) addEdges(site);
        for (var site : sites) {
            if (getFunctionContaining(site.call()) == null) createFunction(site.call(), null);
            check(getFunctionContaining(site.call()) != null, "No export owner for call at " + site.call());
        }
        for (var entry : byOwner(sites).keySet()) {
            CreateFunctionCmd.fixupFunctionBody(currentProgram, getFunctionAt(entry), monitor);
        }
        for (var target : targets) {
            if (getFunctionContaining(target) == null) createFunction(target, null);
            check(getFunctionContaining(target) != null, "No export owner for handler " + target);
        }
        for (var site : sites) {
            var owner = getFunctionContaining(site.call());
            check(owner != null, "Caller body lost " + site.call());
            if (site.slots().contains(site.end()) && !owner.getBody().contains(site.end())) {
                check(getFunctionAt(site.end()) != null && hasCallTo(site.end()),
                    "Adjacent handler lost from caller at " + site.call());
            }
            var listing = currentProgram.getListing();
            check(listing.getInstructionContaining(site.header()) == null &&
                !listing.getInstructions(new AddressSet(site.header(), site.end().previous()), true).hasNext(),
                "Instructions in inline table at " + site.header());
        }
        int switches = verifySwitches(byOwner(sites), timeout);
        Files.writeString(report, "inline_call_sites = " + sites.size() + "\n" +
            "inline_handler_entries = " + targets.size() + "\ninline_switch_sites = " + switches + "\n");
    }

    private TreeMap<Address, List<Site>> byOwner(List<Site> sites) {
        var owners = new TreeMap<Address, List<Site>>();
        for (var site : sites) {
            var entry = getFunctionContaining(site.call()).getEntryPoint();
            owners.computeIfAbsent(entry, x -> new ArrayList<>()).add(site);
        }
        return owners;
    }

    private boolean hasCallTo(Address address) {
        var refs = currentProgram.getReferenceManager().getReferencesTo(address);
        while (refs.hasNext()) if (refs.next().getReferenceType().isCall()) return true;
        return false;
    }

    private int verifySwitches(TreeMap<Address, List<Site>> byOwner, int timeout) throws Exception {
        int found = 0;
        var decompiler = new DecompInterface();
        decompiler.setOptions(new DecompileOptions());
        try {
            check(decompiler.openProgram(currentProgram), "Cannot verify inline table fixup");
            for (var entry : byOwner.keySet()) {
                var caller = getFunctionAt(entry);
                var sites = byOwner.get(entry);
                var result = decompiler.decompileFunction(caller, timeout, monitor);
                check(!result.isTimedOut(), "Inline switch verification timed out at " + entry);
                boolean overridden = false;
                for (var site : sites) {
                    var targets = site.targets();
                    if (targets.size() > 1 && !covers(result, site)) {
                        new JumpTable(site.call(), new ArrayList<>(targets), true, 0).writeOverride(caller);
                        overridden = true;
                    }
                }
                if (overridden) {
                    decompiler.flushCache();
                    result = decompiler.decompileFunction(caller, timeout, monitor);
                    check(!result.isTimedOut(), "Inline switch override verification timed out at " + entry);
                }
                for (var site : sites) if (covers(result, site)) found++;
                monitor.checkCancelled();
            }
            return found;
        } finally {
            decompiler.dispose();
        }
    }

    private boolean covers(DecompileResults result, Site site) {
        var high = result.getHighFunction();
        if (high == null) return false;
        for (var table : high.getJumpTables()) {
            if (site.call().equals(table.getSwitchAddress()) &&
                new HashSet<>(List.of(table.getCases())).equals(new HashSet<>(site.slots()))) return true;
        }
        return false;
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new IllegalStateException(message);
    }
}
