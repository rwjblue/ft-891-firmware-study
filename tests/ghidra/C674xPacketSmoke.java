// Synthetic packet decoder and execution checks: compact headers and predicated returns.
// @category FT891Study
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Set;

import c6000.C6000PipelineCompiler;
import ghidra.app.script.GhidraScript;
import ghidra.app.util.PseudoDisassembler;
import ghidra.pcode.exec.BytesPcodeExecutorState;
import ghidra.pcode.exec.PcodeExecutor;
import ghidra.pcode.exec.PcodeExecutorStatePiece.Reason;
import ghidra.pcode.exec.PcodeStateCallbacks;
import ghidra.pcode.exec.PcodeUseropLibrary;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.address.AddressSpace;
import ghidra.program.model.pcode.PcodeOp;
import ghidra.program.model.symbol.SourceType;

public class C674xPacketSmoke extends GhidraScript {
    @Override
    protected void run() throws Exception {
        var memory = currentProgram.getMemory();
        // Header parallel bits 14:13 can match any of the three loop encodings.
        // Try three compact layouts with real loops in each packet's first word.
        String[] names = {"SPLOOP", "SPLOOPD", "SPLOOPW"};
        int[] variants = {0, 1, 3};
        int packets = 3 * names.length;
        for (int i = 0; i < packets; i++) {
            int variant = variants[i % names.length];
            int loopBits = (3 << 16) | (1 << 15) | (variant << 13);
            int layout = (1 << 6) | (1 << (i / names.length + 2));
            int predicate = i / names.length + (variant == 3 ? 1 : 0); // SPLOOPW requires creg != 0.
            memory.setInt(toAddr(i * 32 + 28), (14 << 28) | (layout << 21) | loopBits);
            memory.setInt(toAddr(i * 32), (predicate << 29) | (2 << 23) | loopBits);
        }
        // Synthetic register BNOP: target B3, five idle cycles. A skipped
        // conditional return falls through to the unconditional form.
        int ret = (1 << 23) | (3 << 18) | (5 << 13) | 0x362;
        int next = packets * 32;
        for (int invert = 0; invert < 2; invert++) {
            memory.setInt(toAddr(next + invert * 8), ret | (1 << 29) | (invert << 28));
            memory.setInt(toAddr(next + invert * 8 + 4), ret);
        }
        c6000.C6000PacketContext.prime(currentProgram, monitor);
        var decoder = new PseudoDisassembler(currentProgram);
        for (int i = 0; i < packets; i++) {
            String name = names[i % names.length];
            var loop = decoder.disassemble(toAddr(i * 32));
            if (loop == null || loop.getLength() != 4 || !loop.getMnemonicString().endsWith(name)) {
                throw new IllegalStateException("Lost ordinary " + name + " in packet " + i);
            }
            var header = decoder.disassemble(toAddr(i * 32 + 28));
            if (header == null || !header.getMnemonicString().equals("CPKT") || header.getLength() != 4) {
                throw new IllegalStateException("Lost compact header in packet " + i);
            }
        }
        for (int invert = 0; invert < 2; invert++) {
            var start = toAddr(next + invert * 8);
            var body = new AddressSet(start, start.add(7));
            var owner = currentProgram.getFunctionManager().createFunction(
                "conditional_return_" + invert, start, body, SourceType.USER_DEFINED);
            var result = new C6000PipelineCompiler(currentProgram, owner, Set.of()).compile(monitor);
            if (!result.covered().hasSameAddresses(body)) {
                throw new IllegalStateException("Lost register BNOP fallthrough");
            }
        }
        checkIntspDirectReturn();
        checkFreshSubspDirectReturn();
        Files.writeString(Path.of(getScriptArgs()[0]), "PASS\n");
    }

    private static final int B0 = 1 << 29, B1 = 2 << 29, NOT = 1 << 28;
    private static final int BRANCH_B3 = (3 << 18) | 0x362; // B.S2 B3
    private static final int INTSP = (6 << 23) | (5 << 18) | 0x958; // INTSP.L1 A5,A6
    private static final int SUBSP = (6 << 23) | (3 << 18) | (5 << 13) | 0x238; // SUBSP.L1 A5,A3,A6
    private static final int PARALLEL = 1;
    private static final int STW = (5 << 23) | (7 << 18) | (1 << 9) | 0x74; // STW.D1 A5,*+A7[0]
    private static final int ENTRY_LINK = 0x3200, LATE_LINK = 0x2200;
    private static final int INITIAL_A6 = 0xdeadbeef, INITIAL_FADCR = 0x02100025;
    private static final int INEXACT_L1 = 1 << 7;

