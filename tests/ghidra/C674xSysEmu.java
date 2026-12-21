// Dynamic cached primitive-backed C674x SLEIGH system emulator.
// Reuses ghidra-c6000 C6000PacketContext.prime + PseudoDisassembler + raw SLEIGH P-code.
// @category FT891Study
import java.io.IOException;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import c6000.C6000ExecutionPackets;
import c6000.C6000PacketContext;
import ghidra.app.script.GhidraScript;
import ghidra.app.util.PseudoDisassembler;
import ghidra.app.util.PseudoInstruction;
import ghidra.pcode.floatformat.FloatFormat;
import ghidra.pcode.floatformat.FloatFormatFactory;
import ghidra.program.model.address.Address;
import ghidra.program.model.lang.Language;
import ghidra.program.model.lang.Register;
import ghidra.program.model.pcode.PcodeOp;
import ghidra.program.model.pcode.Varnode;

public class C674xSysEmu extends GhidraScript {

    // Architectural memory map constants (TMS320C6746 / FT-891 DSP)
    static final int L2_BASE = 0x11800000;
    static final int L2_SIZE = 256 * 1024;
    static final int L2_END = L2_BASE + L2_SIZE;

    static final int INTC_BASE = 0x01800000;
    static final int PDCCMD_ADDR = 0x01810000;
    static final int EDMA_BASE = 0x01c00000;
    static final int PSC0_BASE = 0x01c10000;
    static final int PLLC0_BASE = 0x01c11000;
    static final int SYSCFG0_BASE = 0x01c14000;
    static final int UART0_BASE = 0x01c42000;
    static final int MCASP0_BASE = 0x01d00000;
    static final int GPIO_BASE = 0x01e26000;
    static final int PSC1_BASE = 0x01e27000;
    static final int EPWM1_BASE = 0x01f02000;
    static final int TIMER2_BASE = 0x01f0c000;
    static final int SPI1_BASE = 0x01f0e000;
    static final int EMIFA_CS2_BASE = 0x60000000;
    static final int EMIFA_SBL_END = 0x60180000;
    static final int EMIFA_CS2_END = 0x60400000;

    static final long CPU_HZ = 368_640_000L;
    static final long SYSCLK2_HZ = CPU_HZ / 2L; // 184.32 MHz
    static final long AUDIO_PERIOD_CYCLES = 122_880L; // 3 kHz (333.33 us @ 368.64 MHz)

    // Known FT-891 DSP 02-05 RAM observation addresses (from public data/map/DSP-02-05/)
    static final int ADDR_DSP_TX_ACTIVE = 0x11825c86;
    static final int ADDR_DSP_AUDIO_FRAME_READY = 0x11825c9c;
    static final int ADDR_DSP_LINK_READY = 0x1183220c;
    static final int ADDR_DSP_MAIN = 0x11815000;
    static final int ADDR_DSP_ENTRY = 0x11816f00;

    // Control register slot indices (0..31 -> register slot 64..95)
    static final int CTRL_BASE = 64;
    static final int REG_PIPE_ILC = 96;
    static final int REG_PIPE_RILC = 97;

    static final int CTRL_AMR = 0;
    static final int CTRL_CSR = 1;
    static final int CTRL_GFPGFR = 2;
    static final int CTRL_ICR = 3;
    static final int CTRL_IER = 4;
    static final int CTRL_IFR = 5;
    static final int CTRL_IRP = 6;
    static final int CTRL_ISR = 7;
    static final int CTRL_ISTP = 8;
    static final int CTRL_NRP = 9;
    static final int CTRL_PCE1 = 10;
    static final int CTRL_DIER = 11;
    static final int CTRL_DNUM = 12;
    static final int CTRL_ECR = 13;
    static final int CTRL_EFR = 14;
    static final int CTRL_GPLYA = 15;
    static final int CTRL_GPLYB = 16;
    static final int CTRL_IERR = 17;
    static final int CTRL_ILC = 18;
    static final int CTRL_ITSR = 19;
    static final int CTRL_NTSR = 20;
    static final int CTRL_REP = 21;
    static final int CTRL_RILC = 22;
    static final int CTRL_SSR = 23;
    static final int CTRL_TSCL = 24;
    static final int CTRL_TSCH = 25;
    static final int CTRL_TSR = 26;
    static final int CTRL_FADCR = 27;
    static final int CTRL_FAUCR = 28;
    static final int CTRL_FMCR = 29;

    static final String[] CTRL_NAMES = {
        "AMR", "CSR", "GFPGFR", "ICR", "IER", "IFR", "IRP", "ISR",
        "ISTP", "NRP", "PCE1", "DIER", "DNUM", "ECR", "EFR", "GPLYA",
        "GPLYB", "IERR", "ILC", "ITSR", "NTSR", "REP", "RILC", "SSR",
        "TSCL", "TSCH", "TSR", "FADCR", "FAUCR", "FMCR"
    };

    // Latency classes matching C674x SPRUFE8B & ghidra-c6000 C6000PipelineCompiler
    static final Set<String> LATENCY_2 = Set.of(
        "MPY", "MPYSU", "MPYU", "MPYUS", "MPYH", "MPYHU", "MPYHUS", "MPYHSU",
        "MPYHL", "MPYHLU", "MPYHULS", "MPYHSLU", "MPYLH", "MPYLHU", "MPYLUHS", "MPYLSHU",
        "SMPY", "SMPYH", "SMPYHL", "SMPYLH", "SMPY2", "ROTL", "SSHVL", "SSHVR",
        "CMPEQDP", "CMPLTDP", "CMPGTDP"
    );

    static final Set<String> LATENCY_4 = Set.of(
        "MPYLI", "MPYLIR", "MPYHI", "MPYHIR", "MPY2", "MPY2IR", "MPY32", "MPY32U",
        "MPY32SU", "MPY32US", "MPYIH", "MPYIHR", "MPYIL", "MPYILR",
        "DOTP2", "DOTPN2", "DOTPNRSU2", "DOTPRSU2", "DOTPSU4", "DOTPU4",
        "DDOTP4", "DDOTPH2", "DDOTPL2", "CMPY", "CMPYR", "CMPYR1", "GMPY4", "XORMPY",
        "ADDSP", "SUBSP", "MPYSP", "MVD", "DPSP", "DPINT", "DPTRUNC",
        "INTSP", "INTSPU", "SPINT", "SPTRUNC"
    );

    static final Set<String> SPLIT_DP_1_2 = Set.of("SPDP", "ABSDP", "RCPDP", "RSQRDP");
    static final Set<String> SPLIT_DP_4_5 = Set.of("INTDP", "INTDPU", "MPYSP2DP");
    static final Set<String> SPLIT_DP_6_7 = Set.of("ADDDP", "SUBDP", "MPYSPDP");

    static final FloatFormat FLOAT_16 = FloatFormatFactory.getFloatFormat(16);
    static final FloatFormat FLOAT_8 = FloatFormatFactory.getFloatFormat(8);
    static final FloatFormat FLOAT_4 = FloatFormatFactory.getFloatFormat(4);

    static final class SysEmuFault extends RuntimeException {
        final String code;
        final int pc;
        final long cycle;
        final int faultAddress;

        SysEmuFault(String code, String message, int pc, long cycle, int faultAddress) {
            super(code + " at pc=0x" + Integer.toHexString(pc) + " cycle=" + cycle + ": " + message);
            this.code = code;
            this.pc = pc;
            this.cycle = cycle;
            this.faultAddress = faultAddress;
        }
    }

    // Operand kinds for precompiled P-code ops
    static final byte KIND_NONE = 0;
    static final byte KIND_CONST = 1;
    static final byte KIND_REG = 2;    // regSlot in index (0..95)
    static final byte KIND_UNIQUE = 3; // dense unique slot in index
    static final byte KIND_RAM_ADDR = 4;

    static final class CompiledOp {
        final int opcode;
        final byte outKind;
        final int outIdx;
        final int outSize;
        final int outDelay; // writeback delay in cycles if outKind == KIND_REG
        final int outMask;  // bitmask for partial control register updates (-1 = full)
        final byte in0Kind, in1Kind, in2Kind;
        final int in0Idx, in1Idx, in2Idx;
        final int in0Size, in1Size, in2Size;
        final long in0Const, in1Const, in2Const;
        final int numInputs;
        final int useropId; // for CALLOTHER

        CompiledOp(int opcode,
                byte outKind, int outIdx, int outSize, int outDelay, int outMask,
                int numInputs,
                byte in0Kind, int in0Idx, int in0Size, long in0Const,
                byte in1Kind, int in1Idx, int in1Size, long in1Const,
                byte in2Kind, int in2Idx, int in2Size, long in2Const,
                int useropId) {
            this.opcode = opcode;
            this.outKind = outKind;
            this.outIdx = outIdx;
            this.outSize = outSize;
            this.outDelay = outDelay;
            this.outMask = outMask;
            this.numInputs = numInputs;
            this.in0Kind = in0Kind;
            this.in0Idx = in0Idx;
            this.in0Size = in0Size;
            this.in0Const = in0Const;
            this.in1Kind = in1Kind;
            this.in1Idx = in1Idx;
            this.in1Size = in1Size;
            this.in1Const = in1Const;
            this.in2Kind = in2Kind;
            this.in2Idx = in2Idx;
            this.in2Size = in2Size;
            this.in2Const = in2Const;
            this.useropId = useropId;
        }
    }

    // Known CALLOTHER userop IDs
    static final int UOP_UNKNOWN = 0;
    static final int UOP_IDLE = 1;
    static final int UOP_TSC_START = 2;
    static final int UOP_TSCL_READ = 3;
    static final int UOP_TSCH_READ = 4;
    static final int UOP_SPLOOP = 5;
    static final int UOP_SPLOOPD = 6;
    static final int UOP_SPLOOPW = 7;
    static final int UOP_SPKERNEL = 8;
    static final int UOP_SPKERNELR = 9;
    static final int UOP_SPMASK = 10;
    static final int UOP_SPMASKR = 11;
    static final int UOP_LINK_LOAD = 12;
    static final int UOP_LINK_STORE = 13;
    static final int UOP_LINK_COMMIT = 14;
    static final int UOP_FP_STATUS = 15;

    static final int LOOP_NONE = 0;
    static final int LOOP_SPLOOP = 1;
    static final int LOOP_SPLOOPD = 2;
    static final int LOOP_SPLOOPW = 3;

    static final class CompiledInsn {
        final int address;
        final int length;
        final int instNext;
        final String mnemonic;
        final String baseName;
        final int unitBit;
        final boolean isLoad;
        final boolean isStore;
        final boolean isIdle;
        final boolean isBIrp;
        final boolean isBNrp;
        final boolean isCallp;
        final boolean isMvcIlc;
        final boolean isMvcRilc;
        final int loopKind;     // LOOP_*
        final int loopII;       // 1..14
        final int loopPredReg;  // GPR slot if predicated SPLOOP/SPLOOPW, else -1
        final boolean loopPredInv;
        final boolean isSpkernel;
        final boolean isSpkernelr;
        final int spkernelKfstg;
        final boolean isSpmask;
        final int spmaskBits;
        final int span;         // 1..9
        final int readyCycles;  // 1, 2 (ADDDP/SUBDP/MPYSPDP/CMP*DP), or 4 (MPYDP)
        final int[] lateReadRegs; // GPR slots read after E1 for readyCycles > 1
        final int numUniques;
        final CompiledOp[] ops;
        final int predReg;      // GPR slot if predicated instruction, else -1
        final boolean predInv;

        CompiledInsn(int address, int length, String mnemonic, String baseName, int unitBit,
                boolean isLoad, boolean isStore, boolean isIdle, boolean isBIrp, boolean isBNrp,
                boolean isCallp, boolean isMvcIlc, boolean isMvcRilc,
                int loopKind, int loopII, int loopPredReg, boolean loopPredInv,
                boolean isSpkernel, boolean isSpkernelr, int spkernelKfstg,
                boolean isSpmask, int spmaskBits,
                int span, int readyCycles, int[] lateReadRegs,
                int numUniques, CompiledOp[] ops, int predReg, boolean predInv) {
            this.address = address;
            this.length = length;
            this.instNext = address + length;
            this.mnemonic = mnemonic;
            this.baseName = baseName;
            this.unitBit = unitBit;
            this.isLoad = isLoad;
            this.isStore = isStore;
            this.isIdle = isIdle;
            this.isBIrp = isBIrp;
            this.isBNrp = isBNrp;
            this.isCallp = isCallp;
            this.isMvcIlc = isMvcIlc;
            this.isMvcRilc = isMvcRilc;
            this.loopKind = loopKind;
            this.loopII = loopII;
            this.loopPredReg = loopPredReg;
            this.loopPredInv = loopPredInv;
            this.isSpkernel = isSpkernel;
            this.isSpkernelr = isSpkernelr;
            this.spkernelKfstg = spkernelKfstg;
            this.isSpmask = isSpmask;
            this.spmaskBits = spmaskBits;
            this.span = span;
            this.readyCycles = readyCycles;
            this.lateReadRegs = lateReadRegs;
            this.numUniques = numUniques;
            this.ops = ops;
            this.predReg = predReg;
            this.predInv = predInv;
        }
    }

    static final class CompiledPacket {
        final int startPc;
        final int nextPc;
        final int span;
        final CompiledInsn[] insns; // ordered: non-stores before stores (loads before stores)
        final CompiledInsn sploopInsn; // non-null if packet launches a SPLOOP*
        final CompiledInsn idleInsn;   // non-null if packet has IDLE
        final int spmaskBits;

        CompiledPacket(int startPc, int nextPc, int span, CompiledInsn[] insns,
                CompiledInsn sploopInsn, CompiledInsn idleInsn, int spmaskBits) {
            this.startPc = startPc;
            this.nextPc = nextPc;
            this.span = span;
            this.insns = insns;
            this.sploopInsn = sploopInsn;
            this.idleInsn = idleInsn;
            this.spmaskBits = spmaskBits;
        }
    }

    static final class LoopSourceCycle {
        final CompiledInsn[] programOps;
        final CompiledInsn[] bufferedOps;
        final int mask;

        LoopSourceCycle(CompiledInsn[] programOps, CompiledInsn[] bufferedOps, int mask) {
            this.programOps = programOps;
            this.bufferedOps = bufferedOps;
            this.mask = mask;
        }
    }

    static final class CompiledLoop {
        final int kind;
        final int ii;
        final int predReg;
        final boolean predInv;
        final int postBodyPc;
        final int fetchDelay;
        final boolean immediateReload;
        final LoopSourceCycle[] cycles;

        CompiledLoop(int kind, int ii, int predReg, boolean predInv,
                int postBodyPc, int fetchDelay, boolean immediateReload,
                LoopSourceCycle[] cycles) {
            this.kind = kind;
            this.ii = ii;
            this.predReg = predReg;
            this.predInv = predInv;
            this.postBodyPc = postBodyPc;
            this.fetchDelay = fetchDelay;
            this.immediateReload = immediateReload;
            this.cycles = cycles;
        }
    }

    static final class ActiveLoop {
        final CompiledLoop loop;
        int t;
        long ilc;
        boolean initiallyZero;
        int finalIteration;
        int drainEnd;
        int firstPostBodyCycle;
        boolean postBodyStarted;
        int postBodyNopRemaining;

        ActiveLoop(CompiledLoop loop, long initialIlc, boolean initiallyZero) {
            this.loop = loop;
            this.t = 0;
            this.ilc = initialIlc;
            this.initiallyZero = initiallyZero;
            int dynlen = loop.cycles.length;
            int loadingStages = (dynlen + loop.ii - 1) / loop.ii;
            int lastLoadingBoundary = loadingStages * loop.ii - 1;
            if (initiallyZero) {
                this.finalIteration = -1;
                this.drainEnd = lastLoadingBoundary;
                this.firstPostBodyCycle = lastLoadingBoundary + 1;
            } else {
                this.finalIteration = Integer.MAX_VALUE;
                this.drainEnd = Integer.MAX_VALUE;
                this.firstPostBodyCycle = Integer.MAX_VALUE;
            }
            this.postBodyStarted = false;
            this.postBodyNopRemaining = 0;
        }
    }

    static final class DeferredEval {
        final CompiledInsn insn;
        final long issueCycle;
        final long evalCycle;
        final int[] snapshotGpr; // only allocated on rare DP pipeline hazard

        DeferredEval(CompiledInsn insn, long issueCycle, long evalCycle, int[] snapshotGpr) {
            this.insn = insn;
            this.issueCycle = issueCycle;
            this.evalCycle = evalCycle;
            this.snapshotGpr = snapshotGpr;
        }
    }

    static final class UartCommand {
        final byte[] txToDsp;
        final int expectedReplyBytes;
        final String label;
        long sentCycle = -1;
        long firstReplyCycle = -1;
        long lastReplyCycle = -1;
        final List<Integer> reply = new ArrayList<>();

        UartCommand(byte[] txToDsp, int expectedReplyBytes, String label) {
            this.txToDsp = txToDsp;
            this.expectedReplyBytes = expectedReplyBytes;
            this.label = label;
        }
    }

    static final class EmifaWriteEvent {
        final int address;
        final int size;
        final int value;
        final int pc;
        final long cycle;

        EmifaWriteEvent(int address, int size, int value, int pc, long cycle) {
            this.address = address;
            this.size = size;
            this.value = value;
            this.pc = pc;
            this.cycle = cycle;
        }
    }

    static final class ByteFifo {
        private final byte[] buf;
        private int head, tail, count;

        ByteFifo(int capacity) {
            this.buf = new byte[capacity];
        }

        boolean isEmpty() { return count == 0; }
        int size() { return count; }

        void push(int b) {
            if (count == buf.length) {
                // Overwrite oldest on overflow
                head = (head + 1) % buf.length;
                count--;
            }
            buf[tail] = (byte) b;
            tail = (tail + 1) % buf.length;
            count++;
        }

        int pop() {
            if (count == 0) return 0;
            int v = buf[head] & 0xff;
            head = (head + 1) % buf.length;
            count--;
            return v;
        }

        void clear() { head = tail = count = 0; }
    }

    // Core primitive-backed C674x system emulation engine
    final class Engine {
        final Language lang;
        final PseudoDisassembler disasm;
        final Map<Long, Integer> regOffsetToSlot = new HashMap<>();
        final Map<Integer, CompiledPacket> packetCache = new HashMap<>();
        final Map<Integer, CompiledLoop> loopCache = new HashMap<>();
        final Map<String, Integer> useropIds = new HashMap<>();

        // CPU architectural state
        final int[] gpr = new int[64];
        final int[] ctrl = new int[32];
        int pipeIlc = 0;
        int pipeRilc = 0;
        int pc = 0;
        long cycle = 0;
        long activeCycles = 0;
        long idleCycles = 0;
        long megpdSleepCycles = 0;
        long idleEntries = 0;
        long megpdIdleEntries = 0;
        long packetsExecuted = 0;
        int nopRemaining = 0;
        boolean tscEnabled = false;
        int tscHighLatch = 0;
        int linkAddr = -1;
        boolean linkValid = false;
        ActiveLoop activeLoop = null;

        // 16-slot writeback ring queue (E1..E10)
        static final int RING_MASK = 15;
        final int[][] wbReg = new int[16][64];
        final int[][] wbVal = new int[16][64];
        final int[][] wbMask = new int[16][64];
        final int[] wbCount = new int[16];
        int totalPendingWb = 0;

        // Deferred DP evaluation queue (rare: only when DP upper word has in-flight writeback)
        final List<DeferredEval> deferredEvals = new ArrayList<>();

        // 6-slot branch delay queue
        final long[] brCycle = new long[8];
        final int[] brTarget = new int[8];
        int brCount = 0;

        // Scratch space for unique varnodes and intra-instruction register forwarding
        long[] uniqLo = new long[256];
        long[] uniqHi = new long[256];
        final int[] localWrSlot = new int[16];
        final int[] localWrVal = new int[16];
        int localWrCount = 0;

        // 256 KiB L2 RAM (0x11800000 .. 0x1183ffff)
        final byte[] l2Ram = new byte[L2_SIZE];
        final String[] l2PatchOwner = new String[L2_SIZE];

        // C64x+ INTC (0x01800000)
        final int[] intcEvtFlag = new int[4];
        final int[] intcEvtMask = new int[4];
        final int[] intcMux = new int[4];
        final long[] wakeups = new long[16];

        // PDC (0x01810000)
        int pdccmd = 0;

        // EDMA3CC (0x01c00000)
        final int[] edmaRegs = new int[0x1000]; // 0x0000..0x3ffc
        final int[] edmaParam = new int[128 * 8]; // 0x4000..0x4fff (128 PaRAM sets)
        int edmaEer = 0;
        int edmaIer = 0;
        int edmaIpr = 0;
        int edmaEmr = 0;

        // PSC0 (0x01c10000) & PSC1 (0x01e27000)
        final int[] psc0Mdctl = new int[32];
        final int[] psc0Mdstat = new int[32];
        final int[] psc1Mdctl = new int[32];
        final int[] psc1Mdstat = new int[32];

        // PLLC0 (0x01c11000) & SYSCFG0 (0x01c14000)
        final int[] pllc0Regs = new int[128];
        final int[] syscfg0Regs = new int[128];

