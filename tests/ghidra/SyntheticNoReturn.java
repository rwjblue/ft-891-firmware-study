// Verify that only configured addresses stay non-returning and callers recover code after cleared calls.
// @category FT891Study
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HexFormat;

import ghidra.app.cmd.function.CreateFunctionCmd;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.AddressSet;

public class SyntheticNoReturn extends GhidraScript {
    @Override
    protected void run() throws Exception {
        var args = getScriptArgs();
        switch (args[0]) {
            case "prepare" -> prepare(Path.of(args[1]));
            case "poison" -> poison();
            case "check" -> checkResult(Path.of(args[1]), Path.of(args[2]));
            default -> throw new IllegalArgumentException("Unknown phase: " + args[0]);
        }
    }

    private void prepare(Path mapPath) throws Exception {
        var memory = currentProgram.getMemory();
        var hex = HexFormat.of();
        memory.setInt(toAddr(0), 0x400);
        memory.setInt(toAddr(4), 0x420);
        memory.setInt(toAddr(8), 0x440);
        // caller_one (0x400): jsr @0x480:24; mov.b #7, r0l; rts
        memory.setBytes(toAddr(0x400), hex.parseHex("5e000480f8075470"));
        // halt_thunk (0x420): jsr @0x4a0:24 (becomes a thunk to configured_halt)
        memory.setBytes(toAddr(0x420), hex.parseHex("5e0004a05470"));
        // caller_halt (0x440): mov.b #1, r0l; jsr @0x4a0:24; rts
        memory.setBytes(toAddr(0x440), hex.parseHex("f8015e0004a05470"));
        // should_return (0x480): mov.b #9, r0l; rts
        memory.setBytes(toAddr(0x480), hex.parseHex("f8095470"));
        // configured_halt (0x4a0): bra 0x4a0
        memory.setBytes(toAddr(0x4a0), hex.parseHex("40fe"));
        Files.writeString(mapPath, """
            0x400\t8\tcode\tcaller_one\tCalls a normal helper then returns 7.
            0x420\t6\tcode\thalt_thunk\tThunk calling a configured non-returning halt.
            0x440\t8\tcode\tcaller_halt\tNon-thunk caller of configured non-returning halt.
            0x480\t4\tcode\tshould_return\tMust stay returning.
            0x4a0\t2\tcode\tconfigured_halt\tConfigured non-returning loop.
            """);
    }

    private void poison() throws Exception {
        // Confirm SetupH8sx disabled Ghidra's non-returning discovery analyzers.
        var options = getCurrentAnalysisOptionsAndValues(currentProgram);
        for (var analyzer : new String[] {
            "Non-Returning Functions - Discovered",
            "Non-Returning Functions - Known",
        }) {
            if (options.containsKey(analyzer)) {
                check("false".equals(options.get(analyzer)),
                    "expected disabled analyzer: " + analyzer);
            }
        }
        // Confirm SetupH8sx marked only the configured address non-returning.
        var configured = getFunctionAt(toAddr(0x4a0));
        check(configured != null && configured.hasNoReturn(),
            "expected configured_halt to be non-returning after setup");
        var helper = getFunctionAt(toAddr(0x480));
        check(helper != null && !helper.hasNoReturn(),
            "expected should_return to stay returning after analysis");

        // Simulate a discovered non-returning result and truncated caller body.
        helper.setNoReturn(true);
        var call = getInstructionAt(toAddr(0x400));
        check(call != null, "missing call at 0x400");
        call.setFallThrough(null);
        currentProgram.getListing().clearCodeUnits(toAddr(0x404), toAddr(0x407), false);
        var caller = getFunctionAt(toAddr(0x400));
        check(caller != null, "missing caller at 0x400");
        caller.setBody(new AddressSet(toAddr(0x400), toAddr(0x403)));
        CreateFunctionCmd.fixupFunctionBody(currentProgram, caller, monitor);
        check(!caller.getBody().contains(toAddr(0x404)),
            "poison step should have truncated caller_one before 0x404");
    }

    private void checkResult(Path dir, Path resultPath) throws Exception {
        var helper = getFunctionAt(toAddr(0x480));
        check(helper != null && !helper.hasNoReturn(),
            "should_return remained non-returning");
        var configured = getFunctionAt(toAddr(0x4a0));
        check(configured != null && configured.hasNoReturn(),
            "configured_halt lost non-returning flag: func=" + configured +
            " noreturn=" + Files.readAllLines(dir.resolve("noreturn.tsv")));

        var call = getInstructionAt(toAddr(0x400));
        check(call != null && !call.isFallThroughOverridden() && toAddr(0x404).equals(call.getFallThrough()),
            "no-fallthrough override remained at 0x400");
        var caller = getFunctionAt(toAddr(0x400));
        check(caller != null && caller.getBody().contains(toAddr(0x404)) &&
            caller.getBody().contains(toAddr(0x406)),
            "code after call did not return to caller_one body");
        check(getInstructionAt(toAddr(0x404)) != null && getInstructionAt(toAddr(0x406)) != null,
            "instructions after call were not re-disassembled");

        var callerC = Files.readString(dir.resolve("0x00/0x000400.c"));
        check(!callerC.contains("Subroutine does not return"),
            "caller_one still warns that subroutine does not return");
        check(callerC.contains("return 7"), "caller_one lost post-call return statement");

        var noreturnLines = Files.readAllLines(dir.resolve("noreturn.tsv"));
        check(noreturnLines.size() == 3,
            "expected header plus thunk and configured halt, got " + noreturnLines);
        check(noreturnLines.get(1).equals("0x000420\thalt_thunk\tmap\tthunk:0x0004a0"),
            "unexpected thunk noreturn.tsv row: " + noreturnLines.get(1));
        check(noreturnLines.get(2).equals("0x0004a0\tconfigured_halt\tmap\tsettings"),
            "unexpected noreturn.tsv row: " + noreturnLines.get(2));

        Files.writeString(resultPath, "PASS\n");
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new IllegalStateException(message);
    }
}
