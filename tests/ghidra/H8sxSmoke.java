// Exercise H8SX decoding, emulation and decompilation without firmware.
// @category FT891Study
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HexFormat;

import ghidra.app.decompiler.DecompInterface;
import ghidra.app.emulator.EmulatorHelper;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.lang.CompilerSpecID;
import ghidra.program.model.listing.Instruction;

public class H8sxSmoke extends GhidraScript {
    @Override
    protected void run() throws Exception {
        var memory = currentProgram.getMemory();
        var hex = HexFormat.of();
        memory.setBytes(toAddr(0x400), hex.parseHex(
            "6a3000ff20007310" +  // btst #1,@0xff2000:32
            "4706" +              // beq 0x410
            "5e000440" +          // jsr @0x440:24
            "5470" +              // rts
            "7a0000000005" +      // mov.l #5,er0
            "5470"));             // rts
        memory.setBytes(toAddr(0x440), hex.parseHex("7a00000000075470")); // return 7
        memory.setBytes(toAddr(0x460), hex.parseHex("5470"));
        memory.setInt(toAddr(0), 0x00000400);
        memory.setInt(toAddr(4), 0xa5000440); // top byte isn't part of the target
        memory.setInt(toAddr(8), 0x00000400); // duplicate
        memory.setInt(toAddr(12), 0x00000500); // just outside the image
        memory.setInt(toAddr(16), 0x00ff2000); // mapped RAM, not image code
        memory.setInt(toAddr(0x3fc), 0x00000460); // last vector
        runScript("SetupH8sx.java", new String[0]);

        for (int slot = 0; slot < 0x400; slot += 4) {
            var data = getDataAt(toAddr(slot));
            check(data != null && data.isPointer() && data.getLength() == 4,
                "expected four-byte pointer at " + toAddr(slot));
        }
        check(toAddr(0x440).equals(getDataAt(toAddr(4)).getValue()), "masked vector target");
        for (var entry : new int[] {0x400, 0x440, 0x460}) {
            check(getFunctionAt(toAddr(entry)) != null, "missing function at " + toAddr(entry));
        }
        check(currentProgram.getFunctionManager().getFunctionCount() == 3, "unexpected function");
        checkBlock("RAM", 0xff2000, 0xffbfff, false);
        checkBlock("IO", 0xffea00, 0xfffeff, true);
        checkBlock("IO_HIGH", 0xffff20, 0xffffff, true);
        check(memory.getBlock(toAddr(0xffff00)) == null, "mapped reserved I/O gap");

        checkConvention("default", "__stdcall");
        checkConvention("__regparam2", "__regparam2");
        checkConvention("__regparam3", "__regparam3");

        var bit = instruction(0x400, "btst", 8);
        check(bit.getScalar(0).getUnsignedValue() == 1 &&
            bit.getDefaultOperandRepresentation(1).endsWith(":32"), "not btst #1,@aa:32");
        var branch = instruction(0x408, "beq", 2);
        check(branch.getFlowType().isConditional() && branch.getFlows()[0].equals(toAddr(0x410)),
            "wrong conditional branch target");
        var call = instruction(0x40a, "jsr", 4);
        check(call.getFlowType().isCall() && call.getFlows()[0].equals(toAddr(0x440)),
            "not jsr @0x440:24");
        instruction(0x40e, "rts", 2);

        emulate(0, 5);
        emulate(2, 7);
        var decompiler = new DecompInterface();
        try {
            check(decompiler.openProgram(currentProgram), decompiler.getLastMessage());
            var result = decompiler.decompileFunction(getFunctionAt(toAddr(0x400)), 30, monitor);
            check(result.decompileCompleted() && result.getDecompiledFunction() != null,
                "decompilation failed: " + result.getErrorMessage());
        } finally {
            decompiler.dispose();
        }
        Files.writeString(Path.of(getScriptArgs()[0]), "PASS\n");
    }

    private void checkBlock(String name, long first, long last, boolean io) {
        var block = currentProgram.getMemory().getBlock(name);
        check(block != null && block.getStart().equals(toAddr(first)) &&
            block.getEnd().equals(toAddr(last)) && !block.isInitialized() && block.isRead() &&
            block.isWrite() && !block.isExecute() && block.isVolatile() == io, "wrong block " + name);
    }

    private void checkConvention(String id, String expected) throws Exception {
        var spec = currentProgram.getLanguage().getCompilerSpecByID(new CompilerSpecID(id));
        check(spec.getDefaultCallingConvention().getName().equals(expected), "wrong default in " + id);
    }

    private Instruction instruction(long offset, String mnemonic, int length) {
        var insn = getInstructionAt(toAddr(offset));
        check(insn != null && insn.getMnemonicString().equalsIgnoreCase(mnemonic) &&
            insn.getLength() == length, "expected " + mnemonic + " at " + toAddr(offset));
        return insn;
    }

    private void emulate(int input, int expected) throws Exception {
        var cpu = new EmulatorHelper(currentProgram);
        try {
            long stack = 0xffbffc;
            var returnTo = toAddr(0x480);
            cpu.writeRegister("er7", stack);
            cpu.writeRegister("er0", 0xdeadbeefL);
            cpu.writeMemory(toAddr(0xff2000), new byte[] {(byte)input});
            cpu.writeMemoryValue(toAddr(stack), 4, returnTo.getOffset());
            cpu.getEmulator().setExecuteAddress(0x400);
            for (int i = 0; i < 10 && !cpu.getExecutionAddress().equals(returnTo); i++) {
                check(cpu.step(monitor), cpu.getLastError());
            }
            check(cpu.getExecutionAddress().equals(returnTo), "routine did not return");
            check(cpu.readRegister("er7").longValue() == stack + 4, "unbalanced stack");
            check(cpu.readRegister("er0").intValue() == expected, "wrong ER0 for input " + input);
        } finally {
            cpu.dispose();
        }
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new IllegalStateException(message);
    }
}