        // UART0 (0x01c42000)
        final ByteFifo uartRxFifo = new ByteFifo(16);
        final ByteFifo uartTxFifo = new ByteFifo(16);
        int uartIer = 0;
        int uartFcr = 0;
        int uartLcr = 0;
        int uartMcr = 0;
        int uartDll = 0x2c;
        int uartDlh = 0x01;
        int uartPwremu = 0;
        int uartMdr = 0;
        boolean uartTxBusy = false;
        boolean uartTxIntPending = false;
        long nextUartTxDoneCycle = Long.MAX_VALUE;
        long uartTxCount = 0;
        long uartRxCount = 0;
        final List<Integer> uartTxLog = new ArrayList<>();
        final List<UartCommand> uartCommands = new ArrayList<>();
        int activeUartCmdIdx = -1;
        int nextUartCmdToSend = 0;
        long nextUartCmdInjectCycle = Long.MAX_VALUE;
        long uartMaxReplyLatencyCycles = 0;

        // McASP0 (0x01d00000)
        final int[] mcaspRegs = new int[0x500];
        int mcaspGblctl = 0;
        int mcaspRstat = 0;
        int mcaspXstat = 0;
        boolean audioStreamStarted = false;
        long nextAudioCycle = Long.MAX_VALUE;
        long int5Frames = 0;
        long audioFramesPublished = 0;
        long audioFramesConsumed = 0;
        long audioFrameOverruns = 0;
        long txAudioBlocks = 0;
        long txAudioChecksum = 0xcbf29ce484222325L; // FNV-1a 64-bit offset basis
        long rxSampleCounter = 0;

        // GPIO (0x01e26000)
        final int[] gpioRegs = new int[64];
        int gpioOut01 = 0;
        int gpioIn01 = 1 << 28; // GP1[12] (bit 28): 1 = RX, 0 = TX
        int gpioOut67 = 0;
        int gpioIn67 = 0;
        boolean txToggleEnabled = false;
        long txToggleStartInt5 = -1;
        long txToggleEndInt5 = -1;
        boolean txActiveObserved = false;
        boolean rxReturnObserved = false;

        // ePWM1 (0x01f02000)
        final short[] epwmRegs = new short[64];
        long epwmCmpbWrites = 0;
        int epwmCmpbLast = 0;

        // Timer64P2 (0x01f0c000)
        final int[] timer2Regs = new int[32];
        long timer2Prescale = 1L;
        long nextTimer2Cycle = Long.MAX_VALUE;

        // SPI1 (0x01f0e000)
        final int[] spi1Regs = new int[32];
        int spi1Buf = 0x80000000; // RXEMPTY = 1 initially
        int spi1IntVec1 = 0;
        long nextSpi1Cycle = Long.MAX_VALUE;
        long spi1Transfers = 0;
        long spi1SteadyTransfers = 0;
        long spi1FirstSteadyCycle = -1;
        long spi1LastSteadyCycle = -1;
        long int7Wakeups = 0;
        int mockAdcSample = 0x0240; // 10-bit ADC101S021 sample (shifted << 2 into SPIBUF)

        // EMIFA CS2 (0x60000000..0x603fffff) NOR flash write-guard
        final Map<Integer, Byte> emifaDvsMem = new HashMap<>();
        final List<EmifaWriteEvent> emifaWriteLog = new ArrayList<>();
        long emifaWrites = 0;
        long emifaSblFaults = 0;

        // Run bounds & observation
        long maxCycles = 6_000_000L;
        long targetMinInt5 = -1;
        boolean reachedMain = false;
        long reachedMainCycle = -1;
        long gieEnabledCycle = -1;
        boolean stopOnBreakpoint = false;
        int breakpointPc = -1;

        Engine() {
            this.lang = currentProgram.getLanguage();
            this.disasm = new PseudoDisassembler(currentProgram);
            this.disasm.setRespectExecuteFlag(false);
            initRegisterMap();
            initUseropMap();
            Arrays.fill(psc0Mdstat, 3);
            Arrays.fill(psc1Mdstat, 3);
            // Default INTC mux: disabled (0x7f)
            Arrays.fill(intcMux, 0x7f7f7f7f);
            // Default GPIO DIR01: all inputs (1)
            gpioRegs[0x10 >>> 2] = 0xffffffff;
            gpioRegs[0x88 >>> 2] = 0xffffffff;
            resetCpu();
        }

        void resetCpu() {
            Arrays.fill(gpr, 0);
            Arrays.fill(ctrl, 0);
            ctrl[CTRL_CSR] = 0x00000100; // EN=1 (little-endian), GIE=0
            ctrl[CTRL_IER] = 1; // Reset bit
            ctrl[CTRL_ISTP] = L2_BASE;
            ctrl[CTRL_TSR] = 0; // CXM=0 (Supervisor), GIE=0
            pipeIlc = 0;
            pipeRilc = 0;
            pc = L2_BASE;
            cycle = 0;
            activeCycles = 0;
            idleCycles = 0;
            megpdSleepCycles = 0;
            idleEntries = 0;
            megpdIdleEntries = 0;
            packetsExecuted = 0;
            nopRemaining = 0;
            brCount = 0;
            activeLoop = null;
            deferredEvals.clear();
            Arrays.fill(wbCount, 0);
            totalPendingWb = 0;
            pdccmd = 0;
        }

        private void initRegisterMap() {
            for (int i = 0; i < 32; i++) {
                Register a = lang.getRegister("A" + i);
                Register b = lang.getRegister("B" + i);
                if (a != null) regOffsetToSlot.put(a.getAddress().getOffset(), i);
                if (b != null) regOffsetToSlot.put(b.getAddress().getOffset(), 32 + i);
            }
            for (int i = 0; i < CTRL_NAMES.length; i++) {
                Register r = lang.getRegister(CTRL_NAMES[i]);
                if (r != null) regOffsetToSlot.put(r.getAddress().getOffset(), CTRL_BASE + i);
            }
        }

        private void initUseropMap() {
            for (int i = 0; i < lang.getNumberOfUserDefinedOpNames(); i++) {
                String name = lang.getUserDefinedOpName(i);
                if (name == null) continue;
                int id = switch (name) {
                    case "c6000_idle" -> UOP_IDLE;
                    case "c6000_tsc_start" -> UOP_TSC_START;
                    case "c6000_tscl_read" -> UOP_TSCL_READ;
                    case "c6000_tsch_read" -> UOP_TSCH_READ;
                    case "c6000_sploop" -> UOP_SPLOOP;
                    case "c6000_sploopd" -> UOP_SPLOOPD;
                    case "c6000_sploopw" -> UOP_SPLOOPW;
                    case "c6000_spkernel" -> UOP_SPKERNEL;
                    case "c6000_spkernelr" -> UOP_SPKERNELR;
                    case "c6000_spmask" -> UOP_SPMASK;
                    case "c6000_spmaskr" -> UOP_SPMASKR;
                    case "c6000_link_load" -> UOP_LINK_LOAD;
                    case "c6000_link_store" -> UOP_LINK_STORE;
                    case "c6000_link_commit" -> UOP_LINK_COMMIT;
                    case "c6000_fp_status" -> UOP_FP_STATUS;
                    default -> UOP_UNKNOWN;
                };
                useropIds.put(name, id);
            }
        }

        int useropId(int rawIndex) {
            String name = lang.getUserDefinedOpName(rawIndex);
            if (name == null) return UOP_UNKNOWN;
            return useropIds.getOrDefault(name, UOP_UNKNOWN);
        }

        void loadL2FromProgram() throws Exception {
            var mem = currentProgram.getMemory();
            Arrays.fill(l2Ram, (byte) 0);
            for (var block : mem.getBlocks()) {
                if (!block.isInitialized()) continue;
                long start = block.getStart().getOffset();
                long end = block.getEnd().getOffset();
                long lo = Math.max(start, Integer.toUnsignedLong(L2_BASE));
                long hi = Math.min(end, Integer.toUnsignedLong(L2_END) - 1L);
                if (lo <= hi) {
                    int len = (int) (hi - lo + 1L);
                    mem.getBytes(toAddr(lo), l2Ram, (int) (lo - Integer.toUnsignedLong(L2_BASE)), len);
                }
            }
        }

        void syncL2ToProgram(int addr, int len) throws Exception {
            int off = addr - L2_BASE;
            if (off < 0 || off + len > L2_SIZE) {
                throw new IllegalArgumentException("L2 range out of bounds: 0x" + Integer.toHexString(addr));
            }
            var mem = currentProgram.getMemory();
            mem.setBytes(toAddr(Integer.toUnsignedLong(addr)), l2Ram, off, len);
        }

        void primePacketContext() throws Exception {
            C6000PacketContext.prime(currentProgram, monitor);
            // Clear c_flow_delay so PseudoDisassembler emits isolated per-instruction P-code
            // without inlining parallel follower instructions as SLEIGH delayslots.
            Register flowDelay = currentProgram.getRegister("c_flow_delay");
            if (flowDelay != null) {
                var pctx = currentProgram.getProgramContext();
                var init = currentProgram.getMemory().getAllInitializedAddressSet();
                for (var range : init.getAddressRanges()) {
                    pctx.setValue(flowDelay, range.getMinAddress(), range.getMaxAddress(), BigInteger.ZERO);
                }
            }
            packetCache.clear();
            loopCache.clear();
        }

        // ---- Register read/write with CSR.GIE <-> TSR.GIE mirroring ----

        int readReg32(int slot) {
            if (slot < 64) return gpr[slot];
            if (slot < CTRL_BASE + 32) {
                int c = slot - CTRL_BASE;
                if (c == CTRL_PCE1) return pc;
                return ctrl[c];
            }
            if (slot == REG_PIPE_ILC) return pipeIlc;
            if (slot == REG_PIPE_RILC) return pipeRilc;
            return 0;
        }

        long readReg64(int slot) {
            // Little-endian pair: even word = low 32 bits, odd word = high 32 bits
            int lo = readReg32(slot);
            int hi = readReg32(slot + 1);
            return (Integer.toUnsignedLong(hi) << 32) | Integer.toUnsignedLong(lo);
        }

        void writeReg32(int slot, int val, int mask) {
            if (slot < 64) {
                gpr[slot] = (mask == -1) ? val : ((gpr[slot] & ~mask) | (val & mask));
                return;
            }
            if (slot < CTRL_BASE + 32) {
                int c = slot - CTRL_BASE;
                int updated = (mask == -1) ? val : ((ctrl[c] & ~mask) | (val & mask));
                if (c == CTRL_ICR) {
                    ctrl[CTRL_IFR] &= ~(val & 0xfff0);
                    return;
                }
                if (c == CTRL_ISR) {
                    ctrl[CTRL_IFR] |= (val & 0xfff0);
                    return;
                }
                ctrl[c] = updated;
                // Mirror CSR.GIE (bit 0) <-> TSR.GIE (bit 0)
                if (c == CTRL_CSR) {
                    ctrl[CTRL_TSR] = (ctrl[CTRL_TSR] & ~1) | (updated & 1);
                    if ((updated & 1) != 0 && gieEnabledCycle < 0) gieEnabledCycle = cycle;
                } else if (c == CTRL_TSR) {
                    ctrl[CTRL_CSR] = (ctrl[CTRL_CSR] & ~1) | (updated & 1);
                    if ((updated & 1) != 0 && gieEnabledCycle < 0) gieEnabledCycle = cycle;
                }
                return;
            }
            if (slot == REG_PIPE_ILC) {
                pipeIlc = val;
            } else if (slot == REG_PIPE_RILC) {
                pipeRilc = val;
            }
        }

        void scheduleWrite(int deltaCycles, int regSlot, int val, int mask) {
            if (deltaCycles <= 0) {
                writeReg32(regSlot, val, mask);
                return;
            }
            int s = (int) ((cycle + deltaCycles) & RING_MASK);
            int idx = wbCount[s];
            if (idx >= wbReg[s].length) {
                throw new IllegalStateException("Writeback ring overflow at cycle " + cycle);
            }
            wbReg[s][idx] = regSlot;
            wbVal[s][idx] = val;
            wbMask[s][idx] = mask;
            wbCount[s] = idx + 1;
            totalPendingWb++;
        }

        void commitWritebacks(long atCycle) {
            int s = (int) (atCycle & RING_MASK);
            int n = wbCount[s];
            if (n == 0) return;
            for (int i = 0; i < n; i++) {
                writeReg32(wbReg[s][i], wbVal[s][i], wbMask[s][i]);
            }
            wbCount[s] = 0;
            totalPendingWb -= n;
        }

        boolean hasPendingWriteTo(int regSlot, int maxDelta) {
            if (totalPendingWb == 0) return false;
            for (int d = 1; d <= maxDelta; d++) {
                int s = (int) ((cycle + d) & RING_MASK);
                int n = wbCount[s];
                for (int i = 0; i < n; i++) {
                    if (wbReg[s][i] == regSlot) return true;
                }
            }
            return false;
        }

        void drainPipelineBeforeTransfer() {
            int guard = 0;
            while ((totalPendingWb > 0 || !deferredEvals.isEmpty()) && guard < 16) {
                cycle++;
                activeCycles++;
                commitWritebacks(cycle);
                runDeferredEvals();
                guard++;
            }
        }

        // Last 16 executed packet PCs for fault diagnostics (addresses only)
        final int[] pcTrace = new int[16];
        int pcTraceIdx = 0;
        int lastBranchIssuerPc = 0;

        void scheduleBranch(int targetPc, int issuerPc) {
            if (brCount >= brCycle.length) {
                throw new IllegalStateException("Branch delay queue overflow at cycle " + cycle);
            }
            if (targetPc < L2_BASE || targetPc >= L2_END) {
                lastBranchIssuerPc = issuerPc;
            }
            brCycle[brCount] = cycle + 6L;
            brTarget[brCount] = targetPc;
            brCount++;
        }

        // ---- Fast L2 RAM & Peripheral MMIO ----

        int readL2Word(int addr) {
            int off = addr - L2_BASE;
            return (l2Ram[off] & 0xff)
                | ((l2Ram[off + 1] & 0xff) << 8)
                | ((l2Ram[off + 2] & 0xff) << 16)
                | ((l2Ram[off + 3] & 0xff) << 24);
        }

        int readL2Half(int addr) {
            int off = addr - L2_BASE;
            return (l2Ram[off] & 0xff) | ((l2Ram[off + 1] & 0xff) << 8);
        }

        void writeL2Word(int addr, int val) {
            int off = addr - L2_BASE;
            l2Ram[off] = (byte) val;
            l2Ram[off + 1] = (byte) (val >>> 8);
            l2Ram[off + 2] = (byte) (val >>> 16);
            l2Ram[off + 3] = (byte) (val >>> 24);
        }

        long memRead(int addr, int size) {
            // Fast path: L2 RAM (0x11800000 .. 0x1183ffff)
            int l2Off = addr - L2_BASE;
            if (l2Off >= 0 && l2Off + size <= L2_SIZE) {
                if (size == 4) {
                    return Integer.toUnsignedLong(
                        (l2Ram[l2Off] & 0xff)
                        | ((l2Ram[l2Off + 1] & 0xff) << 8)
                        | ((l2Ram[l2Off + 2] & 0xff) << 16)
                        | ((l2Ram[l2Off + 3] & 0xff) << 24));
                }
                if (size == 2) {
                    return (l2Ram[l2Off] & 0xff) | ((l2Ram[l2Off + 1] & 0xff) << 8);
                }
                if (size == 1) {
                    return l2Ram[l2Off] & 0xff;
                }
                if (size == 8) {
                    long lo = Integer.toUnsignedLong(
                        (l2Ram[l2Off] & 0xff)
                        | ((l2Ram[l2Off + 1] & 0xff) << 8)
                        | ((l2Ram[l2Off + 2] & 0xff) << 16)
                        | ((l2Ram[l2Off + 3] & 0xff) << 24));
                    long hi = Integer.toUnsignedLong(
                        (l2Ram[l2Off + 4] & 0xff)
                        | ((l2Ram[l2Off + 5] & 0xff) << 8)
                        | ((l2Ram[l2Off + 6] & 0xff) << 16)
                        | ((l2Ram[l2Off + 7] & 0xff) << 24));
                    return (hi << 32) | lo;
                }
            }
            return mmioRead(addr, size);
        }

        void memWrite(int addr, int size, long val) {
            // Fast path: L2 RAM
            int l2Off = addr - L2_BASE;
            if (l2Off >= 0 && l2Off + size <= L2_SIZE) {
                // Watch dsp_audio_frame_ready (0x11825c9c) for audio frame publish/consume/overrun
                if (addr == ADDR_DSP_AUDIO_FRAME_READY && size == 2) {
                    int prev = readL2Half(ADDR_DSP_AUDIO_FRAME_READY);
                    int next = (int) (val & 0xffff);
                    if (next != 0) {
                        if (prev != 0) audioFrameOverruns++;
                        audioFramesPublished++;
                    } else if (prev != 0) {
                        audioFramesConsumed++;
                    }
                } else if (addr == ADDR_DSP_TX_ACTIVE && size == 2) {
                    int next = (int) (val & 0xffff);
                    if (next != 0) {
                        txActiveObserved = true;
                    } else if (txActiveObserved) {
                        rxReturnObserved = true;
                    }
                }
                if (size == 4) {
                    l2Ram[l2Off] = (byte) val;
                    l2Ram[l2Off + 1] = (byte) (val >>> 8);
                    l2Ram[l2Off + 2] = (byte) (val >>> 16);
                    l2Ram[l2Off + 3] = (byte) (val >>> 24);
                    return;
                }
                if (size == 2) {
                    l2Ram[l2Off] = (byte) val;
                    l2Ram[l2Off + 1] = (byte) (val >>> 8);
                    return;
                }
                if (size == 1) {
                    l2Ram[l2Off] = (byte) val;
                    return;
                }
                if (size == 8) {
                    for (int i = 0; i < 8; i++) {
                        l2Ram[l2Off + i] = (byte) (val >>> (i * 8));
                    }
                    return;
                }
            }
            mmioWrite(addr, size, val);
        }

        long mmioRead(int addr, int size) {
            // EMIFA CS2 (0x60000000..0x603fffff)
            if (addr >= EMIFA_CS2_BASE && addr < EMIFA_CS2_END) {
                long out = 0;
                for (int i = 0; i < size; i++) {
                    Byte b = emifaDvsMem.get(addr + i);
                    int bv = (b == null) ? 0xff : (b & 0xff);
                    out |= ((long) bv) << (i * 8);
                }
                return out;
            }
            // C64x+ INTC (0x01800000..0x01800fff)
            if ((addr & 0xfffff000) == INTC_BASE) {
                int off = addr & 0xfff;
                int word = 0;
                if (off < 0x10) word = intcEvtFlag[off >>> 2];
                else if (off >= 0x80 && off < 0x90) word = intcEvtMask[(off - 0x80) >>> 2];
                else if (off >= 0xa0 && off < 0xb0) {
                    int idx = (off - 0xa0) >>> 2;
                    word = intcEvtFlag[idx] & ~intcEvtMask[idx];
                } else if (off >= 0x100 && off < 0x110) {
                    word = intcMux[(off - 0x100) >>> 2];
                }
                return extractSubword(word, addr, size);
            }
            // PDCCMD (0x01810000)
            if (addr == PDCCMD_ADDR) {
                return Integer.toUnsignedLong(pdccmd);
            }
            // EDMA3CC (0x01c00000..0x01c07fff)
            if ((addr & 0xffff8000) == EDMA_BASE) {
                int off = addr & 0x7fff;
                int word;
                if (off >= 0x4000 && off < 0x5000) {
                    word = edmaParam[(off - 0x4000) >>> 2];
                } else if (off == 0x2220 || off == 0x1020 || off == 0x2230 || off == 0x1030) {
                    word = edmaEer;
                } else if (off == 0x2250 || off == 0x1050 || off == 0x2260 || off == 0x1060) {
                    word = edmaIer;
                } else if (off == 0x2268 || off == 0x1068) {
                    word = edmaIpr;
                } else if (off == 0x0300 || off == 0x0308) {
                    word = edmaEmr;
                } else if ((off >>> 2) < edmaRegs.length) {
                    word = edmaRegs[off >>> 2];
                } else {
                    word = 0;
                }
                return extractSubword(word, addr, size);
            }
            // PSC0 (0x01c10000)
            if ((addr & 0xfffff000) == PSC0_BASE) {
                return extractSubword(pscRead(psc0Mdctl, psc0Mdstat, addr & 0xfff), addr, size);
            }
            // PLLC0 (0x01c11000)
            if ((addr & 0xfffff000) == PLLC0_BASE) {
                int off = addr & 0xfff;
                int word = 0;
                if (off == 0x13c) word = 0; // PLLSTAT: GOSTAT = 0
                else if ((off >>> 2) < pllc0Regs.length) word = pllc0Regs[off >>> 2];
                return extractSubword(word, addr, size);
            }
            // SYSCFG0 (0x01c14000)
            if ((addr & 0xfffff000) == SYSCFG0_BASE) {
                int off = addr & 0xfff;
                int word = ((off >>> 2) < syscfg0Regs.length) ? syscfg0Regs[off >>> 2] : 0;
                return extractSubword(word, addr, size);
            }
            // UART0 (0x01c42000)
            if ((addr & 0xfffff000) == UART0_BASE) {
                return extractSubword(uart0Read(addr & 0xff), addr, size);
            }
            // McASP0 (0x01d00000..0x01d02fff)
            if ((addr & 0xffffc000) == MCASP0_BASE) {
                int off = addr & 0x3fff;
                int word;
                if (off == 0x44 || off == 0x60 || off == 0xa0) word = mcaspGblctl;
                else if (off == 0x80) word = mcaspRstat;
                else if (off == 0xc0) word = mcaspXstat;
                else if ((off >>> 2) < mcaspRegs.length) word = mcaspRegs[off >>> 2];
                else word = 0;
                return extractSubword(word, addr, size);
            }
            // GPIO (0x01e26000)
            if ((addr & 0xfffff000) == GPIO_BASE) {
                int off = addr & 0xff;
                int word;
                if (off == 0x14) word = gpioOut01;
                else if (off == 0x20) {
                    int dir01 = gpioRegs[0x10 >>> 2];
                    word = (gpioIn01 & dir01) | (gpioOut01 & ~dir01);
                } else if (off == 0x8c) word = gpioOut67;
                else if (off == 0x98) {
                    int dir67 = gpioRegs[0x88 >>> 2];
                    word = (gpioIn67 & dir67) | (gpioOut67 & ~dir67);
                } else if ((off >>> 2) < gpioRegs.length) {
                    word = gpioRegs[off >>> 2];
                } else {
                    word = 0;
                }
                return extractSubword(word, addr, size);
            }
            // PSC1 (0x01e27000)
            if ((addr & 0xfffff000) == PSC1_BASE) {
                return extractSubword(pscRead(psc1Mdctl, psc1Mdstat, addr & 0xfff), addr, size);
            }
            // ePWM1 (0x01f02000)
            if ((addr & 0xfffff000) == EPWM1_BASE) {
                int off = addr & 0xff;
                if (size == 2 && (off >>> 1) < epwmRegs.length) {
                    int v = epwmRegs[off >>> 1] & 0xffff;
                    if (off == 0x0e) v &= ~0x0300; // CMPCTL shadow-full bits 9:8 always clear
                    return v;
                }
                int lo = ((off >>> 1) < epwmRegs.length) ? (epwmRegs[off >>> 1] & 0xffff) : 0;
                int hi = (((off + 2) >>> 1) < epwmRegs.length) ? (epwmRegs[(off + 2) >>> 1] & 0xffff) : 0;
                return extractSubword(lo | (hi << 16), addr, size);
            }
            // Timer64P2 (0x01f0c000)
            if ((addr & 0xfffff000) == TIMER2_BASE) {
                int off = addr & 0xff;
                int word = ((off >>> 2) < timer2Regs.length) ? timer2Regs[off >>> 2] : 0;
                return extractSubword(word, addr, size);
            }
            // SPI1 (0x01f0e000)
            if ((addr & 0xfffff000) == SPI1_BASE) {
                int off = addr & 0xff;
                int word;
                if (off == 0x40) {
                    word = spi1Buf;
                    spi1Buf |= 0x80000000; // Mark RXEMPTY after read
                    spi1IntVec1 = 0;
                } else if (off == 0x64) {
                    word = spi1IntVec1;
                } else if ((off >>> 2) < spi1Regs.length) {
                    word = spi1Regs[off >>> 2];
                } else {
                    word = 0;
                }
                return extractSubword(word, addr, size);
            }
            return 0;
        }

