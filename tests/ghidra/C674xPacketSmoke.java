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
import ghidra.pcode.exec.BytesPcodeArithmetic;
import ghidra.pcode.exec.BytesPcodeExecutorState;
import ghidra.pcode.exec.PcodeArithmetic.Purpose;
import ghidra.pcode.exec.PcodeExecutor;
import ghidra.pcode.exec.PcodeExecutorStatePiece;
import ghidra.pcode.exec.PcodeExecutorStatePiece.Reason;
import ghidra.pcode.exec.PcodeFrame;
import ghidra.pcode.exec.PcodeStateCallbacks;
import ghidra.pcode.exec.PcodeUseropLibrary;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.address.AddressSpace;
import ghidra.program.model.address.AddressSetView;
import ghidra.program.database.ProgramBuilder;
import ghidra.program.model.data.ByteDataType;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Program;
import ghidra.program.model.pcode.PcodeOp;
import ghidra.program.model.pcode.Varnode;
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
        checkTerminalBnop();
        checkFirstTransfer();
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

    private static final int TERMINAL_START = 0x7000;
    private static final int TERMINAL_END = 40;
    // C64x+ compact register BNOP.S2 B7,0 and its compact MVK.L2 6,B7 peer.
    private static final int BNOP_B7 = (7 << 7) | 0x6f;
    private static final int TERMINAL_PAIR = (BNOP_B7 << 16) | (6 << 13) | (7 << 7) | 0x427;
    private static final int TERMINAL_HEADER = (14 << 28) | (1 << 21) | 1;
    private static final int TERMINAL_LDW = B1 | NOT | (9 << 23) | (2 << 18) | (1 << 9) | 0x64;
    private static final int TERMINAL_BASE_LATE = 0x6240, TERMINAL_WORD = 0x718293a4;
    private static final int TERMINAL_LANDING_MOVE = copyL(1, 2, 12) | CROSS;

    private C6000PipelineCompiler.TerminalBnopPlan terminalPlan(long entry, long end,
            long branch, String digest) {
        return new C6000PipelineCompiler.TerminalBnopPlan("C6000:LE:32:default", entry,
            end, branch, digest, new C6000PipelineCompiler.TraceEntry(true, Set.of()),
            "synthetic single-owner direct entry without incoming effects");
    }

    private C6000PipelineCompiler.TerminalBnopPlan terminalPlan(int end) throws Exception {
        var cover = new byte[4 + ((end + 31) & ~31)];
        if (currentProgram.getMemory().getBytes(toAddr(TERMINAL_START - 4), cover) != cover.length) {
            throw new IllegalStateException("short synthetic terminal cover");
        }
        String hash = java.util.HexFormat.of().formatHex(
            java.security.MessageDigest.getInstance("SHA-256").digest(cover));
        return terminalPlan(TERMINAL_START, TERMINAL_START + end, TERMINAL_START + 2, hash);
    }

    private void requireTerminalRefusal(Function owner, C6000PipelineCompiler.TerminalBnopPlan plan,
            String reason) throws Exception {
        try {
            C6000PipelineCompiler.compileTerminalBnopTrace(currentProgram, owner, plan, monitor);
        } catch (IllegalArgumentException refused) {
            terminalCheck(refused.getMessage().contains(reason), "wrong refusal, expected " + reason + ": " + refused);
            return;
        }
        throw new IllegalStateException("terminal BNOP did not refuse: " + reason);
    }

    private void refuseTerminalWords(Function owner, String reason, int... offsetAndWord) throws Exception {
        var memory = currentProgram.getMemory();
        var old = new int[offsetAndWord.length / 2];
        for (int i = 0; i < old.length; i++) {
            var at = toAddr(TERMINAL_START + offsetAndWord[2 * i]);
            old[i] = memory.getInt(at);
            memory.setInt(at, offsetAndWord[2 * i + 1]);
        }
        try {
            requireTerminalRefusal(owner, terminalPlan(TERMINAL_END), reason);
        } finally {
            for (int i = 0; i < old.length; i++) memory.setInt(toAddr(TERMINAL_START + offsetAndWord[2*i]), old[i]);
        }
    }

    private void checkTerminalBnop() throws Exception {
        var at = toAddr(TERMINAL_START);
        var memory = currentProgram.getMemory();
        var block = memory.createInitializedBlock("terminal_bnop", at.subtract(4), 68, (byte)0, monitor, false);
        block.setExecute(true);
        // Delay 1 issues LDW and a scalar writer of its destination. Delay 2 changes both load inputs.
        // Delay 4's full-width NOP leads over the physical header to a real peer; delay 5 writes B12.
        int[] words = { TERMINAL_PAIR, TERMINAL_LDW | PARALLEL, copyL(0, 10, 9),
            copyL(1, 11, 1) | PARALLEL, mvkS1(TERMINAL_BASE_LATE, 2), mvkS2(0x5780, 7),
            PARALLEL, TERMINAL_HEADER, mvkS1(0x17, 11), TERMINAL_LANDING_MOVE, STW };
        for (int i = 0; i < words.length; i++) memory.setInt(at.add(4*i), words[i]);
        var body = new AddressSet(at, at.add(27));
        body.add(at.add(32), at.add(TERMINAL_END-1));
        var owner = currentProgram.getFunctionManager().createFunction(
            "terminal_bnop_fixture", at, body, SourceType.USER_DEFINED);
        var plan = terminalPlan(TERMINAL_END);
        var trace = C6000PipelineCompiler.compileTerminalBnopTrace(currentProgram, owner, plan, monitor);
        executeTerminalBnop(trace, 0x8140, 0x6110, true);
        executeTerminalBnop(trace, 0x8320, 0x6130, false);

        requireTerminalRefusal(owner, terminalPlan(TERMINAL_START, plan.end(), plan.branchSlot(), "0".repeat(64)),
            "cover digest mismatch");
        requireTerminalRefusal(owner, terminalPlan(32), "window cuts an execute packet");
        requireTerminalRefusal(owner, terminalPlan(36), "end is not after exactly five delay packets");
        try {
            terminalPlan(plan.branchSlot(), plan.end(), plan.branchSlot(), plan.fetchBytesSha256());
            throw new IllegalStateException("terminal BNOP allowed direct entry into its branch slot");
        } catch (IllegalArgumentException refused) {
            terminalCheck(refused.getMessage().contains("fetch-aligned bounded owner"), "wrong branch-entry refusal");
        }
        var partial = new AddressSet(body);
        partial.deleteRange(at.add(32), at.add(32));
        owner.setBody(partial);
        requireTerminalRefusal(owner, plan, "slot lacks exact fixture ownership");
        var ownsHeader = new AddressSet(body);
        ownsHeader.add(at.add(28), at.add(31));
        owner.setBody(ownsHeader);
        requireTerminalRefusal(owner, plan, "fixture body is not exactly the issued bytes");
        owner.setBody(body);
        var listing = currentProgram.getListing();
        listing.createData(at.add(33), ghidra.program.model.data.ByteDataType.dataType);
        requireTerminalRefusal(owner, plan, "requires unlisted instruction bytes");
        listing.clearCodeUnits(at.add(33), at.add(33), false);

        refuseTerminalWords(owner, "predecessor does not prove an empty packet prefix", -4, PARALLEL);
        requireTerminalRefusal(owner, terminalPlan(TERMINAL_START, plan.end(), TERMINAL_START + 6,
            plan.fetchBytesSha256()), "invalid physical slot");
        requireTerminalRefusal(owner, terminalPlan(TERMINAL_START, plan.end(), TERMINAL_START + 28,
            plan.fetchBytesSha256()), "invalid physical slot");
        requireTerminalRefusal(owner, terminalPlan(TERMINAL_START, plan.end(), TERMINAL_START + 4,
            plan.fetchBytesSha256()), "branch slot must be compact");
        refuseTerminalWords(owner, "unsupported compact header field c_br", 28, TERMINAL_HEADER | (1 << 15));
        refuseTerminalWords(owner, "original unconditional compact register BNOP.S2 count zero", 0, TERMINAL_PAIR | (1 << 29));
        refuseTerminalWords(owner, "unsupported slot shape or second control edge", 20, B1 | BRANCH_B3);
        refuseTerminalWords(owner, "protected load is unsupported", 28, TERMINAL_HEADER | (1 << 20));
        refuseTerminalWords(owner, "functional-unit collision", 8, (9 << 23) | (10 << 18) | 0x8f0); // OR.D1 0,A10,A9
        refuseTerminalWords(owner, "landing leaves pending effects", 4, PARALLEL, 16, TERMINAL_LDW);
        refuseTerminalWords(owner, "possible X-path/AMR stall", 32, mvkS1(0x17, 2));
        refuseTerminalWords(owner, "final packet requires one unconditional E1 writer", 36, 0);

        // Ordinary decode requires priming; terminal decode above did not use or write this context.
        c6000.C6000PacketContext.prime(currentProgram, new AddressSet(block.getStart(), block.getEnd()), monitor);
        try {
            new C6000PipelineCompiler(currentProgram, owner, Set.of()).compile(monitor);
        } catch (IllegalArgumentException refused) {
            terminalCheck(refused.getMessage().contains("unresolved register branch"), "wrong default rejection: " + refused);
            return;
        }
        throw new IllegalStateException("default compiler accepted unresolved terminal BNOP");
    }

    private static void terminalCheck(boolean condition, String diagnostic) {
        if (!condition) throw new IllegalStateException("terminal BNOP: " + diagnostic);
    }

    private record TerminalEvent(int advance, String kind, Address address, int size, int value) {}

    private void executeTerminalBnop(C6000PipelineCompiler.TerminalBnopTrace trace, int target,
            int oldAddress, boolean enabled) {
        var language = currentProgram.getLanguage();
        var pcAddress = language.getProgramCounter().getAddress();
        var b7 = currentProgram.getRegister("B7").getAddress();
        var ram = language.getDefaultSpace();
        var issues = new ArrayList<List<C6000PipelineCompiler.TerminalSlot>>();
        var events = new ArrayList<TerminalEvent>();
        var slots = List.of(List.of(0, 2), List.of(4, 8), List.of(12, 16), List.of(20), List.of(24, 32), List.of(36));
        var expectedIssues = slots.stream().map(packet -> packet.stream().map(off ->
            new C6000PipelineCompiler.TerminalSlot(TERMINAL_START + off, off < 4 ? 2 : 4)).toList()).toList();
        var arithmetic = BytesPcodeArithmetic.LITTLE_ENDIAN;
        var proof = trace.branch();
        var transfer = trace.code().get(proof.transferIndex());
        var capture = trace.code().get(proof.target().index());
        var predicate = trace.loadPredicate().orElseThrow();
        terminalCheck(proof.slot() == TERMINAL_START + 2 && proof.register().equals("B7")
            && capture.getOpcode() == PcodeOp.COPY && transfer.getOpcode() == PcodeOp.BRANCHIND
            && transfer.getSeqnum().getTarget().equals(toAddr(proof.slot())) && transfer.getSeqnum().getTime() == 1
            && transfer.getOutput() == null
            && transfer.getInput(0).getSize() == 4 && capture.getOutput().getSize() == 4
            && capture.getOutput().getAddress().equals(proof.target().value().getAddress())
            && transfer.getInput(0).getAddress().equals(capture.getOutput().getAddress())
            && predicate.slot() == TERMINAL_START + 4, "compiled source/capture/consumer identity");
        var callbacks = new PcodeStateCallbacks() {
            boolean running;

            @Override
            public <A,T> void dataWritten(PcodeExecutorStatePiece<A,T> piece, Address where, int size, T value) {
                if (!running || where.isUniqueAddress()) return;
                if (issues.isEmpty() && size == 4 && Set.of("C6000_PIPE_ILC", "C6000_PIPE_RILC").stream()
                    .anyMatch(r -> currentProgram.getRegister(r).getAddress().equals(where))) return;
                terminalCheck(where.isRegisterAddress(), "unexpected non-register state write");
                events.add(new TerminalEvent(issues.size(), "write", where, size,
                    (int)arithmetic.toLong((byte[])value, Purpose.INSPECT)));
            }
        };
        var state = new BytesPcodeExecutorState(language, callbacks);
        var protectedRegisters = Map.of("B3", 0x9180, "B14", 0xb000, "B15", 0xc000, "ILC", 0, "RILC", 0);
        protectedRegisters.forEach((r, value) -> state.setInt(currentProgram.getRegister(r).getAddress(), value));
        var seeded = Map.of("B7", target, "A2", oldAddress, "B1", enabled ? 0 : 1, "B11", enabled ? 1 : 0,
            "A9", 0x77777777, "A10", 0x3456, "B12", TERMINAL_BASE_LATE);
        seeded.forEach((r, value) -> state.setInt(currentProgram.getRegister(r).getAddress(), value));
        state.setInt(pcAddress, 0xa000);
        state.setInt(ram.getAddress(oldAddress), TERMINAL_WORD);
        state.setInt(ram.getAddress(TERMINAL_BASE_LATE), 0x5edec0de);
        var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ) {
            @Override
            protected void beforeLoad(PcodeOp op, AddressSpace space, byte[] offset, int size) {
                terminalCheck(enabled && issues.size() == 4 && size == 4 && space.equals(ram)
                    && arithmetic.toLong(offset, Purpose.LOAD) == oldAddress, "wrong-phase or unseeded RAM read");
            }

            @Override
            protected void afterLoad(PcodeOp op, AddressSpace space, byte[] offset, int size, byte[] value) {
                events.add(new TerminalEvent(issues.size(), "load", space.getAddress(arithmetic.toLong(offset, Purpose.LOAD)),
                    size, (int)arithmetic.toLong(value, Purpose.INSPECT)));
            }

            @Override
            protected void beforeStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
                throw new IllegalStateException("terminal BNOP executed a store");
            }

            @Override
            protected void branchToOffset(PcodeOp op, byte[] offset, PcodeFrame frame) {
                int value = (int)arithmetic.toLong(offset, Purpose.BRANCH);
                terminalCheck(op == transfer && issues.size() == 6 && value == target, "wrong consumed terminal operand");
                events.add(new TerminalEvent(issues.size(), "consumed", ram.getAddress(value), 4, value));
                super.branchToOffset(op, offset, frame);
            }

            @Override
            protected void branchToAddress(PcodeOp op, Address where) {
                terminalCheck(op == transfer && where.equals(ram.getAddress(target)), "wrong external branch provenance or address");
                events.add(new TerminalEvent(issues.size(), "redirect", where, 4, state.inspectInt(pcAddress)));
            }
        };
        callbacks.running = true;
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(trace.code(), library.getSymbols(cpu.getLanguage()));
        int captures = 0, predicates = 0;
        for (int step = 0; !frame.isFinished() && step < trace.code().size(); step++) {
            int index = frame.index();
            cpu.step(frame, library);
            for (var issue : trace.issues()) if (index == issue.index()) issues.add(issue.slots());
            if (index == proof.target().index()) {
                terminalCheck(issues.size() == 1 && state.inspectInt(b7) == target
                    && state.inspectInt(proof.target().value().getAddress()) == target && events.isEmpty(),
                    "did not sample target before the same-packet B7 commit");
                captures++;
            }
            if (index == predicate.index()) {
                terminalCheck(issues.size() == 2 && state.inspectByte(predicate.value().getAddress()) == (enabled ? 1 : 0),
                    "wrong actual E1 load predicate");
                predicates++;
            }
            if (index == proof.transferIndex()) break;
        }
        terminalCheck(issues.equals(expectedIssues) && captures == 1 && predicates == 1, "wrong reached issue/sample sequence: " + issues);
        terminalCheck(frame.isBranch() && frame.getBranched() == proof.transferIndex() && state.inspectInt(pcAddress) == target,
            "not a real terminal PC update");
        var expected = new ArrayList<>(List.of(terminalWrite(1, "B7", 6), terminalWrite(2, "A9", 0x3456),
            terminalWrite(3, "B1", enabled ? 1 : 0), terminalWrite(3, "A2", TERMINAL_BASE_LATE)));
        if (enabled) expected.add(new TerminalEvent(4, "load", ram.getAddress(oldAddress), 4, TERMINAL_WORD));
        expected.addAll(List.of(terminalWrite(4, "B7", 0x5780), terminalWrite(5, "A11", 0x17)));
        if (enabled) expected.add(terminalWrite(6, "A9", TERMINAL_WORD));
        expected.addAll(List.of(terminalWrite(6, "B12", TERMINAL_BASE_LATE),
            new TerminalEvent(6, "consumed", ram.getAddress(target), 4, target),
            new TerminalEvent(6, "write", pcAddress, 4, target), new TerminalEvent(6, "redirect", ram.getAddress(target), 4, target)));
        terminalCheck(events.equals(expected), "wrong actual writes/load/redirect: " + events);
        terminalCheck(trace.outgoingE1Writes().equals(Set.of("B12")), "wrong outgoing E1 hazards");
        protectedRegisters.forEach((r, value) -> terminalCheck(
            state.inspectInt(currentProgram.getRegister(r).getAddress()) == value, "changed " + r));
        terminalCheck(state.inspectInt(b7) == 0x5780
            && state.inspectInt(currentProgram.getRegister("A9").getAddress()) == (enabled ? TERMINAL_WORD : 0x3456),
            "wrong final source or data-register state");
    }

    private TerminalEvent terminalWrite(int advance, String reg, int value) {
        return new TerminalEvent(advance, "write", currentProgram.getRegister(reg).getAddress(), 4, value);
    }

    private record StartupWrite(String register, int value) {}

    private record StartupCase(int entry, int branch, int link, int displacement, int target,
            List<StartupWrite> writes) {
        int end() { return branch + 16; }
        int linkSlot() { return branch + 8; }
    }

    private static final StartupCase STARTUP_LONG = new StartupCase(0x7400, 40, 0x7438, 6, 0x13572c40,
        Arrays.asList(new StartupWrite("B15", 0x6247), new StartupWrite("B15", 0x34566247),
            new StartupWrite("B15", 0x34566240), new StartupWrite("B14", 0x2190),
            new StartupWrite("B14", 0x23452190), new StartupWrite("B4", 0), new StartupWrite("FADCR", 0),
            new StartupWrite("FMCR", 0), new StartupWrite("B4", 0x2c40), new StartupWrite("B4", 0x13572c40),
            null, new StartupWrite("A4", 0xffffa180), new StartupWrite("B3", 0x7438), null, null,
            new StartupWrite("A4", 0x4567a180)));

    private static StartupCase startupClobber(int entry, int target, int link) {
        return new StartupCase(entry, 28, link, -10, target,
            Arrays.asList(new StartupWrite("B15", 0x1420), new StartupWrite("B4", 0), new StartupWrite("FADCR", 0),
                new StartupWrite("FMCR", 0), new StartupWrite("B4", 0x18c0), new StartupWrite("B4", target),
                new StartupWrite("A4", 0xffffac20), null, new StartupWrite("B4", 0x5720), new StartupWrite("B3", link),
                null, null, new StartupWrite("A4", 0x5931ac20)));
    }

    private static final int STARTUP_B4 = (4 << 18) | 0x362; // B.S2 B4, local
    private static final int STARTUP_CLEAR = (4 << 23) | 0xa35a; // MVK.L2 0,B4
    private static final List<String> STARTUP_FP_CONTROLS = List.of("FADCR", "FMCR");

    private static int startupMvc(int selector) {
        return (selector << 23) | (4 << 18) | 0x3a2; // MVC.S2 B4,ctl
    }

    private static int startupAddkpc(int displacement, int count) {
        return (3 << 23) | ((displacement & 127) << 16) | (count << 13) | 0x162;
    }

    private static int[] startupCover(int... issues) {
        var cover = new int[17]; // predecessor, two ordinary fetch packets, zero padding past cut
        System.arraycopy(issues, 0, cover, 1, issues.length);
        return cover;
    }

    private C6000PipelineCompiler.FirstTransferPlan startupPlan(StartupCase fixture, int[] cover) throws Exception {
        var bytes = java.nio.ByteBuffer.allocate(68).order(java.nio.ByteOrder.LITTLE_ENDIAN);
        for (int word : cover) bytes.putInt(word);
        var digest = java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes.array()));
        return new C6000PipelineCompiler.FirstTransferPlan(fixture.entry(), fixture.entry() + fixture.end(), digest,
            new C6000PipelineCompiler.TraceEntry(true, Set.of()),
            "synthetic direct entry; linear AMR, valid FP controls, drained and no loop or interrupt intervention");
    }

    private void putStartupCover(StartupCase fixture, int[] cover) throws Exception {
        var at = toAddr(fixture.entry() - 4);
        for (int i = 0; i < cover.length; i++) currentProgram.getMemory().setInt(at.add(4 * i), cover[i]);
    }

    private Function makeStartupOwner(StartupCase fixture, int[] cover) throws Exception {
        var at = toAddr(fixture.entry());
        var block = currentProgram.getMemory().createInitializedBlock("startup_" + at, at.subtract(4), 68,
            (byte)0, monitor, false);
        block.setExecute(true);
        putStartupCover(fixture, cover);
        return currentProgram.getFunctionManager().createFunction("first_transfer_" + at, at,
            new AddressSet(at, at.add(fixture.end() - 1)), SourceType.USER_DEFINED);
    }

    private void refuseStartup(Function owner, C6000PipelineCompiler.FirstTransferPlan plan, String reason) throws Exception {
        try {
            C6000PipelineCompiler.compileFirstTransferTrace(currentProgram, owner, plan, monitor);
        } catch (IllegalArgumentException refused) {
            startupCheck(refused.getMessage().contains(reason), "wrong refusal, expected " + reason + ": " + refused);
            return;
        }
        throw new IllegalStateException("first transfer accepted negative: " + reason);
    }

    private void refuseStartupWord(StartupCase fixture, Function owner, int[] cover, int offset, int word,
            String reason) throws Exception {
        var change = cover.clone();
        change[1 + offset / 4] = word;
        putStartupCover(fixture, change);
        try {
            refuseStartup(owner, startupPlan(fixture, change), reason);
        } finally {
            putStartupCover(fixture, cover);
        }
    }

    private void refusePreparedRedirect(Program program, Function owner, C6000PipelineCompiler.PreparedStartupEntry prepared,
            String reason) throws Exception {
        try {
            C6000PipelineCompiler.compilePreparedStartupRedirect(program, owner, prepared, monitor);
        } catch (IllegalArgumentException refused) {
            startupCheck(refused.getMessage().contains(reason), "wrong prepared redirect refusal for " + reason);
            return;
        }
        throw new IllegalStateException("prepared redirect accepted negative: " + reason);
    }

    private void checkPreparedRedirectAdmission() throws Exception {
        var prepared = C674xProbe.startupRedirectPreparedEntry();
        try {
            new C6000PipelineCompiler.PreparedStartupEntry(0, 0, 0, 1, 0, Set.of(), false, false,
                prepared.registers(), prepared.modelPc());
            throw new IllegalStateException("prepared redirect accepted a pending branch");
        } catch (IllegalArgumentException refused) {
            startupCheck(refused.getMessage().contains("history is not drained"), "wrong prepared entry history refusal");
        }
        try {
            var seeds = new LinkedHashMap<>(prepared.registers());
            seeds.put("AMR", 1);
            new C6000PipelineCompiler.PreparedStartupEntry(0, 0, 0, 0, 0, Set.of(), false, false, seeds, prepared.modelPc());
            throw new IllegalStateException("prepared redirect accepted non-linear AMR");
        } catch (IllegalArgumentException refused) {
            startupCheck(refused.getMessage().contains("seed mismatch"), "wrong prepared entry seed refusal");
        }

        // Fake only raw-import metadata in an isolated synthetic Program. No bytes can pass the fixed live digest.
        var builder = new ProgramBuilder("synthetic prepared redirect refusals", currentProgram.getLanguage());
        var program = builder.getProgram();
        int tx = program.startTransaction("Synthetic prepared redirect admission controls");
        try {
            program.setExecutableFormat("Raw Binary");
            program.setExecutableSHA256("0".repeat(64));
            refusePreparedRedirect(program, null, null, "declaration missing");
            refusePreparedRedirect(program, null, prepared, "executable identity mismatch");
            program.setExecutableSHA256("158d8fa0f207fd201089e72b8bdfca383b5acc7690d8af38e1007b2b23ec68ba");
            refusePreparedRedirect(program, null, prepared, "mapped image mismatch");
            var space = program.getAddressFactory().getDefaultAddressSpace();
            var block = program.getMemory().createInitializedBlock("synthetic", space.getAddress(0x11800000), 262144,
                (byte) 0, monitor, false);
            block.setRead(false);
            refusePreparedRedirect(program, null, prepared, "mapped image mismatch");
            block.setRead(true);
            block.setExecute(true);
            refusePreparedRedirect(program, null, prepared, "requires its exact live owner");
            var at = space.getAddress(0x11816f00);
            var manager = program.getFunctionManager();
            var body = new AddressSet(at, at.add(55));
            var owner = manager.createFunction("synthetic_owner", at, new AddressSet(at, at.add(56)), SourceType.USER_DEFINED);
            startupCheck(owner != null, "missing synthetic admission fixture");
            refusePreparedRedirect(program, owner, prepared, "owner body is not exactly the issued bytes");
            owner.setBody(body);
            var listing = program.getListing();
            listing.createData(at.add(60), ByteDataType.dataType);
            refusePreparedRedirect(program, owner, prepared, "requires an unlisted cover");
            listing.clearCodeUnits(at.add(60), at.add(60), false);
            var disassemble = new ghidra.app.cmd.disassemble.DisassembleCommand(at, new AddressSet(at, at.add(3)), false);
            startupCheck(disassemble.applyTo(program, monitor) && listing.getInstructionAt(at) != null, "missing synthetic listed instruction");
            refusePreparedRedirect(program, owner, prepared, "requires an unlisted cover");
            listing.clearCodeUnits(at, at.add(3), false);
            refusePreparedRedirect(program, owner, prepared, "cover digest mismatch");
            program.getMemory().setByte(at.subtract(4), (byte) 2);
            var altered = new byte[68];
            startupCheck(program.getMemory().getBytes(at.subtract(4), altered) == altered.length, "short synthetic cover");
            var callerDigest = java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(altered));
            try {
                new C6000PipelineCompiler.FirstTransferPlan(at.getOffset(), at.getOffset() + 56, callerDigest,
                    new C6000PipelineCompiler.TraceEntry(true, Set.of()), "synthetic refusal control");
                throw new IllegalStateException("synthetic plan accepted the prepared redirect extent");
            } catch (IllegalArgumentException refused) {
                startupCheck(refused.getMessage().contains("reviewed synthetic extent"), "wrong cross-admission refusal");
            }
            refusePreparedRedirect(program, owner, prepared, "cover digest mismatch");
            startupCheck(manager.removeFunction(at), "could not remove synthetic owner");
            refusePreparedRedirect(program, owner, prepared, "requires its exact live owner");
        } finally {
            program.endTransaction(tx, false);
            builder.dispose();
        }
    }

    private void checkFirstTransfer() throws Exception {
        checkPreparedRedirectAdmission();
        var longer = STARTUP_LONG;
        int[] longCover = startupCover(mvkS2(0x6247, 15), mvkS2(0x3456, 15) | 0x40,
            (15 << 23) | (15 << 18) | (24 << 13) | 0x9f2, // AND.D2 -8,B15,B15
            mvkS2(0x2190, 14), mvkS2(0x2345, 14) | 0x40, STARTUP_CLEAR, startupMvc(18), startupMvc(20),
            mvkS2(0x2c40, 4), mvkS2(0x1357, 4) | 0x40, STARTUP_B4, mvkS1(0xa180, 4),
            startupAddkpc(6, 2), mvkS1(0x4567, 4) | 0x40);
        var longOwner = makeStartupOwner(longer, longCover);
        var longPlan = startupPlan(longer, longCover);
        var longTrace = C6000PipelineCompiler.compileFirstTransferTrace(currentProgram, longOwner, longPlan, monitor);
        executeFirstTransfer(longer, longTrace, false);
        C674xProbe.checkStartupRedirectObserverRefusals(currentProgram, monitor, longTrace);

        for (var fixture : List.of(startupClobber(0x7500, 0x876518c0, 0x74f8), startupClobber(0x7600, 0x263418c0, 0x75f8))) {
            int high = fixture.entry() == 0x7500 ? 0x8765 : 0x2634;
            int[] cover = startupCover(mvkS2(0x1420, 15), STARTUP_CLEAR, startupMvc(18), startupMvc(20),
                mvkS2(0x18c0, 4), mvkS2(high, 4) | 0x40, mvkS1(0xac20, 4), STARTUP_B4,
                mvkS2(0x5720, 4), startupAddkpc(-10, 2), mvkS1(0x5931, 4) | 0x40);
            var owner = makeStartupOwner(fixture, cover);
            var trace = C6000PipelineCompiler.compileFirstTransferTrace(currentProgram, owner, startupPlan(fixture, cover), monitor);
            executeFirstTransfer(fixture, trace, false);
            executeFirstTransfer(fixture, trace, true);
            if (fixture.entry() == 0x7500) checkStartupObserverRefusals(fixture, trace);
        }

        var wrongDigest = longCover.clone();
        wrongDigest[16] = 2;
        refuseStartup(longOwner, startupPlan(longer, wrongDigest), "cover digest mismatch");
        refuseStartupWord(longer, longOwner, longCover, -4, PARALLEL, "predecessor is not closed");
        refuseStartupWord(longer, longOwner, longCover, 60, 0xe0000000, "compact fetch header");
        refuseStartupWord(longer, longOwner, longCover, 32, longCover[9] | PARALLEL, "singleton p=0");
        refuseStartupWord(longer, longOwner, longCover, 40, STARTUP_B4 ^ (1 << 18), "local B4 COPY/BRANCHIND");
        refuseStartupWord(longer, longOwner, longCover, 40, STARTUP_B4 | B0, "unpredicated slot");
        refuseStartupWord(longer, longOwner, longCover, 44, STARTUP_B4, "second control edge");
        refuseStartupWord(longer, longOwner, longCover, 28, startupMvc(19), "wrong addressed E1 destination");
        refuseStartupWord(longer, longOwner, longCover, 48, startupAddkpc(6, 1), "ended before five delay advances");
        refuseStartupWord(longer, longOwner, longCover, 48, startupAddkpc(6, 3), "fifth delay did not issue final A4");
        refuseStartupWord(longer, longOwner, longCover, 52, INTSP, "unexpected slot effect");
        refuseStartupWord(longer, longOwner, longCover, 0, mvkS2(0x7357, 15), "unreviewed synthetic cover");

        var at = toAddr(longer.entry());
        var body = new AddressSet(longOwner.getBody());
        longOwner.setBody(new AddressSet(at, at.add(longer.end())));
        refuseStartup(longOwner, longPlan, "owner body is not exactly the issued bytes");
        longOwner.setBody(body);
        var listing = currentProgram.getListing();
        var interior = at.add(33);
        listing.createData(interior, ghidra.program.model.data.ByteDataType.dataType);
        refuseStartup(longOwner, longPlan, "requires an unlisted cover");
        listing.clearCodeUnits(interior, interior, false);

        // Prime ordinary context and list only the normal source, not a target or the cut.
        c6000.C6000PacketContext.prime(currentProgram, new AddressSet(at.subtract(4), at.add(63)), monitor);
        var disassemble = new ghidra.app.cmd.disassemble.DisassembleCommand(at, body, true);
        startupCheck(disassemble.applyTo(currentProgram, monitor), "ordinary source disassembly");
        var listedBranch = listing.getInstructionAt(at.add(longer.branch()));
        startupCheck(listedBranch != null && currentProgram.getRegister("B4").equals(listedBranch.getRegister(0)),
            "ordinary listed branch operand");
        refuseStartup(longOwner, longPlan, "requires an unlisted cover");
        try {
            new C6000PipelineCompiler(currentProgram, longOwner, Set.of()).compile(monitor);
        } catch (IllegalArgumentException refused) {
            startupCheck(refused.getMessage().contains("unresolved register branch"), "wrong ordinary refusal: " + refused);
            return;
        }
        throw new IllegalStateException("ordinary compiler accepted unresolved B4 transfer");
    }

    private static void startupCheck(boolean condition, String detail) {
        if (!condition) throw new IllegalStateException("first transfer: " + detail);
    }

    private static boolean sameStartupValue(Varnode a, Varnode b) {
        return a != null && b != null && a.getAddress().equals(b.getAddress()) && a.getSize() == b.getSize();
    }

    private static boolean startupConstant(Varnode node, long value) {
        return node.isConstant() && node.getSize() == 4 && node.getOffset() == (value & 0xffffffffL);
    }

    private static int reachedStartupDefinitionStep(List<PcodeOp> code, List<Integer> stepped,
            Varnode value, int marker) {
        if (!value.isUnique() || value.getSize() != 4) return -1;
        for (int k = stepped.size() - 1; k >= 0; k--) {
            int index = stepped.get(k);
            if (index <= marker) break;
            var out = code.get(index).getOutput();
            if (out != null && out.isUnique() && out.getOffset() < value.getOffset() + 4
                && value.getOffset() < out.getOffset() + out.getSize()) return sameStartupValue(out, value) ? k : -1;
        }
        return -1;
    }

    private static PcodeOp reachedStartupDefinition(List<PcodeOp> code, List<Integer> stepped,
            Varnode value, int marker) {
        int step = reachedStartupDefinitionStep(code, stepped, value, marker);
        return step < 0 ? null : code.get(stepped.get(step));
    }

    private static boolean reachedStartupControlSource(List<PcodeOp> code, List<Integer> stepped,
            PcodeOp commit, int marker, Address b4) {
        if (commit.getOpcode() != PcodeOp.COPY || commit.getNumInputs() != 1 || commit.getOutput().getSize() != 4)
            return false;
        int moveStep = reachedStartupDefinitionStep(code, stepped, commit.getInput(0), marker);
        if (moveStep < 0) return false;
        var move = code.get(stepped.get(moveStep));
        if (move.getOpcode() != PcodeOp.COPY || move.getNumInputs() != 1) return false;
        var sample = reachedStartupDefinition(code, stepped.subList(0, moveStep), move.getInput(0), marker);
        // Both operands of the reached MVC must belong to the same issue image, not a spare B4 sample.
        return sample != null && sample.getOpcode() == PcodeOp.COPY && sample.getNumInputs() == 1
            && sameStartupValue(sample.getInput(0), new Varnode(b4, 4))
            && move.getInput(0).getOffset() - b4.getOffset()
                == commit.getInput(0).getOffset() - commit.getOutput().getOffset();
    }

    private static void checkReachedStartupLink(StartupCase fixture, List<PcodeOp> code, List<Integer> stepped,
            PcodeOp commit, int marker, PcodeExecutorStatePiece<?, byte[]> state) {
        var add = reachedStartupDefinition(code, stepped, commit.getInput(0), marker);
        startupCheck(add != null && add.getOpcode() == PcodeOp.INT_ADD && add.getNumInputs() == 2, "typed link add did not reach B3");
        var basis = reachedStartupDefinition(code, stepped, add.getInput(0), marker);
        var scaled = reachedStartupDefinition(code, stepped, add.getInput(1), marker);
        int slot = fixture.entry() + fixture.linkSlot();
        startupCheck(basis != null && scaled != null && basis != scaled && basis.getOpcode() == PcodeOp.INT_AND
            && scaled.getOpcode() == PcodeOp.INT_LEFT && startupConstant(basis.getInput(0), slot)
            && startupConstant(basis.getInput(1), 0xffffffe0L) && startupConstant(scaled.getInput(0), fixture.displacement())
            && startupConstant(scaled.getInput(1), 2) && state.inspectInt(basis.getOutput().getAddress()) == (slot & ~31)
            && state.inspectInt(scaled.getOutput().getAddress()) == 4 * fixture.displacement(), "typed link basis or signed displacement");
    }

    private void executeFirstTransfer(StartupCase fixture, C6000PipelineCompiler.FirstTransferTrace trace,
            boolean zeroControls) {
        var code = trace.code();
        var language = currentProgram.getLanguage();
        var ram = language.getDefaultSpace();
        var pcAddress = language.getProgramCounter().getAddress();
        var b4 = currentProgram.getRegister("B4").getAddress();
        var b3 = currentProgram.getRegister("B3").getAddress();
        var controlRegisters = new LinkedHashMap<Address, String>();
        for (var register : STARTUP_FP_CONTROLS) controlRegisters.put(currentProgram.getRegister(register).getAddress(), register);
        var provenControlSources = new ArrayList<String>();
        int branchAdvance = fixture.branch() / 4 + 1;
        var expected = new ArrayList<TerminalEvent>();
        var reached = new ArrayList<C6000PipelineCompiler.FirstTransferAdvance>();
        var stepped = new ArrayList<Integer>();
        var events = new ArrayList<TerminalEvent>();
        var proof = trace.capture();
        var transfer = code.get(trace.transferIndex());
        var arithmetic = BytesPcodeArithmetic.LITTLE_ENDIAN;
        var callbacks = new PcodeStateCallbacks() {
            boolean running;

            @Override
            public <A,T> AddressSetView readUninitialized(PcodeExecutorStatePiece<A,T> piece,
                    AddressSetView uninitialized, Reason reason) {
                throw new IllegalStateException("first transfer uninitialized executor read: " + uninitialized);
            }

            @Override
            public <A,T> void dataWritten(PcodeExecutorStatePiece<A,T> piece, Address where, int size, T value) {
                if (!running || where.isUniqueAddress()) return;
                startupCheck(where.isRegisterAddress(), "unexpected non-register state write");
                events.add(new TerminalEvent(reached.size(), "write", where, size,
                    (int)arithmetic.toLong((byte[])value, Purpose.INSPECT)));
            }
        };
        var state = new BytesPcodeExecutorState(language, callbacks);
        var protectedRegisters = Map.of("PCE1", 0x56000140, "ILC", 5, "RILC", 7, "AMR", 0, "B2", 0xfedcbabc);
        var initial = Map.of("B3", 0x34000080, "B4", 0x45000240, "A4", 0x648abdab, "B14", 0x82990840,
            "B15", 0xb456b014, "FADCR", zeroControls ? 0 : 0x02000400, "FMCR", zeroControls ? 0 : 0x04000600);
        protectedRegisters.forEach((r, value) -> state.setInt(currentProgram.getRegister(r).getAddress(), value));
        initial.forEach((r, value) -> state.setInt(currentProgram.getRegister(r).getAddress(), value));
        state.setInt(pcAddress, 0x78234540);
        var target = ram.getAddress(Integer.toUnsignedLong(fixture.target()));
        var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ) {
            @Override
            protected void beforeLoad(PcodeOp op, AddressSpace space, byte[] offset, int size) {
                throw new IllegalStateException("first transfer attempted a load");
            }

            @Override
            protected void beforeStore(PcodeOp op, AddressSpace space, byte[] offset, int size, byte[] value) {
                throw new IllegalStateException("first transfer attempted a store");
            }

            @Override
            protected void branchToOffset(PcodeOp op, byte[] offset, PcodeFrame frame) {
                int consumed = (int)arithmetic.toLong(offset, Purpose.BRANCH);
                startupCheck(reached.size() == fixture.writes().size() && events.equals(expected),
                    "transfer before final A4 commit or missing addressed writes");
                startupCheck(consumed == fixture.target(), "wrong consumed issue-time B4");
                startupCheck(op == transfer && frame.index() == trace.transferIndex() + 1 && op.getOpcode() == PcodeOp.BRANCHIND
                    && op.getOutput() == null && op.getNumInputs() == 1 && sameStartupValue(op.getInput(0), proof.value())
                    && op.getSeqnum().getTarget().equals(toAddr(fixture.entry() + fixture.branch()))
                    && op.getSeqnum().getTime() == 1, "terminal transfer is not the original sole capture consumer");
                events.add(new TerminalEvent(reached.size(), "consumed", target, 4, consumed));
                super.branchToOffset(op, offset, frame);
            }

            @Override
            protected void branchToAddress(PcodeOp op, Address where) {
                startupCheck(op == transfer && where.equals(target), "wrong default-space branch callback");
                events.add(new TerminalEvent(reached.size(), "redirect", where, 4, state.inspectInt(pcAddress)));
            }
        };
        expected.add(terminalWrite(0, "C6000_PIPE_ILC", 5));
        expected.add(terminalWrite(0, "C6000_PIPE_RILC", 7));
        for (int k = 0; k < fixture.writes().size(); k++) {
            var write = fixture.writes().get(k);
            if (write != null) expected.add(terminalWrite(k + 1, write.register(), write.value()));
        }
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(code, library.getSymbols(cpu.getLanguage()));
        callbacks.running = true;
        int slots = 0, captures = 0, links = 0;
        Set<String> previousE1 = Set.of();
        for (int step = 0; !frame.isFinished() && step < code.size(); step++) {
            int index = frame.index();
            var op = code.get(index);
            var marker = trace.advances().stream().filter(a -> a.marker() == index).findFirst().orElse(null);
            if (marker != null) {
                int advance = reached.size() + 1;
                int delay = Math.max(0, advance - branchAdvance);
                boolean idle = delay == 3 || delay == 4;
                long slot = fixture.entry() + 4L * slots;
                startupCheck(advance <= fixture.writes().size() && marker.nextIssue() == slot
                    && marker.delay() == delay && marker.idleDebt() == (idle ? 5-delay : 0)
                    && marker.incomingE1().equals(previousE1), "wrong reached advance ordering/history");
                startupCheck(idle ? marker.issue().isEmpty() : marker.issue().orElseThrow().equals(
                    new C6000PipelineCompiler.TerminalSlot(slot, 4)), "wrong reached original issue or idle");
                startupCheck(op.getOpcode() == PcodeOp.COPY && op.getOutput() != null && op.getOutput().isUnique()
                    && op.getOutput().getSize() == 1 && op.getInput(0).isConstant() && op.getInput(0).getOffset() == 0,
                    idle ? "not an executed idle marker" : "not an executed issue marker");
                var write = fixture.writes().get(advance-1);
                previousE1 = write != null && write.register().matches("[AB][0-9]+") ? Set.of(write.register()) : Set.of();
                startupCheck(marker.outgoingE1().equals(previousE1), "wrong outgoing E1 history");
                // Actual architecture writes from all earlier advances, including same-value MVCs.
                startupCheck(events.equals(expected.stream().filter(e -> e.advance() < advance).toList()),
                    "wrong previous advance addressed writes");
                if (!idle) slots++;
            }
            boolean writesB3 = op.getOutput() != null && op.getOutput().getAddress().equals(b3);
            if (writesB3) {
                startupCheck(reached.size() == branchAdvance + 2 && op.getOpcode() == PcodeOp.COPY,
                    "wrong B3 commit phase");
                checkReachedStartupLink(fixture, code, stepped, op, reached.getLast().marker(), state);
            }
            if (op.getOutput() != null && !reached.isEmpty()) {
                var control = controlRegisters.get(op.getOutput().getAddress());
                if (control != null && reachedStartupControlSource(code, stepped, op, reached.getLast().marker(), b4))
                    provenControlSources.add(control);
            }
            cpu.step(frame, library);
            stepped.add(index);
            if (writesB3) {
                startupCheck(state.inspectInt(b3) == fixture.link(), "actual link commit value");
                links++;
            }
            if (marker != null) {
                startupCheck(state.inspectByte(op.getOutput().getAddress()) == 0, "advance marker did not execute");
                reached.add(marker);
            }
            if (index == proof.index()) {
                var image = reachedStartupDefinition(code, stepped.subList(0, stepped.size()-1), op.getInput(0), reached.getLast().marker());
                startupCheck(reached.size() == branchAdvance && proof.slot() == fixture.entry() + fixture.branch()
                    && op.getOpcode() == PcodeOp.COPY && sameStartupValue(op.getOutput(), proof.value())
                    && image != null && image.getOpcode() == PcodeOp.COPY && image.getInput(0).getAddress().equals(b4)
                    && image.getInput(0).getSize() == 4 && state.inspectInt(b4) == fixture.target()
                    && state.inspectInt(proof.value().getAddress()) == fixture.target(), "actual E1 B4 image capture");
                captures++;
            }
        }
        int last = fixture.writes().size();
        expected.addAll(List.of(new TerminalEvent(last, "consumed", target, 4, fixture.target()),
            new TerminalEvent(last, "write", pcAddress, 4, fixture.target()), new TerminalEvent(last, "redirect", target, 4, fixture.target())));
        startupCheck(slots == fixture.end() / 4 && reached.size() == last && captures == 1 && links == 1
            && previousE1.equals(Set.of("A4")) && events.equals(expected), "actual advance/write/callback ledger mismatch: " + events);
        startupCheck(frame.isBranch() && frame.getBranched() == trace.transferIndex() && state.inspectInt(pcAddress) == fixture.target(),
            "not a real final branch with model PC update");
        protectedRegisters.forEach((r, value) -> startupCheck(state.inspectInt(currentProgram.getRegister(r).getAddress()) == value,
            "unexpected change to " + r));
        startupCheck(state.inspectInt(b4) == (fixture.branch() == 28 ? 0x5720 : fixture.target()), "wrong final live B4");
        // The literal-zero controls must complete the same execution and addressed-write ledger.
        for (var control : STARTUP_FP_CONTROLS)
            startupCheck(provenControlSources.contains(control), control + " commit did not consume its own E1 B4 image");
    }

    private void checkStartupObserverRefusals(StartupCase fixture, C6000PipelineCompiler.FirstTransferTrace trace) {
        var code = trace.code();
        var b3 = currentProgram.getRegister("B3").getAddress();
        var b4 = currentProgram.getRegister("B4").getAddress();
        var fadcr = currentProgram.getRegister("FADCR").getAddress();
        var constant = currentProgram.getAddressFactory().getConstantSpace();
        int linkCommit = java.util.stream.IntStream.range(0, code.size()).filter(n -> code.get(n).getOutput() != null
            && code.get(n).getOutput().getAddress().equals(b3)).findFirst().orElseThrow();
        int controlCommit = java.util.stream.IntStream.range(0, code.size()).filter(n -> code.get(n).getOutput() != null
            && code.get(n).getOutput().getAddress().equals(fadcr)).findFirst().orElseThrow();
        int idle = trace.advances().get(fixture.branch() / 4 + 3).marker();
        var link = code.get(linkCommit);
        var control = code.get(controlCommit);
        var transfer = code.get(trace.transferIndex());
        var marker = code.get(idle);
        refuseStartupFrame(fixture, trace, linkCommit, new PcodeOp(link.getSeqnum(), link.getOpcode(),
            new Varnode[]{new Varnode(constant.getAddress(fixture.link()), 4)},
            link.getOutput()), "typed link add did not reach B3");
        refuseStartupFrame(fixture, trace, trace.transferIndex(), new PcodeOp(transfer.getSeqnum(), PcodeOp.BRANCHIND,
            new Varnode[]{new Varnode(b4, 4)}, null), "wrong consumed issue-time B4");
        refuseStartupFrame(fixture, trace, controlCommit, new PcodeOp(control.getSeqnum(), PcodeOp.COPY,
            control.getInputs(), control.getInput(0)), "wrong previous advance addressed writes");
        refuseStartupFrame(fixture, trace, idle, new PcodeOp(marker.getSeqnum(), PcodeOp.BRANCH,
            new Varnode[]{new Varnode(constant.getAddress(1), 4)}, null),
            "not an executed idle marker");
        refuseStartupFrame(fixture, trace, idle + 1, transfer, "transfer before final A4 commit");
        for (var register : STARTUP_FP_CONTROLS) {
            var address = currentProgram.getRegister(register).getAddress();
            int commit = java.util.stream.IntStream.range(0, code.size()).filter(n -> code.get(n).getOutput() != null
                && code.get(n).getOutput().getAddress().equals(address)).findFirst().orElseThrow();
            int move = java.util.stream.IntStream.range(0, commit)
                .filter(n -> sameStartupValue(code.get(n).getOutput(), code.get(commit).getInput(0)))
                .reduce((earlier, later) -> later).orElseThrow();
            var mvc = code.get(move);
            startupCheck(mvc.getOpcode() == PcodeOp.COPY && mvc.getNumInputs() == 1, "missing emitted " + register + " MVC");
            refuseStartupFrame(fixture, trace, move, new PcodeOp(mvc.getSeqnum(), mvc.getOpcode(),
                new Varnode[]{new Varnode(constant.getAddress(0), 4)}, mvc.getOutput()),
                register + " commit did not consume its own E1 B4 image");
        }
    }

    private void refuseStartupFrame(StartupCase fixture, C6000PipelineCompiler.FirstTransferTrace original,
            int index, PcodeOp replacement, String diagnostic) {
        var altered = new ArrayList<>(original.code());
        altered.set(index, replacement);
        try {
            executeFirstTransfer(fixture, new C6000PipelineCompiler.FirstTransferTrace(List.copyOf(altered),
                original.advances(), original.capture(), original.transferIndex()), true);
        } catch (RuntimeException refused) {
            for (Throwable failure = refused; failure != null; failure = failure.getCause())
                if (failure.getMessage() != null && failure.getMessage().contains(diagnostic)) return;
            throw new IllegalStateException("wrong first transfer observer refusal for " + diagnostic, refused);
        }
        throw new IllegalStateException("first transfer observer accepted: " + diagnostic);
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
