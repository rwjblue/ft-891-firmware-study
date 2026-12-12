// Isolated DSP 02-05 command-table initialization. Run via tools.check_dsp_command_table.
// @category FT891Study
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.Set;

import c6000.C6000PacketContext;
import c6000.C6000PipelineCompiler;
import ghidra.app.script.GhidraScript;
import ghidra.pcode.exec.BytesPcodeExecutorState;
import ghidra.pcode.exec.PcodeExecutor;
import ghidra.pcode.exec.PcodeExecutorStatePiece;
import ghidra.pcode.exec.PcodeExecutorStatePiece.Reason;
import ghidra.pcode.exec.PcodeStateCallbacks;
import ghidra.pcode.exec.PcodeUseropLibrary;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.address.AddressSetView;
import ghidra.program.model.symbol.SourceType;

public class C674xCommandTable extends GhidraScript {
    private static final int ENTRY = 0x1180ef84, MEMSET = 0x11816780, RESUME = 0x1180efa4;
    private static final int TABLE = 0x11832008, MASK = 0x1183210c, SIZE = 538;
    private static final int SP = 0x11835d20, RETURN = 0x11800000;

    @Override
    protected void run() throws Exception {
        var args = getScriptArgs();
        if (!currentProgram.getLanguageID().toString().equals("C6000:LE:32:default") ||
            !currentProgram.getMinAddress().equals(toAddr(0x11800000)) ||
            !args[0].equals(currentProgram.getExecutableSHA256())) {
            throw new IllegalStateException("Expected verified DSP 02-05 L2 import");
        }
        // One disposable schedule owner for the two code spans. The exact compiler
        // follows CALLP and the software loop without flushing the helper's pipeline.
        // This isolated invocation starts drained with no preceding E1 writes; it
        // does not model the startup caller, interrupts or hardware timing.
        var body = new AddressSet(toAddr(ENTRY), toAddr(0x1180f0fb));
        body.add(toAddr(MEMSET), toAddr(0x1181684f));
        C6000PacketContext.prime(currentProgram, body, monitor);
        var owner = currentProgram.getFunctionManager().createFunction(
            "command_table_probe", toAddr(ENTRY), body, SourceType.USER_DEFINED);
        var schedule = new C6000PipelineCompiler(currentProgram, owner, Set.of()).compile(monitor);
        if (!schedule.covered().hasSameAddresses(body)) {
            throw new IllegalStateException("Unexpected schedule scope");
        }
        var mask = execute(schedule, 0);
        if (!Arrays.equals(mask, execute(schedule, 0x5a5a5a5a))) {
            throw new IllegalStateException("Mask depends on incoming scratch registers");
        }
        Files.write(Path.of(args[1]), mask);
    }

    private byte[] execute(C6000PipelineCompiler.Result schedule, int seed) throws Exception {
        // No RAM is imported into executor state, not even zero-filled L2 gaps.
        var writes = new AddressSet();
        var state = new BytesPcodeExecutorState(currentProgram.getLanguage(), new PcodeStateCallbacks() {
            @Override
            public <A, T> AddressSetView readUninitialized(PcodeExecutorStatePiece<A, T> piece,
                    AddressSetView missing, Reason reason) {
                throw new IllegalStateException("Uninitialized read");
            }

            @Override
            public <A, T> void dataWritten(PcodeExecutorStatePiece<A, T> piece, Address address,
                    int length, T value) {
                if (address.isMemoryAddress()) writes.add(address, address.add(length - 1));
            }
        });
        for (String side : List.of("A", "B")) {
            for (int i = 0; i < 32; i++) {
                var reg = currentProgram.getRegister(side + i).getAddress();
                state.setInt(reg, seed == 0 ? 0 : seed ^ (int)reg.getOffset());
            }
        }
        for (String name : List.of("AMR", "ILC", "RILC", "TSR")) {
            state.setInt(currentProgram.getRegister(name).getAddress(), 0);
        }
        var link = currentProgram.getRegister("B3").getAddress();
        var stack = currentProgram.getRegister("B15").getAddress();
        state.setInt(link, RETURN);
        state.setInt(stack, SP);
        state.setInt(currentProgram.getRegister("B14").getAddress(), 0x11835d28);

        var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(schedule.code()), library.getSymbols(cpu.getLanguage()));
        boolean entered = false, resumed = false, cleared = false;
        for (int i = 0; !frame.isFinished() && i < 50000; i++) {
            long pc = schedule.cycleStarts().getOrDefault(frame.index(), -1L);
            if (pc == MEMSET) entered = true;
            // The last byte is still in flight at the return boundary. A sequential
            // instruction walk or eager memset substitute must not pass this test.
            if (entered && pc == RESUME) {
                resumed = state.inspectInt(link) == RESUME &&
                    writes.contains(toAddr(TABLE), toAddr(TABLE + SIZE - 2)) &&
                    !writes.contains(toAddr(TABLE + SIZE - 1));
            }
            if (resumed && pc == 0x1180efa6) {
                cleared = writes.contains(toAddr(TABLE), toAddr(TABLE + SIZE - 1)) &&
                    Arrays.equals(state.inspectConcrete(toAddr(TABLE), SIZE), new byte[SIZE]);
            }
            cpu.step(frame, library);
        }
        var expected = new AddressSet(toAddr(TABLE), toAddr(TABLE + SIZE - 1));
        expected.add(toAddr(SP - 4), toAddr(SP + 3));
        if (!cleared || !writes.hasSameAddresses(expected) || !frame.isBranch() ||
            state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != RETURN ||
            state.inspectInt(stack) != SP || state.inspectInt(link) != RETURN) {
            throw new IllegalStateException("Incomplete initialization, unexpected writes or bad return");
        }
        byte[] mask = new byte[128];
        for (int i = 0; i < mask.length; i++) {
            short word = state.inspectShort(toAddr(MASK + 2 * i));
            if (word != 0 && word != 1) throw new IllegalStateException("Invalid enable halfword");
            mask[i] = (byte)word;
        }
        return mask;
    }
}