        void mmioWrite(int addr, int size, long rawVal) {
            int val = (int) rawVal;
            // EMIFA CS2 NOR flash write-guard (0x60000000..0x603fffff)
            if (addr >= EMIFA_CS2_BASE && addr < EMIFA_CS2_END) {
                emifaWrites++;
                emifaWriteLog.add(new EmifaWriteEvent(addr, size, val, pc, cycle));
                if (addr < EMIFA_SBL_END) {
                    emifaSblFaults++;
                    throw new SysEmuFault("EMIFA_SBL_WRITE",
                        "Forbidden write to EMIFA CS2 SBL flash region 0x" + Integer.toHexString(addr)
                            + " (size=" + size + ", val=0x" + Integer.toHexString(val) + ")",
                        pc, cycle, addr);
                }
                for (int i = 0; i < size; i++) {
                    emifaDvsMem.put(addr + i, (byte) (rawVal >>> (i * 8)));
                }
                return;
            }
            // C64x+ INTC (0x01800000)
            if ((addr & 0xfffff000) == INTC_BASE) {
                int off = addr & 0xfff;
                if (off >= 0x20 && off < 0x30) {
                    int bank = (off - 0x20) >>> 2;
                    for (int bit = 0; bit < 32; bit++) {
                        if ((val & (1 << bit)) != 0) raiseIntcEvent(bank * 32 + bit);
                    }
                } else if (off >= 0x40 && off < 0x50) {
                    int bank = (off - 0x40) >>> 2;
                    intcEvtFlag[bank] &= ~val;
                } else if (off >= 0x80 && off < 0x90) {
                    intcEvtMask[(off - 0x80) >>> 2] = val;
                } else if (off >= 0x100 && off < 0x110) {
                    intcMux[(off - 0x100) >>> 2] = val;
                }
                return;
            }
            // PDCCMD (0x01810000): enforce Supervisor mode (TSR.CXM == 0, bits 7:6)
            if (addr == PDCCMD_ADDR) {
                int cxm = (ctrl[CTRL_TSR] >>> 6) & 3;
                if (cxm != 0) {
                    throw new SysEmuFault("PDCCMD_USER_MODE",
                        "PDCCMD write requires Supervisor mode (TSR.CXM=" + cxm + ")",
                        pc, cycle, addr);
                }
                pdccmd = val;
                return;
            }
            // EDMA3CC (0x01c00000)
            if ((addr & 0xffff8000) == EDMA_BASE) {
                int off = addr & 0x7fff;
                if (off >= 0x4000 && off < 0x5000) {
                    edmaParam[(off - 0x4000) >>> 2] = val;
                } else if (off == 0x2230 || off == 0x1030) {
                    edmaEer |= val;
                    maybeStartAudioStream();
                } else if (off == 0x2228 || off == 0x1028) {
                    edmaEer &= ~val;
                } else if (off == 0x2260 || off == 0x1060) {
                    edmaIer |= val;
                } else if (off == 0x2258 || off == 0x1058) {
                    edmaIer &= ~val;
                } else if (off == 0x2270 || off == 0x1070) {
                    edmaIpr &= ~val;
                } else if (off == 0x0308) {
                    edmaEmr &= ~val;
                } else if ((off >>> 2) < edmaRegs.length) {
                    edmaRegs[off >>> 2] = val;
                }
                return;
            }
            // PSC0
            if ((addr & 0xfffff000) == PSC0_BASE) {
                pscWrite(psc0Mdctl, psc0Mdstat, addr & 0xfff, val);
                return;
            }
            // PLLC0
            if ((addr & 0xfffff000) == PLLC0_BASE) {
                int off = addr & 0xfff;
                if ((off >>> 2) < pllc0Regs.length) pllc0Regs[off >>> 2] = val;
                return;
            }
            // SYSCFG0
            if ((addr & 0xfffff000) == SYSCFG0_BASE) {
                int off = addr & 0xfff;
                if ((off >>> 2) < syscfg0Regs.length) syscfg0Regs[off >>> 2] = val;
                return;
            }
            // UART0
            if ((addr & 0xfffff000) == UART0_BASE) {
                uart0Write(addr & 0xff, val);
                return;
            }
            // McASP0
            if ((addr & 0xffffc000) == MCASP0_BASE) {
                int off = addr & 0x3fff;
                if (off == 0x44) {
                    mcaspGblctl = val;
                    maybeStartAudioStream();
                } else if (off == 0x60) {
                    mcaspGblctl = (mcaspGblctl & ~0x1f) | (val & 0x1f);
                    maybeStartAudioStream();
                } else if (off == 0xa0) {
                    mcaspGblctl = (mcaspGblctl & ~0x1f00) | (val & 0x1f00);
                    maybeStartAudioStream();
                } else if (off == 0x80) {
                    mcaspRstat &= ~val;
                } else if (off == 0xc0) {
                    mcaspXstat &= ~val;
                } else if ((off >>> 2) < mcaspRegs.length) {
                    mcaspRegs[off >>> 2] = val;
                }
                return;
            }
            // GPIO
            if ((addr & 0xfffff000) == GPIO_BASE) {
                int off = addr & 0xff;
                if (off == 0x14) gpioOut01 = val;
                else if (off == 0x18) gpioOut01 |= val;
                else if (off == 0x1c) gpioOut01 &= ~val;
                else if (off == 0x8c) gpioOut67 = val;
                else if (off == 0x90) gpioOut67 |= val;
                else if (off == 0x94) gpioOut67 &= ~val;
                else if ((off >>> 2) < gpioRegs.length) gpioRegs[off >>> 2] = val;
                return;
            }
            // PSC1
            if ((addr & 0xfffff000) == PSC1_BASE) {
                pscWrite(psc1Mdctl, psc1Mdstat, addr & 0xfff, val);
                return;
            }
            // ePWM1
            if ((addr & 0xfffff000) == EPWM1_BASE) {
                int off = addr & 0xff;
                if (size == 2 && (off >>> 1) < epwmRegs.length) {
                    epwmRegs[off >>> 1] = (short) val;
                    if (off == 0x14) {
                        epwmCmpbWrites++;
                        epwmCmpbLast = val & 0xffff;
                    }
                } else if (size == 4 && ((off + 2) >>> 1) < epwmRegs.length) {
                    epwmRegs[off >>> 1] = (short) val;
                    epwmRegs[(off + 2) >>> 1] = (short) (val >>> 16);
                    if (off == 0x14) {
                        epwmCmpbWrites++;
                        epwmCmpbLast = val & 0xffff;
                    } else if (off == 0x12) {
                        epwmCmpbWrites++;
                        epwmCmpbLast = (val >>> 16) & 0xffff;
                    }
                }
                return;
            }
            // Timer64P2
            if ((addr & 0xfffff000) == TIMER2_BASE) {
                int off = addr & 0xff;
                if (off == 0x44) {
                    // INTCTLSTAT: bit 1 is write-1-to-clear status, bit 0 is enable
                    int prev = timer2Regs[off >>> 2];
                    int next = (prev & ~0x02) & ~0x01;
                    next |= (val & 0x01);
                    if ((val & 0x02) == 0) next |= (prev & 0x02);
                    timer2Regs[off >>> 2] = next;
                } else if ((off >>> 2) < timer2Regs.length) {
                    timer2Regs[off >>> 2] = val;
                }
                if (off == 0x20 || off == 0x18 || off == 0x44) {
                    updateTimer2Schedule();
                }
                return;
            }
            // SPI1
            if ((addr & 0xfffff000) == SPI1_BASE) {
                int off = addr & 0xff;
                if ((off >>> 2) < spi1Regs.length) spi1Regs[off >>> 2] = val;
                if (off == 0x38 || off == 0x3c) { // SPIDAT0 / SPIDAT1 triggers transfer
                    scheduleSpi1Transfer(off == 0x3c && (val & (1 << 26)) != 0);
                }
                return;
            }
        }

        private long extractSubword(int word, int addr, int size) {
            int shift = (addr & 3) * 8;
            int shifted = word >>> shift;
            return switch (size) {
                case 1 -> shifted & 0xffL;
                case 2 -> shifted & 0xffffL;
                default -> Integer.toUnsignedLong(shifted);
            };
        }

        private int pscRead(int[] mdctl, int[] mdstat, int off) {
            if (off == 0x128) return 0; // PTSTAT = 0 (idle)
            if (off >= 0x800 && off < 0x880) return mdstat[(off - 0x800) >>> 2];
            if (off >= 0xa00 && off < 0xa80) return mdctl[(off - 0xa00) >>> 2];
            return 0;
        }

        private void pscWrite(int[] mdctl, int[] mdstat, int off, int val) {
            if (off >= 0xa00 && off < 0xa80) {
                int idx = (off - 0xa00) >>> 2;
                mdctl[idx] = val;
                mdstat[idx] = (mdstat[idx] & ~0x3f) | (val & 0x1f);
            }
        }

        // ---- UART0 peripheral ----

        private int uart0Read(int off) {
            return switch (off) {
                case 0x00 -> { // RBR
                    int b = uartRxFifo.pop();
                    yield b;
                }
                case 0x04 -> uartIer;
                case 0x08 -> { // IIR
                    int fifoBits = ((uartFcr & 1) != 0) ? 0xc0 : 0x00;
                    if ((uartIer & 1) != 0 && !uartRxFifo.isEmpty()) {
                        yield fifoBits | 0x04; // RDA
                    }
                    if ((uartIer & 2) != 0 && !uartTxBusy && uartTxIntPending) {
                        uartTxIntPending = false;
                        yield fifoBits | 0x02; // THRE
                    }
                    yield fifoBits | 0x01; // No interrupt pending
                }
                case 0x0c -> uartLcr;
                case 0x10 -> uartMcr;
                case 0x14 -> { // LSR
                    int lsr = 0;
                    if (!uartRxFifo.isEmpty()) lsr |= 0x01; // DR
                    if (!uartTxBusy) lsr |= 0x60;          // THRE | TEMT
                    yield lsr;
                }
                case 0x20 -> uartDll;
                case 0x24 -> uartDlh;
                case 0x30 -> uartPwremu;
                case 0x34 -> uartMdr;
                default -> 0;
            };
        }

        private void uart0Write(int off, int val) {
            switch (off) {
                case 0x00 -> { // THR
                    int b = val & 0xff;
                    uartTxCount++;
                    uartTxLog.add(b);
                    onUartTxByte(b);
                    uartTxBusy = true;
                    uartTxIntPending = false;
                    int div = ((uartDlh & 0xff) << 8) | (uartDll & 0xff);
                    long byteCycles = (div > 0) ? (10L * 16L * div * 2L) : 4000L;
                    // Cap single-byte TX shift time so replies complete promptly in short sims
                    if (byteCycles > 96_000L) byteCycles = 96_000L;
                    nextUartTxDoneCycle = cycle + byteCycles;
                }
                case 0x04 -> { // IER
                    int prev = uartIer;
                    uartIer = val & 0x0f;
                    if ((uartIer & 1) != 0 && !uartRxFifo.isEmpty()) {
                        raiseIntcEvent(0x26);
                    }
                    if ((uartIer & 2) != 0 && (prev & 2) == 0 && !uartTxBusy) {
                        uartTxIntPending = true;
                        raiseIntcEvent(0x26);
                    }
                }
                case 0x08 -> { // FCR
                    uartFcr = val & 0xff;
                    if ((val & 0x02) != 0) uartRxFifo.clear();
                    if ((val & 0x04) != 0) uartTxFifo.clear();
                }
                case 0x0c -> uartLcr = val & 0xff;
                case 0x10 -> uartMcr = val & 0xff;
                case 0x20 -> uartDll = val & 0xff;
                case 0x24 -> uartDlh = val & 0xff;
                case 0x30 -> uartPwremu = val;
                case 0x34 -> uartMdr = val & 0xff;
                default -> { }
            }
        }

        void injectUartRxBytes(byte[] bytes) {
            for (byte b : bytes) {
                uartRxFifo.push(b & 0xff);
                uartRxCount++;
            }
            if ((uartIer & 1) != 0 && !uartRxFifo.isEmpty()) {
                raiseIntcEvent(0x26);
            }
        }

        private void onUartTxByte(int b) {
            if (activeUartCmdIdx >= 0 && activeUartCmdIdx < uartCommands.size()) {
                UartCommand cmd = uartCommands.get(activeUartCmdIdx);
                if (cmd.sentCycle >= 0 && cmd.reply.size() < cmd.expectedReplyBytes) {
                    if (cmd.firstReplyCycle < 0) cmd.firstReplyCycle = cycle;
                    cmd.lastReplyCycle = cycle;
                    cmd.reply.add(b);
                    long latency = cycle - cmd.sentCycle;
                    if (latency > uartMaxReplyLatencyCycles) {
                        uartMaxReplyLatencyCycles = latency;
                    }
                    if (cmd.reply.size() >= cmd.expectedReplyBytes) {
                        activeUartCmdIdx = -1;
                        if (nextUartCmdToSend < uartCommands.size()) {
                            nextUartCmdInjectCycle = cycle + 40_000L;
                        }
                    }
                }
            }
        }

        // ---- SPI1 dynamic timing ----

        private long computeSpi1TransferCycles(boolean useWdelay) {
            int fmt0 = spi1Regs[0x50 >>> 2];
            int charlen = fmt0 & 0x1f;
            if (charlen == 0) charlen = 16;
            int prescale = (fmt0 >>> 8) & 0xff;
            // SYSCLK2 = CPU_HZ / 2 -> 1 SPI clock = 2 * (PRESCALE + 1) CPU cycles
            long cycles = (long) charlen * 2L * (prescale + 1L);
            if (useWdelay) {
                int wdelay = (fmt0 >>> 24) & 0x3f;
                if (wdelay > 0) cycles += 2L * (wdelay + 2L);
            }
            return Math.max(16L, cycles);
        }

        private void scheduleSpi1Transfer(boolean useWdelay) {
            long dur = computeSpi1TransferCycles(useWdelay);
            nextSpi1Cycle = cycle + dur;
        }

        private void completeSpi1Transfer() {
            nextSpi1Cycle = Long.MAX_VALUE;
            // Latch 10-bit ADC101S021 sample in bits 11:2 (RXEMPTY bit 31 = 0)
            spi1Buf = ((mockAdcSample & 0x3ff) << 2);
            spi1IntVec1 = 0x24; // code 0x12 in bits 5:1 (receive buffer full)
            spi1Transfers++;
            if (gieEnabledCycle >= 0) {
                spi1SteadyTransfers++;
                if (spi1FirstSteadyCycle < 0) spi1FirstSteadyCycle = cycle;
                spi1LastSteadyCycle = cycle;
            }
            int spiInt0 = spi1Regs[0x08 >>> 2];
            if ((spiInt0 & (1 << 8)) != 0) {
                raiseIntcEvent(0x2b);
            }
        }

        // ---- McASP0 + EDMA3CC 3 kHz ping-pong audio ----

        private void maybeStartAudioStream() {
            if (audioStreamStarted) return;
            boolean rxActive = (mcaspGblctl & 0x1c) == 0x1c;
            boolean txActive = (mcaspGblctl & 0x1c00) == 0x1c00;
            boolean edmaRx = (edmaEer & 1) != 0;
            if (rxActive && txActive && edmaRx) {
                audioStreamStarted = true;
                nextAudioCycle = cycle + AUDIO_PERIOD_CYCLES;
            }
        }

        private void runAudioDmaTransfer() {
            nextAudioCycle = cycle + AUDIO_PERIOD_CYCLES;
            // Channel 0 (RX): McASP0 -> L2 RAM using live PaRAM 0
            if ((edmaEer & 1) != 0) {
                int opt0 = edmaParam[0];
                int abcnt0 = edmaParam[2];
                int dst0 = edmaParam[3];
                int link0 = edmaParam[5] & 0xffff;
                int acnt0 = abcnt0 & 0xffff;
                int bcnt0 = (abcnt0 >>> 16) & 0xffff;
                int totalBytes = acnt0 * Math.max(1, bcnt0);
                if (dst0 >= L2_BASE && dst0 + totalBytes <= L2_END) {
                    // Deterministic low-amplitude 24-bit signed audio ramp/tone
                    for (int off = 0; off + 4 <= totalBytes; off += 4) {
                        int sample = (int) (Math.sin((rxSampleCounter++) * 0.13089969) * 32768.0);
                        writeL2Word(dst0 + off, sample);
                    }
                }
                reloadParamSet(0, link0);
                if ((opt0 & (1 << 20)) != 0) { // TCINTEN
                    int tcc = (opt0 >>> 12) & 0x3f;
                    if (tcc < 32) {
                        edmaIpr |= (1 << tcc);
                        if ((edmaIer & (1 << tcc)) != 0) {
                            raiseIntcEvent(0x08);
                        }
                    }
                }
            }
            // Channel 1 (TX): L2 RAM -> McASP0 using live PaRAM 1
            if ((edmaEer & 2) != 0) {
                int abcnt1 = edmaParam[8 + 2];
                int src1 = edmaParam[8 + 1];
                int link1 = edmaParam[8 + 5] & 0xffff;
                int acnt1 = abcnt1 & 0xffff;
                int bcnt1 = (abcnt1 >>> 16) & 0xffff;
                int totalBytes = acnt1 * Math.max(1, bcnt1);
                if (src1 >= L2_BASE && src1 + totalBytes <= L2_END) {
                    int baseOff = src1 - L2_BASE;
                    for (int i = 0; i < totalBytes; i++) {
                        txAudioChecksum ^= (l2Ram[baseOff + i] & 0xffL);
                        txAudioChecksum *= 0x100000001b3L;
                    }
                    txAudioBlocks++;
                }
                reloadParamSet(1, link1);
            }
        }

        private void reloadParamSet(int ch, int linkByteOffset) {
            if (linkByteOffset == 0xffff) return;
            // TI EDMA3CC LINK is the low 16-bit offset from PaRAM base (0x4000), e.g., 0x0500 for set 40;
            // also accept 0x4500-style offsets relative to EDMA3CC base.
            int rel = (linkByteOffset >= 0x4000 && linkByteOffset < 0x5000)
                ? (linkByteOffset - 0x4000)
                : linkByteOffset;
            if (rel < 0 || rel + 32 > 0x1000) return;
            int srcIdx = rel >>> 2;
            int dstIdx = ch * 8;
            System.arraycopy(edmaParam, srcIdx, edmaParam, dstIdx, 8);
        }

        // ---- Timer64P2 (0x01f0c000) ----

