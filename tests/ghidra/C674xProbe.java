// Isolated DSP 02-05 routines. Run via tools.check_dsp_execution.
// @category FT891Study
import java.io.ByteArrayOutputStream;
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

public class C674xProbe extends GhidraScript {
    private static final int DOWN = 0x1180c1d0, UP = 0x1180c208;
    private static final int ENTRY = 0x1180ef84, MEMSET = 0x11816780, RESUME = 0x1180efa4;
    private static final int TABLE = 0x11832008, MASK = 0x1183210c, SIZE = 538;
    private static final int RINGS = 0x11833218, THR = 0x01c42000, IER = THR + 4, LSR = THR + 20;
    private static final int SP = 0x11835d20, RETURN = 0x11800000;

    @Override
    protected void run() throws Exception {
        var args = getScriptArgs();
        if (!currentProgram.getLanguageID().toString().equals("C6000:LE:32:default") ||
            !currentProgram.getMinAddress().equals(toAddr(0x11800000)) ||
            !args[0].equals(currentProgram.getExecutableSHA256())) {
            throw new IllegalStateException("Expected verified DSP 02-05 L2 import");
        }
        var result = new ByteArrayOutputStream();
        result.writeBytes(commandMask());
        var rings = compileInitializer(0x1180f254, 0x1180f2e0);
        for (int seed : new int[]{0, 0x5a5a5a5a}) executeRings(rings, seed, result);
        var down = compileLeaf(DOWN, UP);
        var up = compileLeaf(UP, 0x1180c240);
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            executeEdge(down, 0, seed, result);
            for (int n : new int[]{2, 4, 6}) executeEdge(up, n, seed, result);
        }
        // Include the return's complete delay window, not just the shorter
        // decompiler body. The next function starts at the exclusive end.
        var change = compileLeaf(0x11802f04, 0x11802fa8);
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int old = 0; old < 10; old++) {
                for (int mode = 0; mode < 10; mode++) {
                    if (old != mode) executeModeChange(change, old, mode, seed, result);
                }
            }
        }
        var pop = compileRoutine(0x1180f3f4, 0x1180f454, false);
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int head = 0; head < 32; head++) executeReceive(pop, head, seed, result);
        }
        var push = compileRoutine(0x1180f2e0, 0x1180f3c0, false);
        var drain = compileRoutine(0x1180f100, 0x1180f194, false);
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int head = 0; head < 32; head++) executeReplies(push, drain, head, seed, result);
        }
        Files.write(Path.of(args[1]), result.toByteArray());
    }

    private C6000PipelineCompiler.Result compileInitializer(int first, int end) throws Exception {
        return compileRoutine(first, end, true);
    }

    private C6000PipelineCompiler.Result compileRoutine(int first, int end, boolean withMemset)
            throws Exception {
        // Follow calls through memset without flushing its pipeline. Each initializer
        // needs its own schedule, but the same helper cannot belong to two functions.
        var body = new AddressSet(toAddr(first), toAddr(end - 1));
        if (withMemset) body.add(toAddr(MEMSET), toAddr(0x1181684f));
        C6000PacketContext.prime(currentProgram, body, monitor);
        var functions = currentProgram.getFunctionManager();
        var owner = functions.createFunction("routine_probe", toAddr(first), body, SourceType.USER_DEFINED);
        try {
            var schedule = new C6000PipelineCompiler(currentProgram, owner, Set.of()).compile(monitor);
            if (!schedule.covered().hasSameAddresses(body)) {
                throw new IllegalStateException("Unexpected routine scope");
            }
            return schedule;
        } finally {
            functions.removeFunction(toAddr(first));
        }
    }

    private byte[] commandMask() throws Exception {
        var schedule = compileInitializer(ENTRY, 0x1180f0fc);
        var mask = execute(schedule, 0);
        if (!Arrays.equals(mask, execute(schedule, 0x5a5a5a5a))) {
            throw new IllegalStateException("Mask depends on incoming scratch registers");
        }
        return mask;
    }

    private void executeRings(C6000PipelineCompiler.Result schedule, int seed,
            ByteArrayOutputStream result) throws Exception {
        var writes = new AddressSet();
        var state = initialState(seed, writes);
        runUart(schedule, state, 2);
        var expected = new AddressSet(toAddr(RINGS), toAddr(RINGS + 79));
        expected.add(toAddr(IER));
        expected.add(toAddr(SP - 4), toAddr(SP + 3));
        if (!writes.hasSameAddresses(expected)) throw new IllegalStateException("Bad UART0 init writes");
        result.writeBytes(state.inspectConcrete(toAddr(RINGS), 80));
        result.writeBytes(state.inspectConcrete(toAddr(IER), 1));
    }

    private void runUart(C6000PipelineCompiler.Result schedule, BytesPcodeExecutorState state,
            int expectedFills) throws Exception {
        var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(schedule.code()), library.getSymbols(cpu.getLanguage()));
        int fills = 0;
        for (int i = 0; !frame.isFinished() && i < 50000; i++) {
            if (schedule.cycleStarts().getOrDefault(frame.index(), -1L) == MEMSET) fills++;
            cpu.step(frame, library);
        }
        if (fills != expectedFills || !frame.isBranch() ||
            state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != RETURN ||
            state.inspectInt(currentProgram.getRegister("B3").getAddress()) != RETURN ||
            state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
            throw new IllegalStateException("Unexpected UART0 calls or return");
        }
    }

    private void executeReceive(C6000PipelineCompiler.Result pop, int start, int seed,
            ByteArrayOutputStream result) throws Exception {
        var writes = new AddressSet();
        var state = initialState(seed, writes);
        var value = currentProgram.getRegister("A4").getAddress();
        state.setInt(currentProgram.getRegister("CSR").getAddress(), 1);
        // Full and empty have identical cursors. Never refill between pops.
        int head = 0x11833242, tail = head + 2, count = head + 4;
        state.setShort(toAddr(head), (short)start);
        state.setShort(toAddr(tail), (short)start);
        state.setShort(toAddr(count), (short)32);
        byte[] ring = new byte[32];
        for (int i = 0; i < ring.length; i++) ring[i] = (byte)(32 * start + i);
        state.setVar(toAddr(head + 6), ring.length, false, ring);
        var changed = new AddressSet(toAddr(head), toAddr(head + 1));
        changed.add(toAddr(count), toAddr(count + 1));
        for (int remaining = 32; remaining >= 0; remaining--) {
            // Poison the return value so a missing result cannot look like a byte or -1.
            state.setInt(value, 0x12345678);
            writes.clear();
            runUart(pop, state, 0);
            if (remaining == 0 ? !writes.isEmpty() : !writes.hasSameAddresses(changed)) {
                throw new IllegalStateException("Unexpected UART0 receive writes");
            }
            result.writeBytes(state.inspectConcrete(value, 4));
            result.writeBytes(state.inspectConcrete(toAddr(head), 6));
        }
    }

    private void executeReplies(C6000PipelineCompiler.Result push, C6000PipelineCompiler.Result drain,
            int head, int seed, ByteArrayOutputStream result) throws Exception {
        var writes = new AddressSet();
        var ports = new ByteArrayOutputStream();
        var state = initialState(seed, writes, ports);
        var csr = currentProgram.getRegister("CSR").getAddress();
        state.setInt(csr, seed == 0 ? 0 : 1);
        // Start empty at each possible wrap position. Keep the same RAM across
        // all six drained calls, but supply the line status at each boundary.
        int next = RINGS;
        for (int word : new int[]{1, head, head, 0, 0}) {
            state.setShort(toAddr(next), (short)word);
            next += 2;
        }
        byte[] ring = new byte[32];
        Arrays.fill(ring, (byte)0x5a);
        state.setVar(toAddr(next), ring.length, false, ring);
        state.setVar(toAddr(IER), 1, false, new byte[]{1});
        var allowed = new AddressSet(toAddr(RINGS), toAddr(RINGS + 41));
        allowed.add(toAddr(THR));
        allowed.add(toAddr(IER));
        // Immediate send; blocked send; enqueue while busy despite THRE;
        // blocked drain; two ready drains. Vary the other LSR bits by seed.
        int[] input = {0x96, 0x31, 0xe2};
        for (int step = 0; step < 6; step++) {
            boolean enqueue = step < input.length;
            if (enqueue) state.setInt(currentProgram.getRegister("A4").getAddress(), input[step]);
            boolean ready = step != 1 && step != 3;
            state.setInt(toAddr(LSR), (seed == 0 ? 0 : 0xdf) | (ready ? 0x20 : 0));
            writes.clear();
            ports.reset();
            runUart(enqueue ? push : drain, state, 0);
            // The first push leaves CSR at 1 even when it started at 0.
            if (!allowed.contains(writes) || state.inspectInt(csr) != 1) {
                throw new IllegalStateException("Unexpected UART0 reply writes or CSR");
            }
            result.writeBytes(state.inspectConcrete(toAddr(RINGS), 42));
            result.write(ports.size());
            result.writeBytes(ports.toByteArray());
        }
    }

    private C6000PipelineCompiler.Result compileLeaf(int first, int end) throws Exception {
        var body = new AddressSet(toAddr(first), toAddr(end - 1));
        C6000PacketContext.prime(currentProgram, body, monitor);
        var owner = currentProgram.getFunctionManager().createFunction(
            "probe_" + Integer.toHexString(first), toAddr(first), body, SourceType.USER_DEFINED);
        var compiler = new C6000PipelineCompiler(currentProgram, owner, Set.of());
        // Each invocation starts drained, with no incoming E1 writes.
        // These leaves still have pending stores when the return lands.
        var tail = new C6000PipelineCompiler.StoreTailContract(2,
            "Isolated leaf: no caller, interrupt or observer issues during two idle advances");
        var schedule = compiler.compileStoreTail(tail).schedule();
        if (!schedule.covered().hasSameAddresses(body)) throw new IllegalStateException("Bad scope");
        return schedule;
    }

    private void executeEdge(C6000PipelineCompiler.Result schedule, int releaseCount, int seed,
            ByteArrayOutputStream result) throws Exception {
        var writes = new AddressSet();
        var state = initialState(seed, writes);
        // Only key-up reads RAM: the configured subdivision count, not a
        // curve or a predicted gain. Leave all five destination fields absent.
        if (releaseCount != 0) state.setShort(toAddr(0x11831a90), (short)releaseCount);
        executeLeaf(schedule, state, writes, 2, 6);
        var expected = new AddressSet(toAddr(0x11831a80), toAddr(0x11831a81));
        expected.add(toAddr(0x11831a92), toAddr(0x11831a97));
        expected.add(toAddr(0x11831a9a), toAddr(0x11831a9d));
        if (!writes.hasSameAddresses(expected)) {
            throw new IllegalStateException("Unexpected CW transition writes");
        }
        for (var range : expected) {
            result.writeBytes(state.inspectConcrete(range.getMinAddress(), (int)range.getLength()));
        }
    }

    private void executeLeaf(C6000PipelineCompiler.Result schedule, BytesPcodeExecutorState state,
            AddressSet writes, int atReturn, int afterOneIdle) throws Exception {
        writes.clear();
        var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(schedule.code()), library.getSymbols(cpu.getLanguage()));
        int idle = 0;
        for (int i = 0; !frame.isFinished() && i < 50000; i++) {
            long pc = schedule.cycleStarts().getOrDefault(frame.index(), -1L);
            if (pc == C6000PipelineCompiler.POST_RETURN_IDLE_PC) {
                if (writes.getNumAddresses() != (idle == 0 ? atReturn : afterOneIdle)) {
                    throw new IllegalStateException("Unexpected store retirement");
                }
                idle++;
            }
            cpu.step(frame, library);
        }
        if (idle != 2 || !frame.isBranch() ||
            state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != RETURN ||
            state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
            throw new IllegalStateException("Incomplete leaf or bad return");
        }
    }

    private void executeModeChange(C6000PipelineCompiler.Result schedule, int old, int mode,
            int seed, ByteArrayOutputStream result) throws Exception {
        var writes = new AddressSet();
        var state = initialState(seed, writes);
        int active = 0x1182db8c, cache = 0x1182db8e, cwWidth = 0x11832074;
        state.setShort(toAddr(0x1183206e), (short)mode);
        state.setShort(toAddr(active), (short)old);
        // Both CW cache slots start equal to the command register. A comparison
        // alone would not trigger a rebuild on either return to CW.
        short saved = (short)(seed == 0 ? 11 : 4);
        state.setShort(toAddr(cwWidth), saved);
        for (int i = 0; i < 10; i++) {
            state.setShort(toAddr(cache + 2 * i), (short)(i == 2 || i == 7 ? saved : i % 3));
        }
        executeLeaf(schedule, state, writes, 1164, 1168);
        var expected = new AddressSet(toAddr(active), toAddr(active + 1));
        expected.add(toAddr(cache + 2 * mode), toAddr(cache + 2 * mode + 1));
        for (int[] region : new int[][]{
                {0x1182dbac, 4}, {0x1182de00, 384}, {0x1182df88, 4},
                {0x1182e1dc, 384}, {0x1182e368, 4}, {0x1182e370, 384}}) {
            int base = region[0], size = region[1];
            expected.add(toAddr(base), toAddr(base + size - 1));
            if (!Arrays.equals(state.inspectConcrete(toAddr(base), size), new byte[size])) {
                throw new IllegalStateException("Nonzero filter history");
            }
        }
        if (!writes.hasSameAddresses(expected)) throw new IllegalStateException("Bad mode write set");
        result.writeBytes(state.inspectConcrete(toAddr(active), 22));
        result.writeBytes(state.inspectConcrete(toAddr(cwWidth), 2));
    }

    private BytesPcodeExecutorState initialState(int seed, AddressSet writes) {
        return initialState(seed, writes, null);
    }

    private BytesPcodeExecutorState initialState(int seed, AddressSet writes, ByteArrayOutputStream ports) {
        // No RAM is imported into executor state, not even zero-filled L2 gaps.
        var state = new BytesPcodeExecutorState(currentProgram.getLanguage(), new PcodeStateCallbacks() {
            @Override
            public <A, T> AddressSetView readUninitialized(PcodeExecutorStatePiece<A, T> piece,
                    AddressSetView missing, Reason reason) {
                throw new IllegalStateException("Uninitialized read");
            }

            @Override
            public <A, T> void dataWritten(PcodeExecutorStatePiece<A, T> piece, Address address,
                    int length, T value) {
                if (!address.isMemoryAddress()) return;
                writes.add(address, address.add(length - 1));
                // Preserve repeated stores and their order, not just the last IER value.
                long offset = address.getOffset();
                if (ports != null && (offset == THR || offset == IER)) {
                    if (length != 1) throw new IllegalStateException("Expected byte port write");
                    ports.write((int)offset - THR);
                    ports.write(((byte[])value)[0]);
                }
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
        state.setInt(currentProgram.getRegister("B3").getAddress(), RETURN);
        state.setInt(currentProgram.getRegister("B15").getAddress(), SP);
        state.setInt(currentProgram.getRegister("B14").getAddress(), 0x11835d28);
        return state;
    }

    private byte[] execute(C6000PipelineCompiler.Result schedule, int seed) throws Exception {
        var writes = new AddressSet();
        var state = initialState(seed, writes);
        var link = currentProgram.getRegister("B3").getAddress();
        var stack = currentProgram.getRegister("B15").getAddress();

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
