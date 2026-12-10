// Prepare a base-zero H8SX/1653 binary before Ghidra auto-analysis.
// @category FT891Study
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;

import ghidra.app.cmd.disassemble.DisassembleCommand;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.data.AbstractIntegerDataType;
import ghidra.program.model.data.PointerTypedefBuilder;

public class SetupH8sx extends GhidraScript {
    private static final int VECTOR_BYTES = 4;
    private static final int TABLE_BYTES = 256 * VECTOR_BYTES;
    private static final String[] DISABLED_ANALYZERS = {
        "Non-Returning Functions - Discovered",
        "Non-Returning Functions - Known",
    };

    @Override
    protected void run() throws Exception {
        var image = currentProgram.getMemory().getBlock(toAddr(0));
        if (!currentProgram.getLanguageID().toString().equals("h8sx:BE:32:advanced") ||
            !currentProgram.getImageBase().equals(toAddr(0)) || image == null ||
            !image.isInitialized() || !image.contains(toAddr(TABLE_BYTES - 1))) {
            throw new IllegalStateException("Expected a base-zero H8SX image with a full vector table");
        }
        image.setPermissions(true, false, true);

        // Only functions explicitly listed in board settings may be non-returning.
        var analysisOptions = getCurrentAnalysisOptionsAndValues(currentProgram);
        for (var analyzer : DISABLED_ANALYZERS) {
            if (analysisOptions.containsKey(analyzer)) {
                setAnalysisOption(currentProgram, analyzer, "false");
            }
        }

        // H8SX/1653 Group Hardware Manual §3.4.1, Figure 3.1 (2), modes 6/7.
        map("RAM", 0xff2000, 0xffbfff, false);
        map("IO", 0xffea00, 0xfffeff, true);
        map("IO_HIGH", 0xffff20, 0xffffff, true);

        var positional = new ArrayList<String>();
        var configuredNoReturn = new LinkedHashSet<Address>();
        for (var arg : getScriptArgs()) {
            if (arg.startsWith("--non-returning=")) {
                parseAddresses(arg.substring("--non-returning=".length()), configuredNoReturn);
            } else {
                positional.add(arg);
            }
        }
        if (positional.size() > 1) {
            runScript("ExportDecomp.java", new String[] {"map", positional.get(1)});
            typeRegisters(Path.of(positional.get(1)));
            // Keep the table's map label, but replace any generic map data in
            // this range with the CPU's individual vector pointers.
            currentProgram.getListing().clearCodeUnits(toAddr(0), toAddr(TABLE_BYTES - 1), false, monitor);
        }

        // §4.2 and Figure 2.4: slots are longwords, but the CPU ignores the top byte.
        var pointer = new PointerTypedefBuilder(null, VECTOR_BYTES,
            currentProgram.getDataTypeManager()).bitMask(0xffffff).build();
        var targets = new LinkedHashSet<Address>();
        for (int offset = 0; offset < TABLE_BYTES; offset += VECTOR_BYTES) {
            monitor.checkCancelled();
            var entry = createData(toAddr(offset), pointer);
            if (entry.getValue() instanceof Address target && image.contains(target) &&
                target.compareTo(toAddr(TABLE_BYTES)) >= 0) {
                targets.add(target);
            }
        }
        if (positional.size() > 2) {
            runScript("InlineH8sx.java", new String[] {
                "protect", positional.get(2), positional.get(3), positional.get(4)
            });
        }
        var code = new AddressSet(toAddr(TABLE_BYTES), image.getEnd());
        for (var target : targets) {
            monitor.checkCancelled();
            if (getInstructionAt(target) == null) {
                new DisassembleCommand(target, code, true).applyTo(currentProgram, monitor);
            }
            if (getFunctionAt(target) == null && createFunction(target, null) == null) {
                throw new IllegalStateException("Could not create function for vector target " + target);
            }
        }
        for (var target : configuredNoReturn) {
            monitor.checkCancelled();
            if (!code.contains(target)) {
                throw new IllegalStateException("Non-returning address outside code: " + target);
            }
            if (getInstructionAt(target) == null) {
                new DisassembleCommand(target, code, true).applyTo(currentProgram, monitor);
            }
            var function = getFunctionAt(target);
            if (function == null) function = createFunction(target, null);
            if (function == null) {
                throw new IllegalStateException("Could not create non-returning function at " + target);
            }
            function.setNoReturn(true);
        }

        // analyzeHeadless can log a script exception and still exit successfully.
        if (!positional.isEmpty()) Files.writeString(Path.of(positional.get(0)), "PASS\n");
    }

    private void parseAddresses(String spec, LinkedHashSet<Address> out) {
        if (spec.isEmpty()) return;
        for (var token : spec.split(",")) {
            if (!token.isEmpty()) out.add(toAddr(Long.decode(token)));
        }
    }

    private void typeRegisters(Path map) throws Exception {
        var memory = currentProgram.getMemory();
        var listing = currentProgram.getListing();
        var types = currentProgram.getDataTypeManager();
        for (var line : Files.readAllLines(map)) {
            monitor.checkCancelled();
            if (line.isEmpty()) continue;
            var fields = line.split("\t", 4);
            if (!fields[2].equals("io") || fields[1].isEmpty()) continue;
            int size = Integer.parseInt(fields[1]);
            if (size != 1 && size != 2 && size != 4) continue;
            var address = toAddr(Long.decode(fields[0]));
            var block = memory.getBlock(address);
            // Model the width in the volatile peripheral blocks. A byte
            // access inside a wider register can then use the base symbol.
            if (block != null && block.isVolatile() && block.contains(address.add(size - 1)) &&
                listing.getDefinedDataContaining(address) == null) {
                createData(address, AbstractIntegerDataType.getUnsignedDataType(size, types));
            }
        }
    }

    private void map(String name, long first, long last, boolean io) throws Exception {
        var block = currentProgram.getMemory().createUninitializedBlock(
            name, toAddr(first), last - first + 1, false);
        block.setPermissions(true, true, false);
        block.setVolatile(io);
    }
}