        private void updateTimer2Schedule() {
            int tcr = timer2Regs[0x20 >>> 2];
            int enamode12 = (tcr >>> 6) & 3;
            int prd12 = timer2Regs[0x18 >>> 2];
            if (enamode12 != 0 && prd12 != 0) {
                long raw = Integer.toUnsignedLong(prd12);
                // Timer2 clocked by AUXCLK/SYSCLK2; scale by configurable test prescale
                long period = Math.max(1000L, (raw * 2L) / Math.max(1L, timer2Prescale));
                if (nextTimer2Cycle == Long.MAX_VALUE) {
                    nextTimer2Cycle = cycle + period;
                }
            } else {
                nextTimer2Cycle = Long.MAX_VALUE;
            }
        }

        private void fireTimer2() {
            int tcr = timer2Regs[0x20 >>> 2];
            int enamode12 = (tcr >>> 6) & 3;
            int prd12 = timer2Regs[0x18 >>> 2];
            if (enamode12 == 2 && prd12 != 0) {
                long period = Math.max(1000L, (Integer.toUnsignedLong(prd12) * 2L) / Math.max(1L, timer2Prescale));
                nextTimer2Cycle = cycle + period;
            } else {
                nextTimer2Cycle = Long.MAX_VALUE;
            }
            int intctl = timer2Regs[0x44 >>> 2];
            timer2Regs[0x44 >>> 2] = intctl | 0x02; // PRDINTSTAT12
            if ((intctl & 0x01) != 0) {
                raiseIntcEvent(0x19);
            }
        }

        // ---- INTC Event Routing ----

        void raiseIntcEvent(int evt) {
            if (evt < 0 || evt >= 128) return;
            intcEvtFlag[evt >>> 5] |= (1 << (evt & 31));
            for (int n = 4; n < 16; n++) {
                int mapped = (intcMux[n >>> 2] >>> ((n & 3) * 8)) & 0x7f;
                if (mapped == evt) {
                    ctrl[CTRL_IFR] |= (1 << n);
                }
            }
        }

        long earliestPendingEventCycle() {
            long e = nextAudioCycle;
            if (nextSpi1Cycle < e) e = nextSpi1Cycle;
            if (nextTimer2Cycle < e) e = nextTimer2Cycle;
            if (nextUartTxDoneCycle < e) e = nextUartTxDoneCycle;
            if (nextUartCmdInjectCycle < e) e = nextUartCmdInjectCycle;
            return e;
        }

        void servicePeripherals() {
            if (cycle >= nextSpi1Cycle) {
                completeSpi1Transfer();
            }
            if (cycle >= nextAudioCycle) {
                runAudioDmaTransfer();
            }
            if (cycle >= nextTimer2Cycle) {
                fireTimer2();
            }
            if (cycle >= nextUartTxDoneCycle) {
                nextUartTxDoneCycle = Long.MAX_VALUE;
                uartTxBusy = false;
                if ((uartIer & 2) != 0) {
                    uartTxIntPending = true;
                    raiseIntcEvent(0x26);
                }
            }
            if (cycle >= nextUartCmdInjectCycle) {
                nextUartCmdInjectCycle = Long.MAX_VALUE;
                if (activeUartCmdIdx < 0 && nextUartCmdToSend < uartCommands.size()) {
                    activeUartCmdIdx = nextUartCmdToSend++;
                    UartCommand cmd = uartCommands.get(activeUartCmdIdx);
                    cmd.sentCycle = cycle;
                    injectUartRxBytes(cmd.txToDsp);
                    if (cmd.expectedReplyBytes == 0) {
                        activeUartCmdIdx = -1;
                        if (nextUartCmdToSend < uartCommands.size()) {
                            nextUartCmdInjectCycle = cycle + 40_000L;
                        }
                    }
                }
            }
            // TX/RX GPIO bit 28 scripted toggle based on INT5 frame counter
            if (txToggleEnabled) {
                if (txToggleStartInt5 >= 0 && int5Frames >= txToggleStartInt5
                        && (txToggleEndInt5 < 0 || int5Frames < txToggleEndInt5)) {
                    gpioIn01 &= ~(1 << 28); // Low = TX
                } else {
                    gpioIn01 |= (1 << 28);  // High = RX
                }
            }
        }

        // ---- Execute-Packet Decoding & Compilation (cached per PC) ----

        CompiledPacket getPacket(int startPc) throws Exception {
            CompiledPacket cached = packetCache.get(startPc);
            if (cached != null) return cached;
            CompiledPacket compiled = compilePacket(startPc);
            packetCache.put(startPc, compiled);
            return compiled;
        }

        private int skipHeaderIfNeeded(int cur) {
            if ((cur & 31) == 28 && cur >= L2_BASE && cur + 4 <= L2_END) {
                if ((readL2Word(cur) >>> 28) == 0xe) {
                    return cur + 4;
                }
            }
            return cur;
        }

        private CompiledPacket compilePacket(int startPc) throws Exception {
            int cur = skipHeaderIfNeeded(startPc);
            List<PseudoInstruction> rawInsns = new ArrayList<>(8);
            while (true) {
                if (cur < L2_BASE || cur + 2 > L2_END) {
                    StringBuilder tr = new StringBuilder();
                    for (int k = 0; k < 16; k++) {
                        int p = pcTrace[(pcTraceIdx + k) & 15];
                        if (p != 0) tr.append(" ").append(hex32(p));
                    }
                    throw new SysEmuFault("UNMAPPED_PC",
                        "Fetch outside L2 RAM at " + hex32(cur)
                            + " (branchIssuer=" + hex32(lastBranchIssuerPc)
                            + ", B3=" + hex32(gpr[35]) + ", SP=" + hex32(gpr[47])
                            + ", trace:" + tr + ")",
                        cur, cycle, cur);
                }
                Address at = toAddr(Integer.toUnsignedLong(cur));
                PseudoInstruction ins = disasm.disassemble(at);
                if (ins == null) {
                    throw new SysEmuFault("DECODE_FAIL",
                        "Failed to disassemble at 0x" + Integer.toHexString(cur),
                        cur, cycle, cur);
                }
                rawInsns.add(ins);
                boolean par = C6000ExecutionPackets.parallelWithNext(currentProgram, ins);
                cur += ins.getLength();
                cur = skipHeaderIfNeeded(cur);
                if (!par) break;
                if (rawInsns.size() >= 8) {
                    throw new SysEmuFault("OVERSIZED_PACKET",
                        "Execute packet > 8 instructions at 0x" + Integer.toHexString(startPc),
                        startPc, cycle, startPc);
                }
            }
            int nextPc = cur;
            int maxSpan = 1;
            CompiledInsn sploopInsn = null;
            CompiledInsn idleInsn = null;
            int spmaskBits = 0;
            List<CompiledInsn> earlyNonStores = new ArrayList<>(rawInsns.size());
            List<CompiledInsn> lateNonStores = new ArrayList<>(2);
            List<CompiledInsn> stores = new ArrayList<>(2);
            for (PseudoInstruction ins : rawInsns) {
                CompiledInsn ci = compileInsn(ins, nextPc);
                if (ci.span > maxSpan) maxSpan = ci.span;
                if (ci.loopKind != LOOP_NONE) sploopInsn = ci;
                if (ci.isIdle) idleInsn = ci;
                if (ci.isSpmask) spmaskBits |= ci.spmaskBits;
                if (ci.isStore) stores.add(ci);
                else if (ci.readyCycles > 1 && ci.lateReadRegs != null) lateNonStores.add(ci);
                else earlyNonStores.add(ci);
            }
            // Schedule non-late-read peer writes before late-read DP ops check hasPendingWriteTo().
            earlyNonStores.addAll(lateNonStores);
            earlyNonStores.addAll(stores);
            return new CompiledPacket(startPc, nextPc, maxSpan,
                earlyNonStores.toArray(new CompiledInsn[0]), sploopInsn, idleInsn, spmaskBits);
        }

        private static final Pattern PRED_PATTERN = Pattern.compile("\\[(!?)([AB][012])\\]");

        private CompiledInsn compileInsn(PseudoInstruction ins, int packetNextPc) throws Exception {
            int addr = (int) ins.getAddress().getOffset();
            int len = ins.getLength();
            String mnemonic = ins.getMnemonicString();
            String baseName = baseMnemonic(mnemonic);
            int uBit = unitBit(mnemonic);
            boolean isLoad = baseName.startsWith("LD");
            boolean isStore = baseName.startsWith("ST");
            boolean isIdle = baseName.equals("IDLE");
            boolean isBIrp = baseName.equals("B") && ins.toString().endsWith("IRP");
            boolean isBNrp = baseName.equals("B") && ins.toString().endsWith("NRP");
            boolean isCallp = baseName.equals("CALLP");
            boolean isMvc = baseName.equals("MVC");

            // Predicate parsing
            int predReg = -1;
            boolean predInv = false;
            Matcher pm = PRED_PATTERN.matcher(mnemonic);
            if (pm.find()) {
                predInv = !pm.group(1).isEmpty();
                String rName = pm.group(2);
                Register pr = lang.getRegister(rName);
                if (pr != null) predReg = regOffsetToSlot.getOrDefault(pr.getAddress().getOffset(), -1);
            }

            // SPLOOP / SPKERNEL / SPMASK recognition
            int loopKind = LOOP_NONE;
            int loopII = 0;
            if (baseName.equals("SPLOOP")) loopKind = LOOP_SPLOOP;
            else if (baseName.equals("SPLOOPD")) loopKind = LOOP_SPLOOPD;
            else if (baseName.equals("SPLOOPW")) loopKind = LOOP_SPLOOPW;
            if (loopKind != LOOP_NONE) {
                var sc = ins.getScalar(0);
                loopII = (sc != null) ? (int) sc.getUnsignedValue() : 1;
            }
            boolean isSpkernel = baseName.equals("SPKERNEL");
            boolean isSpkernelr = baseName.equals("SPKERNELR");
            int spkernelKfstg = 0;
            if (isSpkernel) {
                var sc = ins.getScalar(0);
                if (sc != null) spkernelKfstg = (int) sc.getUnsignedValue();
            }
            boolean isSpmask = baseName.equals("SPMASK") || baseName.equals("SPMASKR");
            int spmaskBits = 0;
            if (isSpmask) {
                var sc = ins.getScalar(0);
                if (sc != null) spmaskBits = ((int) sc.getUnsignedValue()) & 0xff;
            }

            // Span (multi-cycle NOP generators & protected loads)
            int span = 1;
            if (isCallp) span = 6;
            else if (baseName.equals("NOP")) {
                var sc = ins.getScalar(0);
                span = (sc != null) ? Math.max(1, (int) sc.getUnsignedValue()) : 1;
            } else if (baseName.equals("BNOP")) {
                span = 1 + bnopCount(ins);
            } else if (baseName.equals("ADDKPC")) {
                var sc = ins.getScalar(2);
                span = 1 + ((sc != null) ? (int) sc.getUnsignedValue() : 0);
            } else if (isLoad && isProtectedLoad(addr)) {
                span = 5;
            }

            // Writeback latency & DP read phase
            int defaultLatency = 1;
            int readyCycles = 1;
            int[] lateReadRegs = null;
            if (isLoad) defaultLatency = 5;
            else if (baseName.equals("CMPEQDP") || baseName.equals("CMPLTDP") || baseName.equals("CMPGTDP")) {
                defaultLatency = 2;
                readyCycles = 2;
                lateReadRegs = dpLateReadRegs(ins, baseName);
            } else if (LATENCY_2.contains(baseName)) defaultLatency = 2;
            else if (LATENCY_4.contains(baseName)) defaultLatency = 4;
            else if (SPLIT_DP_1_2.contains(baseName)) defaultLatency = 1;
            else if (SPLIT_DP_4_5.contains(baseName)) defaultLatency = 4;
            else if (SPLIT_DP_6_7.contains(baseName)) {
                defaultLatency = 6;
                readyCycles = 2;
                lateReadRegs = dpLateReadRegs(ins, baseName);
            } else if (baseName.equals("MPYDP")) {
                defaultLatency = 9;
                readyCycles = 4;
                lateReadRegs = dpLateReadRegs(ins, baseName);
            }

            boolean isMvcIlc = false;
            boolean isMvcRilc = false;

            // SPLOOP/SPKERNEL/SPMASK are handled by the loop buffer engine directly (empty P-code)
            PcodeOp[] raw = (loopKind != LOOP_NONE || isSpkernel || isSpkernelr || isSpmask || baseName.equals("CPKT"))
                ? new PcodeOp[0]
                : ins.getPcode(false);

            // Identify which register outputs in a LD* instruction are data-load outputs (E5)
            // vs address auto-increment pointer updates (E1).
            Set<Long> loadTaintedUniques = new java.util.HashSet<>();
            boolean[] isLoadDataOp = new boolean[raw.length];
            if (isLoad) {
                for (int i = 0; i < raw.length; i++) {
                    PcodeOp op = raw[i];
                    boolean tainted = (op.getOpcode() == PcodeOp.LOAD);
                    if (!tainted) {
                        for (int k = 0; k < op.getNumInputs(); k++) {
                            Varnode in = op.getInput(k);
                            if (in.isUnique() && loadTaintedUniques.contains(in.getOffset())) {
                                tainted = true;
                                break;
                            }
                        }
                    }
                    if (tainted) {
                        isLoadDataOp[i] = true;
                        Varnode out = op.getOutput();
                        if (out != null && out.isUnique()) {
                            loadTaintedUniques.add(out.getOffset());
                        }
                    }
                }
            }

            Map<Long, Integer> uniqueMap = new HashMap<>();
            List<CompiledOp> compiledOps = new ArrayList<>(raw.length);
            for (int i = 0; i < raw.length; i++) {
                PcodeOp op = raw[i];
                int opc = op.getOpcode();
                Varnode out = op.getOutput();
                byte outKind = KIND_NONE;
                int outIdx = 0;
                int outSize = 0;
                int outDelay = defaultLatency;
                int outMask = -1;

                if (out != null) {
                    outSize = out.getSize();
                    if (out.isUnique()) {
                        outKind = KIND_UNIQUE;
                        outIdx = uniqueMap.computeIfAbsent(out.getOffset(), k -> uniqueMap.size());
                    } else if (out.isRegister()) {
                        outKind = KIND_REG;
                        Integer slot = regOffsetToSlot.get(out.getOffset());
                        if (slot == null) {
                            throw new IllegalStateException("Unknown register offset 0x"
                                + Long.toHexString(out.getOffset()) + " in " + ins);
                        }
                        outIdx = slot;
                        // Refine writeback delay per instruction/output
                        if (isLoad) {
                            outDelay = isLoadDataOp[i] ? 5 : 1;
                        } else if (isStore) {
                            outDelay = 1; // base pointer update at E1
                        } else if (baseName.equals("SAT") && (outIdx == CTRL_BASE + CTRL_CSR || outIdx == CTRL_BASE + CTRL_SSR)) {
                            outDelay = 2;
                        } else if (baseName.equals("DINT") || baseName.equals("RINT")) {
                            outDelay = 1;
                            if (outIdx == CTRL_BASE + CTRL_CSR) outMask = 1;
                            else if (outIdx == CTRL_BASE + CTRL_TSR) outMask = 3;
                        } else if (isMvc) {
                            outDelay = 1;
                            if (outIdx == CTRL_BASE + CTRL_ILC) isMvcIlc = true;
                            if (outIdx == CTRL_BASE + CTRL_RILC) isMvcRilc = true;
                        } else if (isBIrp) {
                            outDelay = 1;
                        } else if (outSize == 8 && (SPLIT_DP_1_2.contains(baseName)
                                || SPLIT_DP_4_5.contains(baseName)
                                || SPLIT_DP_6_7.contains(baseName)
                                || baseName.equals("MPYDP"))) {
                            // Handled as split lo/hi writeback in commitOutput (lo=outDelay, hi=outDelay+1)
                            outDelay = defaultLatency;
                        }
                    } else {
                        throw new IllegalStateException("Unsupported Pcode output space " + out + " in " + ins);
                    }
                }

                int numIn = op.getNumInputs();
                byte k0 = KIND_NONE, k1 = KIND_NONE, k2 = KIND_NONE;
                int x0 = 0, x1 = 0, x2 = 0;
                int s0 = 0, s1 = 0, s2 = 0;
                long c0 = 0, c1 = 0, c2 = 0;
                int uId = UOP_UNKNOWN;

                for (int k = 0; k < Math.min(3, numIn); k++) {
                    Varnode in = op.getInput(k);
                    byte kd;
                    int ix = 0;
                    int sz = in.getSize();
                    long cv = 0;
                    if (in.isConstant()) {
                        kd = KIND_CONST;
                        cv = in.getOffset();
                    } else if (in.isUnique()) {
                        kd = KIND_UNIQUE;
                        ix = uniqueMap.computeIfAbsent(in.getOffset(), kk -> uniqueMap.size());
                    } else if (in.isRegister()) {
                        kd = KIND_REG;
                        Integer slot = regOffsetToSlot.get(in.getOffset());
                        if (slot == null) {
                            throw new IllegalStateException("Unknown input reg offset 0x"
                                + Long.toHexString(in.getOffset()) + " in " + ins);
                        }
                        ix = slot;
                    } else if (in.isAddress()) {
                        kd = KIND_RAM_ADDR;
                        cv = in.getOffset();
                    } else {
                        throw new IllegalStateException("Unsupported input varnode " + in + " in " + ins);
                    }
                    if (k == 0) { k0 = kd; x0 = ix; s0 = sz; c0 = cv; }
                    else if (k == 1) { k1 = kd; x1 = ix; s1 = sz; c1 = cv; }
                    else { k2 = kd; x2 = ix; s2 = sz; c2 = cv; }
                }

                // Fix CALLP link register value to packetNextPc (parallel followers & headers skipped!)
                if (isCallp && opc == PcodeOp.COPY && outKind == KIND_REG
                        && (outIdx == 3 || outIdx == 35) && k0 == KIND_CONST) {
                    c0 = Integer.toUnsignedLong(packetNextPc);
                }

                if (opc == PcodeOp.CALLOTHER) {
                    uId = useropId((int) c0);
                }

                compiledOps.add(new CompiledOp(opc,
                    outKind, outIdx, outSize, outDelay, outMask,
                    numIn,
                    k0, x0, s0, c0,
                    k1, x1, s1, c1,
                    k2, x2, s2, c2,
                    uId));
            }

            return new CompiledInsn(addr, len, mnemonic, baseName, uBit,
                isLoad, isStore, isIdle, isBIrp, isBNrp, isCallp, isMvcIlc, isMvcRilc,
                loopKind, loopII, predReg, predInv,
                isSpkernel, isSpkernelr, spkernelKfstg,
                isSpmask, spmaskBits,
                span, readyCycles, lateReadRegs,
                uniqueMap.size(), compiledOps.toArray(new CompiledOp[0]), predReg, predInv);
        }

        private int[] dpLateReadRegs(PseudoInstruction ins, String baseName) {
            List<Integer> list = new ArrayList<>(4);
            for (int opIdx = 0; opIdx < Math.min(2, ins.getNumOperands()); opIdx++) {
                Register r = ins.getRegister(opIdx);
                if (r != null) {
                    Integer slot = regOffsetToSlot.get(r.getAddress().getOffset());
                    if (slot != null) {
                        list.add(slot);
                        if (r.getMinimumByteSize() == 8) list.add(slot + 1);
                    }
                }
            }
            int[] arr = new int[list.size()];
            for (int i = 0; i < arr.length; i++) arr[i] = list.get(i);
            return arr;
        }

        private int bnopCount(PseudoInstruction ins) {
            var sc = ins.getScalar(1);
            if (sc != null) return (int) sc.getUnsignedValue();
            if (ins.getLength() == 2) {
                int addr = (int) ins.getAddress().getOffset();
                int w = readL2Word(addr & ~3);
                int hw = ((addr & 2) == 0) ? (w & 0xffff) : (w >>> 16);
                if ((hw & 0xc03e) == 0xc00a || (hw & 0xc02e) == 0xc02a) return 5;
            }
            return 0;
        }

        private boolean isProtectedLoad(int addr) {
            int hdrAddr = (addr & ~31) + 28;
            if (hdrAddr < L2_BASE || hdrAddr + 4 > L2_END) return false;
            int hdr = readL2Word(hdrAddr);
            return (hdr >>> 28) == 0xe && (hdr & (1 << 20)) != 0;
        }

        // ---- SPLOOP Body Compilation ----

        CompiledLoop getLoop(CompiledInsn sploopInsn, int bodyStartPc) throws Exception {
            CompiledLoop cached = loopCache.get(sploopInsn.address);
            if (cached != null) return cached;
            CompiledLoop compiled = compileLoop(sploopInsn, bodyStartPc);
            loopCache.put(sploopInsn.address, compiled);
            return compiled;
        }

