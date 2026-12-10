// Synthetic C674x setup + ExportDecomp smoke test at 32-bit L2 base 0x11800000.
// @category FT891Study
import java.nio.file.Files;
import java.nio.file.Path;

import ghidra.app.plugin.assembler.Assemblers;
import ghidra.app.script.GhidraScript;

public class SyntheticC674xDecomp extends GhidraScript {
    private static final long BASE = 0x11800000L;
    private static final long ENTRY = 0x11800040L;
    private static final long BSS_WORD = 0x11800090L;
    private static final long ISTP = 0x11802000L;
    private static final long UNLOADED_RESET = 0x11800020L;
    private static final long UNLOADED_ZERO = 0x11802240L;
    private static final long NOMAP_ENTRY = 0x11802200L;

    @Override
    protected void run() throws Exception {
        var args = getScriptArgs();
        switch (args[0]) {
            case "prepare" -> prepare(Path.of(args[1]));
            case "check" -> check(Path.of(args[1]), Path.of(args[2]));
            case "prepare-nomap" -> prepareNoMap();
            case "check-nomap" -> checkNoMap(Path.of(args[1]));
            default -> throw new IllegalArgumentException("Unknown mode: " + args[0]);
        }
    }

    private void prepare(Path mapPath) throws Exception {
        var entry = toAddr(ENTRY);
        // Load a word from BSS_WORD (0x11800090, inside unloaded free L2 space) and return it.
        // Use A8 (linear addressing; A4..A7/B4..B7 depend on AMR circular mode).
        String[] code = {
            "MVK.S1 0x0090,A8",
            "MVKH.S1 0x1180,A8",
            "LDW.D1 *+A8[0],A4",
            "NOP 4",
            "B.S2 B3",
            "NOP 5"
        };
        Assemblers.getAssembler(currentProgram).assemble(entry, code);
        // Reset assembled instructions to raw bytes so SetupC674x exercises
        // packet-context priming and disassembly from a clean raw import.
        currentProgram.getListing().clearCodeUnits(entry, entry.add(31), false, monitor);
        Files.writeString(mapPath, String.join("\n",
            String.format("0x%x\t64\tfree\tsynth_l2_low\tUnloaded synthetic L2 gap.", BASE),
            String.format("0x%x\t\tcode\tsynth_c674x_entry\tSynthetic C674x BSS load entry.", ENTRY),
            "0x11800080\t128\tfree\tsynth_l2_high\tUnloaded synthetic upper L2 gap.",
            String.format("0x%x\t4\tram\tsynth_bss_word\tSynthetic L2 BSS word inside free span.", BSS_WORD)
        ) + "\n");
    }

    private void check(Path exportDir, Path resultPath) throws Exception {
        var cFile = exportDir.resolve("0x1180/0x11800040.c");
        if (!Files.isRegularFile(cFile)) {
            throw new IllegalStateException("Missing expected 32-bit C export: " + cFile);
        }
        var cText = Files.readString(cFile);
        if (!cText.contains("synth_c674x_entry")
            || !cText.contains("Map note: Synthetic C674x BSS load entry.")
            || !cText.contains("synth_bss_word")) {
            throw new IllegalStateException("Exported C missing expected map name, note, or BSS symbol");
        }
        var functions = Files.readString(exportDir.resolve("functions.tsv"));
        if (!functions.contains("0x11800040\t") || !functions.contains("\tsynth_c674x_entry\tmap\t")
            || !functions.contains("\t0x1180/0x11800040.c")) {
            throw new IllegalStateException("Unexpected functions.tsv content: " + functions);
        }
        var dataRefs = Files.readString(exportDir.resolve("data-refs.tsv"));
        if (!dataRefs.contains("\t0x11800090\tread\tram\tsynth_bss_word\tmap")) {
            throw new IllegalStateException("Expected resolved L2 BSS ram ref in data-refs.tsv, got:\n" + dataRefs);
        }
        Files.writeString(resultPath, "PASS\n");
    }

    private void prepareNoMap() throws Exception {
        var memory = currentProgram.getMemory();
        // Exercise both SetupC674x ISTP guards independently:
        // - slot 0 -> UNLOADED_RESET (below ISTP, populated with a non-zero word)
        // - slot 1 -> UNLOADED_ZERO (above ISTP, left zero-filled)
        // - slot 15 -> NOMAP_ENTRY (above ISTP, valid loaded entry code)
        memory.setInt(toAddr(UNLOADED_RESET), 0x00000362);
        writeIstpTrampoline(memory, ISTP, UNLOADED_RESET);
        writeIstpTrampoline(memory, ISTP + 32L, UNLOADED_ZERO);
        writeIstpTrampoline(memory, ISTP + 15L * 32L, NOMAP_ENTRY);
        var entry = toAddr(NOMAP_ENTRY);
        String[] code = {
            "MVK.S1 7,A4",
            "B.S2 B3",
            "NOP 5"
        };
        Assemblers.getAssembler(currentProgram).assemble(entry, code);
        currentProgram.getListing().clearCodeUnits(entry, entry.add(31), false, monitor);
    }

    private void writeIstpTrampoline(ghidra.program.model.mem.Memory memory, long slotAddr, long target)
        throws Exception {
        int lo = (int)(target & 0xffffL);
        int hi = (int)((target >>> 16) & 0xffffL);
        memory.setInt(toAddr(slotAddr), 0x003c30f6);
        memory.setInt(toAddr(slotAddr + 4L), (lo << 7) | 0x0000002a);
        memory.setInt(toAddr(slotAddr + 8L), (hi << 7) | 0x0000006a);
        memory.setInt(toAddr(slotAddr + 12L), 0x00000362);
    }

    private void checkNoMap(Path resultPath) throws Exception {
        var symbols = currentProgram.getSymbolTable();
        var unloadedLow = toAddr(UNLOADED_RESET);
        var unloadedZero = toAddr(UNLOADED_ZERO);
        var entry = toAddr(NOMAP_ENTRY);
        if (symbols.isExternalEntryPoint(unloadedLow) || getFunctionAt(unloadedLow) != null) {
            throw new IllegalStateException("Below-ISTP reset target 0x11800020 must not be seeded");
        }
        if (symbols.isExternalEntryPoint(unloadedZero) || getFunctionAt(unloadedZero) != null) {
            throw new IllegalStateException("Zero-filled target 0x11802240 must not be seeded");
        }
        if (!symbols.isExternalEntryPoint(entry) || getFunctionAt(entry) == null) {
            throw new IllegalStateException("Expected ISTP slot 15 target 0x11802200 to be seeded under --no-map");
        }
        Files.writeString(resultPath, "PASS\n");
    }
}
