// Assemble and emulate a two-tap filter using only synthetic samples.
// @category FT891Study
import java.nio.file.Files;
import java.nio.file.Path;

import ghidra.app.emulator.EmulatorHelper;
import ghidra.app.plugin.assembler.Assemblers;
import ghidra.app.script.GhidraScript;

public class C674xFirSmoke extends GhidraScript {
    @Override
    protected void run() throws Exception {
        if (!currentProgram.getLanguageID().toString().equals("C6000:LE:32:default")) {
            throw new IllegalStateException("Expected the C674x little-endian language");
        }
        var start = currentProgram.getMinAddress();
        // A0: current sample, A1: previous, A2/A3: taps, A6: result.
        String[] code = {
            "MPYSP.M1 A0,A2,A4", "MPYSP.M1 A1,A3,A5", "OR.L1 A0,A0,A1",
            "NOP 1", "NOP 1", "ADDSP.L1 A4,A5,A6", "NOP 1", "NOP 1", "NOP 1"
        };
        Assemblers.getAssembler(currentProgram).assemble(start, code);

        var cpu = new EmulatorHelper(currentProgram);
        try {
            cpu.writeRegister("FMCR", 0);
            cpu.writeRegister("FADCR", 0);
            cpu.writeRegister("A1", 0);
            cpu.writeRegister("A2", Float.floatToRawIntBits(0.5f));
            cpu.writeRegister("A3", Float.floatToRawIntBits(-0.25f));
            // The impulse isolates each tap. The consecutive twos also require
            // adding two non-zero products; the delay lives in the emulated A1.
            float[] input = {1, 0, 0, 2, 2};
            float[] expected = {0.5f, -0.25f, 0, 1, 0.5f};
            for (int i = 0; i < input.length; i++) {
                cpu.writeRegister("A0", Float.floatToRawIntBits(input[i]));
                cpu.writeRegister("A6", 0x7fc00000);  // stale output cannot pass
                cpu.getEmulator().setExecuteAddress(start.getOffset());
                for (int step = 0; step < code.length; step++) {
                    if (!cpu.step(monitor)) throw new IllegalStateException(cpu.getLastError());
                }
                int bits = cpu.readRegister("A6").intValue();
                if (bits != Float.floatToRawIntBits(expected[i])) {
                    throw new IllegalStateException("sample " + i + ": got " + Float.intBitsToFloat(bits)
                        + ", expected " + expected[i]);
                }
            }
        } finally {
            cpu.dispose();
        }
        // Headless may log a script failure without returning a failing exit code.
        Files.writeString(Path.of(getScriptArgs()[0]), "PASS\n");
    }
}