    private static int mvkS2(int value, int reg) {
        return (reg << 23) | (value << 7) | 0x2a;
    }

    private record TailCase(String name, int delay2, int delay3, int delay4, int delay5,
            int ageAtReturn, int sampledEnable) {}

    private record FpReturnPath(String opcode, int srcA5, int srcA3, int rounded, int e4Offset,
            List<Integer> fallthroughOffsets) {}

    // Round-to-nearest-even: 16,777,217 -> 16,777,216; 1 - 2^-25 -> 1.
    private static final FpReturnPath INTSP_RETURN = new FpReturnPath(
        "INTSP", 16_777_217, 0, 0x4b800000, 24, List.of(0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44));
    private static final FpReturnPath SUBSP_RETURN = new FpReturnPath(
        "SUBSP", 0x3f800000, 0x33000000, 0x3f800000, 36, List.of(0, 4, 8, 12, 16, 20, 28, 32, 36, 40, 44, 48));

    private void checkIntspDirectReturn() throws Exception {
        int disabled = B0 | NOT | INTSP;
        TailCase[] cases = {
            // Clear B0 after E1: a reread would enable the conversion on the taken path.
            new TailCase("disabled_intsp", 0, disabled, mvkS2(0, 0), 0, 3, 0),
            // B1 could disable INTSP at runtime, but B0's branch edge proves nothing about it.
            new TailCase("unknown_intsp", 0, B1 | NOT | INTSP, 0, 0, 3, -1),
            new TailCase("enabled_intsp", 0, B0 | INTSP, 0, 0, 3, 1),
            // Clear B0 before INTSP E1 and restore it before return landing: a reread would hide the effect.
            new TailCase("changed_before_intsp", mvkS2(0, 0), disabled, mvkS2(1, 0), 0, 3, 1),
            new TailCase("disabled_intsp_with_store", 0, disabled, STW, 0, 3, 0),
            new TailCase("disabled_intsp_with_pending_branch", 0, disabled, BRANCH_B3, 0, 3, 0),
            new TailCase("disabled_intsp_with_issued_branch", 0, disabled, 0, BRANCH_B3, 3, 0),
            new TailCase("intsp_first_issued_at_landing", 0, 0, 0, disabled, 1, -1),
            // A sampled false effect of a different instruction is still refused.
            new TailCase("disabled_intspu", 0, B0 | NOT | ((INTSP & ~0x40) | 0x20), 0, 0, 3, 0),
        };
        var memory = currentProgram.getMemory();
        int base = 0x200, stride = 64;
        var block = memory.createInitializedBlock("intsp_direct_return", toAddr(base),
            stride * cases.length, (byte)0, monitor, false);
        block.setExecute(true);
        for (int i = 0; i < cases.length; i++) {
            TailCase tail = cases[i];
            int start = base + i * stride;
            int[] words = {B0 | BRANCH_B3, mvkS2(LATE_LINK, 3), tail.delay2(), tail.delay3(),
                tail.delay4(), tail.delay5(), BRANCH_B3, 0, 0, 0, 0, 0};
            for (int j = 0; j < words.length; j++) memory.setInt(toAddr(start + 4 * j), words[j]);
        }
        c6000.C6000PacketContext.prime(currentProgram, new AddressSet(block.getStart(), block.getEnd()), monitor);
        for (int i = 0; i < cases.length; i++) {
            TailCase tail = cases[i];
            int start = base + i * stride;
            var entry = toAddr(start);
            var body = new AddressSet(entry, entry.add(47));
            var owner = currentProgram.getFunctionManager().createFunction(
                tail.name(), entry, body, SourceType.USER_DEFINED);
            var compiler = new C6000PipelineCompiler(currentProgram, owner, Set.of());
            if (i == 0) {
                var schedule = compiler.compile(monitor);
                checkFpReturnPath(schedule, start, true, 1, INTSP_RETURN);
                checkFpReturnPath(schedule, start, false, 0, INTSP_RETURN);
                continue;
            }
            try {
                compiler.compile(monitor);
            } catch (IllegalArgumentException e) {
                int flight = start + (tail.ageAtReturn() == 1 ? 20 : 12);
                String expected = "next=[Flight[pc=" + flight + ", age=" + tail.ageAtReturn()
                    + ", predicateTruth=" + tail.sampledEnable() + ",";
                if (!e.getMessage().contains("return leaves architectural pipeline effects pending")
                        || !e.getMessage().contains(expected)
                        || (tail.delay4() == STW && !e.getMessage().contains(
                            "Flight[pc=" + (start + 16) + ", age=2, predicateTruth=1,"))) {
                    throw new IllegalStateException(tail.name() + " refused at the wrong boundary", e);
                }
                continue;
            }
            throw new IllegalStateException(tail.name() + " compiled with a refused return tail");
        }
    }

