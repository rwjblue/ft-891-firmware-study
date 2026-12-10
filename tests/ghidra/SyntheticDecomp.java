// Exercise the real map and export scripts with an invented H8SX program.
// @category FT891Study
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HexFormat;

import ghidra.app.script.GhidraScript;

public class SyntheticDecomp extends GhidraScript {
    @Override
    protected void run() throws Exception {
        var args = getScriptArgs();
        if (args[0].equals("prepare")) {
            var memory = currentProgram.getMemory();
            memory.setInt(toAddr(0), 0x400);
            var hex = HexFormat.of();
            // 0x400: mov.b #7,r0l; jsr 0x440; jsr 0x440; rts (12 bytes: 0x400..0x40b)
            memory.setBytes(toAddr(0x400), hex.parseHex("f8075e0004405e0004405470"));
            // 0x420: data that could decode as code (8 bytes)
            memory.setBytes(toAddr(0x420), hex.parseHex("5470547054705470"));
            // 0x440: mov.b @0xff2000:32,r0l; mov.b r0l,@0xffea00:32; mov.b @0x480:32,r0l; rts (20 bytes)
            memory.setBytes(toAddr(0x440), hex.parseHex(
                "6a2800ff2000" + "6aa800ffea00" + "6a2800000480" + "5470"));
            // 0x460: read a byte from inside a word register, then return (8 bytes)
            memory.setBytes(toAddr(0x460), hex.parseHex("6a2800ffea035470"));
            // 0x480: ASCII string in flash data (9 bytes including NUL)
            memory.setBytes(toAddr(0x480), "DEMO_STR\0".getBytes(StandardCharsets.US_ASCII));
            Files.writeString(Path.of(args[1]), """
                0x0\t1024\tdata\tvector_table\t
                0x400\t12\tcode\tentry\tMain synthetic entry point.
                0x400\t\tlabel\tentry_alias\t
                0x401\t1\tlabel\timmediate\t
                0x402\t4\tcode\tinside_call\t
                0x420\t8\tdata\tconstants\t
                0x422\t2\tdata\tconstants_field\t
                0x440\t\tcode\tcalled\tTouches RAM, I/O and flash string.
                0x460\t\tcode\tseeded\t
                0x480\t9\tdata\tbanner_text\tSynthetic banner bytes.
                0x4c0\t64\tfree\terased_tail\tSynthetic free flash.
                0xff2000\t1\tram\tflag\tSynthetic RAM flag.
                0xffc000\t\tram\tstack_limit\t
                0xffea02\t2\tio\tio_example_word\t
                0xffea02\t1\tio\tio_example_byte\t
                0xffff20\t4\tio\tio_example_long\t
                """);
            return;
        }
        var listing = currentProgram.getListing();
        check(toAddr(0x400).equals(listing.getDataAt(toAddr(0)).getValue()), "vector pointer lost");
        check(currentProgram.getSymbolTable().getGlobalSymbol("vector_table", toAddr(0)) != null,
            "vector table label lost");
        check(listing.getDataAt(toAddr(0x420)).getLength() == 8, "sized data range");
        var word = listing.getDefinedDataContaining(toAddr(0xffea03));
        check(word != null && word.getAddress().equals(toAddr(0xffea02)) && word.getLength() == 2,
            "register byte not contained by the word-sized register");
        var longword = listing.getDefinedDataContaining(toAddr(0xffff23));
        check(longword != null && longword.getAddress().equals(toAddr(0xffff20)) && longword.getLength() == 4,
            "missing longword-sized register in the high I/O block");
        check(getInstructionContaining(toAddr(0x420)) == null, "table disassembled as code");
        check(getInstructionContaining(toAddr(0x401)).getAddress().equals(toAddr(0x400)), "operand broke instruction");
        check(getFunctionAt(toAddr(0x402)) == null && getFunctionContaining(toAddr(0x402)) != null,
            "interior call became a function");
        for (long offset : new long[] {0x400, 0x401, 0x402, 0x420, 0x422, 0x440, 0x460, 0x480, 0x4c0, 0xff2000, 0xffc000}) {
            check(currentProgram.getSymbolTable().getUserSymbols(toAddr(offset)).length > 0, "missing map label " + toAddr(offset));
        }
        var dir = Path.of(args[1]);
        var lines = Files.readAllLines(dir.resolve("functions.tsv"));
        check(lines.size() == 4, "expected exactly three functions");
        var expected = new String[][] {{"000400", "entry", "0"}, {"000440", "called", "1"}, {"000460", "seeded", "0"}};
        for (int i = 0; i < expected.length; ++i) {
            var row = expected[i];
            var p = lines.get(i + 1).split("\t");
            check(p[0].equals("0x" + row[0]) && p[2].equals(row[1]) && p[3].equals("map") &&
                p[4].equals(row[2]) && p[5].equals("ok") && p[6].equals("0x00/0x" + row[0] + ".c"), "incorrect TSV row");
            var cText = Files.readString(dir.resolve(p[6]));
            check(cText.contains(row[1] + "("), "missing decompiled function");
        }
        // Check map notes above mapped functions (present when non-empty, absent when blank).
        var entryC = Files.readString(dir.resolve("0x00/0x000400.c"));
        check(entryC.startsWith("/* Map note: Main synthetic entry point. */\n\n"),
            "missing map note header on entry");
        var seededC = Files.readString(dir.resolve("0x00/0x000460.c"));
        check(!seededC.startsWith("/* Map note:"), "unexpected map note header on seeded");
        check(seededC.contains("io_example_word"), "interior byte did not resolve to the register name");

        // Check noreturn.tsv has only header when no non-returning addresses are configured.
        var noreturnLines = Files.readAllLines(dir.resolve("noreturn.tsv"));
        check(noreturnLines.size() == 1 && noreturnLines.get(0).equals("address\tname\tname_source\treason"),
            "unexpected noreturn.tsv");

        // Check calls.tsv records both calls from entry (0x400) to called (0x440).
        var callLines = Files.readAllLines(dir.resolve("calls.tsv"));
        check(callLines.size() == 3, "expected 2 call rows, got " + (callLines.size() - 1));
        check(callLines.get(1).equals("0x000400\t0x000402\t0x000440\tentry\tcalled\tmap"),
            "unexpected first call row: " + callLines.get(1));
        check(callLines.get(2).equals("0x000400\t0x000406\t0x000440\tentry\tcalled\tmap"),
            "unexpected second call row: " + callLines.get(2));

        // Check RAM and flash reads, an unnamed I/O write, and a read inside the mapped word register.
        var refLines = Files.readAllLines(dir.resolve("data-refs.tsv"));
        check(refLines.size() == 5, "expected 4 data-ref rows, got " + (refLines.size() - 1) + ": " + refLines);
        check(refLines.get(1).equals("0x000440\t0x000440\t0xff2000\tread\tram\tflag\tmap"),
            "unexpected RAM ref: " + refLines.get(1));
        check(refLines.get(2).equals("0x000440\t0x000446\t0xffea00\twrite\tio\t\tunnamed"),
            "unexpected I/O ref: " + refLines.get(2));
        check(refLines.get(3).equals("0x000440\t0x00044c\t0x000480\tread\tflash\tbanner_text\tmap"),
            "unexpected flash ref: " + refLines.get(3));
        check(refLines.get(4).equals("0x000460\t0x000460\t0xffea03\tread\tio\tio_example_word\tmap"),
            "unexpected interior I/O ref: " + refLines.get(4));

        // Check strings.tsv finds both printable non-code runs (0x420 "TpTpTpTp" and 0x480 "DEMO_STR").
        var strLines = Files.readAllLines(dir.resolve("strings.tsv"));
        check(strLines.size() == 3, "expected 2 string rows, got " + (strLines.size() - 1) + ": " + strLines);
        check(strLines.get(1).equals("0x000420\t8\t0\tconstants\tmap\tTpTpTpTp"),
            "unexpected first strings.tsv row: " + strLines.get(1));
        check(strLines.get(2).equals("0x000480\t8\t1\tbanner_text\tmap\tDEMO_STR"),
            "unexpected second strings.tsv row: " + strLines.get(2));

        // Check undefined.tsv excludes free space (0x4c0..0x4ff) and sums cleanly.
        var undefLines = Files.readAllLines(dir.resolve("undefined.tsv"));
        check(undefLines.size() >= 2 && undefLines.get(0).equals("address\tend\tsize"),
            "unexpected undefined.tsv");
        long undefSum = 0;
        for (int i = 1; i < undefLines.size(); ++i) {
            var parts = undefLines.get(i).split("\t");
            long start = Long.decode(parts[0]);
            long end = Long.decode(parts[1]);
            long size = Long.parseLong(parts[2]);
            check(end - start == size, "bad undefined range");
            check(end <= 0x4c0 || start >= 0x500, "free range leaked into undefined.tsv: " + undefLines.get(i));
            undefSum += size;
        }
        // Total 1280, free 64 -> used 1216. Functions: 12 + 20 + 8 = 40. Defined data: 1024 (vectors) + 8 + 9 = 1041.
        // Undefined = 1216 - 40 - 1041 = 135.
        check(undefSum == 135, "expected 135 undefined bytes, got " + undefSum);
        Files.writeString(Path.of(args[2]), "PASS\n");
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new IllegalStateException(message);
    }
}