        private CompiledLoop compileLoop(CompiledInsn sploopInsn, int bodyStartPc) throws Exception {
            List<LoopSourceCycle> cycles = new ArrayList<>();
            int cur = bodyStartPc;
            int fetchDelay = 0;
            boolean immediateReload = false;
            boolean foundKernel = false;
            while (cycles.size() <= 48) {
                CompiledPacket pkt = getPacket(cur);
                int mask = pkt.spmaskBits;
                List<CompiledInsn> progOps = new ArrayList<>(pkt.insns.length);
                List<CompiledInsn> bufOps = new ArrayList<>(pkt.insns.length);
                for (CompiledInsn ci : pkt.insns) {
                    if (ci.isSpkernel) {
                        foundKernel = true;
                        fetchDelay = spkernelFetchDelay(sploopInsn.loopII, ci.spkernelKfstg);
                        continue;
                    }
                    if (ci.isSpkernelr) {
                        foundKernel = true;
                        immediateReload = true;
                        fetchDelay = 0;
                        continue;
                    }
                    if (ci.isSpmask) continue;
                    progOps.add(ci);
                    if ((ci.unitBit & mask) == 0 && !ci.baseName.equals("BNOP")) {
                        bufOps.add(ci);
                    }
                }
                cycles.add(new LoopSourceCycle(
                    progOps.toArray(new CompiledInsn[0]),
                    bufOps.toArray(new CompiledInsn[0]),
                    mask));
                for (int pad = 1; pad < pkt.span; pad++) {
                    cycles.add(new LoopSourceCycle(new CompiledInsn[0], new CompiledInsn[0], 0));
                }
                cur = pkt.nextPc;
                if (foundKernel) break;
            }
            if (!foundKernel) {
                throw new SysEmuFault("SPLOOP_NO_KERNEL",
                    "Missing SPKERNEL for SPLOOP at 0x" + Integer.toHexString(sploopInsn.address),
                    sploopInsn.address, cycle, sploopInsn.address);
            }
            return new CompiledLoop(sploopInsn.loopKind, sploopInsn.loopII,
                sploopInsn.loopPredReg, sploopInsn.loopPredInv,
                cur, fetchDelay, immediateReload,
                cycles.toArray(new LoopSourceCycle[0]));
        }

        private int spkernelFetchDelay(int ii, int encoded) {
            int cycleBits = (ii == 1) ? 0 : (ii == 2) ? 1 : (ii <= 4) ? 2 : (ii <= 8) ? 3 : 4;
            int cyc = encoded & ((1 << cycleBits) - 1);
            int stage = 0;
            for (int bit = 0; bit < 6 - cycleBits; bit++) {
                stage |= ((encoded >>> (5 - bit)) & 1) << bit;
            }
            return stage * ii + cyc;
        }

        // ---- P-code Interpreter (Primitive Fast Path + 16-Byte Quad Fallback) ----

        private boolean evalPredicate(int predReg, boolean predInv) {
            if (predReg < 0) return true;
            int v = gpr[predReg];
            return predInv ? (v == 0) : (v != 0);
        }

        private boolean evalPredicateFrom(int predReg, boolean predInv, int[] regs) {
            if (predReg < 0) return true;
            int v = regs[predReg];
            return predInv ? (v == 0) : (v != 0);
        }

        private void executeInsn(CompiledInsn ci, int[] regOverride, long issueCycle) {
            if (ci.ops.length == 0) return;

            // Check if a multi-cycle DP instruction needs deferred read due to in-flight writeback
            if (regOverride == null && ci.readyCycles > 1 && ci.lateReadRegs != null) {
                boolean hazard = false;
                for (int r : ci.lateReadRegs) {
                    if (hasPendingWriteTo(r, ci.readyCycles - 1)) {
                        hazard = true;
                        break;
                    }
                }
                if (hazard) {
                    // Snapshot E1 GPRs (low words + predicate) and defer execution
                    int[] snap = Arrays.copyOf(gpr, 64);
                    deferredEvals.add(new DeferredEval(ci, cycle, cycle + ci.readyCycles - 1L, snap));
                    return;
                }
            }

            if (ci.numUniques > uniqLo.length) {
                int newLen = Math.max(ci.numUniques, uniqLo.length * 2);
                uniqLo = new long[newLen];
                uniqHi = new long[newLen];
            }
            localWrCount = 0;

            int delayAdjust = (regOverride != null) ? (int) (cycle - issueCycle) : 0;
            CompiledOp[] ops = ci.ops;
            int pcIdx = 0;
            while (pcIdx >= 0 && pcIdx < ops.length) {
                CompiledOp op = ops[pcIdx];
                int opc = op.opcode;

                // Fast branch/control opcodes
                if (opc == PcodeOp.CBRANCH) {
                    long cond = readValLo(op.in1Kind, op.in1Idx, op.in1Size, op.in1Const, regOverride);
                    if (cond != 0) {
                        if (op.in0Kind == KIND_CONST) {
                            pcIdx += (int) op.in0Const;
                            continue;
                        }
                        int target = (int) op.in0Const;
                        if (target == ci.instNext) return;
                        scheduleBranch(target, ci.address);
                        return;
                    }
                    pcIdx++;
                    continue;
                }
                if (opc == PcodeOp.BRANCH) {
                    if (op.in0Kind == KIND_CONST) {
                        pcIdx += (int) op.in0Const;
                        continue;
                    }
                    int target = (int) op.in0Const;
                    if (target == ci.instNext) return;
                    scheduleBranch(target, ci.address);
                    return;
                }
                if (opc == PcodeOp.BRANCHIND || opc == PcodeOp.CALLIND || opc == PcodeOp.RETURN) {
                    int target = (int) readValLo(op.in0Kind, op.in0Idx, op.in0Size, op.in0Const, regOverride);
                    // On B IRP, also restore TSR from ITSR (keeping PGIE bit synced with CSR.GIE)
                    if (ci.isBIrp) {
                        int pgie = (ctrl[CTRL_CSR] >>> 1) & 1;
                        int restoredTsr = (ctrl[CTRL_ITSR] & ~1) | pgie;
                        scheduleWrite(1, CTRL_BASE + CTRL_TSR, restoredTsr, -1);
                    }
                    scheduleBranch(target, ci.address);
                    return;
                }
                if (opc == PcodeOp.CALL) {
                    int target = (int) op.in0Const;
                    scheduleBranch(target, ci.address);
                    return;
                }
                if (opc == PcodeOp.CALLOTHER) {
                    handleCallother(op, ci, regOverride, delayAdjust);
                    pcIdx++;
                    continue;
                }

                // Memory load / store
                if (opc == PcodeOp.LOAD) {
                    int addr = (int) readValLo(op.in1Kind, op.in1Idx, op.in1Size, op.in1Const, regOverride);
                    long loaded = memRead(addr, op.outSize);
                    writeOut64(op, ci, loaded, delayAdjust);
                    pcIdx++;
                    continue;
                }
                if (opc == PcodeOp.STORE) {
                    int addr = (int) readValLo(op.in1Kind, op.in1Idx, op.in1Size, op.in1Const, regOverride);
                    long val = readValLo(op.in2Kind, op.in2Idx, op.in2Size, op.in2Const, regOverride);
                    memWrite(addr, op.in2Size, val);
                    pcIdx++;
                    continue;
                }

                // 16-byte IEEE quad / wide integer fallback (used by C6000 DP rounding)
                if (op.outSize > 8 || op.in0Size > 8 || op.in1Size > 8) {
                    executeWideOp(op, ci, regOverride, delayAdjust);
                    pcIdx++;
                    continue;
                }

                // Primitive <= 8-byte ALU / FP ops
                long a = readValLo(op.in0Kind, op.in0Idx, op.in0Size, op.in0Const, regOverride);
                long b = (op.numInputs >= 2)
                    ? readValLo(op.in1Kind, op.in1Idx, op.in1Size, op.in1Const, regOverride)
                    : 0L;
                long res = evalScalarOp(opc, a, b, op.in0Size, op.in1Size, op.outSize, ci);
                writeOut64(op, ci, res, delayAdjust);
                pcIdx++;
            }
        }

        private void handleCallother(CompiledOp op, CompiledInsn ci, int[] regOverride, int delayAdjust) {
            switch (op.useropId) {
                case UOP_IDLE -> {
                    // Handled at execute-packet level after parallel peers finish
                }
                case UOP_TSC_START -> tscEnabled = true;
                case UOP_TSCL_READ -> {
                    long curTsc = tscEnabled ? cycle : 0L;
                    tscHighLatch = (int) (curTsc >>> 32);
                    writeOut64(op, ci, Integer.toUnsignedLong((int) curTsc), delayAdjust);
                }
                case UOP_TSCH_READ -> {
                    writeOut64(op, ci, Integer.toUnsignedLong(tscHighLatch), delayAdjust);
                }
                case UOP_LINK_LOAD -> {
                    linkAddr = (int) readValLo(op.in1Kind, op.in1Idx, op.in1Size, op.in1Const, regOverride);
                    linkValid = true;
                }
                case UOP_LINK_STORE -> {
                    int addr = (int) readValLo(op.in1Kind, op.in1Idx, op.in1Size, op.in1Const, regOverride);
                    if (addr != linkAddr) linkValid = false;
                }
                case UOP_LINK_COMMIT -> {
                    int addr = (int) readValLo(op.in1Kind, op.in1Idx, op.in1Size, op.in1Const, regOverride);
                    long ok = (linkValid && addr == linkAddr) ? 1L : 0L;
                    linkValid = false;
                    writeOut64(op, ci, ok, delayAdjust);
                }
                case UOP_FP_STATUS -> { }
                default -> throw new SysEmuFault("UNHANDLED_USEROP",
                    "Unhandled CALLOTHER userop " + lang.getUserDefinedOpName((int) op.in0Const)
                        + " in " + ci.mnemonic,
                    ci.address, cycle, ci.address);
            }
        }

        private int readLocalOrReg32(int slot, int[] regOverride) {
            for (int i = localWrCount - 1; i >= 0; i--) {
                if (localWrSlot[i] == slot) return localWrVal[i];
            }
            if (regOverride != null && slot < 64) return regOverride[slot];
            return readReg32(slot);
        }

        private void recordLocalWrite(int slot, int val, int mask) {
            int full = (mask == -1) ? val : ((readLocalOrReg32(slot, null) & ~mask) | (val & mask));
            for (int i = 0; i < localWrCount; i++) {
                if (localWrSlot[i] == slot) {
                    localWrVal[i] = full;
                    return;
                }
            }
            if (localWrCount < localWrSlot.length) {
                localWrSlot[localWrCount] = slot;
                localWrVal[localWrCount] = full;
                localWrCount++;
            }
        }

        private long readValLo(byte kind, int idx, int size, long constVal, int[] regOverride) {
            long v = switch (kind) {
                case KIND_CONST, KIND_RAM_ADDR -> constVal;
                case KIND_UNIQUE -> uniqLo[idx];
                case KIND_REG -> {
                    if (size == 8) {
                        int lo = readLocalOrReg32(idx, regOverride);
                        int hi = readLocalOrReg32(idx + 1, null);
                        yield (Integer.toUnsignedLong(hi) << 32) | Integer.toUnsignedLong(lo);
                    }
                    yield Integer.toUnsignedLong(readLocalOrReg32(idx, regOverride));
                }
                default -> 0L;
            };
            return maskToSize(v, size);
        }

        private BigInteger readValWide(byte kind, int idx, int size, long constVal, int[] regOverride) {
            if (size <= 8) {
                long v = readValLo(kind, idx, size, constVal, regOverride);
                return unsignedLongToBigInt(v);
            }
            if (kind == KIND_UNIQUE) {
                BigInteger hi = unsignedLongToBigInt(uniqHi[idx]);
                BigInteger lo = unsignedLongToBigInt(uniqLo[idx]);
                return hi.shiftLeft(64).or(lo);
            }
            return unsignedLongToBigInt(readValLo(kind, idx, 8, constVal, regOverride));
        }

        private void writeOut64(CompiledOp op, CompiledInsn ci, long val, int delayAdjust) {
            if (op.outKind == KIND_NONE) return;
            val = maskToSize(val, op.outSize);
            if (op.outKind == KIND_UNIQUE) {
                uniqLo[op.outIdx] = val;
                uniqHi[op.outIdx] = 0L;
                return;
            }
            int d = Math.max(1, op.outDelay - delayAdjust);
            if (op.outSize == 8) {
                int lo = (int) val;
                int hi = (int) (val >>> 32);
                boolean splitDp = SPLIT_DP_1_2.contains(ci.baseName)
                    || SPLIT_DP_4_5.contains(ci.baseName)
                    || SPLIT_DP_6_7.contains(ci.baseName)
                    || ci.baseName.equals("MPYDP");
                scheduleWrite(d, op.outIdx, lo, -1);
                scheduleWrite(splitDp ? (d + 1) : d, op.outIdx + 1, hi, -1);
                recordLocalWrite(op.outIdx, lo, -1);
                recordLocalWrite(op.outIdx + 1, hi, -1);
            } else {
                scheduleWrite(d, op.outIdx, (int) val, op.outMask);
                recordLocalWrite(op.outIdx, (int) val, op.outMask);
                // MVC -> ILC/RILC also updates the loop counter interface 4 cycles later
                if (ci.isMvcIlc && op.outIdx == CTRL_BASE + CTRL_ILC) {
                    scheduleWrite(4, REG_PIPE_ILC, (int) val, -1);
                } else if (ci.isMvcRilc && op.outIdx == CTRL_BASE + CTRL_RILC) {
                    scheduleWrite(4, REG_PIPE_RILC, (int) val, -1);
                }
            }
        }

        private void writeOutWide(CompiledOp op, CompiledInsn ci, BigInteger val, int delayAdjust) {
            if (op.outKind == KIND_NONE) return;
            if (op.outSize <= 8) {
                writeOut64(op, ci, val.longValue(), delayAdjust);
                return;
            }
            if (op.outKind == KIND_UNIQUE) {
                uniqLo[op.outIdx] = val.longValue();
                uniqHi[op.outIdx] = val.shiftRight(64).longValue();
                return;
            }
            throw new IllegalStateException("Unexpected >8-byte register write in " + ci.mnemonic);
        }

        private void executeWideOp(CompiledOp op, CompiledInsn ci, int[] regOverride, int delayAdjust) {
            BigInteger a = readValWide(op.in0Kind, op.in0Idx, op.in0Size, op.in0Const, regOverride);
            BigInteger b = (op.numInputs >= 2)
                ? readValWide(op.in1Kind, op.in1Idx, op.in1Size, op.in1Const, regOverride)
                : BigInteger.ZERO;
            BigInteger res = switch (op.opcode) {
                case PcodeOp.COPY -> a;
                case PcodeOp.INT_ZEXT -> a;
                case PcodeOp.INT_SEXT -> {
                    int bits = op.in0Size * 8;
                    if (a.testBit(bits - 1)) {
                        yield a.subtract(BigInteger.ONE.shiftLeft(bits))
                            .and(BigInteger.ONE.shiftLeft(op.outSize * 8).subtract(BigInteger.ONE));
                    }
                    yield a;
                }
                case PcodeOp.SUBPIECE -> a.shiftRight((int) b.longValue() * 8)
                    .and(BigInteger.ONE.shiftLeft(op.outSize * 8).subtract(BigInteger.ONE));
                case PcodeOp.INT_RIGHT -> a.shiftRight((int) b.longValue());
                case PcodeOp.INT_LEFT -> a.shiftLeft((int) b.longValue())
                    .and(BigInteger.ONE.shiftLeft(op.outSize * 8).subtract(BigInteger.ONE));
                case PcodeOp.INT_AND -> a.and(b);
                case PcodeOp.INT_OR -> a.or(b);
                case PcodeOp.INT_XOR -> a.xor(b);
                case PcodeOp.INT_ADD -> a.add(b)
                    .and(BigInteger.ONE.shiftLeft(op.outSize * 8).subtract(BigInteger.ONE));
                case PcodeOp.INT_SUB -> a.subtract(b)
                    .and(BigInteger.ONE.shiftLeft(op.outSize * 8).subtract(BigInteger.ONE));
                case PcodeOp.INT_EQUAL -> a.equals(b) ? BigInteger.ONE : BigInteger.ZERO;
                case PcodeOp.INT_NOTEQUAL -> a.equals(b) ? BigInteger.ZERO : BigInteger.ONE;
                case PcodeOp.FLOAT_FLOAT2FLOAT -> {
                    FloatFormat inFmt = floatFormatFor(op.in0Size);
                    FloatFormat outFmt = floatFormatFor(op.outSize);
                    yield inFmt.opFloat2Float(a, outFmt);
                }
                case PcodeOp.FLOAT_ADD -> FLOAT_16.opAdd(a, b);
                case PcodeOp.FLOAT_SUB -> FLOAT_16.opSub(a, b);
                case PcodeOp.FLOAT_MULT -> FLOAT_16.opMult(a, b);
                case PcodeOp.FLOAT_DIV -> FLOAT_16.opDiv(a, b);
                case PcodeOp.FLOAT_NEG -> FLOAT_16.opNeg(a);
                case PcodeOp.FLOAT_ABS -> FLOAT_16.opAbs(a);
                case PcodeOp.FLOAT_EQUAL -> FLOAT_16.opEqual(a, b);
                case PcodeOp.FLOAT_NOTEQUAL -> FLOAT_16.opNotEqual(a, b);
                case PcodeOp.FLOAT_LESS -> FLOAT_16.opLess(a, b);
                case PcodeOp.FLOAT_LESSEQUAL -> FLOAT_16.opLessEqual(a, b);
                case PcodeOp.FLOAT_NAN -> FLOAT_16.opNan(a);
                default -> throw new SysEmuFault("UNHANDLED_WIDE_OP",
                    "Unhandled wide PcodeOp " + PcodeOp.getMnemonic(op.opcode) + " in " + ci.mnemonic,
                    ci.address, cycle, ci.address);
            };
            writeOutWide(op, ci, res, delayAdjust);
        }

        private FloatFormat floatFormatFor(int size) {
            return switch (size) {
                case 4 -> FLOAT_4;
                case 8 -> FLOAT_8;
                case 16 -> FLOAT_16;
                default -> FloatFormatFactory.getFloatFormat(size);
            };
        }

