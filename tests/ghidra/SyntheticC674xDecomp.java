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
            case "prepare-flow" -> prepareFlow(Path.of(args[1]));
            case "check-flow" -> checkFlow(Path.of(args[1]), Path.of(args[2]));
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
        var memory = currentProgram.getMemory();
        if (memory.contains(toAddr(0x80000000L)) || !memory.contains(toAddr(0x11f00000L))
            || !memory.contains(toAddr(0x01f0e040L))) {
            throw new IllegalStateException("Unexpected C6746 shared SRAM, L1D or SPI1 mapping");
        }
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

    private void prepareFlow(Path mapPath) throws Exception {
        var memory = currentProgram.getMemory();
        var asm = Assemblers.getAssembler(currentProgram);
        // 0x11800040: constant MVK/MVKH + B.S2 B0 trampoline to 0x11800060
        writeIstpTrampoline(memory, 0x11800040L, 0x11800060L);
        memory.setInt(toAddr(0x11800050L), 0x00008000); // NOP 5
        // 0x11800060: saved-B3 leaf return via OR.L2 0x0,B3,B8 -> B.S2 B8
        asm.assemble(toAddr(0x11800060L), new String[] {
            "OR.L2 0x0,B3,B8",
            "MVK.S1 1,A4",
            "B.S2 B8",
            "NOP 5"
        });
        // 0x11800080: interrupt return via B.S2 IRP reading near-data *+B14[0x1]
        asm.assemble(toAddr(0x11800080L), new String[] {
            "LDW.D2 *+B14[0x1],A4",
            "NOP 4",
            "B.S2 IRP",
            "NOP 5"
        });
        // 0x118000a0: caller initializing unique constant B14 = 0x118000f0, calling A3
        // prolog helper, and tail-returning via CALLP to out-of-line pop_rts helper
        // immediately before an adjacent function at 0x118000b0.
        asm.assemble(toAddr(0x118000a0L), new String[] {
            "MVK.S2 0x00f0,B14",
            "MVKH.S2 0x1180,B14",
            "CALLP.S1 0x118000c0,A3",
            "CALLP.S2 0x118000d0,B3"
        });
        // 0x118000b0: adjacent function right after CALLP pop_rts (must not bleed into 0x118000a0)
        asm.assemble(toAddr(0x118000b0L), new String[] {
            "MVK.S1 0x2a,A4",
            "B.S2 B3",
            "NOP 5"
        });
        // 0x118000c0: A3-link prolog helper returning via B.S2 A3
        asm.assemble(toAddr(0x118000c0L), new String[] {
            "B.S2 A3",
            "NOP 5"
        });
        // 0x118000d0: out-of-line pop_rts epilog helper restoring B3 from B15 and returning via B3
        asm.assemble(toAddr(0x118000d0L), new String[] {
            "LDW.D2 *++B15[1],B3",
            "NOP 4",
            "B.S2 B3",
            "NOP 5"
        });
        currentProgram.getListing().clearCodeUnits(toAddr(0x11800040L), toAddr(0x118000efL), false, monitor);
        Files.writeString(mapPath, String.join("\n",
            "0x11800000\t64\tfree\tsynth_l2_low\tUnloaded synthetic L2 gap.",
            "0x11800040\t\tcode\tsynth_trampoline\tSynthetic constant B0 trampoline.",
            "0x11800080\t\tcode\tsynth_isr\tSynthetic B IRP interrupt handler.",
            "0x118000a0\t\tcode\tsynth_a3_caller\tSynthetic CALLP A3 + pop_rts caller.",
            "0x118000b0\t\tcode\tsynth_after_pop_rts\tAdjacent function after pop_rts tail return.",
            "0x118000f0\t16\tfree\tsynth_l2_dp\tSynthetic near-data BSS span.",
            "0x118000f4\t4\tram\tsynth_dp_word\tSynthetic near-data B14 global."
        ) + "\n");
    }

    private void checkFlow(Path exportDir, Path resultPath) throws Exception {
        if (!Files.readString(exportDir.resolve("truncations.tsv")).equals("function\tsite\tkind\n")) {
            throw new IllegalStateException("Unexpected truncation in synthetic C674x flow");
        }
        String[] files = {
            "0x1180/0x11800040.c",
            "0x1180/0x11800060.c",
            "0x1180/0x11800080.c",
            "0x1180/0x118000a0.c",
            "0x1180/0x118000b0.c",
            "0x1180/0x118000c0.c",
            "0x1180/0x118000d0.c"
        };
        for (String rel : files) {
            var path = exportDir.resolve(rel);
            if (!Files.isRegularFile(path)) {
                throw new IllegalStateException("Missing expected C674x flow export: " + rel);
            }
            var text = Files.readString(path);
            if (text.contains("jumptable") || text.contains("indirect jump") || text.contains("unaff_B14")) {
                throw new IllegalStateException("Unexpected C674x warning/B14 in " + rel + ":\n" + text);
            }
        }
        var callerC = Files.readString(exportDir.resolve("0x1180/0x118000a0.c"));
        if (callerC.contains("0x2a")) {
            throw new IllegalStateException("CALLP pop_rts bled into adjacent function:\n" + callerC);
        }
        var isrC = Files.readString(exportDir.resolve("0x1180/0x11800080.c"));
        if (!isrC.contains("synth_dp_word")) {
            throw new IllegalStateException("Expected resolved B14 symbol in synth_isr:\n" + isrC);
        }
        var dataRefs = Files.readString(exportDir.resolve("data-refs.tsv"));
        if (!dataRefs.contains("\t0x118000f4\tread\tram\tsynth_dp_word\tmap")) {
            throw new IllegalStateException("Expected resolved B14 data ref in data-refs.tsv:\n" + dataRefs);
        }
        Files.writeString(resultPath, "PASS\n");
    }
}
