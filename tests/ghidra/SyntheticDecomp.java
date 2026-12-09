// Exercise the real map and export scripts with an invented H8SX program.
// @category FT891Study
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
            memory.setBytes(toAddr(0x400), hex.parseHex("f8075e0004405e0004405470")); // two calls, then return
            memory.setBytes(toAddr(0x420), hex.parseHex("5470547054705470")); // data that could decode as code
            memory.setBytes(toAddr(0x440), hex.parseHex("f8095470")); // return 9
            memory.setBytes(toAddr(0x460), hex.parseHex("f8055470")); // unreferenced entry
            Files.writeString(Path.of(args[1]), """
                0x400\t11\tcode\tentry
                0x400\t\tlabel\tentry_alias
                0x401\t1\tlabel\timmediate
                0x402\t4\tcode\tinside_call
                0x420\t8\tdata\tconstants
                0x422\t2\tdata\tconstants_field
                0x440\t\tcode\tcalled
                0x460\t\tcode\tseeded
                0xff2000\t1\tram\tflag
                0xffc000\t\tram\tstack_limit
                """);
            return;
        }
        var listing = currentProgram.getListing();
        check(listing.getDataAt(toAddr(0x420)).getLength() == 8, "sized data range");
        check(getInstructionContaining(toAddr(0x420)) == null, "table disassembled as code");
        check(getInstructionContaining(toAddr(0x401)).getAddress().equals(toAddr(0x400)), "operand broke instruction");
        check(getFunctionAt(toAddr(0x402)) == null && getFunctionContaining(toAddr(0x402)) != null,
            "interior call became a function");
        for (long offset : new long[] {0x400, 0x401, 0x402, 0x420, 0x422, 0x440, 0x460, 0xff2000, 0xffc000}) {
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
            check(Files.readString(dir.resolve(p[6])).contains(row[1] + "("), "missing decompiled function");
        }
        Files.writeString(Path.of(args[2]), "PASS\n");
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new IllegalStateException(message);
    }
}