    private record SubspTail(String name, int branchGuard, int delay4, int delay5, int parallelDelay5,
            int refusedFlightAge) {}

    private void checkFreshSubspDirectReturn() throws Exception {
        int disabled = B0 | NOT | SUBSP;
        SubspTail[] cases = {
            // On the taken edge the parallel MVK would enable SUBSP if read after E1.
            new SubspTail("fresh_subsp_not_b0", B0, 0, disabled, mvkS2(0, 0), 0),
            // On fallthrough the parallel MVK clears B0, but the old enable must survive to E4.
            new SubspTail("fresh_subsp_b0", B0 | NOT, 0, B0 | SUBSP, mvkS2(0, 0), 0),
            new SubspTail("fresh_subsp_unknown", B0, 0, B1 | NOT | SUBSP, 0, 1),
            new SubspTail("fresh_subsp_enabled", B0, 0, B0 | SUBSP, 0, 1),
            new SubspTail("subsp_guard_changed_before_issue", B0, mvkS2(0, 0), disabled, 0, 1),
            new SubspTail("subsp_guard_disabled_after_sample", B0, 0, B0 | SUBSP, mvkS2(0, 0), 1),
            new SubspTail("fresh_subsp_with_live_store", B0, STW, disabled, 0, 1),
            new SubspTail("aged_disabled_subsp", B0, disabled, 0, 0, 2),
        };
        var memory = currentProgram.getMemory();
        int base = 0x600, stride = 64;
        var block = memory.createInitializedBlock("fresh_subsp_direct_return", toAddr(base),
            stride * cases.length, (byte)0, monitor, false);
        block.setExecute(true);
        for (int i = 0; i < cases.length; i++) {
            SubspTail tail = cases[i];
            int start = base + i * stride;
            // The optional parallel word does not consume another delay cycle.
            int[] words = {tail.branchGuard() | BRANCH_B3, mvkS2(LATE_LINK, 3), 0, 0, tail.delay4(),
                tail.delay5() | (tail.parallelDelay5() == 0 ? 0 : PARALLEL), tail.parallelDelay5(),
                BRANCH_B3, 0, 0, 0, 0, 0};
            for (int j = 0; j < words.length; j++) memory.setInt(toAddr(start + 4 * j), words[j]);
        }
        c6000.C6000PacketContext.prime(currentProgram, new AddressSet(block.getStart(), block.getEnd()), monitor);
        for (int i = 0; i < cases.length; i++) {
            SubspTail tail = cases[i];
            int start = base + i * stride;
            var entry = toAddr(start);
            var body = new AddressSet(entry, entry.add(51));
            var owner = currentProgram.getFunctionManager().createFunction(
                tail.name(), entry, body, SourceType.USER_DEFINED);
            var compiler = new C6000PipelineCompiler(currentProgram, owner, Set.of());
            int age = tail.refusedFlightAge();
            if (age == 0) {
                var schedule = compiler.compile(monitor);
                int takenB0 = tail.branchGuard() == B0 ? 1 : 0;
                checkFpReturnPath(schedule, start, true, takenB0, SUBSP_RETURN);
                checkFpReturnPath(schedule, start, false, 1 - takenB0, SUBSP_RETURN);
                continue;
            }
            try {
                compiler.compile(monitor);
            } catch (IllegalArgumentException e) {
                int flight = start + (age == 1 ? 20 : 16);
                String expected = "Flight[pc=" + flight + ", age=" + age
                    + ", predicateTruth=" + (age == 1 ? -1 : 0) + ",";
                String message = e.getMessage();
                int next = message.indexOf("; next=");
                String pending = next < 0 ? "" : message.substring(next);
                if (!message.contains("return leaves architectural pipeline effects pending; source=State[pc="
                        + (start + 20) + ",") || !pending.contains(expected)
                        || (tail.delay4() == STW && !pending.contains(
                            "Flight[pc=" + (start + 16) + ", age=2, predicateTruth=1,"))) {
                    throw new IllegalStateException(tail.name() + " refused at the wrong boundary", e);
                }
                continue;
            }
            throw new IllegalStateException(tail.name() + " compiled with a refused return tail");
        }
    }