        private long evalScalarOp(int opc, long a, long b, int s0, int s1, int outSize, CompiledInsn ci) {
            return switch (opc) {
                case PcodeOp.COPY -> a;
                case PcodeOp.INT_ADD -> a + b;
                case PcodeOp.INT_SUB -> a - b;
                case PcodeOp.INT_MULT -> a * b;
                case PcodeOp.INT_2COMP -> -a;
                case PcodeOp.INT_NEGATE -> ~a;
                case PcodeOp.INT_AND -> a & b;
                case PcodeOp.INT_OR -> a | b;
                case PcodeOp.INT_XOR -> a ^ b;
                case PcodeOp.INT_LEFT -> {
                    int bits = outSize * 8;
                    yield (b >= bits || b < 0) ? 0L : (a << b);
                }
                case PcodeOp.INT_RIGHT -> {
                    int bits = s0 * 8;
                    yield (b >= bits || b < 0) ? 0L : (maskToSize(a, s0) >>> b);
                }
                case PcodeOp.INT_SRIGHT -> {
                    int bits = s0 * 8;
                    long sa = sextToLong(a, s0);
                    yield (b >= bits) ? (sa < 0 ? -1L : 0L) : (sa >> b);
                }
                case PcodeOp.INT_EQUAL -> (a == b) ? 1L : 0L;
                case PcodeOp.INT_NOTEQUAL -> (a != b) ? 1L : 0L;
                case PcodeOp.INT_LESS -> (Long.compareUnsigned(a, b) < 0) ? 1L : 0L;
                case PcodeOp.INT_LESSEQUAL -> (Long.compareUnsigned(a, b) <= 0) ? 1L : 0L;
                case PcodeOp.INT_SLESS -> (sextToLong(a, s0) < sextToLong(b, s1)) ? 1L : 0L;
                case PcodeOp.INT_SLESSEQUAL -> (sextToLong(a, s0) <= sextToLong(b, s1)) ? 1L : 0L;
                case PcodeOp.INT_ZEXT -> maskToSize(a, s0);
                case PcodeOp.INT_SEXT -> sextToLong(a, s0);
                case PcodeOp.PIECE -> (maskToSize(a, s0) << (s1 * 8)) | maskToSize(b, s1);
                case PcodeOp.SUBPIECE -> (b >= 8) ? 0L : (a >>> (b * 8));
                case PcodeOp.BOOL_NEGATE -> (a == 0) ? 1L : 0L;
                case PcodeOp.BOOL_AND -> ((a != 0) && (b != 0)) ? 1L : 0L;
                case PcodeOp.BOOL_OR -> ((a != 0) || (b != 0)) ? 1L : 0L;
                case PcodeOp.BOOL_XOR -> ((a != 0) ^ (b != 0)) ? 1L : 0L;
                case PcodeOp.INT_CARRY -> {
                    if (s0 == 8) {
                        yield (Long.compareUnsigned(a + b, a) < 0) ? 1L : 0L;
                    }
                    long m = maskToSize(-1L, s0);
                    yield (((a & m) + (b & m)) >>> (s0 * 8)) & 1L;
                }
                case PcodeOp.INT_SCARRY -> {
                    long sa = sextToLong(a, s0);
                    long sb = sextToLong(b, s1);
                    long sr = sextToLong(a + b, s0);
                    yield (((sa ^ sr) & (sb ^ sr)) < 0) ? 1L : 0L;
                }
                case PcodeOp.INT_SBORROW -> {
                    long sa = sextToLong(a, s0);
                    long sb = sextToLong(b, s1);
                    long sr = sextToLong(a - b, s0);
                    yield (((sa ^ sb) & (sa ^ sr)) < 0) ? 1L : 0L;
                }
                case PcodeOp.INT_DIV -> (b == 0) ? 0L : Long.divideUnsigned(a, b);
                case PcodeOp.INT_REM -> (b == 0) ? 0L : Long.remainderUnsigned(a, b);
                case PcodeOp.INT_SDIV -> {
                    long sb = sextToLong(b, s1);
                    yield (sb == 0) ? 0L : (sextToLong(a, s0) / sb);
                }
                case PcodeOp.INT_SREM -> {
                    long sb = sextToLong(b, s1);
                    yield (sb == 0) ? 0L : (sextToLong(a, s0) % sb);
                }
                case PcodeOp.POPCOUNT -> Long.bitCount(maskToSize(a, s0));
                case PcodeOp.LZCOUNT -> {
                    int bits = s0 * 8;
                    yield Long.numberOfLeadingZeros(maskToSize(a, s0)) - (64 - bits);
                }
                // Floating point (binary32 & binary64)
                case PcodeOp.FLOAT_ADD -> (outSize == 4)
                    ? Integer.toUnsignedLong(Float.floatToRawIntBits(Float.intBitsToFloat((int) a) + Float.intBitsToFloat((int) b)))
                    : Double.doubleToRawLongBits(Double.longBitsToDouble(a) + Double.longBitsToDouble(b));
                case PcodeOp.FLOAT_SUB -> (outSize == 4)
                    ? Integer.toUnsignedLong(Float.floatToRawIntBits(Float.intBitsToFloat((int) a) - Float.intBitsToFloat((int) b)))
                    : Double.doubleToRawLongBits(Double.longBitsToDouble(a) - Double.longBitsToDouble(b));
                case PcodeOp.FLOAT_MULT -> (outSize == 4)
                    ? Integer.toUnsignedLong(Float.floatToRawIntBits(Float.intBitsToFloat((int) a) * Float.intBitsToFloat((int) b)))
                    : Double.doubleToRawLongBits(Double.longBitsToDouble(a) * Double.longBitsToDouble(b));
                case PcodeOp.FLOAT_DIV -> (outSize == 4)
                    ? Integer.toUnsignedLong(Float.floatToRawIntBits(Float.intBitsToFloat((int) a) / Float.intBitsToFloat((int) b)))
                    : Double.doubleToRawLongBits(Double.longBitsToDouble(a) / Double.longBitsToDouble(b));
                case PcodeOp.FLOAT_NEG -> (outSize == 4)
                    ? Integer.toUnsignedLong(((int) a) ^ 0x80000000)
                    : (a ^ 0x8000000000000000L);
                case PcodeOp.FLOAT_ABS -> (outSize == 4)
                    ? Integer.toUnsignedLong(((int) a) & 0x7fffffff)
                    : (a & 0x7fffffffffffffffL);
                case PcodeOp.FLOAT_SQRT -> (outSize == 4)
                    ? Integer.toUnsignedLong(Float.floatToRawIntBits((float) Math.sqrt(Float.intBitsToFloat((int) a))))
                    : Double.doubleToRawLongBits(Math.sqrt(Double.longBitsToDouble(a)));
                case PcodeOp.FLOAT_NAN -> (s0 == 4)
                    ? (Float.isNaN(Float.intBitsToFloat((int) a)) ? 1L : 0L)
                    : (Double.isNaN(Double.longBitsToDouble(a)) ? 1L : 0L);
                case PcodeOp.FLOAT_EQUAL -> (s0 == 4)
                    ? ((Float.intBitsToFloat((int) a) == Float.intBitsToFloat((int) b)) ? 1L : 0L)
                    : ((Double.longBitsToDouble(a) == Double.longBitsToDouble(b)) ? 1L : 0L);
                case PcodeOp.FLOAT_NOTEQUAL -> (s0 == 4)
                    ? ((Float.intBitsToFloat((int) a) != Float.intBitsToFloat((int) b)) ? 1L : 0L)
                    : ((Double.longBitsToDouble(a) != Double.longBitsToDouble(b)) ? 1L : 0L);
                case PcodeOp.FLOAT_LESS -> (s0 == 4)
                    ? ((Float.intBitsToFloat((int) a) < Float.intBitsToFloat((int) b)) ? 1L : 0L)
                    : ((Double.longBitsToDouble(a) < Double.longBitsToDouble(b)) ? 1L : 0L);
                case PcodeOp.FLOAT_LESSEQUAL -> (s0 == 4)
                    ? ((Float.intBitsToFloat((int) a) <= Float.intBitsToFloat((int) b)) ? 1L : 0L)
                    : ((Double.longBitsToDouble(a) <= Double.longBitsToDouble(b)) ? 1L : 0L);
                case PcodeOp.FLOAT_INT2FLOAT -> {
                    long signed = sextToLong(a, s0);
                    yield (outSize == 4)
                        ? Integer.toUnsignedLong(Float.floatToRawIntBits((float) signed))
                        : Double.doubleToRawLongBits((double) signed);
                }
                case PcodeOp.FLOAT_FLOAT2FLOAT -> {
                    if (s0 == 4 && outSize == 8) {
                        yield Double.doubleToRawLongBits((double) Float.intBitsToFloat((int) a));
                    }
                    if (s0 == 8 && outSize == 4) {
                        yield Integer.toUnsignedLong(Float.floatToRawIntBits((float) Double.longBitsToDouble(a)));
                    }
                    yield a;
                }
                case PcodeOp.FLOAT_TRUNC -> {
                    double dv = (s0 == 4) ? (double) Float.intBitsToFloat((int) a) : Double.longBitsToDouble(a);
                    yield (outSize == 4) ? Integer.toUnsignedLong((int) dv) : (long) dv;
                }
                case PcodeOp.FLOAT_CEIL -> (outSize == 4)
                    ? Integer.toUnsignedLong(Float.floatToRawIntBits((float) Math.ceil(Float.intBitsToFloat((int) a))))
                    : Double.doubleToRawLongBits(Math.ceil(Double.longBitsToDouble(a)));
                case PcodeOp.FLOAT_FLOOR -> (outSize == 4)
                    ? Integer.toUnsignedLong(Float.floatToRawIntBits((float) Math.floor(Float.intBitsToFloat((int) a))))
                    : Double.doubleToRawLongBits(Math.floor(Double.longBitsToDouble(a)));
                case PcodeOp.FLOAT_ROUND -> (outSize == 4)
                    ? Integer.toUnsignedLong(Float.floatToRawIntBits((float) Math.rint(Float.intBitsToFloat((int) a))))
                    : Double.doubleToRawLongBits(Math.rint(Double.longBitsToDouble(a)));
                default -> throw new SysEmuFault("UNHANDLED_OP",
                    "Unhandled PcodeOp " + PcodeOp.getMnemonic(opc) + " in " + ci.mnemonic,
                    ci.address, cycle, ci.address);
            };
        }

        private void runDeferredEvals() {
            if (deferredEvals.isEmpty()) return;
            for (int i = 0; i < deferredEvals.size(); ) {
                DeferredEval de = deferredEvals.get(i);
                if (de.evalCycle == cycle) {
                    deferredEvals.remove(i);
                    executeInsn(de.insn, de.snapshotGpr, de.issueCycle);
                } else {
                    i++;
                }
            }
        }

        // ---- Main Cycle Stepper ----

        void run() throws Exception {
            while (cycle < maxCycles) {
                if (targetMinInt5 > 0 && int5Frames >= targetMinInt5
                        && activeUartCmdIdx < 0 && nextUartCmdToSend >= uartCommands.size()
                        && (!txToggleEnabled || rxReturnObserved)) {
                    break;
                }
                if (stopOnBreakpoint && pc == breakpointPc && nopRemaining == 0 && activeLoop == null) {
                    commitWritebacks(cycle);
                    break;
                }
                stepCycle();
            }
        }

        void stepCycle() throws Exception {
            // 1. Commit scheduled register writebacks landing at this cycle
            commitWritebacks(cycle);
            runDeferredEvals();

            // 2. Service timed peripheral events due at or before this cycle
            servicePeripherals();

            // 3. Apply any branch landing on this cycle
            if (brCount > 0) {
                for (int i = 0; i < brCount; ) {
                    if (brCycle[i] == cycle) {
                        pc = brTarget[i];
                        nopRemaining = 0;
                        // Remove entry
                        brCount--;
                        brCycle[i] = brCycle[brCount];
                        brTarget[i] = brTarget[brCount];
                    } else {
                        i++;
                    }
                }
            }

            // 4. Active SPLOOP execution path
            if (activeLoop != null) {
                stepLoopCycle();
                cycle++;
                activeCycles++;
                return;
            }

            // 5. Multi-cycle NOP idle advance (e.g. NOP 5, CALLP, BNOP, PROT load)
            if (nopRemaining > 0) {
                nopRemaining--;
                cycle++;
                activeCycles++;
                return;
            }

            // 6. Interrupt acceptance at execute-packet boundary (GIE == 1, no pending branch delay slot, not in SPLOOP)
            if (brCount == 0 && (ctrl[CTRL_CSR] & 1) != 0) {
                int pending = ctrl[CTRL_IFR] & ctrl[CTRL_IER] & 0xfff0;
                if (pending != 0) {
                    acceptInterrupt(Integer.numberOfTrailingZeros(pending));
                    return;
                }
            }

            // Track entry into dsp_main
            if (!reachedMain && pc == ADDR_DSP_MAIN) {
                reachedMain = true;
                reachedMainCycle = cycle;
            }
            // Start UART command script once link is ready or after first few INT5 frames
            if (nextUartCmdToSend == 0 && !uartCommands.isEmpty()
                    && nextUartCmdInjectCycle == Long.MAX_VALUE
                    && activeUartCmdIdx < 0
                    && gieEnabledCycle >= 0
                    && int5Frames >= 3) {
                nextUartCmdInjectCycle = cycle + 10_000L;
            }

            // 7. Fetch & execute packet at PC
            pcTrace[pcTraceIdx++ & 15] = pc;
            CompiledPacket pkt = getPacket(pc);
            packetsExecuted++;
            for (CompiledInsn ci : pkt.insns) {
                executeInsn(ci, null, cycle);
            }

            // 8. Handle IDLE instruction (fast-forward to earliest pending peripheral event)
            if (pkt.idleInsn != null && evalPredicate(pkt.idleInsn.predReg, pkt.idleInsn.predInv)) {
                handleIdle(pkt.nextPc);
                return;
            }

            // 9. Handle SPLOOP / SPLOOPD / SPLOOPW launch
            if (pkt.sploopInsn != null) {
                CompiledInsn sl = pkt.sploopInsn;
                CompiledLoop loop = getLoop(sl, pkt.nextPc);
                if (loop.kind == LOOP_SPLOOPW || evalPredicate(sl.predReg, sl.predInv)) {
                    long startIlc = Integer.toUnsignedLong(pipeIlc);
                    boolean initZero = (loop.kind == LOOP_SPLOOP) && (startIlc == 0);
                    if (loop.kind == LOOP_SPLOOP && !initZero) {
                        startIlc--;
                        ctrl[CTRL_ILC] = (int) startIlc;
                        pipeIlc = (int) startIlc;
                    }
                    activeLoop = new ActiveLoop(loop, startIlc, initZero);
                    pc = pkt.nextPc;
                    cycle++;
                    activeCycles++;
                    return;
                }
            }

            pc = pkt.nextPc;
            if (pkt.span > 1) {
                nopRemaining = pkt.span - 1;
            }
            cycle++;
            activeCycles++;
        }

        private void stepLoopCycle() throws Exception {
            ActiveLoop al = activeLoop;
            CompiledLoop loop = al.loop;
            int t = al.t;
            int ii = loop.ii;
            int dynlen = loop.cycles.length;

            // Optional post-body packet overlaid with draining epilog
            CompiledPacket postPkt = null;
            int postMask = 0;
            if (t >= al.firstPostBodyCycle) {
                if (!al.postBodyStarted) {
                    al.postBodyStarted = true;
                    pc = loop.postBodyPc;
                }
                if (al.postBodyNopRemaining > 0) {
                    al.postBodyNopRemaining--;
                } else {
                    postPkt = getPacket(pc);
                    postMask = postPkt.spmaskBits;
                }
            }

            // Execute active iterations from source/buffer
            for (int s = t % ii; s <= t && s < dynlen; s += ii) {
                int iter = (t - s) / ii;
                if (iter > al.finalIteration) continue;
                LoopSourceCycle sc = loop.cycles[s];
                if (s == t) {
                    if (!al.initiallyZero) {
                        for (CompiledInsn ci : sc.programOps) {
                            executeInsn(ci, null, cycle);
                        }
                    } else if (sc.mask != 0) {
                        for (CompiledInsn ci : sc.programOps) {
                            if ((ci.unitBit & sc.mask) != 0) {
                                executeInsn(ci, null, cycle);
                            }
                        }
                    }
                } else {
                    for (CompiledInsn ci : sc.bufferedOps) {
                        if (postMask != 0 && (ci.unitBit & postMask) != 0) continue;
                        executeInsn(ci, null, cycle);
                    }
                }
            }

            // Execute overlaid post-body packet if any
            if (postPkt != null) {
                packetsExecuted++;
                for (CompiledInsn ci : postPkt.insns) {
                    if (!ci.isSpmask) executeInsn(ci, null, cycle);
                }
                pc = postPkt.nextPc;
                if (postPkt.span > 1) al.postBodyNopRemaining = postPkt.span - 1;
            }

            // Stage boundary check
            if ((t + 1) % ii == 0 && !al.initiallyZero && al.finalIteration == Integer.MAX_VALUE) {
                if (loop.kind == LOOP_SPLOOPW) {
                    // SPLOOPW checks predicate each stage boundary
                    if (!evalPredicate(loop.predReg, loop.predInv)) {
                        al.finalIteration = t / ii;
                        al.drainEnd = Math.max(t, al.finalIteration * ii + dynlen - 1);
                        al.firstPostBodyCycle = t + 1 + loop.fetchDelay;
                    }
                } else if (loop.kind == LOOP_SPLOOP || (loop.kind == LOOP_SPLOOPD && t >= 3)) {
                    // For SPLOOPD at t==3, pick up MVC->ILC if loaded just before SPLOOPD
                    if (loop.kind == LOOP_SPLOOPD && t < 3 + ii) {
                        al.ilc = Integer.toUnsignedLong(pipeIlc);
                    }
                    if (al.ilc > 0) {
                        al.ilc--;
                        ctrl[CTRL_ILC] = (int) al.ilc;
                        pipeIlc = (int) al.ilc;
                    } else {
                        al.finalIteration = t / ii;
                        al.drainEnd = Math.max(t, al.finalIteration * ii + dynlen - 1);
                        al.firstPostBodyCycle = t + 1 + loop.fetchDelay;
                    }
                }
            }

            al.t++;
            if (t >= al.drainEnd) {
                if (!al.postBodyStarted) {
                    pc = loop.postBodyPc;
                } else {
                    nopRemaining = al.postBodyNopRemaining;
                }
                activeLoop = null;
            }
        }

        private void acceptInterrupt(int n) {
            // Drain any in-flight writebacks from interrupted code before entering ISR
            drainPipelineBeforeTransfer();
            ctrl[CTRL_IFR] &= ~(1 << n);
            ctrl[CTRL_ITSR] = ctrl[CTRL_TSR];
            int gie = ctrl[CTRL_CSR] & 1;
            ctrl[CTRL_CSR] = (ctrl[CTRL_CSR] & ~3) | (gie << 1);
            ctrl[CTRL_TSR] &= ~1;
            ctrl[CTRL_IRP] = pc;
            pc = (ctrl[CTRL_ISTP] & 0xfffffc00) | (n << 5);
            wakeups[n]++;
            if (n == 5) int5Frames++;
            if (n == 7) int7Wakeups++;
        }

        private void handleIdle(int nextPc) {
            // Commit any in-flight writebacks from earlier instructions before sleeping
            drainPipelineBeforeTransfer();
            // Assert GIE == 1 and at least one maskable interrupt enabled in IER[15:4]
            if ((ctrl[CTRL_CSR] & 1) == 0 || (ctrl[CTRL_IER] & ~0xf) == 0) {
                throw new SysEmuFault("IDLE_DEADLOCK",
                    "IDLE executed with un-wakeable interrupt state (CSR.GIE="
                        + (ctrl[CTRL_CSR] & 1) + ", IER=0x" + Integer.toHexString(ctrl[CTRL_IER]) + ")",
                    pc, cycle, pc);
            }
            boolean megpdArmed = (pdccmd & (1 << 16)) != 0;
            idleEntries++;
            if (megpdArmed) megpdIdleEntries++;
            pc = nextPc;

            // Fast-forward cycle clock directly to the earliest pending peripheral event
            // that produces an enabled interrupt
            while (cycle < maxCycles) {
                if ((ctrl[CTRL_IFR] & ctrl[CTRL_IER] & 0xfff0) != 0) {
                    break;
                }
                long nextEvt = earliestPendingEventCycle();
                if (nextEvt == Long.MAX_VALUE) {
                    throw new SysEmuFault("IDLE_DEADLOCK",
                        "IDLE with no scheduled peripheral events to wake CPU",
                        pc, cycle, pc);
                }
                long target = Math.min(nextEvt, maxCycles);
                long sleep = Math.max(1L, target - cycle);
                cycle += sleep;
                idleCycles += sleep;
                if (megpdArmed) megpdSleepCycles += sleep;
                servicePeripherals();
            }
            // PDCCMD MEGPD bit is one-shot per IDLE entry
            pdccmd &= ~(1 << 16);
        }

        // ---- Patch Overlay (--patch-json) ----

        String applyPatchJson(Path patchPath, Path stockDatPath) throws Exception {
            String text = Files.readString(patchPath, StandardCharsets.UTF_8);
            @SuppressWarnings("unchecked")
            Map<String, Object> doc = (Map<String, Object>) JsonParser.parse(text);
            String patchId = String.valueOf(doc.getOrDefault("id", patchPath.getFileName().toString()));
            @SuppressWarnings("unchecked")
            Map<String, Object> targets = (Map<String, Object>) doc.get("targets");
            if (targets == null) return patchId;
            @SuppressWarnings("unchecked")
            Map<String, Object> dsp = null;
            for (var e : targets.entrySet()) {
                if (e.getKey().equalsIgnoreCase("dsp")) {
                    @SuppressWarnings("unchecked")
                    Map<String, Object> m = (Map<String, Object>) e.getValue();
                    dsp = m;
                    break;
                }
            }
            if (dsp == null) return patchId;
            String format = String.valueOf(dsp.getOrDefault("format", "dat"));
            if ("dat-l2".equals(format)) {
                applyDatL2Target(patchId, dsp);
            } else if ("dat".equals(format)) {
                applyLegacyDatTarget(patchId, dsp, stockDatPath);
            } else {
                throw new IllegalArgumentException(patchId + ": unsupported DSP patch format " + format);
            }
            return patchId;
        }

        @SuppressWarnings("unchecked")
        private void applyDatL2Target(String patchId, Map<String, Object> dsp) throws Exception {
            List<Object> sections = (List<Object>) dsp.get("sections");
            if (sections != null) {
                for (Object item : sections) {
                    Map<String, Object> sec = (Map<String, Object>) item;
                    int addr = parseJsonInt(sec.containsKey("address") ? sec.get("address") : sec.get("offset"));
                    byte[] data = parseHexBytes(String.valueOf(sec.containsKey("hex") ? sec.get("hex") : sec.get("data")));
                    overlayL2(patchId, addr, data, null);
                }
            }
            List<Object> regions = (List<Object>) dsp.get("regions");
            if (regions != null) {
                for (Object item : regions) {
                    Map<String, Object> reg = (Map<String, Object>) item;
                    int addr = parseJsonInt(reg.containsKey("address") ? reg.get("address") : reg.get("offset"));
                    byte[] data = parseHexBytes(String.valueOf(reg.containsKey("hex") ? reg.get("hex") : reg.get("data")));
                    byte[] expect = reg.containsKey("expect") ? parseHexBytes(String.valueOf(reg.get("expect"))) : null;
                    overlayL2(patchId, addr, data, expect);
                }
            }
        }

