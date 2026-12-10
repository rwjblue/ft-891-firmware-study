// Check adjacent table cases and independent entries on invented H8SX code.
// @category FT891Study
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HexFormat;

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.AddressSet;

public class SyntheticInlineTables extends GhidraScript {
    @Override protected void run() throws Exception {
        var args = getScriptArgs();
        if (args[0].equals("prepare")) {
            var memory = currentProgram.getMemory();
            var hex = HexFormat.of();
            memory.setInt(toAddr(0), 0x400);
            memory.setInt(toAddr(4), 0x460);
            memory.setBytes(toAddr(0x400), hex.parseHex("5e0004a0")); // first switch call
            memory.setShort(toAddr(0x404), (short) 1); // last selector value
            memory.setInt(toAddr(0x406), 0x40e); // code immediately after this table
            memory.setInt(toAddr(0x40a), 0x412);
            memory.setBytes(toAddr(0x40e), hex.parseHex("f80d5470f8115470")); // two return values

            memory.setBytes(toAddr(0x440), hex.parseHex("5e0004a0")); // second switch call
            memory.setShort(toAddr(0x444), (short) 1);
            memory.setInt(toAddr(0x446), 0x480);
            memory.setInt(toAddr(0x44a), 0x484);
            memory.setBytes(toAddr(0x44e), hex.parseHex("f8135470")); // independent entry, not a case
            memory.setBytes(toAddr(0x460), hex.parseHex("5e0004405e00044e5470"));
            memory.setBytes(toAddr(0x480), hex.parseHex("f8175470f81d5470"));
            memory.setBytes(toAddr(0x4a0), hex.parseHex("5470")); // stand-in for the modeled dispatcher
            Files.writeString(Path.of(args[1]), """
                0x400		code	first_switch
                0x440		code	second_switch
                0x44e		code	independent
                0x4a0		code	dispatch_fixture
                """);
            return;
        }
        var first = getFunctionAt(toAddr(0x400));
        var second = getFunctionAt(toAddr(0x440));
        check(first != null && first.getBody().contains(toAddr(0x40e)), "lost adjacent case from first caller");
        check(second != null && second.getBody().contains(toAddr(0x480)), "lost case from second caller");
        check(!second.getBody().contains(toAddr(0x44e)) && getFunctionAt(toAddr(0x44e)) != null,
            "independent post-table entry wrongly joined caller");
        for (long call : new long[] {0x400, 0x440}) {
            var listing = currentProgram.getListing();
            check(!listing.getInstructions(new AddressSet(toAddr(call + 4), toAddr(call + 13)), true).hasNext(),
                "table bytes decoded as code");
            check(getInstructionAt(toAddr(call)).getFallThrough() == null, "invented fall-through");
        }
        var dir = Path.of(args[1]);
        for (String file : new String[] {"0x000400.c", "0x000440.c"}) {
            check(Files.readString(dir.resolve("0x00").resolve(file)).contains("switch"), "not decompiled as a switch");
        }
        Files.writeString(Path.of(args[2]), "PASS\n");
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new IllegalStateException(message);
    }
}