    private void checkFpReturnPath(C6000PipelineCompiler.Result schedule, int start, boolean taken,
            int initialB0, FpReturnPath path) {
        var language = currentProgram.getLanguage();
        var state = new BytesPcodeExecutorState(language, new PcodeStateCallbacks() {});
        var pc = language.getProgramCounter().getAddress();
        var link = currentProgram.getRegister("B3").getAddress();
        var dest = currentProgram.getRegister("A6").getAddress();
        var fadcr = currentProgram.getRegister("FADCR").getAddress();
        var b0 = currentProgram.getRegister("B0").getAddress();
        state.setInt(pc, start);
        state.setInt(link, ENTRY_LINK);
        state.setInt(b0, initialB0);
        state.setInt(currentProgram.getRegister("ILC").getAddress(), 0);
        state.setInt(currentProgram.getRegister("RILC").getAddress(), 0);
        state.setInt(currentProgram.getRegister("A5").getAddress(), path.srcA5());
        state.setInt(currentProgram.getRegister("A3").getAddress(), path.srcA3());
        state.setInt(dest, INITIAL_A6);
        state.setInt(fadcr, INITIAL_FADCR);
        var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ) {
            @Override
            protected void afterLoad(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
                throw new IllegalStateException("Unexpected load in " + path.opcode() + " return");
            }

            @Override
            protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
                throw new IllegalStateException("Unexpected store in " + path.opcode() + " return");
            }
        };
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(schedule.code()), library.getSymbols(cpu.getLanguage()));
        int inexactFadcr = INITIAL_FADCR | INEXACT_L1;
        List<Integer> offsets = new ArrayList<>();
        for (int step = 0; !frame.isFinished() && step < 10000; step++) {
            Long cycle = schedule.cycleStarts().get(frame.index());
            if (cycle != null) {
                int offset = Math.toIntExact(cycle - start);
                offsets.add(offset);
                // Observe the state entering E4 and again at the very next advance.
                boolean committed = !taken && offset > path.e4Offset();
                if (state.inspectInt(dest) != (committed ? path.rounded() : INITIAL_A6)
                        || state.inspectInt(fadcr) != (committed ? inexactFadcr : INITIAL_FADCR)) {
                    throw new IllegalStateException("Wrong " + path.opcode()
                        + " destination or sticky flags at cycle offset " + offset);
                }
            }
            cpu.step(frame, library);
        }
        var expected = taken ? path.fallthroughOffsets().subList(0, 6) : path.fallthroughOffsets();
        if (!frame.isBranch() || !offsets.equals(expected)
                || state.inspectInt(pc) != (taken ? ENTRY_LINK : LATE_LINK)
                || state.inspectInt(link) != LATE_LINK || state.inspectInt(b0) != 0) {
            throw new IllegalStateException("Wrong " + path.opcode() + " return target or advancing cycles: taken="
                + taken + ", cycle offsets=" + offsets);
        }
        if (state.inspectInt(dest) != (taken ? INITIAL_A6 : path.rounded())
                || state.inspectInt(fadcr) != (taken ? INITIAL_FADCR : inexactFadcr)) {
            throw new IllegalStateException("Wrong " + path.opcode() + " destination or sticky flags: taken=" + taken);
        }
    }
}