        @SuppressWarnings("unchecked")
        private void applyLegacyDatTarget(String patchId, Map<String, Object> dsp, Path stockDatPath) throws Exception {
            if (stockDatPath == null) {
                throw new IllegalArgumentException(patchId + ": legacy format='dat' patch requires --stock-dat <path>");
            }
            byte[] raw = Files.readAllBytes(stockDatPath);
            int targetSize = dsp.containsKey("result_size") ? parseJsonInt(dsp.get("result_size")) : raw.length;
            byte[] patched = Arrays.copyOf(raw, targetSize);
            boolean[] rawTouched = new boolean[targetSize];
            List<Object> regions = (List<Object>) dsp.get("regions");
            if (regions != null) {
                for (Object item : regions) {
                    Map<String, Object> reg = (Map<String, Object>) item;
                    int off = parseJsonInt(reg.get("offset"));
                    byte[] data = parseHexBytes(String.valueOf(reg.containsKey("hex") ? reg.get("hex") : reg.get("data")));
                    if (off < 0 || off + data.length > targetSize) {
                        throw new IllegalArgumentException(patchId + ": legacy write out of range at 0x" + Integer.toHexString(off));
                    }
                    if (reg.containsKey("expect")) {
                        byte[] exp = parseHexBytes(String.valueOf(reg.get("expect")));
                        if (exp.length != data.length || off + exp.length > raw.length) {
                            throw new IllegalStateException(patchId + ": legacy expect bounds mismatch at 0x" + Integer.toHexString(off));
                        }
                        for (int i = 0; i < exp.length; i++) {
                            if (raw[off + i] != exp[i]) {
                                throw new IllegalStateException(patchId + ": legacy expect mismatch at 0x" + Integer.toHexString(off + i));
                            }
                        }
                    }
                    System.arraycopy(data, 0, patched, off, data.length);
                    Arrays.fill(rawTouched, off, off + data.length, true);
                }
            }
            // Decode stock and patched TI boot tables into L2 space, then overlay only
            // modified/touched stock bytes and newly added sections so earlier overlays survive.
            byte[] stockL2 = new byte[L2_SIZE];
            boolean[] stockLoaded = new boolean[L2_SIZE];
            int pos = 12;
            while (pos + 4 <= raw.length) {
                int sz = le32(raw, pos);
                if (sz == 0) break;
                if (pos + 8 + sz > raw.length) {
                    throw new IllegalArgumentException(patchId + ": truncated stock DAT section at 0x" + Integer.toHexString(pos));
                }
                int addr = le32(raw, pos + 4);
                int off = addr - L2_BASE;
                if (off < 0 || off + sz > L2_SIZE) {
                    throw new IllegalArgumentException(patchId + ": stock DAT section out of L2 range 0x" + Integer.toHexString(addr));
                }
                System.arraycopy(raw, pos + 8, stockL2, off, sz);
                Arrays.fill(stockLoaded, off, off + sz, true);
                pos += 8 + sz;
            }

            byte[] liftedL2 = new byte[L2_SIZE];
            boolean[] liftedLoaded = new boolean[L2_SIZE];
            boolean[] liftedTouched = new boolean[L2_SIZE];
            pos = 12;
            while (pos + 4 <= patched.length) {
                int sz = le32(patched, pos);
                if (sz == 0) break;
                if (pos + 8 + sz > patched.length) {
                    throw new IllegalArgumentException(patchId + ": truncated patched DAT section at 0x" + Integer.toHexString(pos));
                }
                int addr = le32(patched, pos + 4);
                int off = addr - L2_BASE;
                if (off < 0 || off + sz > L2_SIZE) {
                    throw new IllegalArgumentException(patchId + ": patched DAT section out of L2 range 0x" + Integer.toHexString(addr));
                }
                System.arraycopy(patched, pos + 8, liftedL2, off, sz);
                Arrays.fill(liftedLoaded, off, off + sz, true);
                for (int i = 0; i < sz; i++) {
                    if (rawTouched[pos + 8 + i]) {
                        liftedTouched[off + i] = true;
                    }
                }
                pos += 8 + sz;
            }
            for (int i = 0; i < L2_SIZE; i++) {
                if (stockLoaded[i] && !liftedLoaded[i]) {
                    throw new IllegalStateException(patchId + ": legacy patch unloaded stock L2 address 0x" + Integer.toHexString(L2_BASE + i));
                }
            }
            int cursor = 0;
            while (cursor < L2_SIZE) {
                boolean claimed = liftedLoaded[cursor] && (!stockLoaded[cursor] || liftedTouched[cursor] || liftedL2[cursor] != stockL2[cursor]);
                if (!claimed) {
                    cursor++;
                    continue;
                }
                int runStart = cursor;
                while (cursor < L2_SIZE
                        && liftedLoaded[cursor]
                        && (!stockLoaded[cursor] || liftedTouched[cursor] || liftedL2[cursor] != stockL2[cursor])) {
                    cursor++;
                }
                byte[] runData = Arrays.copyOfRange(liftedL2, runStart, cursor);
                overlayL2(patchId, L2_BASE + runStart, runData, null);
            }
        }

        private void overlayL2(String patchId, int addr, byte[] data, byte[] expect) throws Exception {
            int off = addr - L2_BASE;
            if (off < 0 || off + data.length > L2_SIZE) {
                throw new IllegalArgumentException(patchId + ": L2 write out of range 0x" + Integer.toHexString(addr));
            }
            if (expect != null) {
                if (expect.length != data.length) {
                    throw new IllegalArgumentException(patchId + ": expect length mismatch");
                }
                for (int i = 0; i < expect.length; i++) {
                    if (l2Ram[off + i] != expect[i]) {
                        throw new IllegalStateException(patchId + ": L2 expect mismatch at 0x" + Integer.toHexString(addr + i));
                    }
                }
            }
            for (int i = 0; i < data.length; i++) {
                if (l2PatchOwner[off + i] != null) {
                    throw new IllegalStateException(
                        patchId + ": L2 byte collision at 0x" + Integer.toHexString(addr + i)
                        + " with earlier patch " + l2PatchOwner[off + i]);
                }
                l2PatchOwner[off + i] = patchId;
            }
            System.arraycopy(data, 0, l2Ram, off, data.length);
            syncL2ToProgram(addr, data.length);
        }

        // ---- Clean JSON Metrics Summary (zero stock bytes!) ----

        String toJsonReport(int entryPc, List<String> appliedPatches) {
            double simMs = (cycle * 1000.0) / CPU_HZ;
            double spiRateHz = 0.0;
            if (spi1SteadyTransfers > 1 && spi1LastSteadyCycle > spi1FirstSteadyCycle) {
                spiRateHz = ((spi1SteadyTransfers - 1) * (double) CPU_HZ)
                    / (spi1LastSteadyCycle - spi1FirstSteadyCycle);
            }
            boolean targetMet = targetMinInt5 <= 0
                || (int5Frames >= targetMinInt5
                    && activeUartCmdIdx < 0
                    && nextUartCmdToSend >= uartCommands.size()
                    && (!txToggleEnabled || rxReturnObserved));
            String statusStr = targetMet ? "ok" : "budget_exhausted";
            StringBuilder sb = new StringBuilder();
            sb.append("{\n");
            sb.append("  \"status\": \"").append(statusStr).append("\",\n");
            sb.append("  \"target_reached\": ").append(targetMet).append(",\n");
            sb.append("  \"entry_pc\": \"").append(hex32(entryPc)).append("\",\n");
            sb.append("  \"final_pc\": \"").append(hex32(pc)).append("\",\n");
            sb.append("  \"reached_dsp_main\": ").append(reachedMain).append(",\n");
            sb.append("  \"reached_dsp_main_cycle\": ").append(reachedMainCycle).append(",\n");
            sb.append("  \"gie_enabled_cycle\": ").append(gieEnabledCycle).append(",\n");
            sb.append("  \"total_cycles\": ").append(cycle).append(",\n");
            sb.append("  \"active_cycles\": ").append(activeCycles).append(",\n");
            sb.append("  \"idle_cycles\": ").append(idleCycles).append(",\n");
            sb.append("  \"megpd_sleep_cycles\": ").append(megpdSleepCycles).append(",\n");
            sb.append("  \"idle_entries\": ").append(idleEntries).append(",\n");
            sb.append("  \"megpd_idle_entries\": ").append(megpdIdleEntries).append(",\n");
            sb.append("  \"packets_executed\": ").append(packetsExecuted).append(",\n");
            sb.append("  \"simulated_ms\": ").append(String.format(Locale.US, "%.3f", simMs)).append(",\n");
            sb.append("  \"wakeups\": {\n");
            for (int n = 4; n <= 8; n++) {
                sb.append("    \"").append(n).append("\": ").append(wakeups[n])
                    .append(n < 8 ? ",\n" : "\n");
            }
            sb.append("  },\n");
            sb.append("  \"int5_frames\": ").append(int5Frames).append(",\n");
            sb.append("  \"audio_frames_published\": ").append(audioFramesPublished).append(",\n");
            sb.append("  \"audio_frames_consumed\": ").append(audioFramesConsumed).append(",\n");
            sb.append("  \"audio_frame_overruns\": ").append(audioFrameOverruns).append(",\n");
            sb.append("  \"tx_audio_blocks\": ").append(txAudioBlocks).append(",\n");
            sb.append("  \"tx_audio_checksum\": \"").append(String.format("0x%016x", txAudioChecksum)).append("\",\n");
            sb.append("  \"spi1_transfers\": ").append(spi1Transfers).append(",\n");
            sb.append("  \"spi1_rate_hz\": ").append(String.format(Locale.US, "%.1f", spiRateHz)).append(",\n");
            sb.append("  \"int7_wakeups\": ").append(int7Wakeups).append(",\n");
            sb.append("  \"epwm1_cmpb_writes\": ").append(epwmCmpbWrites).append(",\n");
            sb.append("  \"epwm1_cmpb_last\": ").append(epwmCmpbLast).append(",\n");
            sb.append("  \"uart0_tx_count\": ").append(uartTxCount).append(",\n");
            sb.append("  \"uart0_rx_count\": ").append(uartRxCount).append(",\n");
            sb.append("  \"uart0_max_reply_latency_cycles\": ").append(uartMaxReplyLatencyCycles).append(",\n");
            sb.append("  \"uart0_max_reply_latency_us\": ")
                .append(String.format(Locale.US, "%.2f", (uartMaxReplyLatencyCycles * 1_000_000.0) / CPU_HZ))
                .append(",\n");
            sb.append("  \"uart0_replies\": [\n");
            for (int i = 0; i < uartCommands.size(); i++) {
                UartCommand cmd = uartCommands.get(i);
                long lat = (cmd.sentCycle >= 0 && cmd.lastReplyCycle >= 0) ? (cmd.lastReplyCycle - cmd.sentCycle) : -1;
                sb.append("    {\"label\": \"").append(jsonEscape(cmd.label))
                    .append("\", \"cmd\": \"").append(bytesToHex(cmd.txToDsp))
                    .append("\", \"reply\": \"").append(intsToHex(cmd.reply))
                    .append("\", \"latency_cycles\": ").append(lat)
                    .append(", \"latency_us\": ").append(String.format(Locale.US, "%.2f", lat >= 0 ? (lat * 1_000_000.0) / CPU_HZ : -1.0))
                    .append("}").append(i + 1 < uartCommands.size() ? ",\n" : "\n");
            }
            sb.append("  ],\n");
            sb.append("  \"tx_toggle_tested\": ").append(txToggleEnabled).append(",\n");
            sb.append("  \"tx_active_observed\": ").append(txActiveObserved).append(",\n");
            sb.append("  \"rx_return_observed\": ").append(rxReturnObserved).append(",\n");
            sb.append("  \"emifa_writes\": ").append(emifaWrites).append(",\n");
            sb.append("  \"emifa_sbl_faults\": ").append(emifaSblFaults).append(",\n");
            sb.append("  \"patches_applied\": [");
            for (int i = 0; i < appliedPatches.size(); i++) {
                if (i > 0) sb.append(", ");
                sb.append("\"").append(jsonEscape(appliedPatches.get(i))).append("\"");
            }
            sb.append("]\n");
            sb.append("}\n");
            return sb.toString();
        }
    }

    // ---- Static helpers ----

    static long maskToSize(long val, int size) {
        if (size >= 8) return val;
        if (size <= 0) return 0L;
        return val & ((1L << (size * 8)) - 1L);
    }

    static long sextToLong(long val, int size) {
        if (size >= 8) return val;
        int shift = 64 - size * 8;
        return (val << shift) >> shift;
    }

    static BigInteger unsignedLongToBigInt(long v) {
        if (v >= 0) return BigInteger.valueOf(v);
        return BigInteger.valueOf(v & 0x7fffffffffffffffL).setBit(63);
    }

    static String baseMnemonic(String mnemonic) {
        String s = mnemonic;
        if (s.startsWith("[")) {
            int close = s.indexOf(']');
            if (close >= 0) s = s.substring(close + 1).trim();
        }
        int dot = s.indexOf('.');
        return (dot >= 0) ? s.substring(0, dot) : s;
    }

    static int unitBit(String mnemonic) {
        int dot = mnemonic.indexOf('.');
        if (dot < 0 || dot + 2 >= mnemonic.length()) return 0;
        int side = mnemonic.charAt(dot + 2) - '1';
        if (side < 0 || side > 1) return 0;
        return switch (mnemonic.charAt(dot + 1)) {
            case 'L' -> 1 << side;
            case 'S' -> 1 << (side + 2);
            case 'D' -> 1 << (side + 4);
            case 'M' -> 1 << (side + 6);
            default -> 0;
        };
    }

    static int le32(byte[] buf, int off) {
        return (buf[off] & 0xff)
            | ((buf[off + 1] & 0xff) << 8)
            | ((buf[off + 2] & 0xff) << 16)
            | ((buf[off + 3] & 0xff) << 24);
    }

    static String hex32(int v) {
        return String.format("0x%08x", v);
    }

    static String bytesToHex(byte[] bytes) {
        return HexFormat.of().formatHex(bytes);
    }

    static String intsToHex(List<Integer> list) {
        StringBuilder sb = new StringBuilder(list.size() * 2);
        for (int b : list) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }

    static byte[] parseHexBytes(String hex) {
        String clean = hex.replaceAll("[\\s_]+", "");
        if ((clean.length() & 1) != 0) throw new IllegalArgumentException("Odd hex length");
        return HexFormat.of().parseHex(clean);
    }

    static int parseJsonInt(Object obj) {
        if (obj instanceof Number n) return n.intValue();
        String s = String.valueOf(obj).trim();
        if (s.startsWith("0x") || s.startsWith("0X")) {
            return (int) Long.parseLong(s.substring(2), 16);
        }
        return (int) Long.parseLong(s, 10);
    }

    static String jsonEscape(String s) {
        return s.replace("\\", "\\\\").replace("\"", "\\\"");
    }

    // Minimal dependency-free JSON parser for --patch-json
    static final class JsonParser {
        private final String s;
        private int pos = 0;

        private JsonParser(String s) { this.s = s; }

        static Object parse(String s) {
            JsonParser p = new JsonParser(s);
            Object val = p.readValue();
            p.skipWs();
            if (p.pos != p.s.length()) throw new IllegalArgumentException("Trailing JSON content at " + p.pos);
            return val;
        }

        private void skipWs() {
            while (pos < s.length() && Character.isWhitespace(s.charAt(pos))) pos++;
        }

        private Object readValue() {
            skipWs();
            if (pos >= s.length()) throw new IllegalArgumentException("Unexpected end of JSON");
            char c = s.charAt(pos);
            return switch (c) {
                case '{' -> readObject();
                case '[' -> readArray();
                case '"' -> readString();
                case 't' -> { expect("true"); yield Boolean.TRUE; }
                case 'f' -> { expect("false"); yield Boolean.FALSE; }
                case 'n' -> { expect("null"); yield null; }
                default -> readNumber();
            };
        }

        private Map<String, Object> readObject() {
            pos++; // '{'
            Map<String, Object> map = new LinkedHashMap<>();
            skipWs();
            if (pos < s.length() && s.charAt(pos) == '}') { pos++; return map; }
            while (true) {
                skipWs();
                String key = readString();
                skipWs();
                if (s.charAt(pos++) != ':') throw new IllegalArgumentException("Expected ':' at " + pos);
                map.put(key, readValue());
                skipWs();
                char next = s.charAt(pos++);
                if (next == '}') return map;
                if (next != ',') throw new IllegalArgumentException("Expected ',' or '}' at " + pos);
            }
        }

        private List<Object> readArray() {
            pos++; // '['
            List<Object> list = new ArrayList<>();
            skipWs();
            if (pos < s.length() && s.charAt(pos) == ']') { pos++; return list; }
            while (true) {
                list.add(readValue());
                skipWs();
                char next = s.charAt(pos++);
                if (next == ']') return list;
                if (next != ',') throw new IllegalArgumentException("Expected ',' or ']' at " + pos);
            }
        }

        private String readString() {
            if (s.charAt(pos++) != '"') throw new IllegalArgumentException("Expected '\"' at " + pos);
            StringBuilder sb = new StringBuilder();
            while (pos < s.length()) {
                char c = s.charAt(pos++);
                if (c == '"') return sb.toString();
                if (c == '\\') {
                    char e = s.charAt(pos++);
                    switch (e) {
                        case '"', '\\', '/' -> sb.append(e);
                        case 'b' -> sb.append('\b');
                        case 'f' -> sb.append('\f');
                        case 'n' -> sb.append('\n');
                        case 'r' -> sb.append('\r');
                        case 't' -> sb.append('\t');
                        case 'u' -> {
                            sb.append((char) Integer.parseInt(s.substring(pos, pos + 4), 16));
                            pos += 4;
                        }
                        default -> throw new IllegalArgumentException("Invalid JSON escape \\" + e);
                    }
                } else {
                    sb.append(c);
                }
            }
            throw new IllegalArgumentException("Unterminated JSON string");
        }

        private Number readNumber() {
            int start = pos;
            if (s.charAt(pos) == '-') pos++;
            while (pos < s.length() && Character.isDigit(s.charAt(pos))) pos++;
            boolean fp = false;
            if (pos < s.length() && s.charAt(pos) == '.') {
                fp = true;
                pos++;
                while (pos < s.length() && Character.isDigit(s.charAt(pos))) pos++;
            }
            if (pos < s.length() && (s.charAt(pos) == 'e' || s.charAt(pos) == 'E')) {
                fp = true;
                pos++;
                if (pos < s.length() && (s.charAt(pos) == '+' || s.charAt(pos) == '-')) pos++;
                while (pos < s.length() && Character.isDigit(s.charAt(pos))) pos++;
            }
            String num = s.substring(start, pos);
            return fp ? Double.valueOf(num) : Long.valueOf(num);
        }

        private void expect(String lit) {
            if (!s.startsWith(lit, pos)) throw new IllegalArgumentException("Expected " + lit + " at " + pos);
            pos += lit.length();
        }
    }

    // ---- Offline Synthetic Self-Tests (no stock firmware required!) ----

    private void runSelfTests(Path resultPath) throws Exception {
        if (!currentProgram.getLanguageID().toString().equals("C6000:LE:32:default")) {
            throw new IllegalStateException("Expected C6000:LE:32:default language");
        }
        testIdleAndPdccmdSleep();
        testIdleDeadlockFault();
        testPdccmdUserModeFault();
        testInterruptDispatchAndBIrp();
        testSpi1DynamicTiming();
        testEmifaWriteGuard();
        testPipelineAndCsrTsrMirrorAndDintRint();
        testSploopBuffer();
        Files.writeString(resultPath, "PASS\n");
    }

    private void writeWords(int addr, int... words) throws Exception {
        var mem = currentProgram.getMemory();
        byte[] bytes = new byte[words.length * 4];
        for (int i = 0; i < words.length; i++) {
            int w = words[i];
            bytes[i * 4] = (byte) w;
            bytes[i * 4 + 1] = (byte) (w >>> 8);
            bytes[i * 4 + 2] = (byte) (w >>> 16);
            bytes[i * 4 + 3] = (byte) (w >>> 24);
        }
        mem.setBytes(toAddr(Integer.toUnsignedLong(addr)), bytes);
    }

    // C674x 32-bit instruction encoders for offline synthetic unit tests (TI SPRUFE8B)
    static final int ENC_IDLE = 0x0001e000;
    static final int ENC_B_IRP = 0x001800e2;
    static final int ENC_DINT = 0x10004000;
    static final int ENC_RINT = 0x10006000;
    static final int ENC_SPLOOP_1 = 0x00038000;
    static final int ENC_SPKERNEL_0 = 0x00034000;

    static int encNop(int count) { return ((count - 1) & 0xf) << 13; }
    static int encMvkS1(int imm16, int dst) { return (dst << 23) | ((imm16 & 0xffff) << 7) | 0x28; }
    static int encMvkhS1(int imm16, int dst) { return (dst << 23) | ((imm16 & 0xffff) << 7) | 0x68; }
    static int encAddImmL1(int imm5, int src, int dst) { return (dst << 23) | (src << 18) | ((imm5 & 0x1f) << 13) | 0x58; }
    static int encMvL1(int src, int dst) { return encAddImmL1(0, src, dst); }
    static int encStwD1(int src, int base) { return (src << 23) | (base << 18) | (1 << 9) | 0x74; }
    static int encLdwD1(int base, int dst) { return (dst << 23) | (base << 18) | (1 << 9) | 0x64; }

    private void assertTrue(boolean cond, String msg) {
        if (!cond) throw new IllegalStateException("SelfTest FAILED: " + msg);
    }

    private void testIdleAndPdccmdSleep() throws Exception {
        // Vector table at 0x11800000:
        // INT7 vector at 0x118000e0: MVK 1, A7; B.S2 IRP; NOP 5
        int mainAddr = 0x11800400;
        int vec7Addr = 0x118000e0;
        writeWords(vec7Addr, encMvkS1(1, 7), ENC_B_IRP, encNop(5));

        // Main: A4 = 0x01810000 (PDCCMD), A5 = 0x00010000 (MEGPD bit 16), STW A5, *A4, IDLE, MVK 0x42, A8, NOP 1
        writeWords(mainAddr,
            encMvkS1(0x0000, 4),
            encMvkhS1(0x0181, 4),
            encMvkS1(0x0000, 5),
            encMvkhS1(0x0001, 5),
            encStwD1(5, 4),
            ENC_IDLE,
            encMvkS1(0x42, 8),
            encNop(1)
        );
        int idleAddr = mainAddr + 20;

        Engine eng = new Engine();
        eng.loadL2FromProgram();
        eng.primePacketContext();
        eng.pc = mainAddr;
        eng.ctrl[CTRL_ISTP] = L2_BASE;
        eng.ctrl[CTRL_IER] = (1 << 7) | 1;
        eng.writeReg32(CTRL_BASE + CTRL_CSR, 1, 1); // GIE = 1
        // Map event 0x2b (SPI1) -> INT7 in INTMUX1 (bits 31:24)
        eng.mmioWrite(INTC_BASE + 0x104, 4, 0x2b000000L);
        // Enable SPI1 RX interrupt and start a transfer (PRESCALE=239, CHARLEN=16 -> 7680 cycles)
        eng.mmioWrite(SPI1_BASE + 0x50, 4, (239 << 8) | 16);
        eng.mmioWrite(SPI1_BASE + 0x08, 4, 1 << 8);
        eng.mmioWrite(SPI1_BASE + 0x38, 4, 0);

        eng.stopOnBreakpoint = true;
        eng.breakpointPc = idleAddr + 8;
        eng.maxCycles = 50_000L;
        eng.run();

        assertTrue(eng.idleEntries == 1, "expected 1 IDLE entry, got " + eng.idleEntries);
        assertTrue(eng.megpdIdleEntries == 1, "expected 1 MEGPD IDLE entry, got " + eng.megpdIdleEntries);
        assertTrue(eng.megpdSleepCycles > 7000, "expected megpd_sleep_cycles > 7000, got " + eng.megpdSleepCycles);
        assertTrue(eng.idleCycles == eng.megpdSleepCycles, "idleCycles should equal megpdSleepCycles");
        assertTrue(eng.activeCycles > 0 && eng.activeCycles < 100, "expected small activeCycles, got " + eng.activeCycles);
        assertTrue(eng.cycle == eng.activeCycles + eng.idleCycles, "total_cycles != active + idle");
        assertTrue(eng.wakeups[7] == 1, "expected 1 INT7 wakeup, got " + eng.wakeups[7]);
        assertTrue(eng.gpr[7] == 1, "INT7 ISR should have set A7=1, got " + eng.gpr[7]);
        assertTrue(eng.gpr[8] == 0x42, "post-IDLE code should have set A8=0x42, got " + eng.gpr[8]);
    }

