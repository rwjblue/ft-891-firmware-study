// Prepare a base-zero H8SX/1653 binary before Ghidra auto-analysis.
// @category FT891Study
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashSet;

import ghidra.app.cmd.disassemble.DisassembleCommand;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.data.PointerTypedefBuilder;

public class SetupH8sx extends GhidraScript {
    private static final int VECTOR_BYTES = 4;
    private static final int TABLE_BYTES = 256 * VECTOR_BYTES;

    @Override
    protected void run() throws Exception {
        var image = currentProgram.getMemory().getBlock(toAddr(0));
        if (!currentProgram.getLanguageID().toString().equals("h8sx:BE:32:advanced") ||
            !currentProgram.getImageBase().equals(toAddr(0)) || image == null ||
            !image.isInitialized() || !image.contains(toAddr(TABLE_BYTES - 1))) {
            throw new IllegalStateException("Expected a base-zero H8SX image with a full vector table");
        }
        image.setPermissions(true, false, true);

        // H8SX/1653 Group Hardware Manual §3.4.1, Figure 3.1 (2), modes 6/7.
        map("RAM", 0xff2000, 0xffbfff, false);
        map("IO", 0xffea00, 0xfffeff, true);
        map("IO_HIGH", 0xffff20, 0xffffff, true);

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
        var args = getScriptArgs();
        if (args.length > 1) runScript("ExportDecomp.java", new String[] {"map", args[1]});
        if (args.length > 2) runScript("InlineH8sx.java", new String[] {"protect", args[2], args[3], args[4]});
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

        // analyzeHeadless can log a script exception and still exit successfully.
        if (args.length > 0) Files.writeString(Path.of(args[0]), "PASS\n");
    }

    private void map(String name, long first, long last, boolean io) throws Exception {
        var block = currentProgram.getMemory().createUninitializedBlock(
            name, toAddr(first), last - first + 1, false);
        block.setPermissions(true, true, false);
        block.setVolatile(io);
    }
}
