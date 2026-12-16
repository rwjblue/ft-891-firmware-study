// Synthetic packet decoder and execution checks: compact headers, predicated returns and MPY32U.
// @category FT891Study
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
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
        checkMpy32u();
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

    private static final int OLD_LO = 0x11223344, OLD_HI = 0x55667788;
    private static final int CROSS = 1 << 12;
    private int nextMpy32uCase = 0x1000;

    // SPRUFE8B p.372: full32 fields dst_e[27:23], src2[22:18], src1[17:13], x[12], s[1], p[0].
    private static int mpy32u(int side, int src1, int src2, int evenDest) {
        return (evenDest << 23) | (src2 << 18) | (src1 << 13) | 0x630 | (side << 1);
    }

    private static int copyL(int side, int src, int dst) {
        return (dst << 23) | (src << 18) | 0x58 | (side << 1); // ADD .L #0, src, dst
    }

    private static int copyS1(int src, int dst) {
        return (dst << 23) | (src << 18) | 0x1a0; // ADD .S1 #0, src, dst
    }

    private static int mvkS1(int value, int reg) {
        return mvkS2(value, reg) & ~2;
    }

    private record Mpy32uWatch(String register, int... values) {}
    private record Mpy32uProgram(int start, C6000PipelineCompiler.Result schedule) {}

    private void checkMpy32u() throws Exception {
        int mpyA = mpy32u(0, 4, 5, 6), mpyB = mpy32u(1, 4, 5, 6);
        checkMpy32uPacketOld(mpyA);
        checkMpy32uPredicates(mpyA);
        checkMpy32uAgedCrossPorts();

        // A4 is the only high-bit input on .M1; B5 is the only one on .M2.
        // At C+1 reuse both units; the second pair in each bank starts as its two inputs.
        runMpy32u("mpy32u_adjacent_issues", new int[] {mpyA | PARALLEL, mpyB,
                mpy32u(0, 8, 9, 8) | PARALLEL, mpy32u(1, 8, 9, 8), 0, mvkS1(7, 10), 0, 0},
            List.of(0, 8, 16, 20, 24, 28), 0,
            Map.of("A4", 0xffffffff, "A5", 3, "B4", 3, "B5", 0x80000000), Map.of("A10", 7),
            new Mpy32uWatch("A6", OLD_LO, OLD_LO, OLD_LO, OLD_LO, 0xfffffffd),
            new Mpy32uWatch("A7", OLD_HI, OLD_HI, OLD_HI, OLD_HI, 2),
            new Mpy32uWatch("B6", OLD_LO, OLD_LO, OLD_LO, OLD_LO, 0x80000000),
            new Mpy32uWatch("B7", OLD_HI, OLD_HI, OLD_HI, OLD_HI, 1),
            new Mpy32uWatch("A8", 0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff, 0x80000000),
            new Mpy32uWatch("A9", 0x80000000, 0x80000000, 0x80000000, 0x80000000, 0x80000000, 0x7fffffff),
            new Mpy32uWatch("B8", 0x80000000, 0x80000000, 0x80000000, 0x80000000, 0x80000000, 0x80000000),
            new Mpy32uWatch("B9", 0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff, 0x7fffffff));

        for (int cross : new int[] {0, CROSS}) {
            // E1 ALU producer then either a local read or the documented X dependency.
            int producer = cross == 0 ? mvkS2(3, 5) : mvkS1(3, 5);
            runMpy32u("mpy32u_e1_source_" + cross, new int[] {producer, mpyB | cross, 0, 0, 0, 0},
                List.of(0, 4, 8, 12, 16, 20), cross == 0 ? 0 : 1,
                Map.of("B4", 0xffffffff, "B5", 2, "A5", 9), Map.of(cross == 0 ? "B5" : "A5", 3),
                new Mpy32uWatch("B6", OLD_LO, OLD_LO, OLD_LO, OLD_LO, OLD_LO, 0xfffffffd),
                new Mpy32uWatch("B7", OLD_HI, OLD_HI, OLD_HI, OLD_HI, OLD_HI, 2));
        }
        // E1 may write the same half in the issue packet, three advances before E4.
        runMpy32u("mpy32u_earlier_same_half", new int[] {mpyA | PARALLEL, mvkS1(9, 6), 0, 0, 0, 0},
            List.of(0, 8, 12, 16, 20), 0, Map.of("A4", 2, "A5", 3), Map.of(),
            new Mpy32uWatch("A6", OLD_LO, 9, 9, 9, 6),
            new Mpy32uWatch("A7", OLD_HI, OLD_HI, OLD_HI, OLD_HI, 0));

        for (int guard : new int[] {0, 7}) {
            // Different units, same predicate sample identity across issue cycles: no actual alias.
            runMpy32u("mpy32u_resolved_alias_" + guard,
                new int[] {B0 | mpyA, 0, 0, B0 | NOT | mvkS1(9, 7), 0},
                List.of(0, 4, 8, 12, 16), 0, Map.of("A4", 2, "A5", 3, "B0", guard), Map.of(),
                new Mpy32uWatch("A6", OLD_LO, OLD_LO, OLD_LO, OLD_LO, guard == 0 ? OLD_LO : 6),
                new Mpy32uWatch("A7", OLD_HI, OLD_HI, OLD_HI, OLD_HI, guard == 0 ? 9 : 0));
        }
        checkMpy32uRefusals(mpyA, mpyB);
    }

    private void checkMpy32uPacketOld(int mpyA) throws Exception {
        int[] words = new int[13]; // A plain NOP at entry establishes in-scope write history.
        words[1] = mpyA | CROSS | PARALLEL;
        words[2] = mvkS2(3, 5) | PARALLEL; // same-packet overwrite of the actual X source B5
        Map<String, Integer> reads = new LinkedHashMap<>();
        for (int cycle = 0; cycle <= 4; cycle++) {
            int lo = 10 + 2 * cycle, hi = lo + 1;
            words[3 + 2 * cycle] = copyL(0, 6, lo) | PARALLEL;
            words[4 + 2 * cycle] = copyS1(7, hi);
            reads.put("A" + lo, cycle < 4 ? OLD_LO : 1);
            reads.put("A" + hi, cycle < 4 ? OLD_HI : 0xfffffffe);
        }
        reads.put("B5", 3);
        runMpy32u("mpy32u_packet_old_x", words, List.of(0, 4, 20, 28, 36, 44), 0,
            Map.of("A4", 0xffffffff, "A5", 2, "B5", 0xffffffff), reads,
            new Mpy32uWatch("A6", OLD_LO, OLD_LO, OLD_LO, OLD_LO, OLD_LO, 1),
            new Mpy32uWatch("A7", OLD_HI, OLD_HI, OLD_HI, OLD_HI, OLD_HI, 0xfffffffe));
    }

    private void checkMpy32uPredicates(int mpyA) throws Exception {
        for (int sense : new int[] {0, NOT}) {
            for (int oldGuard : new int[] {0, 0x40000003}) {
                boolean enabled = (sense == NOT) == (oldGuard == 0);
                int newGuard = oldGuard == 0 ? 7 : 0;
                runMpy32u("mpy32u_e1_predicate_" + sense + "_" + oldGuard,
                    new int[] {B0 | sense | mpyA | PARALLEL, mvkS2(newGuard, 0) | PARALLEL,
                        mvkS1(2, 4), mvkS1(3, 5), 0, 0, 0},
                    List.of(0, 12, 16, 20, 24), 0, Map.of("A4", 0xffffffff, "A5", 0x80000000, "B0", oldGuard),
                    Map.of("B0", newGuard, "A4", 2, "A5", 3),
                    new Mpy32uWatch("A6", OLD_LO, OLD_LO, OLD_LO, OLD_LO, enabled ? 0x80000000 : OLD_LO),
                    new Mpy32uWatch("A7", OLD_HI, OLD_HI, OLD_HI, OLD_HI, enabled ? 0x7fffffff : OLD_HI));
            }
        }
    }

    private void checkMpy32uAgedCrossPorts() throws Exception {
        int addDpX = (10 << 23) | (4 << 18) | (12 << 13) | CROSS | 0x318; // ADDDP.L1X A13:A12,B5:B4,A11:A10
        int mpyB5 = mpy32u(0, 4, 5, 8) | CROSS;
        int mpyB6 = mpy32u(0, 4, 6, 8) | CROSS;
        // ADDDP still occupies .L1 and samples B5 in E2, at the multiply's E1.
        refuseMpy32u("mpy32u_aged_x_different_word", "cross-path port conflict with aged read: different words",
            0, addDpX, mpyB6, 0, 0, 0, 0);
        refuseMpy32u("mpy32u_aged_x_third_user", "cross-path port conflict with aged read: more than two users",
            0, addDpX, mpyB5 | PARALLEL, copyS1(5, 14) | CROSS, 0, 0, 0, 0);

        // Two readers may share B5; one advance later the DP flight no longer uses 1X.
        // Both additions are 1.0 + 1.0; the multiplications use integer 2 * B5 or 2 * B6.
        var initial = Map.of("A4", 2, "A12", 0, "A13", 0x3ff00000, "B4", 0, "B5", 0x3ff00000, "B6", 3);
        var offsets = List.of(0, 4, 8, 12, 16, 20, 24);
        runMpy32u("mpy32u_aged_x_shared_word", new int[] {0, addDpX, mpyB5, 0, 0, 0, 0},
            offsets, 0, initial, Map.of("A8", 0x7fe00000, "A9", 0, "A10", 0, "A11", 0x40000000));
        runMpy32u("mpy32u_aged_x_inactive_phase", new int[] {0, addDpX, 0, mpyB6, 0, 0, 0},
            offsets, 0, initial, Map.of("A8", 6, "A9", 0, "A10", 0, "A11", 0x40000000));
    }

    private void checkMpy32uRefusals(int mpyA, int mpyB) throws Exception {
        int mpy16A = (10 << 23) | (5 << 18) | (4 << 13) | 0xc80; // MPY.M1 A4,A5,A10 (E2)
        int mpy16B = (5 << 23) | (7 << 18) | (4 << 13) | 0xc82; // MPY.M2 B4,B7,B5 (E2)
        refuseMpy32u("mpy32u_issue_collision", "functional-unit collision",
            B0 | mpyA | PARALLEL, B0 | NOT | mpy16A, 0, 0, 0);
        refuseMpy32u("mpy32u_port_collision", "MPY32U result write-port conflict", mpyA, 0, mpy16A, 0);
        refuseMpy32u("mpy32u_complementary_port_collision", "MPY32U result write-port conflict",
            B0 | mpyA, 0, B0 | NOT | mpy16A, 0);
        refuseMpy32u("mpy32u_disabled_port_collision", "MPY32U result write-port conflict",
            mvkS2(0, 0), B0 | mpyA, 0, mpy16A, 0);
        for (int half : new int[] {6, 7}) {
            refuseMpy32u("mpy32u_simultaneous_alias_" + half, "potential simultaneous MPY32U register writes",
                mpyA, 0, 0, mvkS1(9, half));
            refuseMpy32u("mpy32u_outgoing_x_" + half, "cross-path dependency after a delayed write",
                mpyA, 0, 0, 0, copyL(1, half, 10) | CROSS);
        }
        refuseMpy32u("mpy32u_changed_alias_guard", "potential simultaneous MPY32U register writes",
            B0 | mpyA, mvkS2(0, 0), 0, B0 | NOT | mvkS1(9, 7));
        int peerX = copyL(0, 5, 10) | CROSS;
        refuseMpy32u("mpy32u_incoming_late_x", "cross-path dependency after a delayed write",
            mpy16B, 0, mpyA | CROSS, 0, 0, 0);
        refuseMpy32u("mpy32u_peer_late_x_in_flight", "cross-path dependency after a delayed write",
            mpyA | PARALLEL, mpy16B, 0, peerX, 0);
        refuseMpy32u("mpy32u_predicated_e1_x", "cross-path dependency after E1",
            B0 | mvkS1(9, 5), B0 | NOT | mpyB | CROSS, 0, 0, 0);
        refuseMpy32u("mpy32u_peer_predicated_e1_x_at_issue", "cross-path dependency after E1",
            B0 | mvkS2(9, 5), mpyA | PARALLEL, peerX, 0, 0, 0);
        refuseMpy32u("mpy32u_opaque_entry_x", "unknown previous late-write history",
            mpyA | CROSS, 0, 0, 0);
        refuseMpy32u("mpy32u_peer_opaque_entry_x", "unknown previous late-write history",
            mpyA | PARALLEL, peerX, 0, 0, 0);
        // The taken edge reaches word 12 at C+6 without a late write. Clearing
        // B0 in a shared delay slot makes the fallthrough join the same state
        // at C+12, after its MPY.M2 commits to the peer X source on C+11.
        int branchToJoin = B0 | (12 << 7) | 0x12; // [B0] B.S2, fetch-packet-relative words
        refuseMpy32u("mpy32u_peer_late_x_join", "cross-path dependency after a delayed write",
            branchToJoin, mvkS2(0, 0), 0, 0, 0, 0, 0, 0, 0, 0, mpy16B, 0,
            mpyA | PARALLEL, peerX, 0, 0, 0);
        refuseMpy32u("mpy32u_x_port_collision", "MPY32U cross-path port conflict",
            0, mpyA | CROSS | PARALLEL, copyL(0, 4, 10) | CROSS, 0, 0, 0);
        refuseMpy32u("mpy32u_stall_in_flight", "X-path stall with MPY32U in flight",
            mpyA, mvkS2(9, 5), copyL(0, 5, 10) | CROSS, 0);
        refuseMpy32u("mpy32u_opaque_return", "MPY32U E4 write at opaque return",
            BRANCH_B3, 0, mpyA, 0, 0, 0);
        refuseMpy32u("mpy32u_mixed_variant", "unimplemented phase contract", mpyA | 0x40); // MPY32US
    }

    private Mpy32uProgram compileMpy32u(String name, int[] words) throws Exception {
        int start = nextMpy32uCase;
        nextMpy32uCase += 128;
        var entry = toAddr(start);
        var memory = currentProgram.getMemory();
        var block = memory.createInitializedBlock(name, entry, 128, (byte)0, monitor, false);
        block.setExecute(true);
        for (int i = 0; i < words.length; i++) memory.setInt(entry.add(4 * i), words[i]);
        memory.setInt(entry.add(4 * words.length), BRANCH_B3);
        c6000.C6000PacketContext.prime(currentProgram, new AddressSet(entry, block.getEnd()), monitor);
        var decoder = new PseudoDisassembler(currentProgram);
        for (int i = 0; i < words.length; i++) {
            int word = words[i];
            if ((word & 0xffc) != 0x630) continue;
            var instruction = decoder.disassemble(entry.add(4 * i));
            int side = (word >>> 1) & 1;
            String bank = side == 0 ? "A" : "B", other = side == 0 ? "B" : "A";
            String src1 = bank + ((word >>> 13) & 31);
            String src2 = ((word & CROSS) == 0 ? bank : other) + ((word >>> 18) & 31);
            if (instruction == null || instruction.getLength() != 4
                    || !instruction.getMnemonicString().contains("MPY32U.M" + (side + 1))
                    || !currentProgram.getRegister(src1).equals(instruction.getRegister(0))
                    || !currentProgram.getRegister(src2).equals(instruction.getRegister(1))) {
                throw new IllegalStateException(name + " wrong MPY32U decode at word " + i);
            }
        }
        var body = new AddressSet(entry, entry.add(4 * (words.length + 6) - 1));
        var owner = currentProgram.getFunctionManager().createFunction(name, entry, body, SourceType.USER_DEFINED);
        var schedule = new C6000PipelineCompiler(currentProgram, owner, Set.of()).compile(monitor);
        if (!schedule.covered().hasSameAddresses(body)) throw new IllegalStateException(name + " incomplete fixture");
        return new Mpy32uProgram(start, schedule);
    }

    private void refuseMpy32u(String name, String reason, int... words) throws Exception {
        try {
            compileMpy32u(name, words);
        } catch (IllegalArgumentException e) {
            if (!e.getMessage().contains(reason)) throw new IllegalStateException(name + " refused for the wrong reason", e);
            return;
        }
        throw new IllegalStateException(name + " compiled an unsupported packet schedule");
    }

    private void runMpy32u(String name, int[] words, List<Integer> issueOffsets, int expectedStalls,
            Map<String, Integer> initial, Map<String, Integer> finalReads, Mpy32uWatch... watches) throws Exception {
        var program = compileMpy32u(name, words);
        var schedule = program.schedule();
        var language = currentProgram.getLanguage();
        var state = new BytesPcodeExecutorState(language, new PcodeStateCallbacks() {});
        var pc = language.getProgramCounter().getAddress();
        state.setInt(pc, program.start());
        var controls = Map.of("B3", ENTRY_LINK, "ILC", 0, "RILC", 0, "CSR", 0x400,
            "SSR", 0x00480000, "FMCR", 0x01000005, "FADCR", INITIAL_FADCR, "FAUCR", 0x04200004);
        controls.forEach((r, value) -> state.setInt(currentProgram.getRegister(r).getAddress(), value));
        initial.forEach((r, value) -> state.setInt(currentProgram.getRegister(r).getAddress(), value));
        for (var watch : watches) state.setInt(currentProgram.getRegister(watch.register()).getAddress(), watch.values()[0]);
        var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ) {
            @Override
            protected void afterLoad(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
                throw new IllegalStateException(name + " performed a load");
            }

            @Override
            protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
                throw new IllegalStateException(name + " performed a store");
            }
        };
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(schedule.code()), library.getSymbols(cpu.getLanguage()));
        List<Integer> offsets = new ArrayList<>();
        int stalls = 0;
        for (int step = 0; !frame.isFinished() && step < 10000; step++) {
            int index = frame.index();
            Long at = schedule.cycleStarts().get(index);
            if (at != null) {
                int cycle = offsets.size();
                offsets.add(Math.toIntExact(at - program.start()));
                for (var watch : watches) {
                    int expected = watch.values()[Math.min(cycle, watch.values().length - 1)];
                    assertMpy32uRegister(name + " cycle " + cycle, state, watch.register(), expected);
                }
                controls.forEach((r, value) -> assertMpy32uRegister(name + " cycle " + cycle, state, r, value));
            }
            cpu.step(frame, library);
            if (Objects.equals(schedule.stallTargets().get(index), frame.index())) stalls++;
        }
        var expected = new ArrayList<>(issueOffsets);
        for (int i = 0; i < 6; i++) expected.add(4 * (words.length + i));
        if (!frame.isBranch() || state.inspectInt(pc) != ENTRY_LINK || !offsets.equals(expected) || stalls != expectedStalls) {
            throw new IllegalStateException(name + " wrong advances/return: offsets=" + offsets + ", stalls=" + stalls);
        }
        controls.forEach((r, value) -> assertMpy32uRegister(name, state, r, value));
        finalReads.forEach((r, value) -> assertMpy32uRegister(name, state, r, value));
    }

    private void assertMpy32uRegister(String name, BytesPcodeExecutorState state, String register, int expected) {
        int actual = state.inspectInt(currentProgram.getRegister(register).getAddress());
        if (actual != expected) throw new IllegalStateException(name + " wrong " + register + ": got "
            + Integer.toHexString(actual) + ", expected " + Integer.toHexString(expected));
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