    private void testIdleDeadlockFault() throws Exception {
        int mainAddr = 0x11800500;
        writeWords(mainAddr, ENC_IDLE);
        Engine eng = new Engine();
        eng.loadL2FromProgram();
        eng.primePacketContext();
        eng.pc = mainAddr;
        eng.ctrl[CTRL_IER] = (1 << 5) | 1;
        eng.writeReg32(CTRL_BASE + CTRL_CSR, 0, 1); // GIE = 0 -> MUST FAULT!
        eng.maxCycles = 1000L;
        boolean faulted = false;
        try {
            eng.run();
        } catch (SysEmuFault f) {
            faulted = "IDLE_DEADLOCK".equals(f.code);
        }
        assertTrue(faulted, "IDLE with GIE=0 must raise IDLE_DEADLOCK fault");
    }

    private void testPdccmdUserModeFault() throws Exception {
        int mainAddr = 0x11800540;
        writeWords(mainAddr,
            encMvkS1(0x0000, 4),
            encMvkhS1(0x0181, 4),
            encMvkS1(0x0000, 5),
            encMvkhS1(0x0001, 5),
            encStwD1(5, 4),
            encNop(1)
        );
        Engine eng = new Engine();
        eng.loadL2FromProgram();
        eng.primePacketContext();
        eng.pc = mainAddr;
        // Set User mode: TSR.CXM (bits 7:6) = 1
        eng.writeReg32(CTRL_BASE + CTRL_TSR, 1 << 6, 3 << 6);
        eng.maxCycles = 1000L;
        boolean faulted = false;
        try {
            eng.run();
        } catch (SysEmuFault f) {
            faulted = "PDCCMD_USER_MODE".equals(f.code);
        }
        assertTrue(faulted, "PDCCMD write in User mode must raise PDCCMD_USER_MODE fault");
    }

    private void testInterruptDispatchAndBIrp() throws Exception {
        // Test INT5 (EDMA3 event 0x08), INT6 (UART0 event 0x26), INT7 (SPI1 event 0x2b) + B IRP restore
        writeWords(0x118000a0, encAddImmL1(1, 5, 5), ENC_B_IRP, encNop(5));
        writeWords(0x118000c0, encAddImmL1(1, 6, 6), ENC_B_IRP, encNop(5));
        writeWords(0x118000e0, encAddImmL1(1, 7, 7), ENC_B_IRP, encNop(5));

        int mainAddr = 0x11800600;
        writeWords(mainAddr, ENC_IDLE, ENC_IDLE, ENC_IDLE, encMvkS1(0x77, 9), encNop(1));

        Engine eng = new Engine();
        eng.loadL2FromProgram();
        eng.primePacketContext();
        eng.pc = mainAddr;
        eng.ctrl[CTRL_ISTP] = L2_BASE;
        eng.ctrl[CTRL_IER] = (1 << 5) | (1 << 6) | (1 << 7) | 1;
        eng.writeReg32(CTRL_BASE + CTRL_CSR, 1, 1); // GIE = 1
        // INTMUX1: INT4=0x19, INT5=0x08, INT6=0x26, INT7=0x2b
        eng.mmioWrite(INTC_BASE + 0x104, 4, 0x2b260819L);

        // 1. EDMA3CC/McASP0 INT5 at cycle 1000 (with PaRAM0 TCINTEN + TCC=0)
        eng.edmaParam[0] = (1 << 20); // OPT: TCINTEN=1, TCC=0
        eng.edmaParam[2] = (1 << 16) | 4; // ACNT=4, BCNT=1
        eng.edmaParam[3] = 0x11800980; // DST
        eng.edmaParam[5] = 0xffff; // LINK=none
        eng.mmioWrite(EDMA_BASE + 0x2230, 4, 1); // EESR ch0
        eng.mmioWrite(EDMA_BASE + 0x2260, 4, 1); // IESR ch0
        eng.nextAudioCycle = 1000L;
        // 2. SPI1 transfer completing at cycle 3840 (PRESCALE=119, CHARLEN=16)
        eng.mmioWrite(SPI1_BASE + 0x50, 4, (119 << 8) | 16);
        eng.mmioWrite(SPI1_BASE + 0x08, 4, 1 << 8);
        eng.mmioWrite(SPI1_BASE + 0x38, 4, 0);
        // 3. UART0 RX arriving at cycle 10000
        eng.mmioWrite(UART0_BASE + 0x04, 4, 1); // ERBI
        eng.uartCommands.add(new UartCommand(new byte[]{(byte) 0xf0}, 0, "ping"));
        eng.nextUartCmdInjectCycle = 10_000L;

        eng.stopOnBreakpoint = true;
        eng.breakpointPc = mainAddr + 16;
        eng.maxCycles = 50_000L;
        eng.run();

        assertTrue(eng.wakeups[5] == 1 && eng.gpr[5] == 1, "INT5 dispatch failed");
        assertTrue(eng.wakeups[6] == 1 && eng.gpr[6] == 1, "INT6 dispatch failed");
        assertTrue(eng.wakeups[7] == 1 && eng.gpr[7] == 1, "INT7 dispatch failed");
        assertTrue(eng.gpr[9] == 0x77, "Did not resume cleanly after 3 ISRs via B IRP");
        assertTrue((eng.ctrl[CTRL_CSR] & 1) == 1 && (eng.ctrl[CTRL_TSR] & 1) == 1,
            "B IRP did not restore GIE in CSR and TSR");
    }

    private void testSpi1DynamicTiming() throws Exception {
        // Stock: CHARLEN=16, PRESCALE=239 -> 16 * 2 * 240 = 7680 cycles (20.833 us @ 368.64 MHz)
        // Fast:  CHARLEN=16, PRESCALE=119 -> 16 * 2 * 120 = 3840 cycles (10.417 us @ 368.64 MHz)
        Engine eng = new Engine();
        eng.loadL2FromProgram();
        eng.primePacketContext();
        eng.mmioWrite(SPI1_BASE + 0x08, 4, 1 << 8); // RXINTENA

        eng.mmioWrite(SPI1_BASE + 0x50, 4, (239 << 8) | 16);
        eng.mmioWrite(SPI1_BASE + 0x38, 4, 0);
        assertTrue(eng.nextSpi1Cycle == 7680L, "Stock SPI1 transfer should be 7680 cycles, got " + eng.nextSpi1Cycle);

        eng.cycle = 7680L;
        eng.servicePeripherals();
        assertTrue(eng.spi1Transfers == 1, "Expected 1 SPI1 transfer");
        assertTrue(eng.mmioRead(SPI1_BASE + 0x64, 4) == 0x24L, "Expected INTVEC1=0x24");
        long sample = eng.mmioRead(SPI1_BASE + 0x40, 4);
        assertTrue((sample & 0x80000000L) == 0 && (sample >>> 2) == eng.mockAdcSample,
            "Unexpected SPIBUF sample: 0x" + Long.toHexString(sample));
        assertTrue(eng.mmioRead(SPI1_BASE + 0x64, 4) == 0L, "INTVEC1 should clear after SPIBUF read");

        eng.mmioWrite(SPI1_BASE + 0x50, 4, (119 << 8) | 16);
        eng.mmioWrite(SPI1_BASE + 0x38, 4, 0);
        assertTrue(eng.nextSpi1Cycle == 7680L + 3840L,
            "Dynamic SPI1 transfer with PRESCALE=119 should be 3840 cycles");
    }

    private void testEmifaWriteGuard() throws Exception {
        Engine eng = new Engine();
        eng.loadL2FromProgram();
        eng.primePacketContext();
        // Write to DVS region [0x60180000, 0x60400000) should log without faulting
        eng.mmioWrite(0x60180000, 4, 0x12345678L);
        assertTrue(eng.emifaWrites == 1 && eng.emifaSblFaults == 0,
            "DVS region write should log without faulting");
        assertTrue(eng.mmioRead(0x60180000, 4) == 0x12345678L, "DVS readback mismatch");

        // Write to SBL region [0x60000000, 0x60180000) MUST fault
        boolean faulted = false;
        try {
            eng.mmioWrite(0x60000004, 4, 0xdeadbeefL);
        } catch (SysEmuFault f) {
            faulted = "EMIFA_SBL_WRITE".equals(f.code);
        }
        assertTrue(faulted && eng.emifaWrites == 2 && eng.emifaSblFaults == 1,
            "EMIFA CS2 SBL write must fault and increment emifaWrites");
    }

    private void testPipelineAndCsrTsrMirrorAndDintRint() throws Exception {
        // Test DINT / RINT + CSR.GIE <-> TSR.GIE mirroring + E5 LDW latency
        int mainAddr = 0x11800700;
        writeWords(0x11800900, 0x12345678);
        writeWords(mainAddr,
            encMvkS1(0x0900, 4),
            encMvkhS1(0x1180, 4),
            encMvkS1(0x11, 5),
            encLdwD1(4, 5),    // lands at T+5!
            encMvL1(5, 6),     // T+1: must see OLD A5 (0x11), not 0x12345678!
            encNop(4),         // drain through T+5
            encMvL1(5, 7),     // T+6: must see NEW A5 (0x12345678)!
            ENC_DINT,
            ENC_RINT,
            encNop(1)
        );
        int dintAddr = mainAddr + 28;

        Engine eng = new Engine();
        eng.loadL2FromProgram();
        eng.primePacketContext();
        eng.pc = mainAddr;
        eng.writeReg32(CTRL_BASE + CTRL_CSR, 1, 1); // GIE = 1
        assertTrue((eng.ctrl[CTRL_TSR] & 1) == 1, "CSR.GIE -> TSR.GIE mirror failed");

        eng.stopOnBreakpoint = true;
        eng.breakpointPc = dintAddr;
        eng.maxCycles = 1000L;
        eng.run();
        eng.commitWritebacks(eng.cycle);
        assertTrue(eng.gpr[6] == 0x11, "E5 load delay violated: A6 got 0x" + Integer.toHexString(eng.gpr[6]));
        assertTrue(eng.gpr[7] == 0x12345678, "E5 load writeback missed: A7 got 0x" + Integer.toHexString(eng.gpr[7]));

        // Step DINT -> GIE must clear in both CSR and TSR, TSR.SGIE must be 1
        eng.stopOnBreakpoint = false;
        eng.stepCycle();
        eng.commitWritebacks(eng.cycle);
        assertTrue((eng.ctrl[CTRL_CSR] & 1) == 0 && (eng.ctrl[CTRL_TSR] & 1) == 0 && ((eng.ctrl[CTRL_TSR] >>> 1) & 1) == 1,
            "DINT failed to clear GIE and save SGIE");

        // Step RINT -> GIE must restore to 1 in both CSR and TSR
        eng.stepCycle();
        eng.commitWritebacks(eng.cycle);
        assertTrue((eng.ctrl[CTRL_CSR] & 1) == 1 && (eng.ctrl[CTRL_TSR] & 1) == 1,
            "RINT failed to restore GIE from SGIE");
    }

    private void testSploopBuffer() throws Exception {
        // SPLOOP 1 with ILC = 5: executes ADD.L1 1, A4, A4 five times from the loop buffer
        int mainAddr = 0x11800800;
        writeWords(mainAddr,
            ENC_SPLOOP_1,
            encAddImmL1(1, 4, 4) | 1, // parallel with SPKERNEL 0
            ENC_SPKERNEL_0,
            encMvkS1(0x99, 5),
            encNop(1)
        );
        Engine eng = new Engine();
        eng.loadL2FromProgram();
        eng.primePacketContext();
        eng.pc = mainAddr;
        eng.gpr[4] = 10;
        eng.ctrl[CTRL_ILC] = 5;
        eng.pipeIlc = 5;
        eng.stopOnBreakpoint = true;
        eng.breakpointPc = mainAddr + 16;
        eng.maxCycles = 1000L;
        eng.run();
        assertTrue(eng.gpr[4] == 15, "SPLOOP 1 (ILC=5) expected A4=15, got " + eng.gpr[4]);
        assertTrue(eng.gpr[5] == 0x99, "Post-SPLOOP packet expected A5=0x99, got " + eng.gpr[5]);

        // Predicated [A1] SPLOOP 1 with A1 == 0 must NOT launch the loop or decrement ILC
        int predAddr = 0x11800840;
        writeWords(predAddr,
            ENC_SPLOOP_1 | (4 << 29), // [A1] SPLOOP 1 (creg=4 => A1, z=0)
            encAddImmL1(1, 4, 4) | 1, // parallel with SPKERNEL 0
            ENC_SPKERNEL_0,
            encMvkS1(0x77, 5),
            encNop(1)
        );
        Engine engPred = new Engine();
        engPred.loadL2FromProgram();
        engPred.primePacketContext();
        engPred.pc = predAddr;
        engPred.gpr[1] = 0; // predicate false
        engPred.gpr[4] = 10;
        engPred.ctrl[CTRL_ILC] = 5;
        engPred.pipeIlc = 5;
        engPred.stopOnBreakpoint = true;
        engPred.breakpointPc = predAddr + 16;
        engPred.maxCycles = 1000L;
        engPred.run();
        assertTrue(engPred.gpr[4] == 11, "False-predicated SPLOOP should fall through once (A4=11), got " + engPred.gpr[4]);
        assertTrue(engPred.ctrl[CTRL_ILC] == 5, "False-predicated SPLOOP must preserve ILC=5, got " + engPred.ctrl[CTRL_ILC]);
        assertTrue(engPred.gpr[5] == 0x77, "Post-predicated-SPLOOP packet expected A5=0x77, got " + engPred.gpr[5]);

        // Legacy DAT patch applied after dat-l2 must preserve earlier dat-l2 overlay bytes
        Path tmpDir = Files.createTempDirectory("c674x-patch-stack-test");
        try {
            int secAddr = 0x11800900;
            byte[] stockDat = new byte[12 + 8 + 16 + 4];
            // header: length, checksum (unused here), entry
            stockDat[0] = (byte) stockDat.length;
            stockDat[8] = (byte) (secAddr & 0xff);
            stockDat[9] = (byte) ((secAddr >>> 8) & 0xff);
            stockDat[10] = (byte) ((secAddr >>> 16) & 0xff);
            stockDat[11] = (byte) ((secAddr >>> 24) & 0xff);
            // section 0: size=16, addr=0x11800900, payload=0x10..0x1f
            stockDat[12] = 16;
            stockDat[16] = (byte) (secAddr & 0xff);
            stockDat[17] = (byte) ((secAddr >>> 8) & 0xff);
            stockDat[18] = (byte) ((secAddr >>> 16) & 0xff);
            stockDat[19] = (byte) ((secAddr >>> 24) & 0xff);
            for (int i = 0; i < 16; i++) stockDat[20 + i] = (byte) (0x10 + i);
            Path stockPath = tmpDir.resolve("stock.dat");
            Files.write(stockPath, stockDat);

            Path datL2Path = tmpDir.resolve("p1.patch.json");
            Files.writeString(datL2Path,
                "{\"id\":\"p1\",\"targets\":{\"dsp\":{\"format\":\"dat-l2\","
                + "\"regions\":[{\"offset\":\"0x11800900\",\"hex\":\"aabbccdd\"}]}}}");
            Path legacyPath = tmpDir.resolve("p2.patch.json");
            Files.writeString(legacyPath,
                "{\"id\":\"p2\",\"targets\":{\"dsp\":{\"format\":\"dat\","
                + "\"regions\":[{\"offset\":\"0x1c\",\"hex\":\"11223344\"}]}}}");

            Engine engPatch = new Engine();
            engPatch.loadL2FromProgram();
            System.arraycopy(stockDat, 20, engPatch.l2Ram, secAddr - L2_BASE, 16);
            engPatch.applyPatchJson(datL2Path, stockPath);
            engPatch.applyPatchJson(legacyPath, stockPath);
            assertTrue((engPatch.l2Ram[secAddr - L2_BASE] & 0xff) == 0xaa
                && (engPatch.l2Ram[secAddr - L2_BASE + 3] & 0xff) == 0xdd,
                "Legacy DAT patch clobbered earlier dat-l2 overlay");
            assertTrue((engPatch.l2Ram[secAddr - L2_BASE + 8] & 0xff) == 0x11
                && (engPatch.l2Ram[secAddr - L2_BASE + 11] & 0xff) == 0x44,
                "Legacy DAT patch did not apply its own region");
        } finally {
            Files.walk(tmpDir)
                .sorted((a, b) -> b.compareTo(a))
                .forEach(p -> { try { Files.deleteIfExists(p); } catch (Exception ignored) {} });
        }
    }

    // ---- Script Entry Point ----

    @Override
    protected void run() throws Exception {
        String[] args = getScriptArgs();
        if (args.length >= 2 && "--selftest".equals(args[0])) {
            runSelfTests(Path.of(args[1]));
            return;
        }

        // Parse system-emulation CLI args
        int entryPc = ADDR_DSP_ENTRY;
        long maxCycles = 6_000_000L;
        long minInt5 = -1;
        long timer2Prescale = 100L;
        Path outJsonPath = null;
        Path stockDatPath = null;
        String expectedSha256 = null;
        List<Path> patchJsonPaths = new ArrayList<>();
        boolean defaultUartScript = true;
        boolean enableTxToggle = false;
        long txToggleStart = 18;
        long txToggleEnd = 24;

        for (int i = 0; i < args.length; i++) {
            switch (args[i]) {
                case "--entry" -> entryPc = parseJsonInt(args[++i]);
                case "--max-cycles" -> maxCycles = Long.parseLong(args[++i]);
                case "--min-int5" -> minInt5 = Long.parseLong(args[++i]);
                case "--timer2-prescale" -> timer2Prescale = Long.parseLong(args[++i]);
                case "--out-json" -> outJsonPath = Path.of(args[++i]);
                case "--stock-dat" -> stockDatPath = Path.of(args[++i]);
                case "--expected-sha256" -> expectedSha256 = args[++i];
                case "--patch-json" -> patchJsonPaths.add(Path.of(args[++i]));
                case "--no-uart-script" -> defaultUartScript = false;
                case "--tx-toggle" -> {
                    enableTxToggle = true;
                    String[] parts = args[++i].split(":");
                    if (parts.length == 2) {
                        txToggleStart = Long.parseLong(parts[0]);
                        txToggleEnd = Long.parseLong(parts[1]);
                    }
                }
                default -> throw new IllegalArgumentException("Unknown C674xSysEmu arg: " + args[i]);
            }
        }

        if (!currentProgram.getLanguageID().toString().equals("C6000:LE:32:default")
                || currentProgram.getMinAddress().getOffset() != L2_BASE) {
            throw new IllegalStateException("Expected C6000:LE:32:default program loaded at 0x11800000");
        }
        if (expectedSha256 != null && !expectedSha256.isEmpty()
                && !expectedSha256.equalsIgnoreCase(currentProgram.getExecutableSHA256())) {
            throw new IllegalStateException("Decoded image SHA-256 mismatch");
        }

        Engine eng = new Engine();
        eng.loadL2FromProgram();

        List<String> appliedPatches = new ArrayList<>();
        for (Path pp : patchJsonPaths) {
            appliedPatches.add(eng.applyPatchJson(pp, stockDatPath));
        }

        eng.primePacketContext();
        eng.pc = entryPc;
        eng.maxCycles = maxCycles;
        eng.targetMinInt5 = minInt5;
        eng.timer2Prescale = timer2Prescale;

        if (defaultUartScript) {
            // 0xf0: version poll -> expects 2 bytes (05 02 for DSP 02-05)
            eng.uartCommands.add(new UartCommand(new byte[]{(byte) 0xf0}, 2, "version"));
            // 0x31 0x01 0x00: set RX mode = USB -> expects 1-byte ACK (0x06 or echo)
            eng.uartCommands.add(new UartCommand(new byte[]{0x31, 0x01, 0x00}, 1, "rx_mode_usb"));
            // 0xa1: S-meter poll -> expects 2 bytes
            eng.uartCommands.add(new UartCommand(new byte[]{(byte) 0xa1}, 2, "smeter"));
        }

        if (enableTxToggle) {
            eng.txToggleEnabled = true;
            eng.txToggleStartInt5 = txToggleStart;
            eng.txToggleEndInt5 = txToggleEnd;
        }

        eng.run();

        String report = eng.toJsonReport(entryPc, appliedPatches);
        if (outJsonPath != null) {
            Files.writeString(outJsonPath, report, StandardCharsets.UTF_8);
        } else {
            println(report);
        }
    }
}
