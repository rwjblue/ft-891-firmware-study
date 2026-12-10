// Prepare a TI TMS320C674x L2 RAM image before Ghidra auto-analysis.
// @category FT891Study
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;

import ghidra.app.cmd.disassemble.DisassembleCommand;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.data.AbstractIntegerDataType;

public class SetupC674x extends GhidraScript {
    private static final long ISTP_ADDR = 0x11802000L;
    private static final int ISTP_SLOTS = 16;
    private static final int ISTP_SLOT_BYTES = 32;
    private static final String[] DISABLED_ANALYZERS = {
        "Non-Returning Functions - Discovered",
        "Non-Returning Functions - Known",
    };

    @Override
    protected void run() throws Exception {
        var lang = currentProgram.getLanguageID().toString();
        ghidra.program.model.mem.MemoryBlock image = null;
        for (var block : currentProgram.getMemory().getBlocks()) {
            if (!block.isInitialized()) continue;
            if (image != null) {
                throw new IllegalStateException("Expected a single initialized C674x L2 image block");
            }
            image = block;
        }
        if (!lang.startsWith("C6000:LE:32:") || image == null ||
            !image.getStart().equals(toAddr(0x11800000L))) {
            throw new IllegalStateException("Expected a little-endian C6000 image block at 0x11800000");
        }
        // C674x L2 RAM holds both executable code and writable data.
        image.setPermissions(true, true, true);

        // Only functions explicitly listed in board settings may be non-returning.
        var analysisOptions = getCurrentAnalysisOptionsAndValues(currentProgram);
        for (var analyzer : DISABLED_ANALYZERS) {
            if (analysisOptions.containsKey(analyzer)) {
                setAnalysisOption(currentProgram, analyzer, "false");
            }
        }

        // TMS320C674x / C6745 / C6747 internal SRAM and peripheral MMR windows.
        map("L1P_RAM", 0x11e00000L, 0x11e07fffL, false, true);
        map("L1D_RAM", 0x11f00000L, 0x11f07fffL, false, false);
        map("SHARED_RAM", 0x80000000L, 0x8001ffffL, false, false);
        map("IO_C64P", 0x01800000L, 0x0184ffffL, true, false);
        map("IO_PERIPH", 0x01c00000L, 0x01ffffffL, true, false);

        var positional = new ArrayList<String>();
        var configuredNoReturn = new LinkedHashSet<Address>();
        for (var arg : getScriptArgs()) {
            if (arg.startsWith("--non-returning=")) {
                parseAddresses(arg.substring("--non-returning=".length()), configuredNoReturn);
            } else {
                positional.add(arg);
            }
        }

        var codeSeeds = new LinkedHashSet<Address>();
        var freeSet = new AddressSet();
        if (positional.size() > 1) {
            var mapPath = Path.of(positional.get(1));
            runScript("ExportDecomp.java", new String[] {"map", positional.get(1)});
            typeRegisters(mapPath);
            collectSeedsAndFree(mapPath, image, codeSeeds, freeSet);
        }

        var code = new AddressSet(image.getStart(), image.getEnd()).subtract(freeSet);
        collectIstpSeeds(image, code, codeSeeds);
        c6000.C6000PacketContext.prime(currentProgram, code, monitor);
        for (var target : codeSeeds) {
            monitor.checkCancelled();
            if (!code.contains(target)) continue;
            currentProgram.getSymbolTable().addExternalEntryPoint(target);
            if (getInstructionAt(target) == null) {
                new DisassembleCommand(target, code, true).applyTo(currentProgram, monitor);
            }
            if (getFunctionAt(target) == null) {
                createFunction(target, null);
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

        if (!positional.isEmpty()) Files.writeString(Path.of(positional.get(0)), "PASS\n");
    }

    private void parseAddresses(String spec, LinkedHashSet<Address> out) {
        if (spec.isEmpty()) return;
        for (var token : spec.split(",")) {
            if (!token.isEmpty()) out.add(toAddr(Long.decode(token)));
        }
    }

    private void collectIstpSeeds(
        ghidra.program.model.mem.MemoryBlock image,
        AddressSet code,
        LinkedHashSet<Address> codeSeeds
    ) throws Exception {
        // Seed the 16-slot C674x ISTP vector table and its MVKL/MVKH/B B0
        // targets even when running without a map (--no-map).
        var istpStart = toAddr(ISTP_ADDR);
        var istpEnd = toAddr(ISTP_ADDR + (long)ISTP_SLOTS * ISTP_SLOT_BYTES - 1L);
        if (!image.contains(istpStart) || !image.contains(istpEnd)) return;
        var memory = currentProgram.getMemory();
        for (int slot = 0; slot < ISTP_SLOTS; slot++) {
            var slotAddr = toAddr(ISTP_ADDR + (long)slot * ISTP_SLOT_BYTES);
            if (!code.contains(slotAddr)) continue;
            int w1 = memory.getInt(slotAddr.add(4));
            int w2 = memory.getInt(slotAddr.add(8));
            int w3 = memory.getInt(slotAddr.add(12));
            if ((w1 & 0xff80007f) == 0x0000002a &&
                (w2 & 0xff80007f) == 0x0000006a &&
                w3 == 0x00000362) {
                codeSeeds.add(slotAddr);
                long lo = (w1 >>> 7) & 0xffffL;
                long hi = (w2 >>> 7) & 0xffffL;
                var target = toAddr((hi << 16) | lo);
                // Skip unloaded low-L2 targets (below ISTP) and zero-filled gaps even when --no-map is used.
                if (target.compareTo(istpStart) >= 0 && code.contains(target) &&
                    memory.getInt(target) != 0) {
                    codeSeeds.add(target);
                }
            }
        }
    }

    private void collectSeedsAndFree(
        Path map,
        ghidra.program.model.mem.MemoryBlock image,
        LinkedHashSet<Address> codeSeeds,
        AddressSet freeSet
    ) throws Exception {
        for (var line : Files.readAllLines(map)) {
            monitor.checkCancelled();
            if (line.isEmpty()) continue;
            var fields = line.split("\t", -1);
            var address = toAddr(Long.decode(fields[0]));
            int size = fields[1].isEmpty() ? 0 : Integer.parseInt(fields[1]);
            String kind = fields[2];
            if (kind.equals("code") && image.contains(address)) {
                codeSeeds.add(address);
            } else if (kind.equals("free") && size > 0) {
                freeSet.add(address, address.add(size - 1L));
            }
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
            if (block != null && block.isVolatile() && block.contains(address.add(size - 1)) &&
                listing.getDefinedDataContaining(address) == null) {
                createData(address, AbstractIntegerDataType.getUnsignedDataType(size, types));
            }
        }
    }

    private void map(String name, long first, long last, boolean io, boolean exec) throws Exception {
        var block = currentProgram.getMemory().createUninitializedBlock(
            name, toAddr(first), last - first + 1, false);
        block.setPermissions(true, true, exec);
        block.setVolatile(io);
    }
}
