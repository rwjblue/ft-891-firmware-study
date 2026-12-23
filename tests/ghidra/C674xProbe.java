// Isolated DSP 02-05 routines. Run via tools.check_dsp_execution.
// @category FT891Study
import java.io.ByteArrayOutputStream;
import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFileAttributes;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import c6000.C6000PacketContext;
import c6000.C6000PipelineCompiler;
import generic.jar.ResourceFile;
import ghidra.app.plugin.processors.sleigh.SleighCompilerSpecDescription;
import ghidra.app.plugin.processors.sleigh.SleighLanguage;
import ghidra.app.util.PseudoInstruction;
import ghidra.app.util.headless.HeadlessScript;
import ghidra.framework.Application;
import ghidra.pcode.exec.BytesPcodeArithmetic;
import ghidra.pcode.exec.BytesPcodeExecutorState;
import ghidra.pcode.exec.BytesPcodeExecutorStatePiece;
import ghidra.pcode.exec.PcodeArithmetic.Purpose;
import ghidra.pcode.exec.PcodeExecutor;
import ghidra.pcode.exec.PcodeExecutorStatePiece;
import ghidra.pcode.exec.PcodeExecutorStatePiece.Reason;
import ghidra.pcode.exec.PcodeFrame;
import ghidra.pcode.exec.PcodeStateCallbacks;
import ghidra.pcode.exec.PcodeUseropLibrary;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.address.AddressSetView;
import ghidra.program.model.address.AddressSpace;
import ghidra.program.model.lang.Language;
import ghidra.program.model.lang.ProcessorContextImpl;
import ghidra.program.model.lang.Register;
import ghidra.program.model.lang.RegisterValue;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Program;
import ghidra.program.model.mem.ByteMemBufferImpl;
import ghidra.program.model.pcode.PcodeOp;
import ghidra.program.model.pcode.Varnode;
import ghidra.program.model.symbol.SourceType;
import ghidra.util.task.TaskMonitor;

public class C674xProbe extends HeadlessScript {
    private static final int DOWN = 0x1180c1d0, UP = 0x1180c208;
    private static final int ENTRY = 0x1180ef84, MEMSET = 0x11816780, RESUME = 0x1180efa4;
    private static final int TABLE = 0x11832008, MASK = 0x1183210c, SIZE = 538;
    private static final int RINGS = 0x11833218, THR = 0x01c42000, IER = THR + 4, LSR = THR + 20;
    private static final int SP = 0x11835d20, RETURN = 0x11800000;

    private static final Set<String> VALID_GROUPS = Set.of("core", "rx", "io", "tx");

    private static Set<String> parseGroups(String[] args) {
        if (args.length <= 41 || args[41].isEmpty() || args[41].equals("all")) {
            return VALID_GROUPS;
        }
        var selected = new java.util.HashSet<String>();
        for (var part : args[41].split(",")) {
            if (!VALID_GROUPS.contains(part)) {
                throw new IllegalArgumentException("Unknown C674xProbe group: " + part);
            }
            selected.add(part);
        }
        if (selected.isEmpty()) {
            throw new IllegalArgumentException("Empty C674xProbe group selection");
        }
        return selected;
    }

    @Override
    protected void run() throws Exception {
        var args = getScriptArgs();
        if (!currentProgram.getLanguageID().toString().equals("C6000:LE:32:default") ||
            !currentProgram.getMinAddress().equals(toAddr(0x11800000)) ||
            !args[0].equals(currentProgram.getExecutableSHA256())) {
            throw new IllegalStateException("Expected verified DSP 02-05 L2 import");
        }
        var groups = parseGroups(args);
        if (groups.contains("core")) {
            // Both bounded entries need the unlisted import before packet context is primed.
            Files.write(Path.of(args[1]).resolveSibling("startup-first-redirect"), startupFirstRedirect(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[1]).resolveSibling("args-main"), argsMain(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
        }
        var init = compileInitializer(ENTRY, 0x1180f0fc);
        var rings = compileInitializer(RING_INIT, 0x1180f2e0);
        var restore = compileRoutine(RESTORE, RESTORE + 20, false);
        var task = compileTask();

        if (groups.contains("core")) {
            var result = new ByteArrayOutputStream();
            result.writeBytes(commandMask(init));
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
            var commands = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) {
                new CommandTrial(seed, task, restore, commands).run(init, rings, seed != 0);
            }
            var handler = compileInterrupt();
            var interrupts = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) {
                var trial = new CommandTrial(seed, task, restore, interrupts);
                new InterruptTrial(trial, handler).exchange(init, rings, seed != 0);
            }
            // Keep startup next to the INT6 result without changing the existing positional outputs.
            Files.write(Path.of(args[3]).resolveSibling("uart-startup"), uartStartup(rings),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("startup-interrupts"), startupInterrupts(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("istp-vectors"), istpVectors(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("rts-rounding"), rtsRounding(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            writeRtsCosineReports(Path.of(args[3]));
            var timerInit = compileTimerInit();
            var tick = compileTick();
            var timers = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) {
                for (boolean early : new boolean[]{false, true}) {
                    var trial = new CommandTrial(seed, task, restore, new ByteArrayOutputStream());
                    runUart(init, trial.state, 1);
                    runUart(rings, trial.state, 2);
                    new TimerTrial(trial, timers).run(timerInit, tick, seed, early);
                }
            }
            var smeter = compileMeter(SMETER);
            var comp = compileMeter(COMP);
            var meters = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) {
                var trial = new CommandTrial(seed, task, restore, new ByteArrayOutputStream());
                runUart(init, trial.state, 1);
                runUart(rings, trial.state, 2);
                new MeterTrial(trial, smeter, comp, meters).run(seed);
            }
            var spiInit = compileSpiInit();
            var spi = compileSpi();
            var samples = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) {
                var trial = new CommandTrial(seed, task, restore, new ByteArrayOutputStream(), true);
                runUart(init, trial.state, 1);
                runUart(rings, trial.state, 2);
                new MeterTrial(trial, smeter, comp, samples);
                new SpiTrial(trial, spi, samples).run(spiInit, seed, Boolean.parseBoolean(args[7]));
            }
            var waveInit = compileWave(true);
            var wave = compileWave(false);
            var ramps = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) {
                for (int shape : new int[]{0, 5, 998, 999, 1000, 0xffff}) {
                    initWave(waveInit, seed, shape, new AddressSet());
                }
                for (int shape = 1; shape <= 4; shape++) {
                    for (int next = 1; next <= 4; next++) {
                        executeWave(waveInit, wave, restore, down, seed, shape, next, true, ramps);
                        executeWave(waveInit, wave, restore, up, seed, shape, next, false, ramps);
                    }
                }
            }
            Files.write(Path.of(args[13]).resolveSibling("fft"), fftKernels(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[13]).resolveSibling("memory-helpers"), memoryHelpers(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[13]), ramps.toByteArray());
            Files.write(Path.of(args[6]), samples.toByteArray());
            Files.write(Path.of(args[5]), meters.toByteArray());
            Files.write(Path.of(args[4]), timers.toByteArray());
            Files.write(Path.of(args[3]), interrupts.toByteArray());
            Files.write(Path.of(args[2]), commands.toByteArray());
            Files.write(Path.of(args[1]), result.toByteArray());
            Files.write(Path.of(args[1]).resolveSibling("abort-halt"), abortHalt(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
        }

        if (groups.contains("rx")) {
            var floatDivide = compileRoutine(TX_DIV, 0x11817034, false);
            Files.write(Path.of(args[39]).resolveSibling("rx-contour-coeff"), rxContourCoefficients(floatDivide),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("rx-dnr-init"), rxDnrInit(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("rx-dnr-spectral"), rxDnrSpectral(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("rx-if-dispatch"), rxIfDispatch(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[29]).resolveSibling("rx-manual-notch"), rxManualNotch(restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[29]).resolveSibling("rx-auto-notch-run"), rxAutoNotchRun(restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            var frameTask = compileFrameTask();
            Files.write(Path.of(args[29]).resolveSibling("rx-af-manual-notch"), rxAfManualNotch(restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[29]).resolveSibling("rx-auto-notch-update"), rxAutoNotchUpdate(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            // Compile the tap before demod setup primes the adjacent FM initializer.
            // Otherwise the packet compiler extends its lookahead through that whole routine.
            Files.write(Path.of(args[3]).resolveSibling("rx-fm-af"), rxFmAf(restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("rx-frames"), rxFrames(frameTask, restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("rx-demod-setup"), rxDemodSetup(frameTask, restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("rx-am-envelope"), rxAmEnvelope(restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            writeRxSsbQuadrature(Path.of(args[3]), frameTask, restore);
            Files.write(Path.of(args[3]).resolveSibling("rx-fm-phase"), rxFmPhase(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            // Compile the real helper bodies before the selector schedules substitute returns.
            Files.write(Path.of(args[3]).resolveSibling("rx-if-stages"), rxIfStages(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("rx-if-width"), rxIfWidths(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            var rxResets = new ByteArrayOutputStream();
            executeRxResets(rxResets);
            Files.write(Path.of(args[25]), rxResets.toByteArray());
            var ifCosine = compileNco(COSINE);
            var ifCascade = compileIfCascade();
            Files.write(Path.of(args[3]).resolveSibling("rx-if-cascade"), rxIfCascade(ifCascade, ifCosine, restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("rx-if-apply"), rxIfApply(ifCascade, ifCosine, restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("rx-if-am-fm-apply"), rxIfAmFmApply(restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("rx-if-cw-data"), rxIfCwData(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            var notches = new ByteArrayOutputStream();
            executeNotches(notches);
            Files.write(Path.of(args[29]), notches.toByteArray());
            Files.write(Path.of(args[29]).resolveSibling("rx-auto-notch-adapt"), rxAutoNotchAdapt(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[29]).resolveSibling("rx-auto-notch-filter"), rxAutoNotchFilter(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            var nbUpdate = compileLeaf(0x11808308, 0x11808500);
            Files.write(Path.of(args[3]).resolveSibling("nb-setup"), nbSetup(nbUpdate),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("nb-samples"), nbSamples(nbUpdate),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            var agc = new ByteArrayOutputStream();
            executeAgc(agc);
            Files.write(Path.of(args[33]), agc.toByteArray());
            var apf = new ApfRuns(compileApf(APF_INIT), compileApf(APF_UPDATE), compileApf(APF_PROCESS),
                compileApf(APF_RUN), floatDivide, restore);
            Files.write(Path.of(args[39]), executeApf(apf));
            Files.write(Path.of(args[39]).resolveSibling("apf-sample"), apfSamples(restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[39]).resolveSibling("rx-contour"), rxContour(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            var softDivision = new ByteArrayOutputStream();
            var division = compileSoftDivision();
            executeSoftDivision(division, softDivision);
            Files.write(Path.of(args[40]), softDivision.toByteArray());
            var tangent = compileTangent(division);
            Files.write(Path.of(args[40]).resolveSibling("rts-tangent"), rtsTangent(tangent),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[39]).resolveSibling("apf-linked"), apfLinked(apf, tangent),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[40]).resolveSibling("rx-low-cut"), rxCut(LOW_CUT, restore, division, tangent),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[40]).resolveSibling("rx-high-cut"), rxCut(HIGH_CUT, restore, division, tangent),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("rx-dnr-update"), rxDnrUpdate(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
        }

        if (groups.contains("io")) {
            var pins = compileLeaf(GPIO_INIT, 0x1181692c);
            var codec = compileRoutine(CODEC_INIT, new AddressSet(toAddr(DELAY), toAddr(0x11812adf)));
            var control = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a, -1}) executeCodec(pins, codec, seed, control);
            var mcaspReset = compileMcaspReset();
            var int8 = compileMcaspInterrupt();
            var mcasp = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) executeMcasp(pins, mcaspReset, int8, seed, mcasp);
            var dmaSetup = compileDma(true);
            var int5 = compileDma(false);
            var dma = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0xa5a5a5a5}) executeDma(dmaSetup, int5, seed, dma);
            var stream = compileStream();
            var startup = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) {
                executeStream(stream, dmaSetup, restore, seed, new int[]{0, 0}, startup);
                executeStream(stream, dmaSetup, restore, seed, new int[]{32, -1, -33, -1, 32, 32, 0}, startup);
            }
            var input = compileInput();
            var blocks = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) executeInput(input, seed, blocks);
            var modResets = new ByteArrayOutputStream();
            executeModResets(modResets);
            Files.write(Path.of(args[19]), modResets.toByteArray());
            var dispatch = new ByteArrayOutputStream();
            executeModDispatch(dispatch);
            Files.write(Path.of(args[20]), dispatch.toByteArray());
            var check = compileDispatch(SWITCH, new AddressSet(toAddr(SWITCH), toAddr(0x11803b97)), RESET_CALLS);
            var switches = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) executeSwitch(check, input, seed, switches);
            Files.write(Path.of(args[14]), switches.toByteArray());
            // Compile before the adjacent output biquad. Priming its packet
            // first extends the decoder's lookahead beyond the AF epilogue.
            var afReset = compileAfReset();
            var delayReset = compileLeaf(DELAY_RESET, 0x118119a0);
            var biquadReset = compileRoutine(BIQUAD_RESET, DELAY_RESET, false);
            var passband = compileLeaf(BAND, 0x11813200);
            var filters = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) {
                executeFilters(passband, delayReset, biquadReset, afReset, restore, seed, filters);
            }
            Files.write(Path.of(args[15]), filters.toByteArray());
            Files.write(Path.of(args[15]).resolveSibling("af-cut-init"), afCutInit(afReset, restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[15]).resolveSibling("fir-steps"), firSteps(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            var cascade = compileCascade();
            var outputs = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) executeCascade(cascade, restore, seed, outputs);
            Files.write(Path.of(args[17]), outputs.toByteArray());
            var bandRun = compileBandRun();
            var live = new ByteArrayOutputStream();
            executeLiveBand(init, rings, task, passband, bandRun, cascade, restore, live);
            Files.write(Path.of(args[18]), live.toByteArray());
            var trials = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) executeBandRun(passband, bandRun, seed, trials);
            Files.write(Path.of(args[16]), trials.toByteArray());
            Files.write(Path.of(args[12]), blocks.toByteArray());
            Files.write(Path.of(args[11]), startup.toByteArray());
            Files.write(Path.of(args[10]), dma.toByteArray());
            Files.write(Path.of(args[9]), mcasp.toByteArray());
            Files.write(Path.of(args[8]), control.toByteArray());
            Files.write(Path.of(args[11]).resolveSibling("audio-pipeline-init"), audioPipelineInit(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
        }

        if (groups.contains("rx")) {
            // SQRT priming here can extend adjacent FIR decode lookahead, so let I/O compile first.
            Files.write(Path.of(args[25]).resolveSibling("rx-scope-gain"), rxScopeGain(restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            // Priming the CTCSS initializer extends the adjacent stream startup's
            // terminal call lookahead. Compile it after the I/O group in shared imports.
            Files.write(Path.of(args[3]).resolveSibling("ctcss"), ctcss(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[3]).resolveSibling("cw-zerobeat"), cwZeroBeat(restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
        }

        if (groups.contains("tx")) {
            var front = compileBaseband(BASEBAND);
            var baseband = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) {
                for (int mode = 0; mode < 10; mode++) basebandBlock(front, seed, mode, baseband);
            }
            Files.write(Path.of(args[21]), baseband.toByteArray());
            var txInput = compileTxInput();
            var txBlocks = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) executeTxInput(txInput, seed, txBlocks);
            Files.write(Path.of(args[22]), txBlocks.toByteArray());
            var outputRun = compileAudioOut();
            var outputRecords = new ByteArrayOutputStream();
            for (int seed : new int[]{0, 0x5a5a5a5a}) {
                for (boolean dropTx : new boolean[]{false, true}) {
                    executeAudioOut(outputRun, init, rings, task, restore, seed, dropTx, outputRecords);
                }
            }
            Files.write(Path.of(args[23]), outputRecords.toByteArray());
            var voice = new ByteArrayOutputStream();
            var erases = new ByteArrayOutputStream();
            var recordings = new ByteArrayOutputStream();
            executeVoice(init, rings, task, restore, outputRun, voice, erases, recordings);
            Files.write(Path.of(args[27]), recordings.toByteArray());
            var playback = new ByteArrayOutputStream();
            executePlayback(init, rings, task, restore, playback);
            Files.write(Path.of(args[28]), playback.toByteArray());
            Files.write(Path.of(args[26]), erases.toByteArray());
            Files.write(Path.of(args[24]), voice.toByteArray());
            var epwm = new ByteArrayOutputStream();
            executeEpwm(epwm);
            Files.write(Path.of(args[30]), epwm.toByteArray());
            var epwmOutput = new ByteArrayOutputStream();
            executeEpwmOutput(epwmOutput);
            Files.write(Path.of(args[31]), epwmOutput.toByteArray());
            var epwmTimebase = new ByteArrayOutputStream();
            executeEpwmTimebase(epwmTimebase);
            Files.write(Path.of(args[32]), epwmTimebase.toByteArray());
            Files.write(Path.of(args[32]).resolveSibling("rts-divu"), rtsDivu(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            var txVoice = new ByteArrayOutputStream();
            executeTxVoice(restore, txVoice);
            Files.write(Path.of(args[34]), txVoice.toByteArray());
            var processor = new ByteArrayOutputStream();
            executeProcessor(processor);
            Files.write(Path.of(args[35]), processor.toByteArray());
            var txEq = new ByteArrayOutputStream();
            executeTxEq(restore, txEq);
            Files.write(Path.of(args[36]), txEq.toByteArray());
            var cosine = compileNco(COSINE);
            var sine = compileNco(SINE);
            Files.write(Path.of(args[37]).resolveSibling("nco-math"), ncoMath(cosine, sine),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[37]).resolveSibling("tx-cw"), txCw(cosine, restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[37]).resolveSibling("tx-am"), txAm(cosine, restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[37]).resolveSibling("tx-fm-subtone"), txFmSubtone(cosine, restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[37]).resolveSibling("tx-fm"), txFm(cosine, restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            Files.write(Path.of(args[37]).resolveSibling("tx-ssb"), txSsb(cosine, sine, restore),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            var gainMath = new ByteArrayOutputStream();
            var gain = compileGainMath();
            executeGainMath(gain, gainMath);
            Files.write(Path.of(args[37]), gainMath.toByteArray());
            var compression = new ByteArrayOutputStream();
            executeCompression(gain, restore, compression);
            Files.write(Path.of(args[38]), compression.toByteArray());
            writeRtsLdexpD(Path.of(args[38]));
            writeRtsModfD(Path.of(args[38]));
            Files.write(Path.of(args[38]).resolveSibling("rts-isnan-d"), rtsIsnanD(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
            writeExpf(Path.of(args[38]));
            writePow10f(Path.of(args[38]));
            Files.write(Path.of(args[38]).resolveSibling("rts-mulhi"), rtsMulhi(),
                java.nio.file.StandardOpenOption.CREATE_NEW);
        }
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
        return compileRoutine(first, body);
    }

    private C6000PipelineCompiler.Result compileRoutine(int first, AddressSet body) throws Exception {
        return compileRoutine(first, body, body);
    }

    private C6000PipelineCompiler.Result compileRoutine(int first, AddressSet body, AddressSet decoded)
            throws Exception {
        C6000PacketContext.prime(currentProgram, body, monitor);
        var functions = currentProgram.getFunctionManager();
        var owner = functions.createFunction("routine_probe", toAddr(first), body, SourceType.USER_DEFINED);
        try {
            var schedule = new C6000PipelineCompiler(currentProgram, owner, Set.of()).compile(monitor);
            if (!schedule.covered().hasSameAddresses(decoded)) {
                throw new IllegalStateException("Unexpected routine scope");
            }
            return schedule;
        } finally {
            functions.removeFunction(toAddr(first));
        }
    }

    private byte[] commandMask(C6000PipelineCompiler.Result schedule) throws Exception {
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

    private static final int UART_SETUP = 0x11817200, UART_INIT = 0x1180f1e0, RING_INIT = 0x1180f254;
    private static final int PSC_CONFIG = 0x11815a20, MAP_EVENT = 0x11815cc8, ENABLE_INT = 0x11815d38;
    private static final int PTSTAT = 0x01c10128, MDSTAT9 = 0x01c10824;

    private record UartRuns(C6000PipelineCompiler.Result setup, C6000PipelineCompiler.Result init,
        C6000PipelineCompiler.Result rings) {}

    private class UartStartup extends InputCpu {
        final BytesPcodeExecutorState ram;
        final int[] pt, md;
        final int rbr;
        int polls, states, receives;
        boolean filling;

        UartStartup(BytesPcodeExecutorState ram, boolean delayed) {
            super(ram);
            this.ram = ram;
            pt = delayed ? new int[]{0x40000003, 0x40000002} : new int[]{0};
            md = delayed ? new int[]{0x8302, 0x8323, 0x8303} : new int[]{3};
            rbr = delayed ? 0x83 : 0x7f;
            ram.setInt(toAddr(0x01c1412c), delayed ? -1 : 0);
            ram.setInt(toAddr(0x01800104), delayed ? 0xc2f75619 : 0);
            ram.setInt(reg("ISTP"), 0x11802000);
            ram.setInt(reg("IER"), delayed ? 0xa5d2 : 0x92);
            ram.setInt(reg("IFR"), delayed ? 0xcafefffb : 0xf0);
            ram.setInt(reg("CSR"), delayed ? 0x20001111 : 0);
        }

        @Override
        protected void beforeLoad(PcodeOp op, AddressSpace space, byte[] off, int size) {
            int address = (int)arithmetic.toLong(off, Purpose.LOAD);
            if (address >= 0x11800000 || address == 0x01c1412c || address == 0x01800104) return;
            int value;
            if (address == PTSTAT && size == 4 && polls < pt.length) value = pt[polls++];
            else if (address == MDSTAT9 && size == 4 && states < md.length) value = md[states++];
            // A read at THR is RBR, not a readback of the preceding store.
            else if (address == THR && size == 1 && receives++ == 0) value = rbr;
            else throw new IllegalStateException("Unexpected UART0 startup read");
            state.setVarInternal(space, off, size, arithmetic.fromConst(value, size));
        }

        private boolean stack(int address, int size) {
            return size == 4 && (address == SP || address == SP - 8 || address == SP - 12 || address == SP - 20);
        }

        @Override
        protected void afterLoad(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            if (!stack((int)arithmetic.toLong(off, Purpose.LOAD), size)) super.afterLoad(op, space, off, size, data);
        }

        @Override
        protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            int address = (int)arithmetic.toLong(off, Purpose.STORE);
            if (stack(address, size) || (filling && address >= RINGS && address + size <= RINGS + 80)) return;
            super.afterStore(op, space, off, size, data);
        }

        Address reg(String name) { return currentProgram.getRegister(name).getAddress(); }

        void record(String... names) {
            for (String name : names) events.writeBytes(ram.inspectConcrete(reg(name), 4));
        }

        void boundary(int link, int sp) {
            if (ram.inspectInt(reg("B3")) != link || ram.inspectInt(reg("B15")) != sp ||
                ram.inspectInt(reg("B14")) != 0x11835d28) throw new IllegalStateException("Bad UART0 startup frame");
        }

        void execute(UartRuns runs, boolean setup) throws Exception {
            var routine = setup ? runs.setup() : runs.init();
            int[] targets = setup ? new int[]{UART_INIT, MAP_EVENT, ENABLE_INT, RING_INIT} : new int[]{PSC_CONFIG};
            int[] links = setup ? new int[]{0x11817208, 0x11817210, 0x11817218, 0x11817220} : new int[]{0x1180f1f4};
            int sp = setup ? SP : SP - 8;
            int link = setup ? RETURN : 0x11817208;
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(routine.code()), library.getSymbols(getLanguage()));
            int calls = 0, idle = 0, resume = 0, tail = 0;
            for (int step = 0; !frame.isFinished() && step < 50000; step++) {
                int pc = routine.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                // CALLP's five idle cycles share the link PC with the actual continuation.
                if (resume != 0 && pc == resume) {
                    boundary(resume, sp - 8);
                    resume = 0;
                }
                if (pc == (setup ? 0x11817234 : RING_INIT)) tail++;
                if (calls < targets.length && pc == links[calls]) idle++;
                if (calls < targets.length && pc == targets[calls]) {
                    if (idle != 5 || resume != 0) throw new IllegalStateException("Bad UART0 call delay");
                    idle = 0;
                    resume = links[calls++];
                    boundary(resume, sp - 8);
                    record("B3");
                    // No nested CALLP in one schedule. Run the two real initializers on
                    // the live state before the enclosing schedule's B3 return edges.
                    switch (pc) {
                        case UART_INIT -> execute(runs, false);
                        case PSC_CONFIG -> record("A4", "B4", "A6", "B6");
                        case MAP_EVENT -> record("IER", "IFR", "CSR", "A4", "B4");
                        case ENABLE_INT -> record("IER", "IFR", "CSR", "A4");
                        case RING_INIT -> {
                            record("IER", "IFR", "CSR");
                            filling = true;
                            runRoutine(runs.rings(), ram, this, 2, resume, sp - 8);
                            filling = false;
                        }
                    }
                }
                step(frame, library);
            }
            if (!frame.isBranch() || calls != targets.length || resume != 0 || tail != 5 ||
                ram.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != link) {
                throw new IllegalStateException("Missing UART0 startup return");
            }
            boundary(link, sp);
        }
    }

    private byte[] uartStartup(C6000PipelineCompiler.Result rings) throws Exception {
        var global = compileRoutine(0x11815d84, 0x11815dac, false);
        var hardware = new AddressSet(toAddr(UART_INIT), toAddr(RING_INIT - 1));
        hardware.add(toAddr(PSC_CONFIG), toAddr(0x11815b7f));
        var init = compileRoutine(UART_INIT, hardware);
        var body = new AddressSet(toAddr(UART_SETUP), toAddr(0x11817233));
        body.add(toAddr(MAP_EVENT), toAddr(0x11815d1f));
        body.add(toAddr(ENABLE_INT), toAddr(0x11815d5f));
        var runs = new UartRuns(compileDispatch(UART_SETUP, body, Set.of(UART_INIT, RING_INIT)), init, rings);
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            // Separate earlier startup call, not a direct predecessor of UART setup.
            var state = initialState(seed, new AddressSet());
            state.setInt(currentProgram.getRegister("ISTP").getAddress(), 0x1181fc00);
            state.setInt(currentProgram.getRegister("IER").getAddress(), seed == 0 ? 0 : 0xa5d2);
            state.setInt(currentProgram.getRegister("IFR").getAddress(), seed == 0 ? 0 : 0xdeadfff7);
            state.setInt(currentProgram.getRegister("CSR").getAddress(), seed == 0 ? 0 : 0x20001111);
            var cpu = new InputCpu(state);
            runRoutine(global, state, cpu, 0);
            if (cpu.events.size() != 0) throw new IllegalStateException("Unexpected INTC startup memory access");
            for (String name : List.of("ISTP", "IER", "IFR", "CSR")) {
                result.writeBytes(state.inspectConcrete(currentProgram.getRegister(name).getAddress(), 4));
            }
            for (boolean delayed : new boolean[]{false, true}) {
                var trial = new UartStartup(initialState(seed, new AddressSet()), delayed);
                trial.execute(runs, true);
                trial.record("ISTP", "IER", "IFR", "CSR", "A4");
                trial.events.writeTo(result);
                result.writeBytes(trial.ram.inspectConcrete(toAddr(RINGS), 80));
            }
        }
        return result.toByteArray();
    }

    private void runUart(C6000PipelineCompiler.Result schedule, BytesPcodeExecutorState state,
            int expectedFills) throws Exception {
        runRoutine(schedule, state, new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ), expectedFills);
    }

    private void runRoutine(C6000PipelineCompiler.Result schedule, BytesPcodeExecutorState state,
            PcodeExecutor<byte[]> cpu, int expectedFills) throws Exception {
        runRoutine(schedule, state, cpu, expectedFills, RETURN, SP);
    }

    private void runRoutine(C6000PipelineCompiler.Result schedule, BytesPcodeExecutorState state,
            PcodeExecutor<byte[]> cpu, int expectedFills, int target, int sp) throws Exception {
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(schedule.code()), library.getSymbols(cpu.getLanguage()));
        int fills = 0;
        for (int i = 0; !frame.isFinished() && i < 50000; i++) {
            if (schedule.cycleStarts().getOrDefault(frame.index(), -1L) == MEMSET) fills++;
            cpu.step(frame, library);
        }
        if (fills != expectedFills || !frame.isBranch() ||
            state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != target ||
            state.inspectInt(currentProgram.getRegister("B3").getAddress()) != target ||
            state.inspectInt(currentProgram.getRegister("B15").getAddress()) != sp) {
            throw new IllegalStateException("Unexpected calls or return");
        }
    }

    private static final int TASK = 0x1180eb20, SAVE = 0x11817380, RESTORE = 0x11817360;
    private static final int SMETER = 0x118080a8, COMP = 0x11809f80;
    private static final int BANK = TABLE + 4, READY = MASK + 256, DVS = READY + 2;
    private static final int RX = RINGS + 42, TX_ACTIVE = 0x11825c86;

    private C6000PipelineCompiler.Result compileTask() throws Exception {
        var body = new AddressSet(toAddr(TASK), toAddr(0x1180eeb3));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(0x1180f3f4), toAddr(0x1180f453)); // RX pop
        body.add(toAddr(0x1180f2e0), toAddr(0x1180f3bf)); // TX push

        // Only in the throwaway import, outside the task and both queue helpers.
        // Use full-width synthetic returns for the meter calls (retain supplied
        // register values). The final CALLP sets A3 but RESTORE returns through
        // saved B3, not A3. Close the graph with a self-loop we never execute:
        // at its first cycle switch to the separately compiled stock RESTORE.
        var memory = currentProgram.getMemory();
        var saved = new java.util.HashMap<Address, Integer>();
        int returnB3 = (1 << 23) | (3 << 18) | (5 << 13) | 0x362;
        int loop = (5 << 13) | 0x120;
        try {
            for (int entry : new int[]{SMETER, COMP, RESTORE}) {
                var at = toAddr(entry);
                var header = toAddr((entry & ~31) + 28);
                saved.put(at, memory.getInt(at));
                saved.put(header, memory.getInt(header));
                memory.setInt(header, 0);
                memory.setInt(at, entry == RESTORE ? loop : returnB3);
                body.add(at, at.add(3));
            }
            return compileRoutine(TASK, body);
        } finally {
            for (var word : saved.entrySet()) memory.setInt(word.getKey(), word.getValue());
        }
    }

    private class CommandTrial {
        private final AddressSet writes = new AddressSet();
        private final AddressSet allowed = new AddressSet(toAddr(SP - 48), toAddr(SP + 3));
        private final AddressSet bank = new AddressSet(toAddr(BANK), toAddr(MASK - 1));
        private final ByteArrayOutputStream ports = new ByteArrayOutputStream();
        private final BytesPcodeExecutorState state;
        private final C6000PipelineCompiler.Result task, restore;
        private MeterTrial meters;
        private final ByteArrayOutputStream result;

        CommandTrial(int seed, C6000PipelineCompiler.Result task, C6000PipelineCompiler.Result restore,
                ByteArrayOutputStream result) {
            this(seed, task, restore, result, false);
        }

        private CommandTrial(int seed, C6000PipelineCompiler.Result task, C6000PipelineCompiler.Result restore,
                ByteArrayOutputStream result, boolean spiOwned) {
            this.task = task;
            this.restore = restore;
            this.result = result;
            state = spiOwned
                ? initializeRegisters(seed, new SsbState(currentProgram.getLanguage(), stateCallbacks(writes, ports)))
                : initialState(seed, writes, ports);
            allowed.add(toAddr(TABLE), toAddr(MASK - 1));
            allowed.add(toAddr(READY), toAddr(TABLE + SIZE - 1));
            allowed.add(toAddr(RINGS), toAddr(RX + 1));
            allowed.add(toAddr(RX + 4), toAddr(RX + 5));
            allowed.add(toAddr(THR));
            allowed.add(toAddr(IER));
        }

        void run(C6000PipelineCompiler.Result init, C6000PipelineCompiler.Result rings, boolean highPayloads)
                throws Exception {
            runUart(init, state, 1);
            runUart(rings, state, 2);
            state.setInt(currentProgram.getRegister("CSR").getAddress(), 1);
            state.setInt(toAddr(LSR), 0x20);
            for (int i = 0; i < 128; i++) {
                state.setShort(toAddr(BANK + 2 * i), (short)(0x4100 + 257 * i));
            }
            // All non-version bytes before link-up, then every write/poll pair.
            for (int i = 0; i < 256; i++) if (i != 0xf0) feed(i);
            feed(0xf0);
            for (int i = 0; i < 128; i++) {
                int word = (highPayloads ? 0xf080 : 0x7f00) | i;
                if (i == 0x52 && !highPayloads) word = 0x0032;
                feed(i, word & 255, word >> 8, i | 0x80);
            }
            // Counterfactual mask controls, only after the stock-mask sweep.
            state.setShort(toAddr(MASK + 2 * 0x52), (short)0);
            state.setShort(toAddr(MASK + 2 * 0x49), (short)0x8000);
            feed(0x52, 0x55, 0xaa, 0xd2);
            feed(0x49, 0x34, 0x12, 0xc9);
            state.setShort(toAddr(MASK + 2 * 0x52), (short)1);
            state.setShort(toAddr(MASK + 2 * 0x49), (short)0);
            notifications(0);
            notifications(1);
        }

        private void notifications(int tx) throws Exception {
            state.setShort(toAddr(TX_ACTIVE), (short)tx);
            // Incoming bytes take priority. Empty calls service notifications
            // without dropping the partially received command.
            state.setShort(toAddr(DVS), (short)0x12);
            state.setShort(toAddr(DVS + 14), (short)1);
            state.setShort(toAddr(DVS + 16), (short)16);
            state.setShort(toAddr(DVS + 18), (short)0x13);
            feed(0x52);
            feed();
            feed();
            state.setShort(toAddr(DVS + 6), (short)3);
            state.setShort(toAddr(DVS + 10), (short)4);
            feed(0x81);
            feed();
            feed(0xf0);
            state.setVar(toAddr(TABLE), 1, false, new byte[]{3});
            feed(0xf0); // Invalid parser state, not a version request.
        }

        private void feed(int... bytes) throws Exception {
            int head = state.inspectShort(toAddr(RX));
            int tail = (head + bytes.length) % 32;
            for (int i = 0; i < bytes.length; i++) {
                state.setVar(toAddr(RX + 6 + (head + i) % 32), 1, false, new byte[]{(byte)bytes[i]});
            }
            state.setShort(toAddr(RX + 2), (short)tail);
            state.setShort(toAddr(RX + 4), (short)bytes.length);
            // Empty input still runs the task once, with no simulated ISR.
            for (int call = 0; call < Math.max(bytes.length, 1); call++) {
                writes.clear();
                ports.reset();
                var calls = dispatch();
                if (bytes.length > 0) head = (head + 1) % 32;
                if (!allowed.contains(writes) || ports.size() != 6 * calls.pushes() ||
                    state.inspectShort(toAddr(RX)) != head ||
                    state.inspectShort(toAddr(RX + 2)) != tail ||
                    state.inspectShort(toAddr(RX + 4)) != Math.max(0, bytes.length - call - 1)) {
                    throw new IllegalStateException("Unexpected task writes or RX consumption");
                }
                // Latches and bank, ready and notification words, touched slot
                // (0xff for none), meter call, then ordered port stores.
                result.writeBytes(state.inspectConcrete(toAddr(TABLE), MASK - TABLE));
                result.writeBytes(state.inspectConcrete(toAddr(READY), TABLE + SIZE - READY));
                result.write(touchedSlot());
                result.write(calls.meter());
                result.write(ports.size());
                result.writeBytes(ports.toByteArray());
            }
        }

        private int touchedSlot() {
            var changed = writes.intersect(bank);
            int slot = -1;
            if (!changed.isEmpty()) {
                slot = (int)(changed.getMinAddress().getOffset() - BANK) / 2;
                var start = toAddr(BANK + 2 * slot);
                if (changed.getNumAddresses() != 2 || !changed.contains(start, start.add(1))) {
                    throw new IllegalStateException("Unexpected register write footprint");
                }
            }
            return slot;
        }

        private record Calls(int meter, int pushes) {}

        private Calls dispatch() throws Exception {
            var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ);
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = cpu.begin(Arrays.asList(task.code()), library.getSymbols(cpu.getLanguage()));
            int saves = 0, pops = 0, meter = 0, pushes = 0;
            for (int i = 0; !frame.isFinished() && i < 50000; i++) {
                int pc = task.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == SAVE) saves++;
                if (pc == 0x1180f3f4) pops++;
                if (pc == 0x1180f2e0) pushes++;
                if (pc == SMETER || pc == COMP) {
                    if (meter != 0 || pushes != 0) throw new IllegalStateException("Unexpected meter call");
                    meter = pc == SMETER ? 0x21 : 0x25;
                    if (meters != null) meters.execute(pc);
                }
                if (pc == RESTORE) {
                    // CALLP's five idle cycles leave no pending loads/stores.
                    if (saves != 1 || pops != 1 ||
                        state.inspectInt(currentProgram.getRegister("A3").getAddress()) != 0x1180eeb4 ||
                        state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP - 56 ||
                        !writes.contains(toAddr(SP - 48), toAddr(SP + 3))) {
                        throw new IllegalStateException("Unexpected task call path or stack");
                    }
                    runUart(restore, state, 0);
                    return new Calls(meter, pushes);
                }
                cpu.step(frame, library);
            }
            throw new IllegalStateException("Task did not reach the restore helper");
        }
    }

    private static final int LOG10 = 0x118154a0, FIX = 0x11816e00;
    private static final int S_SLOT = BANK + 0x42, COMP_SLOT = BANK + 0x4a;
    private static final int LEVEL = 0x11832fd6, CACHE = 0x11835da0, COUNT = CACHE + 2;
    private static final int GAIN = 0x11832b74, HELD = 0x11832b80;

    private C6000PipelineCompiler.Result compileMeter(int entry) throws Exception {
        boolean rx = entry == SMETER;
        var body = new AddressSet(toAddr(entry), toAddr(rx ? 0x11808193 : 0x1180a043));
        if (rx) {
            body.add(toAddr(0x1180e08c), toAddr(0x1180e09f)); // Scope check
            body.add(toAddr(FIX), toAddr(0x11816e7b));
        }
        // The scheduler refuses a changing repeated MPYDP source inside
        // log10f. Substitute only this helper in the disposable import.
        var memory = currentProgram.getMemory();
        var at = toAddr(LOG10);
        var header = at.add(28);
        int word = memory.getInt(at), packet = memory.getInt(header);
        try {
            memory.setInt(header, 0);
            memory.setInt(at, (1 << 23) | (3 << 18) | (5 << 13) | 0x362);
            body.add(at, at.add(3));
            return compileRoutine(entry, body);
        } finally {
            memory.setInt(at, word);
            memory.setInt(header, packet);
        }
    }

    private class MeterTrial {
        private final CommandTrial parser;
        private final BytesPcodeExecutorState state;
        private final C6000PipelineCompiler.Result smeter, comp;
        private final ByteArrayOutputStream result;
        private int called, logArg, fixArg;

        MeterTrial(CommandTrial parser, C6000PipelineCompiler.Result smeter,
                C6000PipelineCompiler.Result comp, ByteArrayOutputStream result) {
            this.parser = parser;
            this.state = parser.state;
            this.smeter = smeter;
            this.comp = comp;
            this.result = result;
            parser.meters = this;
            parser.allowed.add(toAddr(SP - 64), toAddr(SP - 53));
            for (int addr : new int[]{LEVEL, CACHE, COUNT}) parser.allowed.add(toAddr(addr), toAddr(addr + 1));
            for (int addr : new int[]{GAIN, HELD}) parser.allowed.add(toAddr(addr), toAddr(addr + 3));
        }

        // CALLP has drained the caller. Execute the meter at the parser's
        // existing stub boundary, then let its return thunk resume the task.
        void execute(int entry) throws Exception {
            var schedule = entry == SMETER ? smeter : comp;
            var link = currentProgram.getRegister("B3").getAddress();
            var sp = currentProgram.getRegister("B15").getAddress();
            var arg = currentProgram.getRegister("A4").getAddress();
            int resume = state.inspectInt(link);
            var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ);
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = cpu.begin(Arrays.asList(schedule.code()), library.getSymbols(cpu.getLanguage()));
            called = entry == SMETER ? 0x21 : 0x25;
            for (int i = 0; !frame.isFinished() && i < 10000; i++) {
                long pc = schedule.cycleStarts().getOrDefault(frame.index(), -1L);
                if (pc == LOG10) {
                    if (logArg != -1) throw new IllegalStateException("Extra log call");
                    logArg = state.inspectInt(arg);
                    float value = Float.intBitsToFloat(logArg);
                    if (!(value > 0) || !Float.isFinite(value)) throw new IllegalStateException("Bad log input");
                    state.setInt(arg, Float.floatToRawIntBits((float)StrictMath.log10(value)));
                }
                if (pc == FIX) {
                    if (fixArg != -1) throw new IllegalStateException("Extra conversion call");
                    fixArg = state.inspectInt(arg);
                }
                cpu.step(frame, library);
            }
            if (!frame.isBranch() || state.inspectInt(link) != resume || state.inspectInt(sp) != SP - 56 ||
                state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != resume) {
                throw new IllegalStateException("Unexpected meter return");
            }
        }

        private void poll(int op) throws Exception {
            called = 0;
            logArg = fixArg = -1; // Distinct from every finite test input.
            parser.feed(op);
            int slot = parser.touchedSlot();
            if (slot != -1 && slot != called) {
                throw new IllegalStateException("Unexpected meter slot");
            }
            result.write(called);
            for (int arg : new int[]{logArg, fixArg}) {
                for (int i = 0; i < 4; i++) result.write(arg >>> (8 * i));
            }
            int mask = 0;
            for (int addr : new int[]{S_SLOT, LEVEL, CACHE, COMP_SLOT, COUNT, GAIN, HELD}) {
                int size = addr == GAIN || addr == HELD ? 4 : 2;
                var start = toAddr(addr);
                var end = start.add(size - 1);
                boolean written = parser.writes.contains(start, end);
                if (!written && parser.writes.intersects(start, end)) throw new IllegalStateException("Partial meter store");
                mask = (mask << 1) | (written ? 1 : 0);
                result.writeBytes(state.inspectConcrete(start, size));
            }
            result.write(mask);
            result.write(parser.ports.size());
            parser.ports.writeTo(result);
        }

        private void prepare() throws Exception {
            for (String name : List.of("CSR", "FADCR", "FAUCR", "FMCR")) {
                state.setInt(currentProgram.getRegister(name).getAddress(), 0);
            }
            state.setInt(toAddr(LSR), 0x20);
            parser.feed(0xf0);
            for (int addr : new int[]{S_SLOT, LEVEL, CACHE, COMP_SLOT}) state.setShort(toAddr(addr), (short)0x7755);
            state.setShort(toAddr(CACHE), (short)0x66aa);
            state.setShort(toAddr(COUNT), (short)0);
            state.setInt(toAddr(GAIN), Float.floatToRawIntBits(0.25f));
            state.setInt(toAddr(HELD), Float.floatToRawIntBits(3.75f));
        }

        private void receiveInputs(int seed) {
            state.setShort(toAddr(0x11832fd4), (short)(seed == 0 ? 0x1234 : 0x56ab));
            state.setInt(toAddr(0x11832fb0), Float.floatToRawIntBits(2));
            state.setInt(toAddr(0x11832fc0), Float.floatToRawIntBits(50.75f));
            state.setInt(toAddr(0x11832fe8), Float.floatToRawIntBits(0.5f));
        }

        void run(int seed) throws Exception {
            prepare();
            // Scope and zero-input exits must not fetch the other AGC fields.
            state.setShort(toAddr(0x118329d2), (short)0x8000);
            poll(0xa1);
            state.setShort(toAddr(0x118329d2), (short)0);
            state.setInt(toAddr(0x11832fe8), 0);
            poll(0xa1);
            receiveInputs(seed);
            state.setShort(toAddr(0x11835e6c), (short)0);
            poll(0xa1);
            state.setShort(toAddr(0x11835e6c), (short)0x8000);
            for (float x : new float[]{0.5f, 5, 50, 500, 0.005f}) {
                state.setInt(toAddr(0x11832fe8), Float.floatToRawIntBits(x));
                poll(0xa1);
            }
            state.setInt(toAddr(0x11832fe8), Float.floatToRawIntBits(0.5f));
            for (int i = -1; i <= 256; i++) {
                state.setInt(toAddr(0x11832fc0), Float.floatToRawIntBits(i * 0.5f + 0.125f));
                poll(0xa1);
            }
            for (float value : new float[]{0.25f, 1, 0, 0.005f, 0.01f, 0.1f, 10}) {
                state.setInt(toAddr(GAIN), Float.floatToRawIntBits(value));
                for (int i = 0; i < 5; i++) poll(0xa5);
            }
        }
    }

    private static final int INT6 = 0x1180f454, IRQ_RETURN = 0x1180f6a8, EVTCLR1 = 0x01800044;
    private static final int SLOT52 = BANK + 2 * 0x52;

    private record Handler(C6000PipelineCompiler.Result schedule, Set<Long> exits) {}

    private Handler compileInterrupt() throws Exception {
        var body = new AddressSet(toAddr(INT6), toAddr(0x1180f6bf));
        body.add(toAddr(0x11815d20), toAddr(0x11815d37)); // Event clear
        body.add(toAddr(0x1180f100), toAddr(0x1180f193)); // TX drain
        return compileHandler(INT6, body, Set.of((long)IRQ_RETURN));
    }

    private Handler compileHandler(int entry, AddressSet body, Set<Long> exits) throws Exception {
        // The scheduler refuses IRP targets. In the disposable import only,
        // use a parallel B3 return with the same delay window. Check the
        // captured target but never follow it or model interrupt re-enable.
        var memory = currentProgram.getMemory();
        var saved = new java.util.HashMap<Address, Integer>();
        var decoder = new ghidra.app.util.PseudoDisassembler(currentProgram);
        try {
            for (long exit : exits) {
                var at = toAddr(exit);
                int word = memory.getInt(at);
                if (!decoder.disassemble(at).toString().equals("B.S2 IRP") || (word & 1) == 0) {
                    throw new IllegalStateException("Unexpected interrupt return packet");
                }
                saved.put(at, word);
                memory.setInt(at, (3 << 18) | 0x362 | 1);
            }
            return new Handler(compileRoutine(entry, body), exits);
        } finally {
            for (var word : saved.entrySet()) memory.setInt(word.getKey(), word.getValue());
        }
    }

    private int[] savedRegisters(BytesPcodeExecutorState state) {
        int[] values = new int[66];
        int index = 0;
        for (String side : List.of("A", "B")) {
            for (int i = 0; i < 32; i++) values[index++] = state.inspectInt(currentProgram.getRegister(side + i).getAddress());
        }
        for (String name : List.of("ILC", "RILC")) values[index++] = state.inspectInt(currentProgram.getRegister(name).getAddress());
        return values;
    }

    private void runHandler(Handler handler, CommandTrial trial, PcodeExecutor<byte[]> cpu) throws Exception {
        runHandler(handler, trial.state, trial.writes, cpu, null);
    }

    private void runHandler(Handler handler, BytesPcodeExecutorState state, AddressSet writes,
            PcodeExecutor<byte[]> cpu, Handler average) throws Exception {
        state.setInt(currentProgram.getRegister("CSR").getAddress(), 0);
        int[] before = savedRegisters(state);
        writes.clear();
        var schedule = handler.schedule();
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(schedule.code()), library.getSymbols(cpu.getLanguage()));
        Integer target = null;
        int idle = 0;
        for (int i = 0; !frame.isFinished() && i < 50000; i++) {
            long pc = schedule.cycleStarts().getOrDefault(frame.index(), -1L);
            if (average != null && pc == AVERAGE && ++idle == 6) {
                // The first five cycles are the branch's idle window. Only
                // fallthrough reaches the sixth. Do not execute the stub.
                if (state.inspectInt(currentProgram.getRegister("B0").getAddress()) != 7) {
                    throw new IllegalStateException("Unexpected INT7 loop count");
                }
                handler = average;
                average = null;
                schedule = handler.schedule();
                frame = cpu.begin(Arrays.asList(schedule.code()), library.getSymbols(cpu.getLanguage()));
                continue;
            }
            if (handler.exits().contains(pc)) {
                target = state.inspectInt(currentProgram.getRegister("B3").getAddress());
            }
            cpu.step(frame, library);
        }
        if (!frame.isBranch() || target == null ||
            state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != target ||
            !Arrays.equals(before, savedRegisters(state)) ||
            !writes.contains(toAddr(SP - 212), toAddr(SP + 3))) {
            throw new IllegalStateException("Unexpected handler return or register restore");
        }
    }

    // Script individual reads, not register contents: the handler re-reads
    // IIR after each cause, and RBR shares an address with the THR output.
    private static class InterruptCpu extends PcodeExecutor<byte[]> {
        final ByteArrayOutputStream events = new ByteArrayOutputStream();
        final int[] reads;
        int next;

        InterruptCpu(BytesPcodeExecutorState state, int[] reads) {
            super(state, Reason.EXECUTE_READ);
            this.reads = reads;
        }

        @Override
        protected void beforeLoad(PcodeOp op, AddressSpace space, byte[] off, int size) {
            long address = arithmetic.toLong(off, Purpose.LOAD);
            if (address >= 0x11800000) return;
            if (size != 1 || address < THR || address > LSR + 4 || next == reads.length) {
                throw new IllegalStateException("Unexpected INT6 peripheral read");
            }
            byte value = (byte)reads[next++];
            state.setVarInternal(space, off, 1, new byte[]{value});
            events.write(0x80 | (int)(address - THR));
            events.write(value);
        }

        @Override
        protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            long address = arithmetic.toLong(off, Purpose.STORE);
            if (address >= 0x11800000) return;
            if (address == EVTCLR1 && size == 4) {
                events.write(0x40);
            } else if ((address == THR || address == IER) && size == 1) {
                events.write((int)(address - THR));
            } else {
                throw new IllegalStateException("Unexpected INT6 peripheral write");
            }
            events.writeBytes(data);
        }
    }

    private class InterruptTrial {
        private final CommandTrial trial;
        private final BytesPcodeExecutorState state;
        private final Handler handler;
        private final AddressSet irqWrites = new AddressSet(toAddr(SP - 220), toAddr(SP + 3));

        InterruptTrial(CommandTrial trial, Handler handler) {
            this.trial = trial;
            this.state = trial.state;
            this.handler = handler;
            irqWrites.add(toAddr(EVTCLR1), toAddr(EVTCLR1 + 3));
            irqWrites.add(toAddr(THR));
            irqWrites.add(toAddr(IER));
            irqWrites.add(toAddr(RINGS), toAddr(RINGS + 3)); // IER shadow and TX head
            irqWrites.add(toAddr(RINGS + 6), toAddr(RINGS + 9)); // TX count and busy
            irqWrites.add(toAddr(RX + 2), toAddr(RINGS + 79)); // RX except head
        }

        private void interrupt(int... input) throws Exception {
            var cpu = new InterruptCpu(state, input);
            runHandler(handler, trial, cpu);
            if (cpu.next != input.length || !irqWrites.contains(trial.writes)) {
                throw new IllegalStateException("Unexpected INT6 I/O or writes");
            }
            snapshot(cpu.events);
        }

        private void snapshot(ByteArrayOutputStream events) throws Exception {
            trial.result.writeBytes(state.inspectConcrete(toAddr(RINGS), 80));
            trial.result.writeBytes(state.inspectConcrete(toAddr(SLOT52), 2));
            trial.result.write(trial.touchedSlot());
            trial.result.write(events.size());
            trial.result.writeBytes(events.toByteArray());
        }

        void exchange(C6000PipelineCompiler.Result init, C6000PipelineCompiler.Result rings,
                boolean changeDefault) throws Exception {
            runUart(init, state, 1);
            runUart(rings, state, 2);
            state.setInt(currentProgram.getRegister("ILC").getAddress(), 0x123);
            state.setInt(currentProgram.getRegister("RILC").getAddress(), 0x456);
            // Sweep the initial IIR byte with an empty transmitter. Keep RX
            // contents across calls: the sweep fills exactly 32 slots.
            for (int iir = 0; iir < 256; iir++) {
                switch (iir & 15) {
                    case 0, 4, 6, 12 -> interrupt(iir, iir ^ 0x5b, 1);
                    default -> {
                        if ((iir & 1) == 0) interrupt(iir, 1);
                        else interrupt(iir);
                    }
                }
            }
            interrupt(4, 0x22, 1); // One more arrival with a full RX ring.

            runUart(rings, state, 2);
            for (int offset : new int[]{2, 4, 42, 44}) state.setShort(toAddr(RINGS + offset), (short)31);
            if (changeDefault) state.setShort(toAddr(SLOT52), (short)0xd00d);
            // Version, MAIN's startup write, and a probe-supplied poll.
            interrupt(4, 0xf0, 0xcc, 0x52, 4, 0x32, 4, 0, 12, 0xd2, 1);
            state.setInt(currentProgram.getRegister("CSR").getAddress(), 1);
            state.setInt(toAddr(LSR), 0); // Force all replies through the TX queue.
            for (int i = 0; i < 5; i++) {
                trial.writes.clear();
                trial.ports.reset();
                int queued = state.inspectShort(toAddr(RINGS + 6));
                var calls = trial.dispatch();
                if (calls.meter() != 0 || !trial.allowed.contains(trial.writes) ||
                    state.inspectShort(toAddr(RINGS + 6)) != queued + calls.pushes()) {
                    throw new IllegalStateException("Unexpected task call or write during INT6 trial");
                }
                snapshot(trial.ports);
            }
            interrupt(2, 0, 1); // Blocked.
            interrupt(0xc2, 0x20, 2, 0x20, 1);
            interrupt(2, 0x20, 2, 0x20, 2, 0x20, 2, 1); // Last cause sees an empty TX ring.
        }
    }

    private static final int INT4 = 0x11812ae0, TIMER_INIT = 0x11812d68, TIMER = 0x01f0c000;
    private static final int WATCH = 0x11835e48, EDMA_COUNTS = 0x11835d78;

    private C6000PipelineCompiler.Result compileTimerInit() throws Exception {
        var body = new AddressSet(toAddr(TIMER_INIT), toAddr(0x11812e13));
        body.add(toAddr(0x11816300), toAddr(0x11816323)); // Period
        body.add(toAddr(0x11816354), toAddr(0x11816367)); // Timer interrupt enable
        body.add(toAddr(0x11816380), toAddr(0x118163f3)); // Enable and configure
        body.add(toAddr(0x11815cc8), toAddr(0x11815d1f)); // Event mapping
        body.add(toAddr(0x11815d38), toAddr(0x11815d5f)); // CPU interrupt enable
        return compileRoutine(TIMER_INIT, body);
    }

    private Handler compileTick() throws Exception {
        var body = new AddressSet(toAddr(INT4), toAddr(0x11812d67));
        body.add(toAddr(0x11815d20), toAddr(0x11815d37)); // Event clear
        body.add(toAddr(0x11816324), toAddr(0x11816353)); // Timer interrupt status
        body.add(toAddr(0x11805260), toAddr(0x118052a3)); // EDMA enable transfer
        return compileHandler(INT4, body, Set.of(0x11812cb0L, 0x11812d54L));
    }

    // Word-backed peripherals, no clock, DMA engine or SPI device. Record
    // every peripheral access and every non-stack store, including writes
    // that leave the value unchanged. Bit 31 tags stores in the private log.
    private static class PeripheralCpu extends PcodeExecutor<byte[]> {
        final ByteArrayOutputStream events = new ByteArrayOutputStream();

        private final boolean allAccesses;

        PeripheralCpu(BytesPcodeExecutorState state) {
            this(state, false);
        }

        PeripheralCpu(BytesPcodeExecutorState state, boolean allAccesses) {
            super(state, Reason.EXECUTE_READ);
            this.allAccesses = allAccesses;
        }

        void record(ByteArrayOutputStream result) throws Exception {
            if (events.size() > 255) throw new IllegalStateException("Unexpected peripheral event count");
            result.write(events.size());
            events.writeTo(result);
        }

        protected int stackDepth() { return 220; }

        protected boolean traceLoad(int address) {
            return address < 0x11800000 || (address >= SPI_RING && address < SPI_RING + 64) ||
                (address >= MCASP_COUNT && address < MCASP_COUNT + 12);
        }

        private void event(int address, int size, byte[] data, boolean store) {
            boolean ring = address >= SPI_RING && address < SPI_RING + 64;
            boolean half = address == READY || address == SAMPLE_READY ||
                (address >= SPI_STATE + 4 && address <= SPI_STATE + 8);
            int width = ring && !store ? 8 : half ? 2 : 4;
            if (size != width) throw new IllegalStateException("Bad peripheral or RAM access width");
            int tag = store ? address | Integer.MIN_VALUE : address;
            for (int i = 0; i < 4; i++) events.write(tag >>> (8 * i));
            events.writeBytes(data);
        }

        @Override
        protected void afterLoad(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            int address = (int)arithmetic.toLong(off, Purpose.LOAD);
            if (allAccesses || traceLoad(address)) event(address, size, data, false);
        }

        @Override
        protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            int address = (int)arithmetic.toLong(off, Purpose.STORE);
            if (allAccesses || address < SP - stackDepth() || address + size > SP + 4) {
                event(address, size, data, true);
            }
        }
    }

    private class TimerTrial {
        private final CommandTrial trial;
        private final BytesPcodeExecutorState state;
        private final ByteArrayOutputStream result;

        TimerTrial(CommandTrial trial, ByteArrayOutputStream result) {
            this.trial = trial;
            this.state = trial.state;
            this.result = result;
        }

        private void record(PeripheralCpu cpu, int poll) throws Exception {
            cpu.record(result);
            result.write(state.inspectConcrete(toAddr(WATCH), 20));
            result.write(state.inspectConcrete(toAddr(READY), 2));
            if (poll != 0) {
                state.setInt(currentProgram.getRegister("CSR").getAddress(), 1);
                trial.feed(poll);
                result.write(state.inspectConcrete(toAddr(READY), 2));
                result.write(trial.ports.size());
                trial.ports.writeTo(result);
            }
        }

        void run(C6000PipelineCompiler.Result setup, Handler tick, int seed, boolean early) throws Exception {
            var csr = currentProgram.getRegister("CSR").getAddress();
            var ier = currentProgram.getRegister("IER").getAddress();
            state.setInt(csr, 1);
            state.setInt(ier, 0x40);
            state.setInt(currentProgram.getRegister("IFR").getAddress(), 0x70);
            state.setInt(toAddr(0x01800104), 0x123456f8);
            state.setInt(toAddr(TIMER + 0x24), seed);
            state.setInt(toAddr(TIMER + 0x44), seed);
            state.setInt(toAddr(LSR), 0x20);
            var init = new PeripheralCpu(state);
            runRoutine(setup, state, init, 0);
            if (state.inspectInt(ier) != 0x50 || state.inspectInt(csr) != 1) {
                throw new IllegalStateException("Timer setup did not enable INT4 or restore CSR");
            }
            record(init, 0xd2);
            // Leave progress counters uninitialized until the countdown
            // ends. An early watchdog read must fail, not see invented zeros.
            state.setInt(toAddr(TIMER + 0x44), 0x50703);
            for (int i = 1; i <= 10; i++) {
                var cpu = new PeripheralCpu(state);
                runHandler(tick, trial, cpu);
                record(cpu, early && i == 3 ? 0xf0 : 0xd2);
            }
            // Cross independently moving/stationary channel 0 and 1 counts with
            // all four pending masks. Preserve the handler's previous counts.
            int rx = 0, tx = 0;
            for (int stalled = 0; stalled < 4; stalled++) {
                for (int pending = 0; pending < 4; pending++) {
                    if ((stalled & 1) == 0) rx += 3;
                    if ((stalled & 2) == 0) tx += 5;
                    state.setInt(toAddr(EDMA_COUNTS), rx);
                    state.setInt(toAddr(EDMA_COUNTS + 4), tx);
                    state.setInt(toAddr(0x01c02268), 0x80 | pending);
                    state.setInt(toAddr(0x01c00308), 0x40);
                    var cpu = new PeripheralCpu(state);
                    runHandler(tick, trial, cpu);
                    record(cpu, 0);
                }
            }
        }
    }

    private static final int SPI_INIT = 0x1181306c, INT7 = 0x11812e20, SPI = 0x01f0e000;
    private static final int AVERAGE = 0x11812f6c, SPI_RING = 0x11833348, SPI_STATE = 0x11835e5c;
    private static final int SCOPE = 0x118329d2, SAMPLE_READY = SPI_STATE + 16;

    private C6000PipelineCompiler.Result compileSpiInit() throws Exception {
        var body = new AddressSet(toAddr(SPI_INIT), toAddr(0x1181312f));
        body.add(toAddr(0x11815a20), toAddr(0x11815b7f)); // PSC module transition
        body.add(toAddr(0x11817280), toAddr(0x118172ab)); // Pin mux
        body.add(toAddr(0x11815cc8), toAddr(0x11815d1f)); // Event mapping
        body.add(toAddr(0x11815d38), toAddr(0x11815d5f)); // CPU interrupt enable
        return compileRoutine(SPI_INIT, body);
    }

    private record SpiSchedules(Handler entry, Handler average) {}

    private SpiSchedules compileSpi() throws Exception {
        // The compiler explores a short loop count that collides with a
        // post-loop instruction. Split after the conditional branch's five
        // idle cycles. On fallthrough B0 is already 7: replay just that load
        // without its predicate to let the compiler prove the loop bound.
        var exits = Set.of(0x11813050L);
        var at = toAddr(AVERAGE);
        var load = at.subtract(4);
        var memory = currentProgram.getMemory();
        int original = memory.getInt(at), predicated = memory.getInt(load);
        var tail = new AddressSet(load, toAddr(0x11812fcb));
        tail.add(toAddr(0x11812fd8), toAddr(0x1181306b));
        var body = new AddressSet(toAddr(INT7), at.add(3));
        body.add(toAddr(0x11812fcc), toAddr(0x1181306b));
        body.add(toAddr(0x1180e08c), toAddr(0x1180e09f)); // Scope check
        body.add(toAddr(0x11815d20), toAddr(0x11815d37)); // Event clear
        C6000PacketContext.prime(currentProgram, body, monitor);
        var decoder = new ghidra.app.util.PseudoDisassembler(currentProgram);
        if (!decoder.disassemble(load).toString().equals("[B0]MVK.L2 0x7,B0")) {
            throw new IllegalStateException("Unexpected INT7 loop setup");
        }
        try {
            memory.setInt(load, predicated & 0x0fffffff);
            var average = compileHandler((int)load.getOffset(), tail, exits);
            memory.setInt(load, predicated);
            // Close the entry graph with a return we never execute.
            memory.setInt(at, (1 << 23) | (3 << 18) | (5 << 13) | 0x362);
            return new SpiSchedules(compileHandler(INT7, body, exits), average);
        } finally {
            memory.setInt(load, predicated);
            memory.setInt(at, original);
        }
    }

    private class SpiTrial {
        private final CommandTrial parser;
        private final BytesPcodeExecutorState state;
        private final SpiSchedules spi;
        private final ByteArrayOutputStream result;

        SpiTrial(CommandTrial parser, SpiSchedules spi, ByteArrayOutputStream result) {
            this.parser = parser;
            this.state = parser.state;
            this.spi = spi;
            this.result = result;
        }

        private void record(PeripheralCpu cpu, boolean poll) throws Exception {
            cpu.record(result);
            result.write(state.inspectConcrete(toAddr(SPI_STATE), 18));
            result.write(state.inspectConcrete(toAddr(SPI_RING), 64));
            if (poll) {
                // Keep the producer's ready flag, but hold the separate AGC
                // inputs fixed and take the meter reading outside scope mode.
                state.setShort(toAddr(SCOPE), (short)0);
                state.setInt(currentProgram.getRegister("CSR").getAddress(), 1);
                parser.meters.poll(0xa1);
            }
        }

        private void sample(int vector, int word, boolean scope, boolean poll) throws Exception {
            state.setInt(toAddr(SPI + 0x64), vector);
            state.setInt(toAddr(SPI + 0x40), word);
            state.setShort(toAddr(SCOPE), (short)(scope ? 0x8000 : 0));
            var cpu = new PeripheralCpu(state);
            runHandler(spi.entry(), state, parser.writes, cpu, spi.average());
            record(cpu, poll);
        }

        void run(C6000PipelineCompiler.Result setup, int seed, boolean full) throws Exception {
            var ier = currentProgram.getRegister("IER").getAddress();
            var csr = currentProgram.getRegister("CSR").getAddress();
            state.setInt(ier, 0x50);
            state.setInt(csr, 1);
            state.setInt(currentProgram.getRegister("IFR").getAddress(), 0xf0);
            state.setInt(toAddr(0x01e27128), 0); // PSC idle
            state.setInt(toAddr(0x01e27828), 3); // Module enabled
            state.setInt(toAddr(0x01c14134), seed);
            state.setInt(toAddr(0x01800104), 0xc2345619);
            state.setInt(toAddr(SPI_STATE), 0xabcdef);
            state.setShort(toAddr(SPI_STATE + 4), (short)14);
            state.setShort(toAddr(SPI_STATE + 6), (short)(seed == 0 ? 0 : 1));
            state.setInt(toAddr(SPI_STATE + 8), 0x33445566);
            state.setInt(toAddr(SPI_STATE + 12), Float.floatToRawIntBits(17));
            state.setShort(toAddr(SAMPLE_READY), (short)1);
            for (int i = 0; i < 16; i++) state.setInt(toAddr(SPI_RING + 4 * i), 100 + i);
            var cpu = new PeripheralCpu(state);
            runRoutine(setup, state, cpu, 0);
            if (state.inspectInt(ier) != 0xd0 || state.inspectInt(csr) != 1) {
                throw new IllegalStateException("SPI setup did not enable INT7 or restore CSR");
            }
            parser.meters.prepare();
            parser.meters.receiveInputs(seed);
            record(cpu, true);
            for (int v = 0; v < 256; v++) sample(v, 0x1000 + v, true, false);
            sample(0x10024, 1, false, false); // Compare more than the low byte.
            for (int n = 1; n <= 20003; n++) {
                // Short check: skip whole ring revolutions, then replace every
                // slot before the next transition. Full mode never seeds a count.
                if (!full && (n == 1 || n == 10002)) {
                    state.setShort(toAddr(SPI_STATE + 8), (short)9984);
                    n += 9984;
                }
                sample(0x24 | (n & 1), (73 * n + 3) & 0x7fff, false,
                    n == 10000 || n == 10001 || n == 20002);
            }
            sample(0x24, 0x89abcdef, true, true);
            sample(0x25, 0x80001249, false, true);
        }
    }

    private static final int GPIO_INIT = 0x11816860, CODEC_INIT = 0x11812a0c;
    private static final int DELAY = 0x11812780, SPINS = 0x11835ed8, CODEC_TABLE = 0x1181eb04;

    private static final int AUDIO_PIPELINE_INIT = 0x11804800, AUDIO_FFT_CALL = 0x118049e8;
    private static final int AUDIO_FFT_CLEAR = 0x11817040, AUDIO_CLEAR = 0x11825c78, AUDIO_CLEAR_SIZE = 40;
    private static final int AUDIO_INIT_GUARD = 8;

    private C6000PipelineCompiler.Result compileAudioPipelineInit() throws Exception {
        var call = toAddr(AUDIO_FFT_CALL);
        var companion = call.add(4);
        var body = new AddressSet(toAddr(AUDIO_PIPELINE_INIT), companion.add(3));
        C6000PacketContext.prime(currentProgram, body, monitor);
        var memory = currentProgram.getMemory();
        var decoder = new ghidra.app.util.PseudoDisassembler(currentProgram);
        var op = decoder.disassemble(call);
        var parallel = decoder.disassemble(companion);
        var callerHeader = toAddr((AUDIO_FFT_CALL & ~31) + 28);
        // In an ordinary fetch packet the low bits delimit the two-word execute packet.
        if (op == null || op.getLength() != 4 || !op.getMnemonicString().equals("CALLP.S2") ||
                !toAddr(AUDIO_FFT_CLEAR).equals(op.getAddress(0)) || parallel == null || parallel.getLength() != 4 ||
                memory.getInt(callerHeader) >>> 28 == 14 || (memory.getInt(call.subtract(4)) & 1) != 0 ||
                (memory.getInt(call) & 1) != 1 || (memory.getInt(companion) & 1) != 0) {
            throw new IllegalStateException("Unexpected audio initializer compile boundary");
        }
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(MEMSET), toAddr(0x1181684f));
        var end = toAddr(AUDIO_FFT_CLEAR);
        var header = end.add(28);
        int saved = memory.getInt(end), savedHeader = memory.getInt(header);
        // Close the graph in the disposable import, without changing the caller.
        // Execution stops well before the FFT CALLP or this scheduling-only loop.
        try {
            if (savedHeader >>> 28 == 14) memory.setInt(header, 0);
            memory.setInt(end, (5 << 13) | 0x120);
            body.add(end, end.add(3));
            // The loop-counter suffix proof decodes past the FFT CALLP, but the schedule
            // follows the call into the non-returning loop instead of issuing these packets.
            var decoded = new AddressSet(body);
            decoded.add(companion.add(4), toAddr(0x11804a53));
            return compileRoutine(AUDIO_PIPELINE_INIT, body, decoded);
        } finally {
            memory.setInt(end, saved);
            memory.setInt(header, savedHeader);
        }
    }

    private class AudioPipelineInitTrial extends InputCpu {
        final BytesPcodeExecutorState ram;
        final ByteArrayOutputStream result;
        int saveLink, clearLink, stackStores, clearStores, callerCycles;
        boolean saved, resumed;

        AudioPipelineInitTrial(BytesPcodeExecutorState ram, int seed, ByteArrayOutputStream result) {
            super(ram);
            this.ram = ram;
            this.result = result;
            poison(AUDIO_CLEAR - AUDIO_INIT_GUARD, AUDIO_CLEAR_SIZE + 2 * AUDIO_INIT_GUARD, seed);
            poison(SP - 56 - AUDIO_INIT_GUARD, 60 + 2 * AUDIO_INIT_GUARD, seed);
        }

        void poison(int address, int size, int seed) {
            byte[] data = new byte[size];
            for (int i = 0; i < size; i++) data[i] = (byte)(0x80 | ((address + i) ^ seed));
            ram.setVar(toAddr(address), size, false, data);
        }

        int get(String name) {
            return ram.inspectInt(currentProgram.getRegister(name).getAddress());
        }

        void words(int... values) {
            for (int value : values) {
                for (int shift = 0; shift < 32; shift += 8) result.write(value >>> shift);
            }
        }

        void snapshot() {
            result.writeBytes(ram.inspectConcrete(toAddr(AUDIO_CLEAR - AUDIO_INIT_GUARD),
                AUDIO_CLEAR_SIZE + 2 * AUDIO_INIT_GUARD));
        }

        @Override
        protected void beforeLoad(PcodeOp op, AddressSpace space, byte[] off, int size) {
            throw new IllegalStateException("Unexpected audio initializer read");
        }

        @Override
        protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            long address = arithmetic.toLong(off, Purpose.STORE);
            if (saveLink != 0 && clearLink == 0 && stackStores < 7 &&
                    address == SP - 8 * stackStores && size == (stackStores == 0 ? 4 : 8)) {
                stackStores++;
                return;
            }
            if (clearLink == 0 || address < AUDIO_CLEAR || address + size > AUDIO_CLEAR + AUDIO_CLEAR_SIZE) {
                throw new IllegalStateException("Out-of-window audio initializer store");
            }
            clearStores++;
            super.afterStore(op, space, off, size, data);
        }

        boolean inCaller(int pc) { return pc >= AUDIO_PIPELINE_INIT && pc < AUDIO_FFT_CALL; }

        void execute(C6000PipelineCompiler.Result run) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            for (int i = 0; !frame.isFinished() && i < 10000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == SAVE) {
                    if (saveLink != 0) throw new IllegalStateException("Repeated audio initializer save");
                    saveLink = get("A3");
                    if (!inCaller(saveLink) || saveLink == AUDIO_PIPELINE_INIT ||
                            get("B3") != RETURN || get("B15") != SP) {
                        throw new IllegalStateException("Bad audio initializer save entry");
                    }
                    words(pc, saveLink, get("B3"), get("B15"));
                } else if (saveLink != 0 && !saved && inCaller(pc)) {
                    if (pc != saveLink || get("B15") != SP - 56) {
                        throw new IllegalStateException("Bad audio initializer save continuation");
                    }
                    saved = true;
                }
                if (pc == MEMSET) {
                    if (clearLink != 0) throw new IllegalStateException("Repeated audio initializer clear");
                    clearLink = get("B3");
                    if (!saved || stackStores != 7 || !inCaller(clearLink) || clearLink <= saveLink ||
                            ram.inspectInt(toAddr(SP - 44)) != RETURN || get("B15") != SP - 56 ||
                            get("A4") != AUDIO_CLEAR || get("B4") != 0 || get("A6") != AUDIO_CLEAR_SIZE) {
                        throw new IllegalStateException("Bad audio initializer clear entry");
                    }
                    words(pc, clearLink, get("B15"), get("A4"), get("B4"), get("A6"));
                    snapshot();
                } else if (clearLink != 0 && inCaller(pc)) {
                    // Only actual caller cycles after the linked helper ran count here.
                    // CALLP idles can carry the same address before the helper enters.
                    if (!resumed) {
                        if (pc != clearLink || get("B3") != clearLink || get("B15") != SP - 56) {
                            throw new IllegalStateException("Bad audio initializer clear continuation");
                        }
                        resumed = true;
                        words(pc, get("A4"), clearStores);
                        snapshot();
                    }
                    if (callerCycles++ == 2) {
                        if (pc <= clearLink || get("B14") != 0x11835d28 || get("B15") != SP - 56) {
                            throw new IllegalStateException("Bad audio initializer retirement frontier");
                        }
                        words(pc, get("B15"), clearStores);
                        snapshot();
                        result.writeBytes(ram.inspectConcrete(toAddr(SP - 56 - AUDIO_INIT_GUARD), AUDIO_INIT_GUARD));
                        result.writeBytes(ram.inspectConcrete(toAddr(SP + 4), AUDIO_INIT_GUARD));
                        events.writeTo(result);
                        return;
                    }
                }
                if (pc != -1 && !inCaller(pc) && !(pc >= SAVE && pc < SAVE + 20) &&
                        !(pc >= MEMSET && pc < 0x11816850)) {
                    throw new IllegalStateException("Past audio initializer execution window");
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing audio initializer post-clear frontier");
        }
    }

    private byte[] audioPipelineInit() throws Exception {
        var run = compileAudioPipelineInit();
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            new AudioPipelineInitTrial(initialState(seed, new AddressSet()), seed, result).execute(run);
        }
        return result.toByteArray();
    }

    private static final int AUDIO_SETUP = 0x1180f868, PARAM_RETURN = 0x11804da0;
    private static final int INT5 = 0x11803b98, SWITCH_CALL = 0x11803d20;
    private static final int EDMA = 0x01c00000, TX_SRC = EDMA + 0x4024, RX_DST = EDMA + 0x400c;

    private C6000PipelineCompiler.Result compileDma(boolean setup) throws Exception {
        int entry = setup ? AUDIO_SETUP : INT5;
        int at = setup ? PARAM_RETURN : SWITCH_CALL;
        int end = at + (setup ? 20 : 8);
        var body = new AddressSet(toAddr(entry), toAddr(setup ? 0x1180f9bf : end + 3));
        if (setup) {
            body.add(toAddr(0x11804e64), toAddr(0x11804f53)); // Request channel
            body.add(toAddr(0x11804d48), toAddr(end + 3)); // Set PaRAM
        }
        C6000PacketContext.prime(currentProgram, body, monitor);
        var decoder = new ghidra.app.util.PseudoDisassembler(currentProgram);
        var original = decoder.disassemble(toAddr(at));
        String expected = setup ? "BNOP.S2 B3,0x5" : "CALLP.S2 0x11803a80,B3";
        if (original.getLength() != 4 || !original.toString().equals(expected)) {
            throw new IllegalStateException("Unexpected EDMA schedule boundary");
        }
        // Both boundaries start a fresh fetch packet. Only in the disposable import:
        // delay the PaRAM copy's return five cycles so the SPLOOP can drain, or
        // stop INT5 before its first call after two idle cycles retire the last
        // pointer store. The backward branch closing that graph is never issued.
        var memory = currentProgram.getMemory();
        var saved = new byte[32];
        if (memory.getBytes(toAddr(at), saved) != saved.length) throw new IllegalStateException();
        int branch = setup ? memory.getInt(toAddr(at)) : (5 << 13) | 0x120;
        if ((branch & 1) != 0) throw new IllegalStateException("Parallel PaRAM return");
        try {
            memory.setBytes(toAddr(at), new byte[32]);
            memory.setInt(toAddr(end), branch);
            return compileRoutine(entry, body);
        } finally {
            memory.setBytes(toAddr(at), saved);
        }
    }

    private void dmaPrefix(C6000PipelineCompiler.Result prefix, BytesPcodeExecutorState state,
            int pending, int count, int toggle, ByteArrayOutputStream result) throws Exception {
        state.setInt(toAddr(EDMA + 0x2268), pending);
        state.setInt(toAddr(EDMA_COUNTS + 4), count);
        state.setInt(toAddr(WATCH + 16), toggle);
        var cpu = new PeripheralCpu(state) {
            @Override
            protected int stackDepth() { return 256; }

            @Override
            protected boolean traceLoad(int address) {
                return address == EDMA_COUNTS + 4 || address == WATCH + 16 || super.traceLoad(address);
            }
        };
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(prefix.code()), library.getSymbols(cpu.getLanguage()));
        for (int i = 0; !frame.isFinished() && i < 10000; i++) {
            if (prefix.cycleStarts().getOrDefault(frame.index(), -1L) == SWITCH_CALL + 8) {
                cpu.record(result);
                return;
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("Did not reach INT5 switch boundary");
    }

    private void executeDma(C6000PipelineCompiler.Result setup, C6000PipelineCompiler.Result prefix,
            int seed, ByteArrayOutputStream result) throws Exception {
        var state = initialState(seed, new AddressSet());
        for (int offset : new int[]{0x240, 0x348, 0x2260, 0x4000, 0x4020}) {
            state.setInt(toAddr(EDMA + offset), seed);
        }
        loadDmaTemplates(state);
        var cpu = new PeripheralCpu(state);
        runRoutine(setup, state, cpu, 0);
        cpu.events.writeTo(result);
        // First use the live SRC/DST left by setup, without any DMA advancement.
        dmaPrefix(prefix, state, 1, 0, seed, result);
        for (int pending : new int[]{0, -2}) {
            dmaPrefix(prefix, initialState(seed, new AddressSet()), pending, 100, seed, result);
        }
        for (int pending : new int[]{1, -1}) {
            for (int src : new int[]{0, 0x11825ca0, 0x11825d9f, 0x11825da0, 0x11825da1, -1}) {
                for (int dst : new int[]{0, 0x118260a0, 0x1182629f, 0x118262a0, 0x118262a1, -1}) {
                    for (int count : new int[]{0, 99, 100, -2, -1}) {
                        state = initialState(seed, new AddressSet());
                        state.setInt(toAddr(TX_SRC), src);
                        state.setInt(toAddr(RX_DST), dst);
                        dmaPrefix(prefix, state, pending, count, seed, result);
                    }
                }
            }
        }
    }

    private void loadDmaTemplates(BytesPcodeExecutorState state) throws Exception {
        for (int p = 0x1181ea98; p < 0x1181ead8; p += 4) {
            state.setInt(toAddr(p), currentProgram.getMemory().getInt(toAddr(p)));
        }
    }

    private static final int INPUT = 0x11803d24, END_INPUT = 0x11803f80, SYNC = 0x11825c88;
    private static final int MUTE = SYNC + 22, GPIO_INPUT = 0x01e26020;

    private C6000PipelineCompiler.Result compileInput() throws Exception {
        // Straight after the mode switch call through the RX progress update
        // and TX-active read. Do not run the subsequent RX/TX dispatch.
        var body = new AddressSet(toAddr(INPUT), toAddr(END_INPUT + 3));
        body.add(toAddr(DOWN), toAddr(0x1180c23f));
        var memory = currentProgram.getMemory();
        var end = toAddr(END_INPUT);
        int saved = memory.getInt(end), header = memory.getInt(end.add(28));
        try {
            memory.setInt(end.add(28), 0);
            memory.setInt(end, (5 << 13) | 0x120);
            return compileRoutine(INPUT, body);
        } finally {
            memory.setInt(end, saved);
            memory.setInt(end.add(28), header);
        }
    }

    private static class InputCpu extends PcodeExecutor<byte[]> {
        final ByteArrayOutputStream events = new ByteArrayOutputStream();

        InputCpu(BytesPcodeExecutorState state) {
            super(state, Reason.EXECUTE_READ);
        }

        private void access(byte[] off, int size, byte[] data, boolean store) {
            int address = (int)arithmetic.toLong(off, store ? Purpose.STORE : Purpose.LOAD);
            int tag = store ? address | Integer.MIN_VALUE : address;
            for (int i = 0; i < 4; i++) events.write(tag >>> (8 * i));
            events.write(size);
            events.writeBytes(data);
        }

        @Override
        protected void afterLoad(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            access(off, size, data, false);
        }

        @Override
        protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            access(off, size, data, true);
        }
    }

    // Half-open, with guards around state + coefficients + biquad history,
    // the separate history ring, command slots and five near-data words.
    private static final int[][] NB_WINDOWS = {{0x118303d0, 0x11830f70}, {0x11831de0, 0x11832010},
        {0x118320e8, 0x118320f8}, {0x11835e04, 0x11835e28}};

    private class NbTrial {
        final int seed;
        final BytesPcodeExecutorState state;
        final ByteArrayOutputStream result;

        NbTrial(int seed, ByteArrayOutputStream result) throws Exception {
            this.seed = seed;
            this.result = result;
            state = initialState(seed, new AddressSet());
            guard(NB_WINDOWS);
            for (var table : new int[][]{{0x1181ead8, 0x1181eb04}, {0x1181eb28, 0x1181eb58}}) {
                for (int p = table[0]; p < table[1]; p += 4) {
                    state.setInt(toAddr(p), currentProgram.getMemory().getInt(toAddr(p)));
                }
            }
        }

        void guard(int[][] windows) {
            for (var window : windows) {
                byte[] guard = new byte[window[1] - window[0]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | (seed ^ (window[0] + i)));
                state.setVar(toAddr(window[0]), guard.length, false, guard);
            }
        }

        void snapshot(ByteArrayOutputStream out, int[][] windows) {
            for (var window : windows) {
                out.writeBytes(state.inspectConcrete(toAddr(window[0]), window[1] - window[0]));
            }
        }

        void update(C6000PipelineCompiler.Result run, int config, int level) throws Exception {
            state.setShort(toAddr(BANK + 2 * 0x71), (short)config);
            state.setShort(toAddr(BANK + 2 * 0x72), (short)level);
            call(run);
        }

        void call(C6000PipelineCompiler.Result run) throws Exception {
            // Keep RAM, not caller registers. The longer clears exceed runRoutine's
            // bound and the leaves can reuse B3 after saving the incoming link.
            initializeRegisters(seed, state);
            var cpu = new InputCpu(state);
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
            for (int step = 0; !frame.isFinished() && step < 160000; step++) {
                if (run.cycleStarts().getOrDefault(frame.index(), -1L) == C6000PipelineCompiler.POST_RETURN_IDLE_PC) {
                    cpu.events.write(0); // Mark each idle advance before its stores retire.
                }
                cpu.step(frame, library);
            }
            if (!frame.isBranch() || state.inspectInt(cpu.getLanguage().getProgramCounter().getAddress()) != RETURN ||
                    state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
                throw new IllegalStateException("Incomplete NB leaf or bad return");
            }
            snapshot(cpu.events, NB_WINDOWS);
            emitLeaf(cpu.events);
        }

        void emitLeaf(ByteArrayOutputStream events) throws Exception {
            events.writeTo(result);
        }
    }

    private byte[] nbSetup(C6000PipelineCompiler.Result update) throws Exception {
        var history = compileLeaf(0x11808ba0, 0x11808c20);
        var init = compileLeaf(0x11808a34, 0x11808ba0);
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            var trial = new NbTrial(seed, result);
            trial.call(init);
            trial.call(init);
            for (var words : new int[][]{{0, 5}, {0, 0x1005}, {0, 0x1005}, {0x1021, 5},
                    {0x1021, 5}, {0x1021, 0x1005}, {0, 5}, {0, 5}}) {
                trial.update(update, words[0], words[1]);
            }
            for (int level = 0; level < 16; level++) trial.update(update, 0, level);
            for (int width = 0; width < 4; width++) {
                for (int depth = 0; depth < 4; depth++) trial.update(update, 0x1000 | width << 4 | depth, 10);
            }
            for (int config : new int[]{0x7fff, 0x8000, 0xffff}) {
                for (int pass = 0; pass < 2; pass++) trial.update(update, config, config == 0xffff ? 0xffff : 10);
            }

            // Independently dirty working buffers. Force equal raw words even
            // for a level cache value that ordinary updates cannot leave behind.
            var dirty = new NbTrial(seed, result);
            dirty.state.setShort(toAddr(0x118303d8), (short)0x1012);
            dirty.state.setShort(toAddr(0x118303de), (short)0x8005);
            dirty.update(update, 0x1012, 0x8005);
            dirty.update(update, 0x1012, 5);
            dirty.update(update, 0, 5);
            dirty.update(update, 0x0012, 0x1005);
            dirty.update(update, 0x1012, 5);
            dirty.update(update, 0x10de, 5);
            dirty.call(history);
            dirty.call(history);
            dirty.call(init);
        }
        return result.toByteArray();
    }

    private static final int NB_BLOCK = 0x118264a0;
    private static final int[][] NB_SAMPLE_WINDOWS = {{NB_BLOCK - 8, NB_BLOCK + 136},
        {SP - 160, SP + 8}, {0x11832068, 0x11832078}};

    private class NbSampleTrial extends NbTrial {
        final C6000PipelineCompiler.Result run;

        NbSampleTrial(int seed, ByteArrayOutputStream result, C6000PipelineCompiler.Result run) throws Exception {
            super(seed, result);
            this.run = run;
            loadCoefficients(state, 0x11830f08, 12, 0x1181a878);
            loadCoefficients(state, 0x11830f18, 8, 0x1181a890);
            state.setInt(toAddr(0x11830d3c), 0); // Previous short power survives configuration changes.
        }

        @Override
        void emitLeaf(ByteArrayOutputStream events) throws Exception {
            // Only preparatory updates are isolated leaves here. Keep linked blocks verbatim.
            result.writeBytes(MessageDigest.getInstance("SHA-256").digest(events.toByteArray()));
        }

        void block(int config, int level, int mode, int impulse) throws Exception {
            guard(NB_SAMPLE_WINDOWS);
            initAudioFloat(initializeRegisters(seed, state));
            state.setInt(currentProgram.getRegister("A4").getAddress(), NB_BLOCK);
            state.setShort(toAddr(BANK + 2 * 0x31), (short)mode);
            state.setShort(toAddr(BANK + 2 * 0x71), (short)config);
            state.setShort(toAddr(BANK + 2 * 0x72), (short)level);
            for (int i = 0; i < 32; i++) {
                state.setInt(toAddr(NB_BLOCK + 4 * i), Float.floatToRawIntBits(i == impulse ? 1 : 0));
            }
            var cpu = new FrameTrial(state, 0x32);
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
            int resume = 0, delay = 0;
            boolean filtered = false;
            for (int step = 0; !frame.isFinished() && step < 2200000; step++) {
                long cycle = run.cycleStarts().getOrDefault(frame.index(), -1L);
                int pc = (int)cycle;
                if (resume != 0) {
                    // The update's own return delay can carry the process entry PC.
                    if (pc == resume) {
                        cpu.boundary(pc, "B15");
                        resume = 0;
                    }
                } else if (pc == 0x11808308 || pc == SECTION || pc == 0x11808500) {
                    if (delay != 5) throw new IllegalStateException("Bad NB call delay");
                    resume = state.inspectInt(currentProgram.getRegister("B3").getAddress());
                    delay = 0;
                    if (pc == SECTION) {
                        filtered = true;
                        cpu.boundary(pc, "B3", "B15", "A4", "B4", "A6", "B6", "A8", "B8");
                    } else if (pc == 0x11808500) {
                        cpu.boundary(pc, "B3", "B15", "A4", "B4", "A6");
                    } else {
                        cpu.boundary(pc, "B3", "B15");
                    }
                } else if (pc == 0x118088b4 && !filtered) {
                    cpu.boundary(pc, "B15"); // Bypass directly to the epilogue.
                } else if (pc == 0x11808870 || pc == 0x118088aa || pc == 0x118088b4) {
                    delay++;
                } else if (cycle == C6000PipelineCompiler.POST_RETURN_IDLE_PC) {
                    cpu.events.write(0);
                }
                cpu.step(frame, library);
            }
            if (!frame.isBranch() || resume != 0 || delay != 0 ||
                    state.inspectInt(cpu.getLanguage().getProgramCounter().getAddress()) != RETURN) {
                throw new IllegalStateException("Incomplete NB runner");
            }
            cpu.boundary(RETURN, "B3", "B15", "A10", "A11", "B13");
            cpu.events.writeTo(result);
            snapshot(result, NB_WINDOWS);
            snapshot(result, NB_SAMPLE_WINDOWS);
        }

        void primeRings(int head) {
            state.setShort(toAddr(0x11830b6c), (short)479);
            state.setShort(toAddr(0x11830b70), (short)479);
            state.setInt(toAddr(0x11830b74), Float.floatToRawIntBits(15));
            state.setInt(toAddr(0x11830b78), Float.floatToRawIntBits(0.125f));
            state.setInt(toAddr(0x11830d3c), Float.floatToRawIntBits(0.25f));
            state.setInt(toAddr(0x11830b7c + 20), Float.floatToRawIntBits(0.0625f));
            for (int i = 0; i < 480; i++) {
                state.setInt(toAddr(0x118303ec + 4 * i), Float.floatToRawIntBits((i + 1) / 512f));
            }
            for (int i = 0; i < 110; i++) {
                state.setInt(toAddr(0x11830d44 + 4 * i), Float.floatToRawIntBits(-(i + 1) / 128f));
            }
            state.setShort(toAddr(0x11830efc), (short)head);
        }
    }

    private byte[] nbSamples(C6000PipelineCompiler.Result update) throws Exception {
        // One schedule, no stubs or drains between the runner and its three callees.
        var body = new AddressSet(toAddr(0x11808308), toAddr(0x118088c3));
        body.add(toAddr(SECTION), toAddr(0x11811be3));
        var run = compileLeaf(0x11808860, body);
        var result = new ByteArrayOutputStream();
        var cold = new NbSampleTrial(0, result, run);
        // Private report prefix: both .cinit records, levels 5/7/10 and three settings
        // each for scale, depth, delay length and width, without alignment padding.
        cold.snapshot(result, new int[][]{{0x11830f08, 0x11830f14}, {0x11830f18, 0x11830f20},
            {0x1181eaec, 0x1181eaf0}, {0x1181eaf4, 0x1181eaf8}, {0x1181eb00, 0x1181eb04},
            {0x1181eb28, 0x1181eb34}, {0x1181eb38, 0x1181eb44},
            {0x1181eb48, 0x1181eb4e}, {0x1181eb50, 0x1181eb56}});
        cold.block(0, 0x1005, 0, 26);
        cold.block(1, 5, 0, -1);
        cold.block(1, 0x1005, 0, 26);
        cold.block(1, 5, 0, -1);
        cold.block(0, 5, 0, 26);
        cold.block(0x1001, 5, 0, -1);

        for (var words : new int[][]{{0x1001, 0x1005, 0}, {0x1001, 0x100a, 0}, {0x1000, 0x100a, 0},
                {0x1001, 0x100a, 5}, {0x1001, 0x100a, 0x105}, {0x1002, 0x100a, 0},
                {0x1011, 0x100a, 0}, {0x1021, 0x100a, 0}}) {
            var trial = new NbSampleTrial(0x5a5a5a5a, result, run);
            trial.update(update, words[0], words[1]);
            trial.primeRings(words[0] == 0x1021 ? 109 : 0);
            trial.block(words[0], words[1], words[2], 6);
        }
        var carry = new NbSampleTrial(0x5a5a5a5a, result, run);
        carry.update(update, 0x1001, 0x100a);
        carry.primeRings(0);
        carry.block(0x1001, 0x100a, 5, 24);
        carry.block(0x1001, 0x100a, 0, -1);

        // Seed the first filtered sample through the actual biquad's saved state.
        for (boolean reference : new boolean[]{true, false}) {
            for (int delta : new int[]{-1, 0, 1}) {
                var edge = new NbSampleTrial(0x5a5a5a5a, result, run);
                edge.update(update, 0x1001, 0x1007);
                edge.state.setInt(toAddr(0x11830f28), Float.floatToRawIntBits(reference ? 1 : 1.25f));
                if (reference) {
                    edge.state.setInt(toAddr(0x11830b78), 0x3d2b7a66 + delta);
                    edge.state.setInt(toAddr(0x11830d3c), Float.floatToRawIntBits(0.4f));
                } else {
                    edge.state.setShort(toAddr(0x11830b70), (short)480);
                    edge.state.setInt(toAddr(0x11830b74), Float.floatToRawIntBits(15));
                    edge.state.setInt(toAddr(0x11830b78), Float.floatToRawIntBits(0.125f));
                    edge.state.setInt(toAddr(0x11830d3c), Float.floatToRawIntBits(0.625f) + delta);
                }
                edge.state.setInt(toAddr(0x11830d44), Float.floatToRawIntBits(-0.5f));
                edge.block(0x1001, 0x1007, 0, -1);
            }
        }
        return result.toByteArray();
    }

    private static final int AGC = 0x11832fa8, AGC_UPDATE = 0x11807a48, AGC_STOP = 0x11807b58;
    private static final int POW10 = 0x118151ac;
    // Guard the state, the near-data copy and PWM halfwords, and the SPI1 mean.
    private static final int[][] AGC_WINDOWS = {{AGC - 4, 0x90}, {0x11835d88, 16}, {0x11835e64, 12}};

    private C6000PipelineCompiler.Result compileAgcUpdate() throws Exception {
        var body = new AddressSet(toAddr(AGC_UPDATE), toAddr(AGC_STOP + 7));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        // Include the compact header. Stop before issuing this graph-closing loop.
        var memory = currentProgram.getMemory();
        var at = toAddr(AGC_STOP);
        int saved = memory.getInt(at);
        try {
            memory.setInt(at, (5 << 13) | 0x120);
            return compileDispatch(AGC_UPDATE, body, Set.of(POW10));
        } finally {
            memory.setInt(at, saved);
        }
    }

    private BytesPcodeExecutorState agcState(int seed, BytesPcodeExecutorState previous) {
        // An update prefix has no epilogue. Carry only the guarded RAM into
        // the next isolated entry, never a partial stack frame or registers.
        var state = initialState(seed, new AddressSet());
        initAudioFloat(state);
        for (var window : AGC_WINDOWS) {
            var start = toAddr(window[0]);
            if (previous != null) {
                state.setVar(start, window[1], false, previous.inspectConcrete(start, window[1]));
            } else {
                int fill = seed == 0 ? 0xa5a5a5a5 : 0x5a5a5a5a;
                for (int a = window[0]; a < window[0] + window[1]; a += 4) state.setInt(toAddr(a), fill ^ a);
            }
        }
        return state;
    }

    private void agcResult(BytesPcodeExecutorState state, InputCpu cpu, ByteArrayOutputStream result)
            throws Exception {
        cpu.events.writeTo(result);
        for (var window : AGC_WINDOWS) result.writeBytes(state.inspectConcrete(toAddr(window[0]), window[1]));
    }

    private void agcUpdate(C6000PipelineCompiler.Result run, BytesPcodeExecutorState state,
            int[] words, ByteArrayOutputStream result) throws Exception {
        for (int i = 0; i < 3; i++) state.setShort(toAddr(BANK + 2 * (0x3c + i)), (short)words[i]);
        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        var comparisons = new ByteArrayOutputStream();
        int compareCycles = 0;
        var link = currentProgram.getRegister("B3").getAddress();
        var arg = currentProgram.getRegister("A4").getAddress();
        for (int step = 0; !frame.isFinished() && step < 10000; step++) {
            int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (pc == 0x11807a68 || pc == 0x11807aa0 || pc == 0x11807af2) {
                // Each PC spans two idle cycles and the comparison itself.
                // Observe both extended operands, not just the equality branch.
                if (++compareCycles % 3 == 0) {
                    for (var reg : List.of("A0", pc == 0x11807aa0 ? "A1" : "B0")) {
                        comparisons.writeBytes(state.inspectConcrete(currentProgram.getRegister(reg).getAddress(), 4));
                    }
                }
            } else if (pc == POW10) {
                int resume = state.inspectInt(link);
                boolean atten = resume == 0x11807ad4;
                int delta = atten ? words[1] - 255 : 255 - words[2];
                if ((!atten && resume != 0x11807b2c) ||
                        state.inspectInt(arg) != Float.floatToRawIntBits(delta * 0.025f)) {
                    throw new IllegalStateException("Unexpected AGC power argument or link");
                }
                cpu.events.writeBytes(state.inspectConcrete(link, 4));
                cpu.events.writeBytes(state.inspectConcrete(arg, 4));
                // Distinct supplied results, not a model of the power function.
                state.setInt(arg, Float.floatToRawIntBits(atten ? 2.0f : 4.0f));
            } else if (pc == AGC_STOP) {
                if (compareCycles != 9) throw new IllegalStateException("Missing AGC comparison");
                comparisons.writeTo(cpu.events);
                agcResult(state, cpu, result);
                return;
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("Missing AGC cache boundary");
    }

    private void agcResetPair(C6000PipelineCompiler.Result run, BytesPcodeExecutorState state,
            int fills, ByteArrayOutputStream result) throws Exception {
        for (int pass = 0; pass < 2; pass++) {
            var cpu = new InputCpu(state);
            runRoutine(run, state, cpu, fills);
            agcResult(state, cpu, result);
        }
    }

    private void executeAgc(ByteArrayOutputStream result) throws Exception {
        var init = compileInitializer(0x11808194, 0x11808220);
        var reset = compileLeaf(0x11807884, 0x118078ac);
        var update = compileAgcUpdate();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            // Test reset on dirty RAM and again on populated caches. Start
            // initialization independently so its ADC guard is nonzero too.
            agcResetPair(reset, agcState(seed, null), 0, result);
            var state = agcState(seed, null);
            agcResetPair(init, state, 1, result);
            for (int[] words : new int[][]{{999, 999, 999}, {0, 0, 0}, {1, 0, 0}, {1, 254, 0},
                    {1, 254, 256}, {1, 255, 255}, {0x7fff, 256, 254},
                    {0x8000, 0x8001, 0xffff}, {0xffff, 0xffff, 0x8000}}) {
                for (int pass = 0; pass < 2; pass++) {
                    state = agcState(seed, state);
                    agcUpdate(update, state, words, result);
                }
            }
            agcResetPair(reset, agcState(seed, state), 0, result);
        }
    }

    private static final int LOAD_B = 0x11813824, LOAD_A = 0x11813874, DUTY = 0x11814e60;
    private static final int EPWM = 0x01f02000, EPWM_START = 0x11814f36, EPWM_END = 0x11814f68;
    private static final int AGC_TAIL = 0x11807844;

    private C6000PipelineCompiler.Result compileEpwmStartup(int first, Set<Integer> targets) throws Exception {
        var body = new AddressSet(toAddr(first), toAddr(EPWM_END + 3));
        body.add(toAddr(LOAD_B), toAddr(0x118138c7));
        // Close the graph at the continuation of the second call. Preserve the
        // shared compact header and stop before issuing this temporary loop.
        var at = toAddr(EPWM_END);
        var memory = currentProgram.getMemory();
        int saved = memory.getInt(at);
        try {
            memory.setInt(at, (5 << 13) | 0x120);
            return compileDispatch(first, body, targets);
        } finally {
            memory.setInt(at, saved);
        }
    }

    private BytesPcodeExecutorState epwmState(int seed, int control) {
        var state = initialState(seed, new AddressSet());
        // Ordinary halfwords, not a peripheral model. Include both compare
        // registers and guards on either side, even when the write is refused.
        for (int i = 0; i < 6; i++) state.setShort(toAddr(EPWM + 12 + 2 * i), (short)(0xa500 + i));
        state.setShort(toAddr(EPWM + 14), (short)control);
        return state;
    }

    private void epwmResult(BytesPcodeExecutorState state, InputCpu cpu, ByteArrayOutputStream result)
            throws Exception {
        cpu.events.writeTo(result);
        result.writeBytes(state.inspectConcrete(currentProgram.getRegister("A4").getAddress(), 4));
        result.writeBytes(state.inspectConcrete(toAddr(EPWM + 12), 12));
    }

    private void epwmHelper(C6000PipelineCompiler.Result helper, int seed, int control,
            ByteArrayOutputStream result) throws Exception {
        for (int force : new int[]{0, 1, 2, 0x10000}) {
            for (int mode = 0; mode < 4; mode++) {
                for (int load : new int[]{0, 1, 2, 3, 12, 0xfffe}) {
                    var state = epwmState(seed, control);
                    state.setInt(currentProgram.getRegister("A4").getAddress(), EPWM);
                    state.setInt(currentProgram.getRegister("B4").getAddress(), 0x67899abc);
                    state.setInt(currentProgram.getRegister("A6").getAddress(), mode);
                    state.setInt(currentProgram.getRegister("B6").getAddress(), load);
                    state.setInt(currentProgram.getRegister("A8").getAddress(), force);
                    var cpu = new InputCpu(state);
                    runRoutine(helper, state, cpu, 0);
                    epwmResult(state, cpu, result);
                }
            }
        }
    }

    private void epwmCaller(int entry, C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result duty,
            BytesPcodeExecutorState state, ByteArrayOutputStream result) throws Exception {
        var link = currentProgram.getRegister("B3").getAddress();
        var stack = currentProgram.getRegister("B15").getAddress();
        if (entry == EPWM_START) state.setInt(link, EPWM_START);
        if (entry == AGC_TAIL) {
            // Supply the frame and conversion return, not the AGC computation.
            state.setInt(toAddr(SP), RETURN);
            state.setInt(stack, SP - 8);
            state.setInt(link, AGC_TAIL);
        }
        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        boolean enteredA = false, enteredB = false;
        for (int step = 0; !frame.isFinished() && step < 10000; step++) {
            int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (pc == LOAD_A || pc == LOAD_B) {
                for (String reg : List.of("A4", "B4", "A6", "B6", "A8", "B3")) {
                    cpu.events.writeBytes(state.inspectConcrete(currentProgram.getRegister(reg).getAddress(), 4));
                }
                enteredA = pc == LOAD_A;
                enteredB = pc == LOAD_B;
            }
            // The call's five idle cycles also carry the continuation PC.
            if (pc == 0x11814f4e && enteredA) {
                if (state.inspectInt(link) != pc || state.inspectInt(stack) != SP ||
                    state.inspectInt(currentProgram.getRegister("A4").getAddress()) != 1) {
                    throw new IllegalStateException("Bad ePWM A return");
                }
            }
            if (pc == EPWM_END && enteredB) {
                if (entry != EPWM_START || state.inspectInt(link) != EPWM_END || state.inspectInt(stack) != SP) {
                    throw new IllegalStateException("Bad ePWM startup continuation");
                }
                epwmResult(state, cpu, result);
                return;
            }
            if (pc == DUTY && entry == AGC_TAIL) {
                // Nested CALLP: run the stock wrapper and B helper as one separate
                // schedule on the same state, then resume through the return stub.
                cpu.events.writeBytes(state.inspectConcrete(currentProgram.getRegister("A4").getAddress(), 4));
                runRoutine(duty, state, cpu, 0, 0x1180787a, SP - 8);
            }
            cpu.step(frame, library);
        }
        if (entry == EPWM_START || !frame.isBranch() || state.inspectInt(link) != RETURN ||
            state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != RETURN ||
            state.inspectInt(stack) != SP) throw new IllegalStateException("Bad ePWM return");
        epwmResult(state, cpu, result);
    }

    private void executeEpwm(ByteArrayOutputStream result) throws Exception {
        var a = compileRoutine(LOAD_A, 0x118138c8, false);
        var b = compileRoutine(LOAD_B, LOAD_A, false);
        var body = new AddressSet(toAddr(DUTY), toAddr(0x11814e83));
        body.add(toAddr(LOAD_B), toAddr(LOAD_A - 1));
        var duty = compileRoutine(DUTY, body);
        var startup = compileEpwmStartup(EPWM_START, Set.of());
        var tail = compileDispatch(AGC_TAIL, new AddressSet(toAddr(AGC_TAIL), toAddr(0x11807883)), Set.of(DUTY));
        var arg = currentProgram.getRegister("A4").getAddress();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int control : new int[]{0, 0xa1af, 0x5a55, 0xffff}) {
                epwmHelper(a, seed, control, result);
                epwmHelper(b, seed, control, result);
                epwmCaller(EPWM_START, startup, null, epwmState(seed, control), result);
                for (int value : new int[]{0, 1, 0xff, 0x8000, 0xffff, 0x10000, -1}) {
                    var state = epwmState(seed, control);
                    state.setInt(arg, value);
                    epwmCaller(DUTY, duty, null, state, result);
                }
                for (int value : new int[]{0, 1, 63, 64, 255, 256, 0x3fff, 0x4000, 0x9abc, 0xfffe,
                        0xffff, 0x10000, 0x10001, 0x7fffffff, 0x80000000, -1}) {
                    var state = epwmState(seed, control);
                    state.setInt(arg, value);
                    epwmCaller(AGC_TAIL, tail, duty, state, result);
                }
            }
        }
    }

    private static final int AQ_A = 0x118138f0, DEADBAND = 0x118138cc, CHOPPER = 0x11813950;
    private static final int TRIP = 0x11813774, DB_NOOP = 0x118138c8, OUTPUT_END = 0x11814fd8;
    private static final List<String> EPWM_ARGS = List.of("B4", "A6", "B6", "A8", "B8", "A10", "B10");

    private BytesPcodeExecutorState epwmOutputState(int seed, int control) {
        var state = initialState(seed, new AddressSet());
        // Guard every gap, including CMPB and the other action qualifier.
        for (int off = 0x14; off <= 0x3e; off += 2) {
            state.setShort(toAddr(EPWM + off), (short)(0xa500 + off));
        }
        for (int off : new int[]{0x16, 0x1a, 0x1e, 0x24, 0x3c}) {
            state.setShort(toAddr(EPWM + off), (short)control);
        }
        return state;
    }

    private void epwmOutputResult(BytesPcodeExecutorState state, InputCpu cpu, ByteArrayOutputStream result)
            throws Exception {
        cpu.events.writeTo(result);
        result.writeBytes(state.inspectConcrete(toAddr(EPWM + 0x14), 0x2c));
    }

    private void epwmOutputLeaf(C6000PipelineCompiler.Result leaf, int seed, int control,
            ByteArrayOutputStream result, int... args) throws Exception {
        var state = epwmOutputState(seed, control);
        state.setInt(currentProgram.getRegister("A4").getAddress(), EPWM);
        for (int i = 0; i < args.length; i++) {
            state.setInt(currentProgram.getRegister(EPWM_ARGS.get(i)).getAddress(), args[i]);
        }
        var cpu = new InputCpu(state);
        runRoutine(leaf, state, cpu, 0);
        epwmOutputResult(state, cpu, result);
    }

    private void epwmOutputCaller(C6000PipelineCompiler.Result run, int seed, int control,
            ByteArrayOutputStream result) throws Exception {
        var state = epwmOutputState(seed, control);
        var link = currentProgram.getRegister("B3").getAddress();
        var stack = currentProgram.getRegister("B15").getAddress();
        state.setInt(link, EPWM_END);
        state.setInt(currentProgram.getRegister("A4").getAddress(), 1); // compare B success
        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        int active = 0, continuation = 0;
        for (int step = 0; !frame.isFinished() && step < 10000; step++) {
            int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (active != 0) {
                // Idle cycles of the no-op return share the dead-band entry PC.
                if (pc == continuation) {
                    if (state.inspectInt(link) != pc || state.inspectInt(stack) != SP) {
                        throw new IllegalStateException("Bad ePWM output return");
                    }
                    if (active == DB_NOOP && pc == OUTPUT_END) {
                        epwmOutputResult(state, cpu, result);
                        return;
                    }
                    active = 0;
                }
            } else {
                int count = switch (pc) {
                    case AQ_A -> 7;
                    case DEADBAND, TRIP -> 1;
                    case CHOPPER, DB_NOOP -> 0;
                    default -> -1;
                };
                if (count >= 0) {
                    active = pc;
                    continuation = state.inspectInt(link);
                    for (int i = 0; i < 4; i++) cpu.events.write(pc >>> (8 * i));
                    cpu.events.writeBytes(state.inspectConcrete(link, 4));
                    cpu.events.writeBytes(state.inspectConcrete(currentProgram.getRegister("A4").getAddress(), 4));
                    for (String reg : EPWM_ARGS.subList(0, count)) {
                        cpu.events.writeBytes(state.inspectConcrete(currentProgram.getRegister(reg).getAddress(), 4));
                    }
                }
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("Missing ePWM output continuation");
    }

    private void executeEpwmOutput(ByteArrayOutputStream result) throws Exception {
        // Only standalone calls need idle advances to retire pending stores.
        var aq = compileLeaf(AQ_A, CHOPPER);
        var db = compileLeaf(DEADBAND, AQ_A);
        var chopper = compileLeaf(CHOPPER, RTS_COSINE);
        var trip = compileLeaf(TRIP, 0x118137a8);
        // One unmodified schedule, including both trips and the final stub.
        // Stop on its return, before issuing the initializer's epilogue.
        var body = new AddressSet(toAddr(EPWM_END), toAddr(0x11814feb));
        body.add(toAddr(TRIP), toAddr(0x118137a7));
        body.add(toAddr(DB_NOOP), toAddr(0x1181395f));
        var startup = compileRoutine(EPWM_END, body);
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int control : new int[]{0, 0xa4a5, 0x5b5a, 0xffff}) {
                epwmOutputLeaf(aq, seed, control, result, new int[7]);
                for (int field = 0; field < 7; field++) {
                    for (int value = 1; value <= 4; value++) {
                        int[] args = new int[7];
                        args[field] = value;
                        epwmOutputLeaf(aq, seed, control, result, args);
                    }
                }
                epwmOutputLeaf(aq, seed, control, result, -1, 0x10000, 0xfffe, 5, 6, 7, 0x10001);
                for (int mode : new int[]{0, 1, 2, 3, 4, 0x10001, -1}) {
                    epwmOutputLeaf(db, seed, control, result, mode);
                }
                epwmOutputLeaf(chopper, seed, control, result);
                for (int selector : new int[]{0, 1, 2, 0x10000, 0x10001, -1}) {
                    epwmOutputLeaf(trip, seed, control, result, selector);
                }
                epwmOutputCaller(startup, seed, control, result);
            }
        }
    }

    private static final int TB_START = 0x11814ea0, TB_SYNC = 0x118136e0, TB_CLOCK = 0x118136e8;
    private static final int TB_EMULATION = 0x118137a8, TB_OUT = 0x118137c0, TB_PERIOD = 0x118137d4;
    private static final int DIVU = 0x11816940, PINMUX5 = 0x01c14134, CFGCHIP1 = 0x01c14180;

    private C6000PipelineCompiler.Result compileTimebaseDivider(int first, int end) throws Exception {
        var body = new AddressSet(toAddr(first), toAddr(end - 1));
        body.add(toAddr(DIVU), toAddr(0x118169e7));
        return compileLeaf(first, body);
    }

    private BytesPcodeExecutorState timebaseState(int seed, int control) {
        var state = initialState(seed, new AddressSet());
        for (int off = -2; off <= 14; off += 2) {
            state.setShort(toAddr(EPWM + off), (short)(off == 0 ? control : 0xa500 + off));
        }
        return state;
    }

    private void timebaseHelper(C6000PipelineCompiler.Result helper, BytesPcodeExecutorState state,
            InputCpu cpu, int target) throws Exception {
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(helper.code()), library.getSymbols(cpu.getLanguage()));
        var link = currentProgram.getRegister("B3").getAddress();
        var a4 = currentProgram.getRegister("A4").getAddress();
        int resume = 0;
        for (int i = 0; !frame.isFinished() && i < 50000; i++) {
            int pc = helper.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (pc == DIVU) {
                if (resume != 0) throw new IllegalStateException("Nested ePWM division");
                resume = state.inspectInt(link);
                cpu.events.writeBytes(state.inspectConcrete(link, 4));
                cpu.events.writeBytes(state.inspectConcrete(a4, 4));
                cpu.events.writeBytes(state.inspectConcrete(currentProgram.getRegister("B4").getAddress(), 4));
            } else if (resume != 0 && pc == resume) {
                cpu.events.writeBytes(state.inspectConcrete(a4, 4));
                resume = 0;
            }
            cpu.step(frame, library);
        }
        // The two non-leaves reuse B3. Check the actual return PC, not B3.
        if (resume != 0 || !frame.isBranch() ||
            state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != target ||
            state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
            throw new IllegalStateException("Bad ePWM time-base return");
        }
    }

    private void timebaseTrial(C6000PipelineCompiler.Result helper, int seed, int control,
            ByteArrayOutputStream result, int... args) throws Exception {
        var state = timebaseState(seed, control);
        state.setInt(currentProgram.getRegister("A4").getAddress(), EPWM);
        for (int i = 0; i < args.length; i++) {
            state.setInt(currentProgram.getRegister(EPWM_ARGS.get(i)).getAddress(), args[i]);
        }
        var cpu = new InputCpu(state);
        timebaseHelper(helper, state, cpu, RETURN);
        result.writeBytes(cpu.events.toByteArray());
        result.writeBytes(state.inspectConcrete(toAddr(EPWM - 2), 18));
    }

    private void timebaseCaller(C6000PipelineCompiler.Result run,
            java.util.Map<Integer, C6000PipelineCompiler.Result> helpers, int seed, int control,
            ByteArrayOutputStream result) throws Exception {
        var state = timebaseState(seed, control);
        state.setInt(toAddr(PINMUX5), control * 0x10001);
        state.setInt(toAddr(CFGCHIP1), ~state.inspectInt(toAddr(PINMUX5)));
        var link = currentProgram.getRegister("B3").getAddress();
        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        int continuation = 0;
        for (int i = 0; !frame.isFinished() && i < 10000; i++) {
            int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (continuation != 0 && pc == continuation) {
                if (state.inspectInt(link) != pc || state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
                    throw new IllegalStateException("Bad time-base continuation");
                }
                if (pc == EPWM_START) {
                    result.writeBytes(cpu.events.toByteArray());
                    result.writeBytes(state.inspectConcrete(toAddr(PINMUX5), 4));
                    result.writeBytes(state.inspectConcrete(toAddr(CFGCHIP1), 4));
                    result.writeBytes(state.inspectConcrete(toAddr(EPWM - 2), 18));
                    return;
                }
                continuation = 0;
            }
            if (helpers.containsKey(pc)) {
                if (continuation != 0) throw new IllegalStateException("Missing time-base return");
                continuation = state.inspectInt(link);
                int count = switch (pc) {
                    case TB_CLOCK -> 2;
                    case TB_PERIOD -> 4;
                    case TB_SYNC -> 0;
                    default -> 1;
                };
                for (int j = 0; j < 4; j++) cpu.events.write(pc >>> (8 * j));
                cpu.events.writeBytes(state.inspectConcrete(link, 4));
                cpu.events.writeBytes(state.inspectConcrete(currentProgram.getRegister("A4").getAddress(), 4));
                for (String reg : EPWM_ARGS.subList(0, count)) {
                    cpu.events.writeBytes(state.inspectConcrete(currentProgram.getRegister(reg).getAddress(), 4));
                }
                // Nested CALLP is unsupported. Run each stock helper separately on
                // this state, then give the caller's return stub its original link.
                timebaseHelper(helpers.get(pc), state, cpu, continuation);
                state.setInt(link, continuation);
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("Missing ePWM compare startup");
    }

    private void executeEpwmTimebase(ByteArrayOutputStream result) throws Exception {
        var clock = compileTimebaseDivider(TB_CLOCK, TRIP);
        var period = compileTimebaseDivider(TB_PERIOD, LOAD_B);
        var sync = compileLeaf(TB_SYNC, TB_CLOCK);
        var out = compileLeaf(TB_OUT, TB_PERIOD);
        var emulation = compileLeaf(TB_EMULATION, TB_OUT);
        var helpers = java.util.Map.of(TB_CLOCK, clock, TB_PERIOD, period, TB_SYNC, sync,
            TB_OUT, out, TB_EMULATION, emulation);
        var startup = compileEpwmStartup(TB_START, helpers.keySet());
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int control : new int[]{0, 0xa4a5, 0x5b5a, 0xffff}) {
                for (int ratio : new int[]{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
                        27, 28, 41, 42, 55, 56, 111, 112, 223, 224, 447, 448, 895, 896, 1791, 1792, 3583, 3584}) {
                    timebaseTrial(clock, seed, control, result, 1000, ratio * 1000 + 999);
                }
                timebaseTrial(clock, seed, control, result, 18432000, 184320000);
                timebaseTrial(clock, seed, control, result, 0x80000000, -1);
                for (int mode : new int[]{0, 1, 2, 3, 4, 0x10002, -1}) {
                    for (int load : new int[]{0, 1, 2, 8, 0x10001}) {
                        timebaseTrial(period, seed, control, result, 18432000, 72282, mode, load);
                    }
                }
                for (int value : new int[]{0, 1, 2, 3, 0xfffe, 0xffff, 0x10000, 0x10001, 0x10002, 0x7fffffff, -1}) {
                    for (int mode : new int[]{0, 2}) timebaseTrial(period, seed, control, result, value, 1, mode, 1);
                }
                timebaseTrial(sync, seed, control, result);
                for (int value : new int[]{0, 1, 2, 3, 4, 0x10, 0x20, 0x30, 0x40, 0x4000, 0x8000, 0xc000, 0x10000, -1}) {
                    timebaseTrial(out, seed, control, result, value);
                    timebaseTrial(emulation, seed, control, result, value);
                }
                timebaseCaller(startup, helpers, seed, control, result);
            }
        }
    }

    private byte[] rtsDivu() throws Exception {
        // Match the time-base divider's half-open span, including the return delay window.
        var divider = compileLeaf(DIVU, 0x118169e8);
        var result = new ByteArrayOutputStream();
        int max = 0xffffffff, high = 0x80000000;
        int[][] anchors = {{0, 1}, {0, max}, {37, 5}, {5, 37}, {max, 1}, {max, 3}, {max, max}, {max, high},
            {high, high + 1}, {high + 1, 3}, {high, 1}, {max - 1, max}};
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (var pair : anchors) divuTrial(divider, seed, pair[0], pair[1], result);
            for (int k : new int[]{2, 7, 15, 16, 30}) {
                int power = 1 << k;
                for (int delta : new int[]{-1, 0, 1}) divuTrial(divider, seed, power + delta, power, result);
            }
            int divisor = 65537, boundary = (int)(32768L * divisor);
            for (int delta : new int[]{-1, 0, 1}) divuTrial(divider, seed, boundary + delta, divisor, result);
        }
        return result.toByteArray();
    }

    private void divuTrial(C6000PipelineCompiler.Result divider, int seed, int dividend, int divisor,
            ByteArrayOutputStream result) throws Exception {
        if (divisor == 0) throw new IllegalArgumentException("Zero RTS divu divisor");
        var writes = new AddressSet();
        var state = initialState(seed, writes);
        var a4 = currentProgram.getRegister("A4").getAddress();
        var b4 = currentProgram.getRegister("B4").getAddress();
        var pc = currentProgram.getLanguage().getProgramCounter().getAddress();
        var link = currentProgram.getRegister("B3").getAddress();
        var sp = currentProgram.getRegister("B15").getAddress();
        var saved = List.of("A10", "A11", "A12", "A13", "A14", "A15", "B10", "B11", "B12", "B13", "B14")
            .stream().map(name -> currentProgram.getRegister(name).getAddress()).toList();
        int[] before = saved.stream().mapToInt(state::inspectInt).toArray();
        state.setInt(a4, dividend);
        state.setInt(b4, divisor);
        int entryA4 = state.inspectInt(a4), entryB4 = state.inspectInt(b4);
        var cpu = new InputCpu(state);
        runRoutine(divider, state, cpu, 0);
        if (cpu.events.size() != 0 || !writes.isEmpty()) {
            throw new IllegalStateException("Unexpected RTS divu data access");
        }
        if (!Arrays.equals(before, saved.stream().mapToInt(state::inspectInt).toArray())) {
            throw new IllegalStateException("Clobbered RTS divu callee-saved register");
        }
        for (int word : new int[]{seed, entryA4, entryB4, state.inspectInt(a4), state.inspectInt(pc),
                state.inspectInt(link), state.inspectInt(sp), cpu.events.size(), (int)writes.getNumAddresses()}) {
            for (int i = 0; i < 4; i++) result.write(word >>> (8 * i));
        }
    }

    private BytesPcodeExecutorState inputState(int seed, int previous, int mute, int count, int release) {
        var state = initialState(seed, new AddressSet());
        state.setInt(currentProgram.getRegister("A13").getAddress(), 0x01e26018);
        state.setInt(currentProgram.getRegister("CSR").getAddress(), 1);
        for (String name : List.of("FADCR", "FAUCR", "FMCR")) {
            state.setInt(currentProgram.getRegister(name).getAddress(), 0);
        }
        state.setShort(toAddr(SYNC + 2), (short)previous);
        state.setShort(toAddr(MUTE), (short)mute);
        state.setShort(toAddr(0x11831a90), (short)release);
        state.setInt(toAddr(EDMA_COUNTS), count);
        return state;
    }

    private void prepareInput(BytesPcodeExecutorState state, int gpio, int block, int bank,
            boolean secondSlot) {
        int source = 0x118260a0 + 512 * bank;
        state.setInt(toAddr(GPIO_INPUT), gpio);
        state.setShort(toAddr(SYNC + 16), (short)block);
        state.setInt(toAddr(0x11835d58), source);
        state.setInt(toAddr(0x11835d5c), 0x118264a0 + 1536 * bank);
        state.setInt(toAddr(0x11835d68), 0x11827ca0 + 1536 * bank);
        for (int i = 0; i < 32; i++) {
            int value = i == 0 ? -8388608 : i == 31 ? 8388607 : (i - 16) * 530001 + 37 * block + bank;
            state.setInt(toAddr(source + i * 8), value);
            // The first-slot check deliberately leaves the other word uninitialized.
            if (secondSlot) {
                int tx = i == 0 ? 8388607 : i == 31 ? -8388608 : (i - 16) * 530001 + 123 + bank;
                state.setInt(toAddr(source + i * 8 + 4), tx);
            }
        }
    }

    private void inputBlock(C6000PipelineCompiler.Result input, BytesPcodeExecutorState state,
            int gpio, int block, int bank, ByteArrayOutputStream result) throws Exception {
        prepareInput(state, gpio, block, bank, false);
        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(input.code()), library.getSymbols(cpu.getLanguage()));
        for (int i = 0; !frame.isFinished() && i < 60000; i++) {
            if (input.cycleStarts().getOrDefault(frame.index(), -1L) == END_INPUT) {
                cpu.events.writeTo(result);
                return;
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("INT5 did not finish input staging");
    }

    private static final int RX_PATH = 0x11803fa0, END_TX = 0x118042e0, MOD_RUN = 0x11815b94;

    private C6000PipelineCompiler.Result compileTxInput() throws Exception {
        var body = new AddressSet(toAddr(INPUT), toAddr(RX_PATH + 3));
        body.add(toAddr(DOWN), toAddr(0x1180c23f));
        body.add(toAddr(0x11804124), toAddr(END_TX + 3));
        body.add(toAddr(0x1180462c), toAddr(0x11804633)); // fade reaches unity mid-block
        var memory = currentProgram.getMemory();
        var saved = new java.util.HashMap<Address, Integer>();
        try {
            // Both exits start fresh fetch packets. Never issue these graph-closing loops.
            for (int end : new int[]{RX_PATH, END_TX}) {
                var at = toAddr(end);
                saved.put(at, memory.getInt(at));
                saved.put(at.add(28), memory.getInt(at.add(28)));
                memory.setInt(at.add(28), 0);
                memory.setInt(at, (5 << 13) | 0x120);
            }
            var lookahead = new AddressSet(toAddr(RX_PATH + 4), toAddr(0x11803fd3));
            return compileDispatch(INPUT, body, Set.of(BASEBAND, MOD_RUN), lookahead);
        } finally {
            for (var word : saved.entrySet()) memory.setInt(word.getKey(), word.getValue());
        }
    }

    private void txInputBlock(C6000PipelineCompiler.Result run, BytesPcodeExecutorState state,
            boolean tx, ByteArrayOutputStream result) throws Exception {
        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        for (int i = 0; !frame.isFinished() && i < 200000; i++) {
            int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (pc == BASEBAND || pc == MOD_RUN) {
                // Width zero: target, then the incoming A4, B4, A6 and return link.
                for (int j = 0; j < 4; j++) cpu.events.write(pc >>> (8 * j));
                cpu.events.write(0);
                for (String reg : List.of("A4", "B4", "A6", "B3")) {
                    cpu.events.writeBytes(state.inspectConcrete(currentProgram.getRegister(reg).getAddress(), 4));
                }
            }
            if (pc == RX_PATH || pc == END_TX) {
                if (tx != (pc == END_TX) ||
                    (tx && state.inspectInt(currentProgram.getRegister("A4").getAddress()) != 0x11826020) ||
                    state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
                    throw new IllegalStateException("Unexpected INT5 audio dispatch");
                }
                cpu.events.writeTo(result);
                return;
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("Incomplete INT5 TX window");
    }

    private void executeTxInput(C6000PipelineCompiler.Result run, int seed,
            ByteArrayOutputStream result) throws Exception {
        for (int bank : new int[]{0, 1}) {
            for (int held : new int[]{0, 1}) {
                for (int mode = 0; mode < 10; mode++) {
                    var state = inputState(seed, 1, bank * 480, 99, 4);
                    state.setShort(toAddr(TX_ACTIVE), (short)1);
                    state.setShort(toAddr(0x118320ae), (short)mode);
                    state.setInt(toAddr(SYNC + 4), Float.floatToRawIntBits(1f));
                    state.setShort(toAddr(SYNC + 8), (short)held);
                    prepareInput(state, 512, mode, bank, true);
                    txInputBlock(run, state, true, result);
                }
            }
            var rx = inputState(seed, 1, 0, 99, 4);
            rx.setShort(toAddr(TX_ACTIVE), (short)0);
            prepareInput(rx, 512, 11, bank, false);
            txInputBlock(run, rx, false, result);
        }
        // Start with the TX-switch latch set. A falling key edge releases it;
        // preserve the stock index, gain, key and mute writes across the fade.
        for (int mode : new int[]{0, 7}) {
            var state = inputState(seed, 1, 480, 99, 4);
            state.setShort(toAddr(TX_ACTIVE), (short)1);
            state.setShort(toAddr(0x118320ae), (short)mode);
            state.setInt(toAddr(SYNC + 4), 0);
            state.setShort(toAddr(SYNC + 8), (short)1);
            state.setShort(toAddr(SYNC + 10), (short)0);
            state.setInt(toAddr(0x11835ec4), 0x11831aa0);
            loadCoefficients(state, 0x11831aa0, 396, 0x118199d8);
            for (int block = 0; block < 6; block++) {
                prepareInput(state, block == 1 ? 0 : 512, block, block & 1, true);
                txInputBlock(run, state, true, result);
            }
        }
    }

    private static final int AUDIO_OUT = 0x118042e4, INT5_RESTORE = 0x11804580;
    private static final int SCOPE_SAMPLE = 0x1180e0a0, BLOCK_INDEX = SYNC + 16;

    private C6000PipelineCompiler.Result compileAudioOut() throws Exception {
        // Enter at the envelope call's continuation. The last DVS store can
        // still be pending at the restore packet. Substitute two idle cycles
        // there in the disposable import and never issue the closing branch.
        var end = toAddr(INT5_RESTORE);
        var body = new AddressSet(toAddr(AUDIO_OUT), end.add(11));
        body.add(toAddr(SCOPE_SAMPLE), toAddr(0x1180e0cf));
        var decoded = new AddressSet(body);
        decoded.add(end.add(12), toAddr(0x118045ff));
        var memory = currentProgram.getMemory();
        var saved = new byte[32];
        if (memory.getBytes(end, saved) != saved.length) throw new IllegalStateException();
        try {
            memory.setBytes(end, new byte[32]);
            memory.setInt(end.add(8), (5 << 13) | 0x120);
            return compileRoutine(AUDIO_OUT, body, decoded);
        } finally {
            memory.setBytes(end, saved);
        }
    }

    private void outputBlock(C6000PipelineCompiler.Result run, BytesPcodeExecutorState state,
            int block, ByteArrayOutputStream result) throws Exception {
        // Supply the earlier INT5 register context, selected DMA pointer,
        // staging cursor and post-envelope samples, not a real interrupt.
        state.setInt(currentProgram.getRegister("A10").getAddress(), BLOCK_INDEX);
        state.setInt(currentProgram.getRegister("A11").getAddress(), SYNC);
        state.setInt(currentProgram.getRegister("A12").getAddress(), 0x11826020);
        state.setInt(currentProgram.getRegister("B12").getAddress(), 100);
        state.setInt(currentProgram.getRegister("B13").getAddress(), 252);
        state.setInt(currentProgram.getRegister("B15").getAddress(), SP - 128);
        int index = state.inspectShort(toAddr(BLOCK_INDEX));
        int stage = state.inspectInt(toAddr(0x11835d68)) + 128 * index;
        state.setInt(toAddr(0x11835d6c), stage);
        state.setInt(toAddr(0x11835d54), 0x11825ca0 + (block & 1) * 256);
        state.setInt(toAddr(0x11835d74), switch (block % 3) {
            case 0 -> 0x404a62c2;
            case 1 -> 0x3f800000;
            default -> 0;
        });
        state.setShort(toAddr(SYNC), (short)((block >> 1) & 1));
        state.setShort(toAddr(0x118329d2), (short)((block & 4) == 0 ? 0 : 0x8000));
        state.setShort(toAddr(0x11832a26), (short)((block & 1) == 0 ? 0x1234 : 0x8123));
        for (int i = 0; i < 32; i++) {
            float audio = (i - 15 + block % 3) / 19f;
            float staged = (16 - i - block % 5) / 21f;
            state.setInt(toAddr(0x11826020 + 4 * i), Float.floatToRawIntBits(audio));
            state.setInt(toAddr(stage + 4 * i), Float.floatToRawIntBits(staged));
        }
        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        int calls = 0, idle = 0;
        for (int i = 0; !frame.isFinished() && i < 100000; i++) {
            int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (pc == SCOPE_SAMPLE) {
                if (state.inspectInt(currentProgram.getRegister("A4").getAddress()) != SP - 124) {
                    throw new IllegalStateException("Unexpected scope sample pointer");
                }
                calls++;
            }
            if (pc == INT5_RESTORE || pc == INT5_RESTORE + 4) idle++;
            if (pc == INT5_RESTORE + 8) {
                if (calls != 1 || idle != 2 ||
                    state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP - 128) {
                    throw new IllegalStateException("Unexpected INT5 output path");
                }
                cpu.events.writeTo(result);
                return;
            }
            if (pc > INT5_RESTORE + 8 && pc <= 0x118045ff) {
                throw new IllegalStateException("Past the INT5 output window");
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("Incomplete INT5 output");
    }

    private static final int VOICE = 0x11833300, VOICE_CMD = BANK + 2 * 0x47, CHANNELS = 0x1181ea58;

    private void voiceInputs(BytesPcodeExecutorState state, int header) throws Exception {
        initAudioFloat(state);
        for (int i = 0; i < 16; i++) {
            var p = toAddr(CHANNELS + 4 * i);
            int word = currentProgram.getMemory().getInt(p);
            state.setInt(p, word);
            // Supply only the first halfword of each ordinary channel. The
            // special channel points to the first of those same locations.
            if (i < 5) state.setShort(toAddr(word), (short)header);
        }
        for (int i = 0; i < 10; i++) state.setInt(toAddr(VOICE + 4 * i), 0x4e000011 + i);
    }

    private static final int VOICE_SAMPLES = 0x11825ea0;

    private static final int VOICE_RX = 0x1180ae68, VOICE_BRANCH = 0x1180ade0;
    private static final int VOICE_PLAY = 0x1180adf6, VOICE_IDLE = 0x1180ae60;
    private static final int VOICE_ROUTES = 0x1181ec20;

    private static final int AF_VOICE = 0x11809340, AF_RESUME = 0x11809368;
    private static final int AF_SP = SP - 0x1000;

    private C6000PipelineCompiler.Result compileAfVoice() throws Exception {
        var body = new AddressSet(toAddr(AF_VOICE), toAddr(AF_RESUME + 3));
        var at = toAddr(AF_RESUME);
        var memory = currentProgram.getMemory();
        int saved = memory.getInt(at);
        try {
            // Stop before this graph-closing loop issues. At each call run
            // the separate RX schedule, then resume via its return stub.
            memory.setInt(at, (2 << 16) | (5 << 13) | 0x120);
            return compileDispatch(AF_VOICE, body, Set.of(VOICE_RX));
        } finally {
            memory.setInt(at, saved);
        }
    }

    private record VoicePath(C6000PipelineCompiler.Result run, int target, PcodeOp[] branch) {}

    private VoicePath compilePlayback(int target) throws Exception {
        // Each schedule covers just one target plus the invalid-stage path.
        // Neither includes the nested calls to flush and erase.
        var body = new AddressSet(toAddr(0x1180adb8), toAddr(0x1180af2f));
        body.add(toAddr(0x1180a804), toAddr(0x1180aa77));
        var decoded = new AddressSet(body);
        decoded.delete(toAddr(0x1180ade4), toAddr(0x1180ade7));
        decoded.delete(toAddr(0x1180ae5a), toAddr(0x1180ae5f));
        if (target == VOICE_IDLE) {
            decoded.delete(toAddr(0x1180adf6), toAddr(0x1180ae49));
            decoded.delete(toAddr(0x1180ae50), toAddr(0x1180ae59));
        }
        return compileVoicePath(VOICE_BRANCH, target, body, decoded);
    }

    private VoicePath compileVoicePath(int address, int target, AddressSet body, AddressSet decoded)
            throws Exception {
        C6000PacketContext.prime(currentProgram, body, monitor);
        var decoder = new ghidra.app.util.PseudoDisassembler(currentProgram);
        var at = toAddr(address);
        var memory = currentProgram.getMemory();
        var saved = memory.getInt(at);
        var original = decoder.disassemble(at);
        try {
            if (!original.toString().equals("BNOP.S2 A0,0x5") || (saved & 1) != 0) {
                throw new IllegalStateException("Unexpected DVS dispatch branch");
            }
            // The compiler cannot schedule the register branch. In the
            // disposable import only, keep its unit and five idle cycles
            // but specialize the destination. Check the original SLEIGH
            // branch against live A0 at issue on every invocation.
            var branch = original.getPcode();
            // The displacement is relative to the fetch packet, not the instruction.
            int displacement = (target - (address & ~31)) / 2;
            memory.setInt(at, (displacement << 16) | (5 << 13) | 0x122);
            if (!decoder.disassemble(at).toString().equals("BNOP.S2 0x" + Integer.toHexString(target) + ",0x5")) {
                throw new IllegalStateException("Bad DVS branch specialization");
            }
            var run = address == TX_BRANCH ? compileLeaf(TX_DISPATCH, body) : compileRoutine(VOICE_RX, body, decoded);
            return new VoicePath(run, target, branch);
        } finally {
            memory.setInt(at, saved);
        }
    }

    private void checkVoiceJump(PcodeOp[] branch, int value, int expected) throws Exception {
        var state = initialState(0, new AddressSet());
        state.setInt(currentProgram.getRegister("A0").getAddress(), value);
        var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(branch), library.getSymbols(cpu.getLanguage()));
        for (int i = 0; !frame.isFinished() && i < 100; i++) cpu.step(frame, library);
        int actual = state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress());
        if (!frame.isBranch() || actual != expected || actual != value) {
            throw new IllegalStateException("Unexpected DVS branch target");
        }
    }

    private void playbackBlock(CommandTrial trial, VoicePath path,
            ByteArrayOutputStream result) throws Exception {
        var state = trial.state;
        state.setInt(currentProgram.getRegister("B3").getAddress(), RETURN);
        state.setInt(currentProgram.getRegister("A4").getAddress(), VOICE_SAMPLES);
        runPlayback(state, path, RETURN, SP, result);
        outputNotification(trial, result);
    }

    private void runPlayback(BytesPcodeExecutorState state, VoicePath path, int link, int sp,
            ByteArrayOutputStream result) throws Exception {
        var run = path.run();
        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        boolean reached = false;
        int parses = 0, dispatches = 0, visits = 0;
        for (int i = 0; !frame.isFinished() && i < 50000; i++) {
            int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (pc == 0x1180a804) parses++;
            if (pc == 0x1180adb8) dispatches++;
            // The preceding conditional branch has five idle cycles at the
            // fall-through PC. Only the sixth visit issues the table branch.
            if (pc == VOICE_BRANCH) visits++;
            if (pc == VOICE_BRANCH && visits == 6) {
                int value = state.inspectInt(currentProgram.getRegister("A0").getAddress());
                checkVoiceJump(path.branch(), value, path.target());
            }
            if (visits == 6 && pc == path.target()) reached = true;
            cpu.step(frame, library);
        }
        int value = state.inspectInt(currentProgram.getRegister("A4").getAddress());
        if (parses != 1 || dispatches != 1 || visits != 6 || !reached || !frame.isBranch() ||
            state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != link ||
            state.inspectInt(currentProgram.getRegister("B15").getAddress()) != sp ||
            (value != 0 && value != 1)) {
            throw new IllegalStateException("Unexpected DVS playback return");
        }
        cpu.events.writeTo(result);
        result.write(value);
    }

    private void loadVoiceRoutes(BytesPcodeExecutorState state, int table) throws Exception {
        for (int i = 0; i < 5; i++) {
            var at = toAddr(table + 4 * i);
            state.setInt(at, currentProgram.getMemory().getInt(at));
        }
    }

    private void afPlayback(C6000PipelineCompiler.Result caller, CommandTrial trial,
            VoicePath play, VoicePath idle, int blocks, ByteArrayOutputStream result) throws Exception {
        var state = trial.state;
        for (int i = 0; i <= blocks * 4; i++) {
            int sample = i == blocks * 4 ? -1 : i * 707 - 16731;
            state.setShort(toAddr(0x60280000 + 2 * i), (short)sample);
        }
        feedVoice(trial, 0x2264);
        // Supply a stack frame, a later control read and 48 distinct
        // output sentinels, with a further word on either side.
        state.setInt(currentProgram.getRegister("B15").getAddress(), AF_SP);
        state.setInt(toAddr(AF_SP + 0xf08), 0x13579bdf);
        for (int i = -1; i <= 48; i++) state.setInt(toAddr(AF_SP + 0xc08 + i * 4), 0x4f220000 + i);
        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(caller.code()), library.getSymbols(cpu.getLanguage()));
        int calls = 0, visits = 0;
        for (int step = 0; !frame.isFinished() && step < 50000; step++) {
            int pc = caller.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (pc == VOICE_RX) {
                if (calls >= 12 || (calls > 0 && visits != 5) ||
                    state.inspectInt(currentProgram.getRegister("B3").getAddress()) != 0x11809350 ||
                    state.inspectInt(currentProgram.getRegister("B15").getAddress()) != AF_SP) {
                    throw new IllegalStateException("Unexpected AF playback call");
                }
                visits = 0;
                cpu.events.writeTo(result);
                cpu.events.reset();
                result.writeBytes(state.inspectConcrete(currentProgram.getRegister("A4").getAddress(), 4));
                var path = blocks != 0 && calls <= blocks ? play : idle;
                runPlayback(state, path, 0x11809350, AF_SP, result);
                // RX returns via B9 and reuses B3. Resume the caller schedule
                // through its B3 return stub only after verifying the actual PC.
                state.setInt(currentProgram.getRegister("B3").getAddress(), 0x11809350);
                calls++;
            }
            // Five idle cycles at the fall-through PC for every loop branch.
            if (pc == AF_RESUME && ++visits == 6) {
                if (calls != 12 || state.inspectInt(currentProgram.getRegister("B15").getAddress()) != AF_SP) {
                    throw new IllegalStateException("Incomplete AF playback loop");
                }
                cpu.events.writeTo(result);
                result.writeBytes(state.inspectConcrete(toAddr(AF_SP + 0xc04), 200));
                outputNotification(trial, result);
                return;
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("Missing AF playback exit");
    }

    private void executePlayback(C6000PipelineCompiler.Result init, C6000PipelineCompiler.Result rings,
            C6000PipelineCompiler.Result task, C6000PipelineCompiler.Result restore,
            ByteArrayOutputStream result) throws Exception {
        var reset = compileLeaf(0x1180af44, 0x1180afb4);
        var caller = compileAfVoice();
        var play = compilePlayback(VOICE_PLAY);
        var idle = compilePlayback(VOICE_IDLE);
        int[] samples = {-32768, -1, 32767, 0, 1, 2835, -1, -2374, -2, 11, -18293, -1, -1};
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int tx : new int[]{0, 1}) {
                for (int channel : new int[]{0, 2, 4, 15}) {
                    // Negative levels select the rejected header and stage 2 controls.
                    for (int level : new int[]{0, 1, 37, 99, 100, 101, 255, -1, -2}) {
                        var trial = startVoice(seed, tx, init, rings, task, restore, reset, result);
                        var state = trial.state;
                        loadVoiceRoutes(state, VOICE_ROUTES);
                        if (level >= 0) {
                            int base = state.inspectInt(toAddr(CHANNELS + 4 * channel));
                            for (int i = 0; i < samples.length; i++) {
                                state.setShort(toAddr(base + 2 * i), (short)samples[i]);
                            }
                        }
                        int cmd = level == -2 ? 0x1000 : 0x2000 | Math.max(level, 0);
                        feedVoice(trial, cmd | channel << 8);
                        if (level >= 0) {
                            // Three sample blocks, then only the first halfword of the fourth.
                            for (int i = 0; i < 4; i++) playbackBlock(trial, play, result);
                        }
                        playbackBlock(trial, idle, result);
                    }
                }
            }
            for (int blocks : new int[]{0, 1, 5, 11, 12}) {
                var trial = startVoice(seed, 1, init, rings, task, restore, reset, result);
                loadVoiceRoutes(trial.state, VOICE_ROUTES);
                afPlayback(caller, trial, play, idle, blocks, result);
            }
        }
    }

    private static final int TX_VOICE_CALL = 0x1180ba48, TX_VOICE_LINK = 0x1180ba50;
    private static final int TX_VOICE = 0x1180ad50, TX_DISPATCH = 0x1180ad00, TX_BRANCH = 0x1180ad28;
    private static final int TX_ROUTES = 0x1181ec0c, TX_IDLE = 0x1180ad4c, TX_ERASE = 0x1180ad48;
    private static final int TX_APPEND = 0x1180ad40, TX_FLUSH = 0x1180ad36;
    private static final int TX_SP = SP - 384, TX_FLOATS = TX_SP + 264, TX_SHORTS = TX_SP - 64;

    private static final int TX_RESUME = 0x1180adb0;
    private static final int[] TX_FIX_LINKS = {0x1180ad78, 0x1180ad84, 0x1180ad98, 0x1180ada4};
    private static final int[] TX_GUARDS = {TX_FLOATS - 4, TX_FLOATS + 16, TX_SHORTS - 4,
        TX_SHORTS + 8, VOICE - 4, VOICE + 72};

    private record TxRoute(VoicePath path, int helper, int resume) {}

    private TxRoute compileTxRoute(int target, int helper, int end, int resume) throws Exception {
        var body = new AddressSet(toAddr(TX_DISPATCH), toAddr(TX_VOICE - 1));
        if (target == TX_IDLE || target == TX_ERASE) {
            body.delete(toAddr(TX_FLUSH), toAddr(target - 1));
        }
        if (helper != 0) body.add(toAddr(helper), toAddr(end - 1));
        return new TxRoute(compileVoicePath(TX_BRANCH, target, body, body), helper, resume);
    }

    private C6000PipelineCompiler.Result compileTxVoice() throws Exception {
        var body = new AddressSet(toAddr(TX_VOICE), toAddr(0x1180adb7));
        body.add(toAddr(0x1180a804), toAddr(0x1180aa77));
        body.add(toAddr(FIX), toAddr(0x11816e7b));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        var at = toAddr(RESTORE);
        body.add(at, at.add(3));
        var memory = currentProgram.getMemory();
        int word = memory.getInt(at), header = memory.getInt(at.add(28));
        try {
            // No nested CALLP in one schedule. Run the real dispatch at its
            // return stub and the real pop before this temporary loop issues.
            memory.setInt(at.add(28), 0);
            memory.setInt(at, (5 << 13) | 0x120);
            return compileDispatch(TX_VOICE, body, Set.of(TX_DISPATCH));
        } finally {
            memory.setInt(at, word);
            memory.setInt(at.add(28), header);
        }
    }

    private void runTxRoute(BytesPcodeExecutorState state, InputCpu cpu, TxRoute route,
            int stage) throws Exception {
        var path = route.path();
        var run = path.run();
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        int visits = 0, reached = 0, handlers = 0, invalid = 0, resumes = 0;
        for (int i = 0; !frame.isFinished() && i < 50000; i++) {
            int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (pc == TX_BRANCH && ++visits == 6) {
                checkVoiceJump(path.branch(), state.inspectInt(currentProgram.getRegister("A0").getAddress()),
                    path.target());
            }
            if (pc == TX_BRANCH + 4) invalid++;
            if (visits == 6 && pc == path.target()) reached++;
            // The adjacent helper's address can label delay cycles at the
            // end of this one. Only the selected helper is in this schedule.
            if (pc == route.resume()) resumes++;
            if (pc == route.helper()) {
                handlers++;
                if (reached != 1 || state.inspectInt(currentProgram.getRegister("B15").getAddress()) != TX_SP - 72 ||
                    state.inspectInt(currentProgram.getRegister("A8").getAddress()) != TX_RESUME ||
                    state.inspectInt(currentProgram.getRegister("B3").getAddress()) != route.resume() ||
                    stage == 2 && state.inspectInt(currentProgram.getRegister("A4").getAddress()) != TX_SHORTS) {
                    throw new IllegalStateException("Unexpected TX voice helper");
                }
            }
            cpu.step(frame, library);
        }
        // Invalid stage 5 takes the preceding branch instead. Its final stage
        // clear retires during compileLeaf's isolated post-return idle cycles.
        if (visits != (stage == 5 ? 5 : 6) || invalid != (stage == 5 ? 1 : 5) ||
            reached != (stage == 5 ? 0 : 1) || handlers != (route.helper() == 0 ? 0 : 1) || resumes != handlers * 6 ||
            !frame.isBranch() || state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != TX_RESUME ||
            state.inspectInt(currentProgram.getRegister("B15").getAddress()) != TX_SP - 72) {
            throw new IllegalStateException("Unexpected TX voice dispatch return");
        }
    }

    private record TxVoice(C6000PipelineCompiler.Result caller, C6000PipelineCompiler.Result hook,
        C6000PipelineCompiler.Result restore, TxRoute[] routes) {}

    private void txVoiceBlock(TxVoice runs, BytesPcodeExecutorState state, int stage,
            float[] samples, ByteArrayOutputStream result) throws Exception {
        var sp = currentProgram.getRegister("B15").getAddress();
        var link = currentProgram.getRegister("B3").getAddress();
        var arg = currentProgram.getRegister("A4").getAddress();
        state.setInt(sp, TX_SP);
        for (int addr : TX_GUARDS) state.setInt(toAddr(addr), ~addr);
        for (int i = 0; i < 4; i++) state.setInt(toAddr(TX_FLOATS + 4 * i), Float.floatToRawIntBits(samples[i]));
        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var run = runs.caller();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        int calls = 0, parses = 0, fixes = 0, dispatches = 0, resumes = 0;
        for (int i = 0; !frame.isFinished() && i < 50000; i++) {
            int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (pc == TX_VOICE && run == runs.caller()) {
                if (++calls != 1 || state.inspectInt(arg) != TX_FLOATS || state.inspectInt(link) != TX_VOICE_LINK ||
                    state.inspectInt(sp) != TX_SP) throw new IllegalStateException("Bad DVS caller");
                run = runs.hook();
                frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
                continue;
            }
            if (pc == 0x1180a804) {
                if (++parses != 1 || state.inspectInt(link) != 0x1180ad60 || state.inspectInt(sp) != TX_SP - 72) {
                    throw new IllegalStateException("Bad DVS parser entry");
                }
            }
            if (pc == FIX) {
                if (parses != 1 || fixes >= 4 || state.inspectInt(link) != TX_FIX_LINKS[fixes] ||
                    state.inspectInt(arg) != Float.floatToRawIntBits(samples[fixes] * 32767f)) {
                    throw new IllegalStateException("Bad DVS conversion input");
                }
                fixes++;
            }
            if (pc == TX_DISPATCH) {
                if (++dispatches != 1 || fixes != 4 || state.inspectInt(arg) != TX_SHORTS ||
                    state.inspectInt(link) != TX_RESUME || state.inspectInt(sp) != TX_SP - 72 ||
                    state.inspectShort(toAddr(VOICE + 16)) != stage) throw new IllegalStateException("Bad DVS stage");
                runTxRoute(state, cpu, runs.routes()[stage], stage);
                // The dispatch returns via A8 and can reuse B3. Its real PC
                // was checked above; resume the hook through the B3 stub.
                state.setInt(link, TX_RESUME);
            }
            if (pc == TX_RESUME) resumes++;
            if (pc == RESTORE) {
                if (calls != 1 || parses != 1 || dispatches != 1 || resumes != 6 ||
                    state.inspectInt(currentProgram.getRegister("A3").getAddress()) != 0x1180adb8 ||
                    state.inspectInt(sp) != TX_SP - 56) throw new IllegalStateException("Bad DVS epilogue");
                runRoutine(runs.restore(), state, cpu, 0, TX_VOICE_LINK, TX_SP);
                for (int addr : TX_GUARDS) {
                    if (state.inspectInt(toAddr(addr)) != ~addr) throw new IllegalStateException("DVS guard changed");
                }
                cpu.events.writeTo(result);
                return;
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("Missing DVS hook return");
    }

    private void executeTxVoice(C6000PipelineCompiler.Result restore, ByteArrayOutputStream result) throws Exception {
        var reset = compileLeaf(0x1180af44, 0x1180afb4);
        var idle = compileTxRoute(TX_IDLE, 0, 0, 0);
        var routes = new TxRoute[]{idle,
            compileTxRoute(TX_ERASE, 0x1180ac34, TX_DISPATCH, TX_IDLE),
            compileTxRoute(TX_APPEND, 0x1180ab28, 0x1180ac34, 0x1180ad44),
            compileTxRoute(TX_FLUSH, 0x1180aa78, 0x1180ab28, 0x1180ad38),
            idle, idle};
        var runs = new TxVoice(compileBaseband(TX_VOICE_CALL), compileTxVoice(), restore, routes);
        float[][] blocks = {{-1, 0, 1, -1.5f/32767}, {.5f, -.5f, .25f, -.25f},
            {-.5f/32767, -1f/32767, -2f/32767, 1.5f/32767}, {1.25f, -1.25f, 2, -2},
            {.3f, -.7f, -1.5f/32767, -1}};
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int cmd : new int[]{0x1200, 0x1225, 0x1264, 0x12ff, 0x3200, 0x2264, 0x1100, 0}) {
                var state = initialState(seed, new AddressSet());
                voiceInputs(state, cmd == 0x2264 || cmd == 0x1100 ? 0x5252 : 0xffff);
                loadVoiceRoutes(state, TX_ROUTES);
                var cpu = new InputCpu(state);
                runRoutine(reset, state, cpu, 0);
                cpu.events.writeTo(result);
                // Supply a caller frame with distinct saved-register markers.
                for (int i = 10; i <= 15; i++) {
                    state.setInt(currentProgram.getRegister("A" + i).getAddress(), 0xa0 + i);
                }
                for (int i : new int[]{2, 10, 11, 12, 13}) {
                    state.setInt(currentProgram.getRegister("B" + i).getAddress(), 0xb0 + i);
                }
                state.setShort(toAddr(VOICE_CMD), (short)cmd);
                if (cmd == 0x3200) {
                    txVoiceBlock(runs, state, 1, blocks[0], result);
                    state.setShort(toAddr(0x60280000), (short)0xfffe);
                    txVoiceBlock(runs, state, 1, blocks[1], result);
                } else if (cmd == 0) {
                    state.setShort(toAddr(VOICE + 16), (short)5);
                    txVoiceBlock(runs, state, 5, blocks[0], result);
                } else if (cmd == 0x2264 || cmd == 0x1100) {
                    txVoiceBlock(runs, state, cmd == 0x2264 ? 4 : 0, blocks[0], result);
                } else {
                    for (var block : blocks) txVoiceBlock(runs, state, 2, block, result);
                    state.setShort(toAddr(VOICE_CMD), (short)0x0300);
                    txVoiceBlock(runs, state, 3, blocks[1], result);
                    txVoiceBlock(runs, state, 0, blocks[2], result);
                }
            }
        }
    }

    private void recordVoice(CommandTrial trial, int channel, int blocks, int prior,
            C6000PipelineCompiler.Result parse, C6000PipelineCompiler.Result active,
            C6000PipelineCompiler.Result append, C6000PipelineCompiler.Result flush,
            ByteArrayOutputStream result) throws Exception {
        var state = trial.state;
        var cpu = new InputCpu(state);
        feedVoice(trial, 0x1000 | channel << 8);
        voiceCommand(parse, active, state, cpu, result);
        outputNotification(trial, result);
        // Boundary controls change only the number of completed groups,
        // not the pointer, staging count or stock comparison limit.
        if (prior != 0) state.setInt(toAddr(VOICE + 36), prior);
        for (int i = 0; i < blocks; i++) {
            if (state.inspectShort(toAddr(VOICE + 16)) != 2) {
                throw new IllegalStateException("Not recording");
            }
            // Supply four signed halfwords, rotating the marker through all lanes.
            int[] samples = {-32768, 0, 32767, 1200 + i};
            samples[i % 4] = -1;
            for (int j = 0; j < samples.length; j++) {
                state.setShort(toAddr(VOICE_SAMPLES + 2 * j), (short)samples[j]);
            }
            state.setInt(currentProgram.getRegister("A4").getAddress(), VOICE_SAMPLES);
            runVoiceLeaf(append, state, cpu);
            cpu.events.writeTo(result);
            cpu.events.reset();
            outputNotification(trial, result);
        }
        if (prior == 0) {
            // Stop on a different channel. The data must still go to the
            // recording address, even though the reply uses channel 3.
            feedVoice(trial, 0x0300);
            voiceCommand(parse, active, state, cpu, result);
            outputNotification(trial, result);
        }
        if (state.inspectShort(toAddr(VOICE + 16)) != 3) {
            throw new IllegalStateException("Missing DVS stop");
        }
        runRoutine(flush, state, cpu, 0);
        if (state.inspectShort(toAddr(VOICE + 16)) != 0) {
            throw new IllegalStateException("DVS flush did not finish");
        }
        cpu.events.writeTo(result);
        outputNotification(trial, result);
    }

    private void runVoiceLeaf(C6000PipelineCompiler.Result run, BytesPcodeExecutorState state,
            InputCpu cpu) throws Exception {
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        for (int i = 0; !frame.isFinished() && i < 50000; i++) cpu.step(frame, library);
        // The parser and append helper can reuse B3 after taking the return
        // address. Verify destination and stack, then supply a fresh link.
        if (!frame.isBranch() || state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != RETURN ||
            state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
            throw new IllegalStateException("Unexpected DVS return");
        }
        state.setInt(currentProgram.getRegister("B3").getAddress(), RETURN);
    }

    private void voiceCommand(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result active,
            BytesPcodeExecutorState state, InputCpu cpu, ByteArrayOutputStream result) throws Exception {
        runVoiceLeaf(run, state, cpu);
        runRoutine(active, state, cpu, 0);
        int value = state.inspectInt(currentProgram.getRegister("A4").getAddress());
        if (value != 0 && value != 1) throw new IllegalStateException("Unexpected DVS predicate");
        cpu.events.writeTo(result);
        cpu.events.reset();
        result.write(value);
    }

    private CommandTrial startVoice(int seed, int tx, C6000PipelineCompiler.Result init,
            C6000PipelineCompiler.Result rings, C6000PipelineCompiler.Result task,
            C6000PipelineCompiler.Result restore, C6000PipelineCompiler.Result reset,
            ByteArrayOutputStream result) throws Exception {
        var trial = new CommandTrial(seed, task, restore, new ByteArrayOutputStream());
        var state = trial.state;
        runUart(init, state, 1);
        runUart(rings, state, 2);
        state.setInt(toAddr(LSR), 0x20);
        voiceInputs(state, 0xffff);
        state.setShort(toAddr(0x60200000), (short)0x5252);
        var cpu = new InputCpu(state);
        runRoutine(reset, state, cpu, 0);
        cpu.events.writeTo(result);
        trial.feed(0xf0);
        state.setShort(toAddr(TX_ACTIVE), (short)tx);
        return trial;
    }

    private void feedVoice(CommandTrial trial, int cmd) throws Exception {
        trial.feed(0x47, cmd & 255, cmd >>> 8);
        if (trial.touchedSlot() != 0x47 || trial.state.inspectShort(toAddr(VOICE_CMD)) != cmd ||
            !Arrays.equals(trial.ports.toByteArray(), new byte[]{4, 3, 0, 6, 4, 1})) {
            throw new IllegalStateException("Missing DVS command or ACK");
        }
    }

    private void eraseSteps(C6000PipelineCompiler.Result erase, CommandTrial trial,
            InputCpu cpu, ByteArrayOutputStream result) throws Exception {
        var state = trial.state;
        // No flash model. Supply two non-ready reads and one ready
        // read per address. Keep all RAM and the UART trial live.
        int steps = 0;
        while (state.inspectShort(toAddr(VOICE + 16)) == 1) {
            if (steps >= 160) throw new IllegalStateException("DVS erase did not finish");
            int ptr = state.inspectInt(toAddr(VOICE + 12));
            if (ptr < 0x60180000 || ptr >= 0x60400000 || (ptr & 0xffff) != 0) {
                throw new IllegalStateException("Unexpected DVS address");
            }
            if (steps % 4 != 0) {
                int sample = steps % 4 == 1 ? 0 : steps % 4 == 2 ? 0xfffe : 0xffff;
                state.setShort(toAddr(ptr), (short)sample);
            }
            runRoutine(erase, state, cpu, 0);
            cpu.events.writeTo(result);
            cpu.events.reset();
            outputNotification(trial, result);
            steps++;
        }
        outputNotification(trial, result);
    }

    private void executeVoice(C6000PipelineCompiler.Result init, C6000PipelineCompiler.Result rings,
            C6000PipelineCompiler.Result task, C6000PipelineCompiler.Result restore,
            C6000PipelineCompiler.Result output, ByteArrayOutputStream result,
            ByteArrayOutputStream erases, ByteArrayOutputStream recordings) throws Exception {
        var append = compileLeaf(0x1180ab28, 0x1180ac34);
        var flush = compileLeaf(0x1180aa78, 0x1180ab28);
        var erase = compileLeaf(0x1180ac34, 0x1180ad00);
        var reset = compileLeaf(0x1180af44, 0x1180afb4);
        var active = compileLeaf(0x1180af30, 0x1180af44);
        var run = compileLeaf(0x1180a804, 0x1180aa78);
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int i = 0; i < 768; i++) {
                int cmd = i < 512 ? (i & 255) << 8 | 100 : 0x2100 | (i & 255);
                var state = initialState(seed, new AddressSet());
                voiceInputs(state, i < 256 ? 0xffff : 0x5252);
                var cpu = new InputCpu(state);
                runRoutine(reset, state, cpu, 0);
                state.setShort(toAddr(VOICE_CMD), (short)cmd);
                voiceCommand(run, active, state, cpu, result);
                voiceCommand(run, active, state, cpu, result);
            }
            for (int tx : new int[]{0, 1}) {
                for (int raw = 0; raw < 16; raw++) {
                    var trial = startVoice(seed, tx, init, rings, task, restore, reset, erases);
                    var state = trial.state;
                    var cpu = new InputCpu(state);
                    feedVoice(trial, 0x3000 | (raw << 8));
                    voiceCommand(run, active, state, cpu, erases);
                    outputNotification(trial, erases);
                    eraseSteps(erase, trial, cpu, erases);
                }
                for (int channel : new int[]{0, 2, 4, 15}) {
                    for (int blocks = 0; blocks <= 8; blocks++) {
                        var rec = startVoice(seed, tx, init, rings, task, restore, reset, recordings);
                        recordVoice(rec, channel, blocks, 0, run, active, append, flush, recordings);
                    }
                    for (int prior : new int[]{14998, 14999, 15000}) {
                        var rec = startVoice(seed, tx, init, rings, task, restore, reset, recordings);
                        recordVoice(rec, channel, prior == 14998 ? 8 : 4, prior,
                            run, active, append, flush, recordings);
                    }
                }
                var trial = startVoice(seed, tx, init, rings, task, restore, reset, result);
                var state = trial.state;
                var cpu = new InputCpu(state);
                for (int cmd : new int[]{0x1000, 0x1000, 0, 0x2164, 0x0100, 0x1100, 0x2064, 0x3f00, 0,
                        0x1000, 0x0300, 0x2164, 0x0200}) {
                    feedVoice(trial, cmd);
                    voiceCommand(run, active, state, cpu, result);
                    outputNotification(trial, result);
                }
                // No injected notification words. Keep the command and UART
                // state while the post-envelope INT5 window counts blocks.
                state.setInt(toAddr(0x11835d68), 0x11827ca0);
                state.setShort(toAddr(BLOCK_INDEX), (short)0);
                state.setShort(toAddr(BLOCK_INDEX + 2), (short)1);
                for (int block = 0; block < 101; block++) {
                    outputBlock(output, state, block, result);
                    if (block >= 99) outputNotification(trial, result);
                }
            }
        }
    }

    private void outputNotification(CommandTrial trial, ByteArrayOutputStream result) throws Exception {
        var state = trial.state;
        state.setInt(currentProgram.getRegister("B15").getAddress(), SP);
        state.setInt(currentProgram.getRegister("B3").getAddress(), RETURN);
        trial.feed();
        result.writeBytes(state.inspectConcrete(toAddr(DVS), 20));
        result.write(trial.ports.size());
        trial.ports.writeTo(result);
    }

    private void executeAudioOut(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result init,
            C6000PipelineCompiler.Result rings, C6000PipelineCompiler.Result task,
            C6000PipelineCompiler.Result restore, int seed, boolean dropTx, ByteArrayOutputStream result) throws Exception {
        var trial = new CommandTrial(seed, task, restore, new ByteArrayOutputStream());
        var state = trial.state;
        runUart(init, state, 1);
        runUart(rings, state, 2);
        state.setInt(toAddr(LSR), 0x20);
        initAudioFloat(state);
        trial.feed(0xf0);
        state.setShort(toAddr(TX_ACTIVE), (short)1);
        // Inject two initial DVS requests, not the two periodic pending words.
        state.setShort(toAddr(DVS), (short)0x12);
        state.setShort(toAddr(DVS + 18), (short)0x13);
        outputNotification(trial, result);
        state.setInt(toAddr(0x11835d68), 0x11827ca0);
        state.setShort(toAddr(BLOCK_INDEX), (short)0);
        state.setShort(toAddr(BLOCK_INDEX + 2), (short)1);
        for (int block = 0; block < 102; block++) {
            outputBlock(run, state, block, result);
            // In the control, drop TX only during service of the first repeat.
            if (dropTx && block >= 100) state.setShort(toAddr(TX_ACTIVE), (short)(block - 100));
            if (block >= 99) outputNotification(trial, result);
        }
        // Two controls: only one source active, with its counter about to wrap.
        for (int i = 0; i < 2; i++) {
            state.setShort(toAddr(DVS + 2), (short)(i == 0 ? 1 : 0));
            state.setShort(toAddr(DVS + 12), (short)i);
            state.setShort(toAddr(DVS + 4), (short)-1);
            state.setShort(toAddr(DVS + 8), (short)-1);
            outputBlock(run, state, 102 + i, result);
        }
    }

    private void executeInput(C6000PipelineCompiler.Result input, int seed, ByteArrayOutputStream result)
            throws Exception {
        // Two held-low blocks, then enough high blocks to expire the mute
        // and observe the first unmuted block. Keep live latch and count RAM.
        var state = inputState(seed, 1, 0, 99, 4);
        for (int i = 0; i < 18; i++) {
            state.setShort(toAddr(TX_ACTIVE), (short)(i % 2));
            inputBlock(input, state, i == 0 ? 0 : i == 1 ? ~512 : 512, i % 12, i % 2, result);
        }
        for (int bank : new int[]{0, 1}) {
            for (int block = 0; block < 12; block++) {
                for (int mute : new int[]{0, 1, 31, 32, 33, 65535}) {
                    int previous = block % 2;
                    int gpio = bank == 0 ? 512 : -1;
                    state = inputState(seed, previous, mute, block, 2 + block % 3 * 2);
                    state.setShort(toAddr(TX_ACTIVE), (short)bank);
                    inputBlock(input, state, gpio, block, bank, result);
                }
            }
        }
    }

    private static final int SWITCH = 0x11803a80, SWITCH_STATE = 0x11825c78;
    private static final Set<Integer> RESET_CALLS = Set.of(
        0x11811958, 0x1181190c, 0x1181180c, 0x118061a4, 0x11813450, 0x11813164,
        0x118111c4, 0x1180a044, 0x1180c100, 0x11815b80, 0x1180b840);

    private C6000PipelineCompiler.Result compileDispatch(int entry, AddressSet body,
            Set<Integer> targets) throws Exception {
        return compileDispatch(entry, body, targets, new AddressSet());
    }

    private C6000PipelineCompiler.Result compileDispatch(int entry, AddressSet body,
            Set<Integer> targets, AddressSet lookahead) throws Exception {
        return compileDispatch(entry, body, targets, lookahead, false);
    }

    private C6000PipelineCompiler.Result compileDispatch(int entry, AddressSet body,
            Set<Integer> targets, AddressSet lookahead, boolean storeTail) throws Exception {
        var memory = currentProgram.getMemory();
        var saved = new java.util.HashMap<Address, Integer>();
        // Only in the disposable import. Observe caller dispatch and arguments,
        // not helper effects. The main prologue links through A3; other calls use B3.
        try {
            for (int target : targets) {
                var at = toAddr(target);
                var header = toAddr((target & ~31) + 28);
                saved.put(at, memory.getInt(at));
                // Two ePWM targets can share the same compact header.
                saved.putIfAbsent(header, memory.getInt(header));
                if (memory.getInt(header) >>> 28 == 14) {
                    // Dropping a compact header must not change caller or
                    // initializer instructions earlier in the same packet.
                    if (body.intersects(header.subtract(28), header)) {
                        throw new IllegalStateException("Shared compact dispatch packet");
                    }
                    memory.setInt(header, 0);
                }
                int cross = entry == DSP_MAIN && target == SAVE ? 1 << 12 : 0;
                memory.setInt(at, (1 << 23) | cross | (3 << 18) | (5 << 13) | 0x362);
                body.add(at, at.add(3));
            }
            return storeTail ? compileLeaf(entry, body) : compileRoutine(entry, body, body.union(lookahead));
        } finally {
            for (var word : saved.entrySet()) memory.setInt(word.getKey(), word.getValue());
        }
    }

    private void switchBlock(C6000PipelineCompiler.Result check, BytesPcodeExecutorState state,
            int gpio, int seed, ByteArrayOutputStream result) throws Exception {
        // Supply the call boundary anew, preserving RAM between staged calls.
        state.setInt(toAddr(GPIO_INPUT), gpio);
        state.setInt(currentProgram.getRegister("B3").getAddress(), RETURN);
        var a10 = currentProgram.getRegister("A10").getAddress();
        var a11 = currentProgram.getRegister("A11").getAddress();
        state.setInt(a10, seed);
        state.setInt(a11, ~seed);
        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(check.code()), library.getSymbols(cpu.getLanguage()));
        for (int i = 0; !frame.isFinished() && i < 10000; i++) {
            int pc = check.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (RESET_CALLS.contains(pc)) {
                // Width zero distinguishes a helper entry from a memory access.
                for (int j = 0; j < 4; j++) cpu.events.write(pc >>> (8*j));
                cpu.events.write(0);
            }
            cpu.step(frame, library);
        }
        if (!frame.isBranch() || state.inspectInt(a10) != seed || state.inspectInt(a11) != ~seed ||
            state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != RETURN ||
            state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
            throw new IllegalStateException("Unexpected TX/RX switch return");
        }
        cpu.events.writeTo(result);
    }

    private void switchState(BytesPcodeExecutorState state, int previous, int saved, int recheck) {
        state.setShort(toAddr(SWITCH_STATE), (short)saved);
        state.setShort(toAddr(SWITCH_STATE + 6), (short)recheck);
        state.setShort(toAddr(SWITCH_STATE + 8), (short)previous);
    }

    private void executeSwitch(C6000PipelineCompiler.Result check, C6000PipelineCompiler.Result input,
            int seed, ByteArrayOutputStream result) throws Exception {
        for (int gpio : new int[]{0, 1 << 28, ~(1 << 28), -1}) {
            for (int previous : new int[]{0, 1, 2}) {
                for (int saved : new int[]{0, 1, 2}) {
                    for (int recheck : new int[]{0, 1, 65535}) {
                        var state = initialState(seed, new AddressSet());
                        switchState(state, previous, saved, recheck);
                        switchBlock(check, state, gpio, seed, result);
                    }
                }
            }
        }
        // Keep GP0[9] high throughout. Feed the actual switch outputs into
        // the existing input window, including the live mute and TX flag.
        var state = inputState(seed, 1, 0, 99, 4);
        switchState(state, 0, 0, 0);
        for (int i = 0; i < 18; i++) {
            int gpio = 512 | (i < 2 ? 0 : 1 << 28);
            switchBlock(check, state, gpio, seed, result);
            inputBlock(input, state, gpio, i % 12, i % 2, result);
        }
    }

    private static final int STREAM = 0x1180f9c0, RX_MPY = 0x11809b58, TX_MPY = 0x11809504;

    private record Stream(C6000PipelineCompiler.Result schedule, PcodeOp[] rx, PcodeOp[] tx) {}

    private Stream compileStream() throws Exception {
        // Coalesce adjacent EDMA, McASP, INTC and ABI helpers. The scheduler
        // also decodes past the terminal CALLP; enforce the exit during execution.
        var body = new AddressSet();
        for (int[] span : new int[][]{
                {0x1180f9c0, 0x1180fc5f}, {0x11805100, 0x118051d7}, {0x11805260, 0x118052a3},
                {0x118055e4, 0x1180560f}, {0x11809500, 0x1180952b}, {0x11809540, 0x118095ab},
                {0x118095c8, 0x118095d3}, {0x118095e8, 0x118095f7}, {0x11809614, 0x11809647},
                {0x11809680, 0x118097b7}, {0x11809824, 0x11809873}, {0x11809894, 0x1180989f},
                {0x118098a8, 0x11809913}, {0x11809928, 0x1180993f}, {0x11809958, 0x11809983},
                {0x118099c0, 0x11809b43}, {0x11809b54, 0x11809b8b}, {0x11809ba0, 0x11809bc7},
                {0x1180f868, 0x1180f86b}, {0x11815cc8, 0x11815d1f}, {0x11815d38, 0x11815d5f},
                {0x11817360, 0x11817363}, {0x11817380, 0x11817393}}) {
            body.add(toAddr(span[0]), toAddr(span[1]));
        }
        C6000PacketContext.prime(currentProgram, body, monitor);
        var decoder = new ghidra.app.util.PseudoDisassembler(currentProgram);
        var memory = currentProgram.getMemory();
        var saved = new java.util.HashMap<Address, Integer>();
        var rx = decoder.disassemble(toAddr(RX_MPY));
        var tx = decoder.disassemble(toAddr(TX_MPY));
        for (var op : List.of(rx, tx)) {
            if (!op.toString().equals("MPY32.M2 B1,A6,B0") || (memory.getInt(op.getAddress()) & 1) != 0) {
                throw new IllegalStateException("Unexpected FIFO multiply");
            }
        }
        // The compiler has no MPY32 phase contract. Execute each instruction's
        // own SLEIGH arithmetic separately at its issue boundary, not its latency.
        var rxOps = rx.getPcode();
        var txOps = tx.getPcode();
        try {
            for (int pc : new int[]{RX_MPY, TX_MPY, AUDIO_SETUP, RESTORE, RESTORE + 28}) {
                saved.put(toAddr(pc), memory.getInt(toAddr(pc)));
                memory.setInt(toAddr(pc), 0);
            }
            // Dispatch the nested setup and final restore as separate schedules.
            memory.setInt(toAddr(AUDIO_SETUP), (1 << 23) | (3 << 18) | (5 << 13) | 0x362);
            memory.setInt(toAddr(RESTORE), (5 << 13) | 0x120);
            return new Stream(compileRoutine(STREAM, body), rxOps, txOps);
        } finally {
            for (var word : saved.entrySet()) memory.setInt(word.getKey(), word.getValue());
        }
    }

    private static class StreamCpu extends PeripheralCpu {
        private final int[] status;
        private int reads;

        StreamCpu(BytesPcodeExecutorState state, int[] status) {
            super(state);
            this.status = status;
        }

        @Override
        protected void beforeLoad(PcodeOp op, AddressSpace space, byte[] off, int size) {
            if (arithmetic.toLong(off, Purpose.LOAD) != MCASP + 0xc0) return;
            if (size != 4 || reads == status.length) throw new IllegalStateException("Unexpected XSTAT read");
            state.setVarInternal(space, off, size, arithmetic.fromConst(status[reads++], 4));
        }
    }

    private void executeStream(Stream stream, C6000PipelineCompiler.Result setup,
            C6000PipelineCompiler.Result restore, int seed, int[] status, ByteArrayOutputStream result)
            throws Exception {
        var state = initialState(seed, new AddressSet());
        var cpu = new StreamCpu(state, status);
        var csr = currentProgram.getRegister("CSR").getAddress();
        var ier = currentProgram.getRegister("IER").getAddress();
        state.setInt(csr, 1);
        state.setInt(ier, 0x50);
        state.setInt(currentProgram.getRegister("IFR").getAddress(), 0x70);
        for (int off : new int[]{0x240, 0x244, 0x248, 0x24c, 0x260, 0x2230, 0x2260, 0x4000, 0x4020}) {
            state.setInt(toAddr(EDMA + off), 0);
        }
        for (int off : new int[]{0x10, 0x14, 0x44, 0x70, 0x74, 0x7c, 0xbc, 0x180, 0x184}) {
            state.setInt(toAddr(MCASP + off), 0);
        }
        state.setInt(toAddr(0x01800104), seed);
        state.setInt(toAddr(0x01800108), seed);
        loadDmaTemplates(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var schedule = stream.schedule();
        var frame = cpu.begin(Arrays.asList(schedule.code()), library.getSymbols(cpu.getLanguage()));
        int setups = 0, products = 0, idle = 0;
        for (int i = 0; !frame.isFinished() && i < 100000; i++) {
            int pc = schedule.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (pc == AUDIO_SETUP) {
                setups++;
                runRoutine(setup, state, cpu, 0, 0x1180fa38, SP - 56);
            }
            if (pc == RX_MPY || pc == TX_MPY) {
                if (pc != (products++ == 0 ? RX_MPY : TX_MPY) ||
                    state.inspectInt(currentProgram.getRegister("B1").getAddress()) != 1 ||
                    state.inspectInt(currentProgram.getRegister("A6").getAddress()) != 1) {
                    throw new IllegalStateException("Unexpected FIFO inputs");
                }
                var multiply = cpu.begin(Arrays.asList(pc == RX_MPY ? stream.rx() : stream.tx()),
                    library.getSymbols(cpu.getLanguage()));
                for (int step = 0; !multiply.isFinished() && step < 100; step++) cpu.step(multiply, library);
                if (!multiply.isFinished() || multiply.isBranch() ||
                    state.inspectInt(currentProgram.getRegister("B0").getAddress()) != 1) {
                    throw new IllegalStateException("Bad FIFO product");
                }
            }
            // The five idle cycles of the last CALLP share the next issue address.
            if (pc == 0x1180fc24) idle++;
            if (pc > 0x1180fc24 && pc <= 0x1180fc5f) throw new IllegalStateException("Past final call");
            if (pc == RESTORE) {
                if (setups != 1 || products != 2 || idle != 5 || cpu.reads != status.length ||
                    state.inspectInt(currentProgram.getRegister("A3").getAddress()) != 0x1180fc24 ||
                    state.inspectInt(ier) != 0x170 || state.inspectInt(csr) != 1) {
                    throw new IllegalStateException("Unexpected McASP0 startup path");
                }
                runRoutine(restore, state, cpu, 0);
                cpu.events.writeTo(result);
                return;
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("McASP0 startup did not reach restore");
    }

    private static final int MCASP_INIT = 0x1180f810, MCASP = 0x01d00000, INT8 = 0x1180f6c0;
    private static final int MCASP_COUNT = 0x11835db0;

    private C6000PipelineCompiler.Result compileMcaspReset() throws Exception {
        var body = new AddressSet(toAddr(MCASP_INIT), toAddr(0x1180f867));
        body.add(toAddr(0x11815a20), toAddr(0x11815b7f)); // PSC transitions
        body.add(toAddr(0x11817240), toAddr(0x11817277)); // Pin mux
        body.add(toAddr(0x1180990c), toAddr(0x11809913)); // RX reset
        body.add(toAddr(0x118095c8), toAddr(0x118095d3)); // TX reset
        return compileRoutine(MCASP_INIT, body);
    }

    private Handler compileMcaspInterrupt() throws Exception {
        var body = new AddressSet(toAddr(INT8), toAddr(0x1180f80f));
        body.add(toAddr(0x118098a0), toAddr(0x118098a7)); // RX status
        body.add(toAddr(0x11809540), toAddr(0x11809547)); // TX status
        body.add(toAddr(0x11815d20), toAddr(0x11815d37)); // Event clear
        return compileHandler(INT8, body, Set.of(0x1180f7f4L));
    }

    private void executeMcasp(C6000PipelineCompiler.Result pins, C6000PipelineCompiler.Result reset,
            Handler handler, int seed, ByteArrayOutputStream result) throws Exception {
        var writes = new AddressSet();
        var state = initialState(seed, writes);
        initializePins(pins, seed, state, new PeripheralCpu(state));
        for (int psc : new int[]{0x01c10000, 0x01e27000}) state.setInt(toAddr(psc + 0x128), 0);
        for (int module : new int[]{0x01e2781c, 0x01c10800, 0x01c10804}) state.setInt(toAddr(module), 3);
        var cpu = new PeripheralCpu(state);
        runRoutine(reset, state, cpu, 0);
        cpu.record(result);

        // This is not a running McASP. Cross both data-ready flags with
        // no other bits, all other bits and every independent one-bit input.
        state.setInt(toAddr(MCASP_COUNT), -1);
        for (int flags = 0; flags < 4; flags++) {
            for (int variant = 0; variant < 64; variant++) {
                int rx = (flags & 2) << 4, tx = (flags & 1) << 5;
                if (variant == 1) {
                    rx |= ~0x20;
                    tx |= ~0x20;
                } else if (variant > 1) {
                    int bit = (variant - 2) / 2;
                    int mask = 1 << (bit >= 5 ? bit + 1 : bit);
                    if ((variant & 1) == 0) rx |= mask;
                    else tx |= mask;
                }
                state.setInt(toAddr(MCASP + 0x80), rx);
                state.setInt(toAddr(MCASP + 0xc0), tx);
                cpu = new PeripheralCpu(state);
                runHandler(handler, state, writes, cpu, null);
                cpu.record(result);
                result.write(state.inspectConcrete(toAddr(MCASP_COUNT), 12));
            }
        }
    }

    private void initializePins(C6000PipelineCompiler.Result pins, int seed,
            BytesPcodeExecutorState state, PeripheralCpu cpu) throws Exception {
        for (int mux : new int[]{0, 1, 2, 4, 7, 16, 17}) {
            state.setInt(toAddr(0x01c14120 + 4 * mux), seed);
        }
        state.setInt(toAddr(0x01e26088), seed);
        runRoutine(pins, state, cpu, 0);
    }

    private void executeCodec(C6000PipelineCompiler.Result pins, C6000PipelineCompiler.Result codec,
            int seed, ByteArrayOutputStream result) throws Exception {
        var writes = new AddressSet();
        var state = initialState(seed, writes);
        // Both routines are stackless: log every access, even the delay loop.
        var cpu = new PeripheralCpu(state, true);
        initializePins(pins, seed, state, cpu);
        // Only the seven words after the leading pad are readable. A third
        // trial changes all three fields and the unused high byte in RAM.
        for (int i = 1; i <= 7; i++) {
            var at = toAddr(CODEC_TABLE + 4 * i);
            int word = currentProgram.getMemory().getInt(at);
            state.setInt(at, seed == -1 ? 0xa5010203 * i : word);
        }
        state.setInt(toAddr(SPINS), seed);
        writes.clear();
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(codec.code()), library.getSymbols(cpu.getLanguage()));
        int calls = 0;
        for (int i = 0; !frame.isFinished() && i < 4000000; i++) {
            if (codec.cycleStarts().getOrDefault(frame.index(), -1L) == DELAY) calls++;
            cpu.step(frame, library);
        }
        // The bit-bang routine saves the incoming link in A9, not B3.
        if (!frame.isBranch() || calls != 190 ||
            state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != RETURN ||
            state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP ||
            state.inspectInt(toAddr(SPINS)) != seed + 19780) {
            throw new IllegalStateException("Unexpected codec return or delay count");
        }
        cpu.events.writeTo(result);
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
        return compileLeaf(first, new AddressSet(toAddr(first), toAddr(end - 1)));
    }

    private C6000PipelineCompiler.Result compileLeaf(int first, AddressSet body) throws Exception {
        return compileStoreTailLeaf(first, body).schedule();
    }

    private C6000PipelineCompiler.StoreTailResult compileStoreTailLeaf(int first, AddressSet body)
            throws Exception {
        C6000PacketContext.prime(currentProgram, body, monitor);
        var owner = currentProgram.getFunctionManager().createFunction(
            "probe_" + Integer.toHexString(first), toAddr(first), body, SourceType.USER_DEFINED);
        try {
            var compiler = new C6000PipelineCompiler(currentProgram, owner, Set.of());
            // Each invocation starts drained, with no incoming E1 writes.
            // The isolated schedule can still have pending stores when the return lands.
            var tail = new C6000PipelineCompiler.StoreTailContract(2,
                "Isolated schedule: no caller, interrupt or observer issues during two idle advances");
            var result = compiler.compileStoreTail(tail);
            if (!result.schedule().covered().hasSameAddresses(body)) throw new IllegalStateException("Bad scope");
            return result;
        } finally {
            // The INT5 input schedule also owns both CW edge helpers.
            currentProgram.getFunctionManager().removeFunction(toAddr(first));
        }
    }

    private static final int MODFF = 0x11816f80, ROUNDF = 0x11816e80, TRUNCF = 0x118173c0;

    private class RoundingTrial extends InputCpu {
        final BytesPcodeExecutorState ram;

        RoundingTrial(BytesPcodeExecutorState ram) {
            super(ram);
            this.ram = ram;
        }

        Address reg(String name) { return currentProgram.getRegister(name).getAddress(); }

        void boundary(int pc, String... extra) {
            for (int i = 0; i < 4; i++) events.write(pc >>> (8 * i));
            events.write(0);
            for (String name : List.of("B3", "B15", "A4")) events.writeBytes(ram.inspectConcrete(reg(name), 4));
            for (String name : extra) events.writeBytes(ram.inspectConcrete(reg(name), 4));
            if (pc == MODFF) {
                events.writeBytes(ram.inspectConcrete(reg("B4"), 4));
                // Inspect the previous destination without adding a CPU load.
                events.writeBytes(ram.inspectConcrete(toAddr(ram.inspectInt(reg("B4"))), 4));
            }
        }

        void call(C6000PipelineCompiler.Result run, int entry) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int resume = RETURN;
            for (int i = 0; !frame.isFinished() && i < 10000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                // The link PC also labels idle cycles before the call. Only
                // start watching for it on actual entry to the splitter.
                if (pc == MODFF) resume = ram.inspectInt(reg("B3"));
                if (pc == entry || pc == MODFF || pc == resume) boundary(pc);
                step(frame, library);
            }
            if (!frame.isBranch()) throw new IllegalStateException("Incomplete RTS rounding call");
            boundary(ram.inspectInt(getLanguage().getProgramCounter().getAddress()));
        }

        void pair(C6000PipelineCompiler.Result run, int entry, int seed, int magnitude,
                ByteArrayOutputStream result) throws Exception {
            initAudioFloat(ram);
            int sp = seed == 0 ? SP : SP - 256;
            ram.setInt(reg("B15"), sp);
            ram.setInt(reg("A10"), seed ^ 0xa10);
            ram.setInt(reg("A11"), seed ^ 0xa11);
            ram.setInt(reg("B10"), seed ^ 0xb10);
            for (int a = sp - 40; a <= sp + 4; a += 4) ram.setInt(toAddr(a), seed ^ a);
            for (int a = ERRNO - 4; a <= ERRNO + 4; a += 4) ram.setInt(toAddr(a), seed ^ a);
            // Supply only the arguments on the second call. Carry the actual
            // registers and stack across the sign change, reversing order by seed.
            int first = seed == 0 ? magnitude : magnitude | Integer.MIN_VALUE;
            for (int word : new int[]{first, first ^ Integer.MIN_VALUE}) {
                ram.setInt(reg("A4"), word);
                if (entry == MODFF) ram.setInt(reg("B4"), sp - (seed == 0 ? 32 : 36));
                call(run, entry);
                if (ram.inspectInt(reg("A10")) != (seed ^ 0xa10) || ram.inspectInt(reg("A11")) != (seed ^ 0xa11) ||
                        ram.inspectInt(reg("B10")) != (seed ^ 0xb10) || ram.inspectInt(reg("B14")) != 0x11835d28) {
                    throw new IllegalStateException("Clobbered RTS rounding register");
                }
                events.writeBytes(ram.inspectConcrete(toAddr(sp - 40), 48));
                events.writeBytes(ram.inspectConcrete(toAddr(ERRNO - 4), 12));
            }
            events.writeTo(result);
        }
    }

    private byte[] rtsRounding() throws Exception {
        // Compile each wrapper and the full splitter return windows together.
        var split = new AddressSet(toAddr(MODFF), toAddr(0x11816fd7));
        var round = split.union(new AddressSet(toAddr(ROUNDF), toAddr(0x11816ef3)));
        var trunc = split.union(new AddressSet(toAddr(TRUNCF), toAddr(0x118173db)));
        var runs = Map.of(MODFF, compileRoutine(MODFF, split), ROUNDF, compileRoutine(ROUNDF, round),
            TRUNCF, compileRoutine(TRUNCF, trunc));
        int[] magnitudes = {0, 1, 0x7fffff, 0x800000, 0x3e800000, 0x3effffff, 0x3f000000,
            0x3f000001, 0x3f7fffff, 0x3f800000, 0x3f800001, 0x3fbfffff, 0x3fc00000, 0x3fc00001,
            0x40000000, 0x401fffff, 0x40200000, 0x40200001, 0x40300000, 0x4a7fffff, 0x4a800000,
            0x4a800001, 0x4afffffe, 0x4affffff, 0x4b000000, 0x4b000001, 0x4b7fffff, 0x4b800000,
            0x4f000000, 0x7f7fffff};
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int magnitude : magnitudes) {
                for (int entry : new int[]{MODFF, ROUNDF, TRUNCF}) {
                    var trial = new RoundingTrial(initialState(seed, new AddressSet()));
                    trial.pair(runs.get(entry), entry, seed, magnitude, result);
                }
            }
        }
        return result.toByteArray();
    }

    private static final int RTS_COSINE = 0x11813960, COS_TABLE = 0x118333e0;
    private static final int COS_RESUME = 0x11813a04, COS_REDUCED = 0x11813ae8;

    private void writeRtsCosineReports(Path output) throws Exception {
        // The first schedule can return directly or exit on truncf's B3 edge.
        // Keep the whole wrapper and splitter, including their return windows.
        var first = new AddressSet(toAddr(RTS_COSINE), toAddr(COS_RESUME - 1));
        first.add(toAddr(0x11813a40), toAddr(0x11813a47));
        first.add(toAddr(0x11813adc), toAddr(0x11813b93));
        first.add(toAddr(MODFF), toAddr(0x11816fd7));
        first.add(toAddr(ROUNDF), toAddr(0x11816ef3));
        first.add(toAddr(TRUNCF), toAddr(0x118173db));
        var second = new AddressSet(toAddr(COS_RESUME), toAddr(0x11813a3f));
        second.add(toAddr(0x11813a98), toAddr(0x11813b93));
        var entry = compileRoutine(RTS_COSINE, first);
        var resume = compileRoutine(COS_RESUME, second);
        var magnitudes = new ArrayList<Float>(List.of(0f, .25f, .28125f, .75f, 1.25f, 2f, 2.5f,
            3.75f, 4f, 5.5f, 5.953125f, 32.25f, 127.5f, 4096.5f));
        magnitudes.addAll(cosineAxisNeighbors(1, 2, 3, 4, 5, 8));
        Files.write(output.resolveSibling("rts-cosine"), cosineControls(entry, resume, magnitudes),
            java.nio.file.StandardOpenOption.CREATE_NEW);
        Files.write(output.resolveSibling("rts-cosine-folds"),
            cosineControls(entry, resume, cosineAxisNeighbors(9, 12, 2606, 2607)),
            java.nio.file.StandardOpenOption.CREATE_NEW);
    }

    private static List<Float> cosineAxisNeighbors(int... quarterTurns) {
        var magnitudes = new ArrayList<Float>();
        for (int k : quarterTurns) {
            float axis = (float)(k * Math.PI / 2);
            magnitudes.addAll(List.of(Math.nextDown(axis), axis, Math.nextUp(axis)));
        }
        return magnitudes;
    }

    private byte[] cosineControls(C6000PipelineCompiler.Result entry, C6000PipelineCompiler.Result resume,
            List<Float> magnitudes) throws Exception {
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (float magnitude : magnitudes) {
                for (float angle : new float[]{magnitude, -magnitude}) {
                    cosineCall(entry, resume, seed, angle, result);
                }
            }
        }
        return result.toByteArray();
    }

    private void cosineCall(C6000PipelineCompiler.Result entry, C6000PipelineCompiler.Result resume,
            int seed, float angle, ByteArrayOutputStream result) throws Exception {
        var ram = initialState(seed, new AddressSet());
        var cpu = new RoundingTrial(ram);
        initAudioFloat(ram);
        loadCoefficients(ram, COS_TABLE, 16, 0x1181a980);
        if (result.size() == 0) result.writeBytes(ram.inspectConcrete(toAddr(COS_TABLE), 16));
        int sp = seed == 0 ? SP : SP - 256;
        String[] saved = {"A10", "A11", "A12", "A13", "A14", "A15", "B10", "B11", "B12", "B13"};
        for (int i = 0; i < saved.length; i++) ram.setInt(cpu.reg(saved[i]), seed ^ (i + 1));
        ram.setInt(cpu.reg("B15"), sp);
        ram.setInt(cpu.reg("A4"), Float.floatToRawIntBits(angle));
        for (int a = sp - 72; a <= sp + 4; a += 4) ram.setInt(toAddr(a), seed ^ a);
        for (int a = ERRNO - 4; a <= ERRNO + 4; a += 4) ram.setInt(toAddr(a), seed ^ a);
        var library = PcodeUseropLibrary.<byte[]>nil();
        int target = RTS_COSINE;
        for (var run : List.of(entry, resume)) {
            boolean split = false;
            var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
            for (int i = 0; !frame.isFinished() && i < 20000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == ROUNDF) throw new IllegalStateException("Unexpected RTS cosine rounding call");
                // The splitter link labels idle cycles before the call, too.
                if (pc == MODFF) split = true;
                if (pc == RTS_COSINE || pc == TRUNCF || pc == MODFF || (split && pc == 0x118173cc) ||
                        pc == COS_REDUCED) cpu.boundary(pc);
                if (pc == TRUNCF || pc == COS_REDUCED) {
                    cpu.events.writeBytes(ram.inspectConcrete(cpu.reg("B10"), 4));
                    cpu.events.writeBytes(ram.inspectConcrete(cpu.reg(pc == TRUNCF ? "B11" : "B0"), 4));
                    if (pc == COS_REDUCED) cpu.events.writeBytes(ram.inspectConcrete(cpu.reg("A5"), 4));
                }
                cpu.step(frame, library);
            }
            if (!frame.isBranch()) throw new IllegalStateException("Incomplete RTS cosine schedule");
            target = ram.inspectInt(cpu.getLanguage().getProgramCounter().getAddress());
            cpu.boundary(target);
            if (target == RETURN) break;
            if (target != COS_RESUME || !split) throw new IllegalStateException("Bad RTS cosine link");
        }
        if (target != RETURN || ram.inspectInt(cpu.reg("B14")) != 0x11835d28) {
            throw new IllegalStateException("Bad RTS cosine return");
        }
        for (int i = 0; i < saved.length; i++) {
            if (ram.inspectInt(cpu.reg(saved[i])) != (seed ^ (i + 1))) {
                throw new IllegalStateException("Clobbered RTS cosine register");
            }
        }
        cpu.events.writeTo(result);
        result.writeBytes(ram.inspectConcrete(toAddr(sp - 72), 80));
        result.writeBytes(ram.inspectConcrete(toAddr(ERRNO - 4), 12));
    }

    private static final int DIVF = 0x11810660, CLASSIFY_F = 0x118170c0, MPY_HI = 0x11816b80;
    private static final int DIV_PREPARE = 0x11810690, DIV_REFINE = 0x11810970;
    private static final int DIV_ROUND = 0x118109c0, DIV_FINISH = 0x11810a18;

    private Map<Integer, C6000PipelineCompiler.Result> compileSoftDivision() throws Exception {
        var classify = new AddressSet(toAddr(CLASSIFY_F), toAddr(0x118170e3));
        var multiply = new AddressSet(toAddr(MPY_HI), toAddr(0x11816c03));
        var start = new AddressSet(toAddr(DIVF), toAddr(DIV_PREPARE - 1));
        start.add(toAddr(0x11810810), toAddr(0x1181082b));
        var prepare = new AddressSet(toAddr(DIV_PREPARE), toAddr(DIV_REFINE - 1));
        prepare.add(toAddr(0x11810ae0), toAddr(0x11810af3));
        var refine = new AddressSet(toAddr(0x1181096c), toAddr(DIV_ROUND - 1));
        var round = new AddressSet(toAddr(DIV_ROUND), toAddr(DIV_FINISH - 1));
        round.add(toAddr(0x11810a64), toAddr(0x11810af3));
        // CALLP returns stay in the schedule. Ordinary B3 returns end a
        // window; allow two idle advances for E3 stores before resuming.
        return Map.of(CLASSIFY_F, compileRoutine(CLASSIFY_F, classify),
            MPY_HI, compileLeaf(MPY_HI, multiply), DIVF, compileLeaf(DIVF, start.union(classify)),
            DIV_PREPARE, compileLeaf(DIV_PREPARE, prepare.union(multiply)),
            DIV_REFINE, compileLeaf(DIV_REFINE, refine.union(multiply)),
            DIV_ROUND, compileLeaf(DIV_ROUND, round.union(multiply)),
            DIV_FINISH, compileRoutine(DIV_FINISH, 0x11810af4, false));
    }

    private class SoftDivisionTrial extends InputCpu {
        final BytesPcodeExecutorState ram;
        final ByteArrayOutputStream calls = new ByteArrayOutputStream();
        final Address link = currentProgram.getRegister("B3").getAddress();
        final Address sp = currentProgram.getRegister("B15").getAddress();
        final Address a4 = currentProgram.getRegister("A4").getAddress();
        final Address b4 = currentProgram.getRegister("B4").getAddress();

        SoftDivisionTrial(int seed) {
            this(initialState(seed, new AddressSet()));
        }

        SoftDivisionTrial(BytesPcodeExecutorState ram) {
            super(ram);
            this.ram = ram;
            initAudioFloat(ram);
        }

        void boundary(int target) {
            if (ram.inspectInt(link) != target || ram.inspectInt(sp) != (target == RETURN ? SP : SP - 64)) {
                throw new IllegalStateException("Bad software division link or stack");
            }
        }

        int window(C6000PipelineCompiler.Result run) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int resume = 0;
            for (int i = 0; !frame.isFinished() && i < 50000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == CLASSIFY_F || pc == MPY_HI) {
                    if (resume != 0) throw new IllegalStateException("Nested division helper");
                    resume = ram.inspectInt(link);
                    boundary(resume);
                    calls.writeBytes(ram.inspectConcrete(link, 4));
                    calls.writeBytes(ram.inspectConcrete(a4, 4));
                    if (pc == MPY_HI) calls.writeBytes(ram.inspectConcrete(b4, 4));
                } else if (pc == resume && (pc == 0x11810678 || pc == 0x11810984)) {
                    // The same PC also marks idle cycles before the CALLP callee enters.
                    boundary(resume);
                    calls.writeBytes(ram.inspectConcrete(a4, 4));
                    resume = 0;
                }
                step(frame, library);
            }
            int target = ram.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress());
            if (!frame.isBranch() || target != (resume == 0 ? RETURN : resume)) {
                throw new IllegalStateException("Unexpected software division return");
            }
            boundary(target);
            if (resume != 0) calls.writeBytes(ram.inspectConcrete(a4, 4));
            return target;
        }

        void trial(Map<Integer, C6000PipelineCompiler.Result> runs, int entry, int a, int b,
                ByteArrayOutputStream result) throws Exception {
            ram.setInt(toAddr(SP - 76), 0x5aa55aa5);
            ram.setInt(toAddr(SP + 4), 0xa55aa55a);
            ram.setInt(a4, a);
            if (entry != CLASSIFY_F) ram.setInt(b4, b);
            if (entry == DIVF) {
                loadCoefficients(ram, 0x11833440, 8, 0x1181a9c0);
                calls.writeBytes(ram.inspectConcrete(a4, 4));
                calls.writeBytes(ram.inspectConcrete(b4, 4));
            }
            // At most the entry, preparation, five refinements, rounding and finish.
            int pc = entry;
            for (int i = 0; pc != RETURN && i < 9; i++) {
                var run = runs.get(pc);
                if (run == null) throw new IllegalStateException("Unknown division continuation");
                pc = window(run);
            }
            if (pc != RETURN || ram.inspectInt(toAddr(SP - 76)) != 0x5aa55aa5 ||
                    ram.inspectInt(toAddr(SP + 4)) != 0xa55aa55a) {
                throw new IllegalStateException("Incomplete software division or stack overrun");
            }
            if (entry == DIVF) calls.writeBytes(ram.inspectConcrete(a4, 4));
            calls.writeTo(result);
            events.writeTo(result);
        }
    }

    private void executeSoftDivision(Map<Integer, C6000PipelineCompiler.Result> runs,
            ByteArrayOutputStream result) throws Exception {
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int a : new int[]{0, 0x80000000, 1, 0x80000001, 0x007fffff, 0x807fffff, 0x00800000,
                    0x80800000, 0x3f800000, 0xbf800000, 0x7f7fffff, 0xff7fffff, 0x7f800000, 0xff800000,
                    0x7fc01234, 0xffc01234, 0x7fa01234, 0xffa01234}) {
                new SoftDivisionTrial(seed).trial(runs, CLASSIFY_F, a, 0, result);
            }
            for (int[] pair : new int[][]{{0, -1}, {1, -1}, {0xffff, 0x10001}, {0x10001, 0x10001},
                    {0x7fffffff, 2}, {0x80000000, 2}, {0x80000000, 0x80000000}, {0xaaaaaaaa, 0x55555555},
                    {0xffff0001, 0x1ffff}, {-1, -1}}) {
                new SoftDivisionTrial(seed).trial(runs, MPY_HI, pair[0], pair[1], result);
            }
            for (int low : new int[]{0, 1, 4095, 299, 300, 301}) {
                new SoftDivisionTrial(seed).trial(runs, DIVF, Float.floatToRawIntBits(3000 - 10 * low),
                    Float.floatToRawIntBits(12000), result);
            }
            for (float[] pair : new float[][]{{1, 1}, {1, 3}, {-1, -7}, {-7, 2}, {3, -5}, {7, 10}, {3, 7}, {1, 2.4f},
                    {0.125f, 3}, {Float.MIN_NORMAL, 1}, {Float.MIN_NORMAL, 2}, {Float.MAX_VALUE, 0.5f},
                    {Float.MAX_VALUE, Float.MIN_NORMAL}, {Float.MAX_VALUE, Float.MAX_VALUE}}) {
                new SoftDivisionTrial(seed).trial(runs, DIVF, Float.floatToRawIntBits(pair[0]),
                    Float.floatToRawIntBits(pair[1]), result);
            }
            int one = 0x3f800000, inf = 0x7f800000;
            for (int[] pair : new int[][]{{one - 1, one + 1}, {one + 1, one - 1}, {0, 0x80000000},
                    {0x80000000, one}, {1, one}, {0x007fffff, 0xbf800000}, {one, 0x80000000},
                    {one, 0x807fffff}, {one, 0xff800000}, {inf, 0xbf800000}, {inf, inf},
                    {0x7fc01234, one}, {one, 0xffa01234}, {0xffa01234, 0x7fc01234},
                    // Both sides of the index 5 boundaries, plus a signed interior trial.
                    {one, 0x3fcfffff}, {one, 0x3fd00000}, {0xc0400000, 0x3fd80000},
                    {one, 0x3fdfffff}, {one, 0x3fe00000}}) {
                new SoftDivisionTrial(seed).trial(runs, DIVF, pair[0], pair[1], result);
            }
        }
    }

    private static final int TAN = 0x11813fe0, TAN_RESUME = 0x1181404c;
    private static final int TAN_REDUCED = 0x118140f0, TAN_CLAMPED = 0x11814108;
    private static final int TAN_ODD = 0x11814184, TAN_EVEN = 0x118141cc, TAN_TAIL = 0x118141e0;

    private Map<Integer, C6000PipelineCompiler.Result> compileTangent(
            Map<Integer, C6000PipelineCompiler.Result> division) throws Exception {
        // Keep the signed truncation and split in the first schedule. The other
        // rounding path is reachable in the graph but outside these controls.
        var first = new AddressSet(toAddr(TAN), toAddr(TAN_RESUME - 1));
        first.add(toAddr(0x11814070), toAddr(0x11814073));
        first.add(toAddr(MODFF), toAddr(0x11816fd7));
        first.add(toAddr(ROUNDF), toAddr(0x11816ef3));
        first.add(toAddr(TRUNCF), toAddr(0x118173db));
        // Enter the actual divider in this window, including both classifiers.
        var second = new AddressSet(toAddr(TAN_RESUME), toAddr(0x1181406f));
        second.add(toAddr(0x11814098), toAddr(TAN_ODD - 1));
        second.add(toAddr(0x118141a0), toAddr(TAN_EVEN - 1));
        second.add(toAddr(TAN_TAIL), toAddr(TAN_TAIL + 7));
        second.add(division.get(DIVF).covered());
        var odd = new AddressSet(toAddr(TAN_ODD), toAddr(0x1181419f));
        odd.add(toAddr(0x118141da), toAddr(TAN_TAIL + 7));
        return Map.of(TAN, compileRoutine(TAN, first), TAN_RESUME, compileLeaf(TAN_RESUME, second),
            DIV_PREPARE, division.get(DIV_PREPARE), DIV_REFINE, division.get(DIV_REFINE),
            DIV_ROUND, division.get(DIV_ROUND), DIV_FINISH, division.get(DIV_FINISH),
            TAN_ODD, compileRoutine(TAN_ODD, odd), TAN_EVEN, compileRoutine(TAN_EVEN, TAN_TAIL + 8, false));
    }

    private byte[] rtsTangent(Map<Integer, C6000PipelineCompiler.Result> runs) throws Exception {
        var magnitudes = new ArrayList<Float>(List.of(0f, 0x1p-16f, .25f, .5f, 1.25f, 1.5f, 2.84375f,
            8.8828125f, 4096.5f, Math.nextDown(Math.nextDown((float)(Math.PI / 4)))));
        for (int k : new int[]{1, 2, 3, 4, 5, 6, 35, 65, 127, 233}) {
            float center = (float)(k * Math.PI / 4);
            magnitudes.addAll(List.of(Math.nextDown(center), center, Math.nextUp(center)));
        }
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (float x : magnitudes) {
                for (float angle : new float[]{x, -x}) tangentCall(runs, seed, angle, result);
            }
        }
        return result.toByteArray();
    }

    private void loadTangentTables(BytesPcodeExecutorState ram) throws Exception {
        loadCoefficients(ram, 0x11833400, 4, 0x1181a8a0);
        loadCoefficients(ram, 0x11833408, 8, 0x1181a8b0);
        loadCoefficients(ram, 0x11833440, 8, 0x1181a9c0);
    }

    private void loadTangentTables(BytesPcodeExecutorState ram, ByteArrayOutputStream result) throws Exception {
        loadTangentTables(ram);
        if (result.size() == 0) {
            result.writeBytes(ram.inspectConcrete(toAddr(0x11833400), 4));
            result.writeBytes(ram.inspectConcrete(toAddr(0x11833408), 8));
            result.writeBytes(ram.inspectConcrete(toAddr(0x11833440), 8));
        }
    }

    private void tangentCall(Map<Integer, C6000PipelineCompiler.Result> runs, int seed, float angle,
            ByteArrayOutputStream result) throws Exception {
        var ram = initialState(seed, new AddressSet());
        var cpu = new RoundingTrial(ram);
        initAudioFloat(ram);
        loadTangentTables(ram, result);
        int sp = seed == 0 ? SP : SP - 256;
        int tag = 0;
        for (String name : List.of("A10", "A11", "A12", "A13", "A14", "A15", "B10", "B11", "B12", "B13")) {
            ram.setInt(cpu.reg(name), seed ^ ++tag);
        }
        ram.setInt(cpu.reg("B15"), sp);
        ram.setInt(cpu.reg("A4"), Float.floatToRawIntBits(angle));
        for (int a = sp - 124; a <= sp + 4; a += 4) ram.setInt(toAddr(a), seed ^ a);
        for (int a = ERRNO - 4; a <= ERRNO + 4; a += 4) ram.setInt(toAddr(a), seed ^ a);
        runTangent(runs, cpu, RETURN, sp);
        cpu.events.writeTo(result);
        result.writeBytes(ram.inspectConcrete(toAddr(sp - 124), 4));
        result.writeBytes(ram.inspectConcrete(toAddr(sp + 4), 4));
        result.writeBytes(ram.inspectConcrete(toAddr(ERRNO - 4), 12));
    }

    private void runTangent(Map<Integer, C6000PipelineCompiler.Result> runs, RoundingTrial cpu,
            int link, int sp) throws Exception {
        var ram = cpu.ram;
        if (ram.inspectInt(cpu.reg("B3")) != link || ram.inspectInt(cpu.reg("B15")) != sp) {
            throw new IllegalStateException("Bad RTS tangent entry");
        }
        var before = savedRegisters(ram);
        var library = PcodeUseropLibrary.<byte[]>nil();
        int target = TAN;
        // At most two through divider entry, eight divider continuations and one epilogue.
        for (int window = 0; target != link && window < 11; window++) {
            var run = runs.get(target);
            if (run == null) throw new IllegalStateException("Unknown RTS tangent continuation");
            // The division links also label idle cycles before the divider enters.
            if (target == TAN_EVEN || target == TAN_ODD) cpu.boundary(target);
            var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
            boolean split = false;
            for (int i = 0; !frame.isFinished() && i < 50000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                switch (pc) {
                    case TAN, TAN_RESUME -> cpu.boundary(pc);
                    case ROUNDF -> throw new IllegalStateException("Unexpected RTS tangent rounding call");
                    case TRUNCF -> cpu.boundary(pc, "A12");
                    case MODFF -> {
                        split = true;
                        cpu.boundary(pc);
                    }
                    case 0x118173cc -> { if (split) cpu.boundary(pc); }
                    case TAN_REDUCED -> cpu.boundary(pc, "A5", "B4");
                    case TAN_CLAMPED, DIVF -> cpu.boundary(pc, "B4");
                    case TAN_TAIL -> cpu.boundary(pc, "A10", "A11");
                }
                cpu.step(frame, library);
            }
            target = ram.inspectInt(cpu.getLanguage().getProgramCounter().getAddress());
            if (!frame.isBranch() || target != ram.inspectInt(cpu.reg("B3"))) {
                throw new IllegalStateException("Bad RTS tangent link");
            }
        }
        var after = savedRegisters(ram);
        if (target != link || !Arrays.equals(before, 10, 16, after, 10, 16) ||
                !Arrays.equals(before, 42, 48, after, 42, 48)) {
            throw new IllegalStateException("Bad RTS tangent return or clobbered register");
        }
        cpu.boundary(target);
    }

    private static final int CONTOUR_INIT = 0x11811e6c, CONTOUR_UPDATE = 0x11811d60, CONTOUR_RUN = 0x11811e8c;
    private static final int CONTOUR_COEFF = 0x11811c00, CONTOUR_STATE = 0x118332b8, CONTOUR_CMD = 0x118320a0;

    private class ContourTrial extends FrameTrial {
        final int block;
        final int[][] windows;

        ContourTrial(int seed, int[] control) {
            super(initialState(seed, new AddressSet()), 0);
            initAudioFloat(ram);
            block = SP - (seed == 0 ? 512 : 768);
            windows = new int[][]{{CONTOUR_STATE - 8, 88}, {CONTOUR_CMD - 4, 14}, {SP - 24, 36}, {block - 8, 208}};
            for (var window : windows) {
                var data = new byte[window[1]];
                for (int i = 0; i < data.length; i++) data[i] = (byte)(0x80 | (seed ^ (window[0] + i)));
                ram.setVar(toAddr(window[0]), data.length, false, data);
            }
            ram.setShort(toAddr(CONTOUR_STATE), (short)control[0]);
            ram.setShort(toAddr(CONTOUR_STATE + 2), (short)-2);
            ram.setShort(toAddr(CONTOUR_STATE + 4), (short)3);
            ram.setShort(toAddr(CONTOUR_STATE + 22), (short)control[1]);
            for (int i = 0; i < 3; i++) ram.setShort(toAddr(CONTOUR_CMD + 2 * i), (short)control[2 + i]);
        }

        void executeContour(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result update,
                int link) throws Exception {
            var before = savedRegisters(ram);
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            for (int i = 0; !frame.isFinished() && i < 10000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == CONTOUR_UPDATE && run != update) {
                    // Run the nested update on live state; bridge only its return to init.
                    boundary(pc, "B3", "B15");
                    executeContour(update, update, 0x11811e70);
                } else if (pc == CONTOUR_COEFF) {
                    // Supply an inert B3 return, not calculated coefficients or a gate.
                    boundary(pc, "B3", "B15");
                } else if (pc == SECTION) {
                    boundary(pc, "B3", "B15", "A4", "B4", "A6", "B6", "A8", "B8");
                    return; // Stop before any sample work. Never reuse this frame.
                }
                step(frame, library);
            }
            var after = savedRegisters(ram);
            if (!frame.isBranch() || ram.inspectInt(getLanguage().getProgramCounter().getAddress()) != link ||
                    !Arrays.equals(before, 10, 16, after, 10, 16) || !Arrays.equals(before, 42, 48, after, 42, 48)) {
                throw new IllegalStateException("Bad RX Contour return");
            }
            boundary(link, "B3", "B15");
        }

        void window(int entry, C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result update,
                ByteArrayOutputStream out) throws Exception {
            events.reset();
            ram.setInt(currentProgram.getRegister("A4").getAddress(), block);
            boundary(entry, "B3", "B15", "A4");
            executeContour(run, update, RETURN);
            events.writeTo(out);
            for (var window : windows) out.writeBytes(ram.inspectConcrete(toAddr(window[0]), window[1]));
        }
    }

    private byte[] rxContour() throws Exception {
        var update = compileDispatch(CONTOUR_UPDATE, new AddressSet(toAddr(CONTOUR_UPDATE), toAddr(CONTOUR_INIT - 1)),
            Set.of(CONTOUR_COEFF));
        var init = compileDispatch(CONTOUR_INIT, new AddressSet(toAddr(CONTOUR_INIT), toAddr(CONTOUR_RUN - 1)),
            Set.of(CONTOUR_UPDATE));
        var run = compileDispatch(CONTOUR_RUN, new AddressSet(toAddr(CONTOUR_RUN), toAddr(0x11811fef)),
            Set.of(CONTOUR_COEFF, SECTION));
        // Cached code, gate, then slots 0x4a..0x4c. Level and width start at -2 and 3.
        int[][] controls = {{7,1,0x8007,-2,3}, {7,1,0,4,0}, {0,0,1,-2,3}, {0,0,0,-2,3},
            {0,0,0x1000,-2,0}, {0,0,0,-4,3}, {7,1,0x1000,-2,3}, {7,1,7,-3,3}, {7,1,7,-2,0},
            {7,1,0xffff,-32768,0x7fff}, {7,0,7,-2,3}, {0,0x8000,0,-2,3}, {7,1,8,-2,3},
            {7,1,7,2,0x8000}, {7,1,7,-2,0xffff}, {7,0,0x1008,-3,0}};
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int entry : new int[]{CONTOUR_INIT, CONTOUR_UPDATE, CONTOUR_RUN}) {
                var routine = entry == CONTOUR_INIT ? init : entry == CONTOUR_UPDATE ? update : run;
                for (int i = 0; i < (entry == CONTOUR_INIT ? 3 : controls.length); i++) {
                    var trial = new ContourTrial(seed, controls[i]);
                    trial.window(entry, routine, update, result);
                    if (entry != CONTOUR_RUN) trial.window(entry, routine, update, result);
                }
            }
        }
        return result.toByteArray();
    }

    private class ContourCoeffTrial extends FrameTrial {
        final int sp;

        ContourCoeffTrial(int seed, int level, int frequency, int width, int gate) throws Exception {
            super(initialState(seed, new AddressSet()), 0);
            initAudioFloat(ram);
            sp = seed == 0 ? SP : SP - 256;
            for (var window : new int[][]{{CONTOUR_STATE - 8, 88}, {CONTOUR_CMD - 4, 14}, {sp - 32, 44}}) {
                var data = new byte[window[1]];
                for (int i = 0; i < data.length; i++) data[i] = (byte)(0x80 | (seed ^ (window[0] + i)));
                ram.setVar(toAddr(window[0]), data.length, false, data);
            }
            ram.setInt(reg("B15"), sp);
            for (int i = 10; i <= 13; i++) ram.setInt(reg("A" + i), seed ^ i);
            ram.setShort(toAddr(CONTOUR_STATE), (short)(frequency / 10));
            ram.setShort(toAddr(CONTOUR_STATE + 2), (short)level);
            ram.setShort(toAddr(CONTOUR_STATE + 4), (short)width);
            ram.setInt(toAddr(CONTOUR_STATE + 8), Float.floatToRawIntBits(frequency));
            ram.setInt(toAddr(CONTOUR_STATE + 12), Float.floatToRawIntBits(level));
            ram.setInt(toAddr(CONTOUR_STATE + 16), Float.floatToRawIntBits(width == 0 ? 0.5f : width));
            ram.setShort(toAddr(CONTOUR_STATE + 22), (short)gate);
            loadCoefficients(ram, EQ_GAIN, 324, 0x11819e68);
        }

        Address reg(String name) { return currentProgram.getRegister(name).getAddress(); }

        @Override
        void guard(long at, int size) {
            if (!(at >= sp - 24 && at + size <= sp + 4 ||
                  at >= CONTOUR_STATE && at + size <= CONTOUR_STATE + 72 ||
                  at >= EQ_GAIN && at + size <= EQ_GAIN + 324)) {
                throw new IllegalStateException("Unexpected RX Contour coefficient access");
            }
        }

        @Override
        protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            long at = arithmetic.toLong(off, Purpose.STORE);
            if (at >= EQ_GAIN && at < EQ_GAIN + 324) throw new IllegalStateException("RX Contour gain table write");
            super.afterStore(op, space, off, size, data);
        }

        void execute(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result divide,
                float suppliedCosine, ByteArrayOutputStream result) throws Exception {
            var before = savedRegisters(ram);
            boundary(CONTOUR_COEFF, "B3", "B15");
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int calls = 0;
            for (int i = 0; !frame.isFinished() && i < 50000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == TX_DIV || pc == RTS_COSINE) {
                    int link = switch (calls++) {
                        case 0 -> 0x11811ca0;
                        case 1 -> 0x11811cb0;
                        case 2 -> 0x11811cb8;
                        default -> throw new IllegalStateException("Extra RX Contour math call");
                    };
                    if (ram.inspectInt(reg("B3")) != link || ram.inspectInt(reg("B15")) != sp - 24 ||
                            pc != (calls == 3 ? RTS_COSINE : TX_DIV)) {
                        throw new IllegalStateException(String.format("Bad RX Contour math call %d at %08x: link %08x, stack delta %d",
                            calls, pc, ram.inspectInt(reg("B3")), sp - ram.inspectInt(reg("B15"))));
                    }
                    if (pc == TX_DIV) {
                        boundary(pc, "B3", "B15", "A4", "B4");
                        runRoutine(divide, ram, this, 0, link, sp - 24);
                    } else {
                        boundary(pc, "B3", "B15", "A4");
                        ram.setInt(reg("A4"), Float.floatToRawIntBits(suppliedCosine));
                    }
                    events.writeBytes(ram.inspectConcrete(reg("A4"), 4));
                }
                step(frame, library);
            }
            var after = savedRegisters(ram);
            if (calls != 3 || !frame.isBranch() || ram.inspectInt(getLanguage().getProgramCounter().getAddress()) != RETURN ||
                    ram.inspectInt(reg("B3")) != RETURN || ram.inspectInt(reg("B15")) != sp ||
                    !Arrays.equals(before, 10, 16, after, 10, 16) || !Arrays.equals(before, 42, 48, after, 42, 48)) {
                throw new IllegalStateException(String.format(
                    "Bad RX Contour return: %d math calls, branch %b, PC %08x, link %08x, stack delta %d, A10–A15 preserved %b, B10–B15 preserved %b",
                    calls, frame.isBranch(), ram.inspectInt(getLanguage().getProgramCounter().getAddress()),
                    ram.inspectInt(reg("B3")), sp - ram.inspectInt(reg("B15")),
                    Arrays.equals(before, 10, 16, after, 10, 16), Arrays.equals(before, 42, 48, after, 42, 48)));
            }
            boundary(RETURN, "B3", "B15");
            events.writeTo(result);
            result.writeBytes(ram.inspectConcrete(toAddr(CONTOUR_STATE - 8), 88));
            result.writeBytes(ram.inspectConcrete(toAddr(CONTOUR_CMD - 4), 14));
            result.writeBytes(ram.inspectConcrete(toAddr(sp - 32), 44));
        }
    }

    private byte[] rxContourCoefficients(C6000PipelineCompiler.Result divide) throws Exception {
        var run = compileDispatch(CONTOUR_COEFF, new AddressSet(toAddr(CONTOUR_COEFF), toAddr(CONTOUR_UPDATE - 1)),
            Set.of(TX_DIV, RTS_COSINE));
        // Prepared cache level, frequency, width (0 has already become 0.5), and gate.
        int[][] cases = {{-41, 300, 0, 0}, {-40, 300, 0, 1}, {-7, 700, 3, 1}, {0, 0, 1, 0},
            {7, 700, 3, 1}, {40, 2800, 7, 1}, {41, 2800, 7, 0}, {32767, 40950, 1, 0x8000}};
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int[] test : cases) {
                var trial = new ContourCoeffTrial(seed, test[0], test[1], test[2], test[3]);
                if (result.size() == 0) result.writeBytes(trial.ram.inspectConcrete(toAddr(EQ_GAIN), 324));
                trial.execute(run, divide, seed == 0 ? 0.5f : -0.25f, result);
            }
        }
        return result.toByteArray();
    }

    // The two cut filters share a stack layout, buffer geometry and helper ABI.
    // The final restore link and decode-only lookahead are specific to each runner.
    private record CutPath(int update, int init, int run, int exit, int decodedEnd, int state, int freq,
            int[][] boot, int[][] seeded) {}
    private static final CutPath LOW_CUT = new CutPath(
        0x11810b00, 0x11810cf8, 0x11810d38, 0x11810f48, 0x11810f73, 0x118330a8, 0x118320da,
        new int[][]{{0,0}, {1,0}, {1,0}, {2,0}, {2,1}, {2,1}, {0,1}, {0,1}, {0,0}, {3,0}, {3,1}},
        new int[][]{{19,0}, {19,1}, {20,1}, {21,1}, {21,0}, {21,0}, {0,0}, {0,256}, {5,256}, {5,1}, {5,1}});
    private static final CutPath HIGH_CUT = new CutPath(
        0x118113a0, 0x11811588, 0x118115c8, 0x118117dc, 0x118117e3, 0x11833108, 0x118320d6,
        new int[][]{{999,999}, {13,0}, {13,0}, {14,0}, {15,0}, {15,1}, {15,1}, {0,1},
            {0,1}, {0,0}, {1,0}, {59,1}, {60,1}, {61,1}, {61,1}},
        new int[][]{{19,0}, {19,1}, {19,1}, {79,1}, {80,1}, {81,1}, {81,0}, {81,0},
            {0,0}, {0,256}, {256,256}, {32767,256}, {32768,256}, {65535,256}, {65535,1}, {65535,1}});
    private static final int CUT_X = 0x118270a0, CUT_Y = CUT_X + 256;

    private record CutRuns(C6000PipelineCompiler.Result update, C6000PipelineCompiler.Result samples,
            C6000PipelineCompiler.Result restore, Map<Integer, C6000PipelineCompiler.Result> division,
            Map<Integer, C6000PipelineCompiler.Result> tangent) {}

    private class CutTrial extends FrameTrial {
        final CutPath cut;
        final int[][] windows;
        final int src, dst;

        CutTrial(CutPath cut, int seed) throws Exception {
            super(ssbState(seed), 0x32);
            this.cut = cut;
            windows = new int[][]{{cut.freq() - 4, 12}, {LOW_CUT.state() - 8, 208},
                {CUT_X - 8, 208}, {CUT_Y - 8, 208}, {SP - 440, 8}, {SP + 4, 8}};
            initAudioFloat(ram);
            src = seed == 0 ? CUT_X : CUT_Y;
            dst = seed == 0 ? CUT_Y : CUT_X;
            loadTangentTables(ram);
            for (var w : windows) {
                var guard = new byte[w[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | (seed ^ (w[0] + i)));
                ram.setVar(toAddr(w[0]), guard.length, false, guard);
            }
            if (seed == 0) {
                // Supply the separately checked boot result. Do not run startup here.
                ram.setVar(toAddr(cut.state()), 96, false, new byte[96]);
                ram.setShort(toAddr(cut.state()), (short)999);
                ram.setShort(toAddr(cut.state() + 8), (short)999);
            } else {
                // Deliberately inconsistent hit: raw 19/0 but the gate is clear.
                ram.setShort(toAddr(cut.state()), (short)19);
                ram.setInt(toAddr(cut.state() + 4), Float.floatToRawIntBits(-7.5f));
                ram.setInt(toAddr(cut.state() + 8), 0);
                for (int i = 0; i < 21; i++) {
                    ram.setInt(toAddr(cut.state() + 12 + 4 * i), Float.floatToRawIntBits((i - 6) / 32f));
                }
            }
        }

        Address reg(String name) { return currentProgram.getRegister(name).getAddress(); }

        // At each B3 bridge, execute the real helper windows on this state. Compare
        // operands and results here; the separate RTS probes check their internals.
        void math(int pc, Map<Integer, C6000PipelineCompiler.Result> runs) throws Exception {
            int link = ram.inspectInt(reg("B3")), sp = ram.inspectInt(reg("B15"));
            var library = PcodeUseropLibrary.<byte[]>nil();
            var cpu = new PcodeExecutor<byte[]>(ram, Reason.EXECUTE_READ) {
                @Override
                protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
                    long at = arithmetic.toLong(off, Purpose.STORE);
                    if (at < sp - 120 || at + size > sp + 4) throw new IllegalStateException("RX cut math store");
                }
            };
            for (int n = 0; n < 11 && pc != link; n++) {
                // High-Cut reaches both tangent folds. Record its nested divider as well,
                // keeping the existing Low-Cut report unchanged.
                if (cut == HIGH_CUT && (pc == TAN_EVEN || pc == TAN_ODD)) boundary(pc, "B3", "B15", "A4");
                var run = runs.get(pc);
                if (run == null) throw new IllegalStateException("Unknown RX cut math continuation");
                var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
                for (int i = 0; !frame.isFinished() && i < 50000; i++) {
                    if (cut == HIGH_CUT && pc == TAN_RESUME && run.cycleStarts().getOrDefault(frame.index(), -1L) == DIVF) {
                        boundary(DIVF, "B3", "B15", "A4", "B4");
                    }
                    cpu.step(frame, library);
                }
                pc = ram.inspectInt(getLanguage().getProgramCounter().getAddress());
                if (!frame.isBranch() || pc != ram.inspectInt(reg("B3"))) {
                    throw new IllegalStateException("Bad RX cut math link");
                }
            }
            if (pc != link || ram.inspectInt(reg("B15")) != sp) throw new IllegalStateException("RX cut math return");
            boundary(pc, "B3", "B15", "A4");
        }

        void execute(CutRuns runs, boolean update) throws Exception {
            var run = update ? runs.update() : runs.samples();
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int sp = ram.inspectInt(reg("B15")), link = ram.inspectInt(reg("B3"));
            int end = update ? cut.init() : cut.exit(), idle = 0, resume = 0;
            for (int i = 0; !frame.isFinished() && i < 1500000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == SAVE) boundary(pc, "A3", "B15", "B3");
                else if (pc == end) {
                    if (++idle > 5) throw new IllegalStateException("Past RX cut epilogue");
                } else if (pc == RESTORE) {
                    if (idle != 5 || resume != 0) throw new IllegalStateException("Bad RX cut restore boundary");
                    boundary(pc, "A3", "B15");
                    runRoutine(runs.restore(), ram, this, 0, link, sp);
                    boundary(link, DEMOD_SAVED);
                    return;
                } else if (pc == cut.update() && !update) {
                    boundary(pc, "B3", "B15");
                    execute(runs, true);
                } else if (pc == DIVF) {
                    boundary(pc, "B3", "B15", "A4", "B4");
                    math(pc, runs.division());
                } else if (pc == TAN) {
                    boundary(pc, "B3", "B15", "A4");
                    math(pc, runs.tangent());
                } else if (pc == SECTION) {
                    boundary(pc, "B3", "B15", "A4", "B4", "A6", "B6", "A8", "B8");
                    resume = ram.inspectInt(reg("B3"));
                } else if (pc == resume && resume != 0) {
                    boundary(pc, "B15");
                    resume = 0;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing RX cut return");
        }

        void block(CutRuns runs, int index, int freq, int slope) throws Exception {
            ram.setShort(toAddr(cut.freq()), (short)freq);
            ram.setShort(toAddr(cut.freq() + 2), (short)slope);
            ram.setInt(reg("A4"), src);
            ram.setInt(reg("B4"), dst);
            for (int i = 0; i < 48; i++) {
                float sample = index == 1 ? (i == 0 ? 1 : 0) : index == 2 ? 0 : ((37 * i + 3 * index) % 89 - 44) / 47f;
                ram.setInt(toAddr(src + 4 * i), Float.floatToRawIntBits(sample));
            }
            boundary(cut.run(), "B3", "B15", "A4", "B4");
            execute(runs, false);
            for (var w : windows) events.writeBytes(ram.inspectConcrete(toAddr(w[0]), w[1]));
        }
    }

    private byte[] rxCut(CutPath cut, C6000PipelineCompiler.Result restore,
            Map<Integer, C6000PipelineCompiler.Result> division,
            Map<Integer, C6000PipelineCompiler.Result> tangent) throws Exception {
        var control = new AddressSet(toAddr(cut.update()), toAddr(cut.init() - 1));
        control.add(toAddr(SAVE), toAddr(SAVE + 19));
        var update = compileToRestore(cut.update(), control, Set.of(DIVF, TAN),
            new AddressSet(toAddr(cut.init()), toAddr(cut.init() + 27)));
        // The last word before the restore link is already lookahead. Low-Cut's
        // decode reaches TX EQ; neither runner issues its neighboring code.
        var body = new AddressSet(toAddr(cut.run()), toAddr(cut.exit() - 5));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(SECTION), toAddr(0x11811be3));
        var samples = compileToRestore(cut.run(), body, Set.of(cut.update()),
            new AddressSet(toAddr(cut.exit() - 4), toAddr(cut.decodedEnd())));
        var runs = new CutRuns(update, samples, restore, division, tangent);
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            var trial = new CutTrial(cut, seed);
            if (seed == 0) {
                result.writeBytes(trial.ram.inspectConcrete(toAddr(0x11833400), 4));
                result.writeBytes(trial.ram.inspectConcrete(toAddr(0x11833408), 8));
            }
            int[][] commands = seed == 0 ? cut.boot() : cut.seeded();
            for (int i = 0; i < commands.length; i++) trial.block(runs, i, commands[i][0], commands[i][1]);
            trial.events.writeTo(result);
        }
        return result.toByteArray();
    }

    private static final int APF_INIT = 0x118061a4, APF_UPDATE = 0x11805c60, APF_PROCESS = 0x11806570;
    private static final int APF_RUN = 0x1180692c, APF_SAMPLE = 0x118062d4, FIR = 0x11814b20;
    private static final int APF_CONTROL = 0x1182b0a0, APF_FILTER = 0x1182c4bc, APF_COMMAND = 0x118320de;
    private static final int APF_BLOCK = SP - 512;

    private C6000PipelineCompiler.Result compileApf(int entry) throws Exception {
        if (entry == APF_INIT) {
            var body = new AddressSet(toAddr(entry), toAddr(APF_SAMPLE - 1));
            body.add(toAddr(MEMSET), toAddr(0x1181684f));
            body.add(toAddr(FIR), toAddr(FIR + 47));
            return compileDispatch(entry, body, Set.of(APF_UPDATE));
        }
        int end = entry == APF_UPDATE ? 0x11805ddc : entry == APF_PROCESS ? 0x11806784 : 0x11806ae8;
        int decoded = entry == APF_UPDATE ? 0x11805df4 : entry == APF_PROCESS ? 0x118067a4 : 0x11806aec;
        var body = new AddressSet(toAddr(entry), toAddr(end - 1));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        var calls = entry == APF_UPDATE ? Set.of(TAN, TX_DIV) : entry == APF_PROCESS ?
            Set.of(TAN, TX_DIV, SECTION) : Set.of(APF_PROCESS, DIVF, APF_SAMPLE);
        return compileToRestore(entry, body, calls, new AddressSet(toAddr(end), toAddr(decoded - 1)));
    }

    private record ApfRuns(C6000PipelineCompiler.Result init, C6000PipelineCompiler.Result update,
            C6000PipelineCompiler.Result process, C6000PipelineCompiler.Result caller,
            C6000PipelineCompiler.Result divide, C6000PipelineCompiler.Result restore) {}

    private class ApfTrial extends RoundingTrial {
        final ApfRuns runs;
        final int word;

        ApfTrial(BytesPcodeExecutorState ram, ApfRuns runs, int word) {
            super(ram);
            this.runs = runs;
            this.word = word;
            initAudioFloat(ram);
            ram.setShort(toAddr(APF_COMMAND), (short)word);
            ram.setInt(reg("A4"), APF_BLOCK);
        }

        void call(int link, int sp, String... args) {
            if (ram.inspectInt(reg("B3")) != link || ram.inspectInt(reg("B15")) != sp) {
                throw new IllegalStateException("Bad APF call boundary");
            }
            events.writeBytes(ram.inspectConcrete(reg("B3"), 4));
            for (String name : args) events.writeBytes(ram.inspectConcrete(reg(name), 4));
        }

        void tangent(int link, int sp) throws Exception {
            call(link, sp, "A4");
            int angle = Float.floatToRawIntBits((float)(word * 10 * Math.PI / 12000));
            if (word < 1 || word > 4095 || ram.inspectInt(reg("A4")) != angle) {
                throw new IllegalStateException("Bad APF tangent input");
            }
            // Independent finite test values, not evaluations of tanf.
            ram.setInt(reg("A4"), Float.floatToRawIntBits(word == 1 ? .125f : .0625f));
        }

        // True only for a completed return. A nested sample boundary also stops its caller.
        boolean executeWindow(int entry, int sp, int resume) throws Exception {
            var routine = switch (entry) {
                case APF_INIT -> runs.init();
                case APF_UPDATE -> runs.update();
                case APF_PROCESS -> runs.process();
                case APF_RUN -> runs.caller();
                default -> throw new IllegalArgumentException();
            };
            boolean process = entry == APF_PROCESS;
            int mathSp = sp - (process ? 256 : 56);
            int[] links = process ? new int[]{0x1180664c, 0x11806668, 0x11806684, 0x118066a0} :
                new int[]{0x11805d30, 0x11805d4c, 0x11805d68, 0x11805d84};
            int[] firLinks = {0x11806202, 0x11806228, 0x11806240, 0x11806258, 0x11806270, 0x1180628e, 0x118062b0};
            int divisions = 0, clears = 0, setups = 0;
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(routine.code()), library.getSymbols(getLanguage()));
            for (int i = 0; !frame.isFinished() && i < 200000; i++) {
                int pc = routine.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == APF_UPDATE && entry == APF_INIT) {
                    call(0x118061c8, sp - 24);
                    if (!executeWindow(APF_UPDATE, sp - 24, 0x118061c8)) {
                        throw new IllegalStateException("Missing APF update return");
                    }
                } else if (pc == MEMSET) {
                    call(0x118061e2, sp - 24, "A4", "B4", "A6");
                    clears++;
                } else if (pc == FIR) {
                    call(firLinks[setups++], sp - 24, "A4", "B4", "A6", "B6");
                } else if (pc == APF_PROCESS && entry == APF_RUN) {
                    call(0x11806938, sp - 56, "A4");
                    if (!executeWindow(APF_PROCESS, sp - 56, 0x11806938)) return false;
                } else if (pc == TAN) {
                    tangent(process ? 0x11806604 : 0x11805ce8, mathSp);
                } else if (pc == TX_DIV) {
                    int link = links[divisions++];
                    call(link, mathSp, "A4", "B4");
                    runRoutine(runs.divide(), ram, this, 0, link, mathSp);
                    events.writeBytes(ram.inspectConcrete(reg("A4"), 4));
                } else if (pc == SECTION) {
                    call(0x11806744, mathSp, "A4", "B4", "A6", "B6", "A8", "B8");
                    return false;
                } else if (pc == DIVF) {
                    call(0x11806a08, sp - 56, "A4", "B4");
                    return false;
                } else if (entry == APF_RUN && pc == APF_SAMPLE) {
                    throw new IllegalStateException("Past APF runner boundary");
                } else if (pc == RESTORE) {
                    int target = process ? 0x11806788 : entry == APF_UPDATE ? 0x11805de0 : 0x11806aec;
                    if (ram.inspectInt(reg("A3")) != target || ram.inspectInt(reg("B15")) != sp - 56) {
                        throw new IllegalStateException("Bad APF epilogue");
                    }
                    runRoutine(runs.restore(), ram, this, 0, resume, sp);
                    return true;
                }
                step(frame, library);
            }
            if (entry != APF_INIT || clears != 1 || setups != 7 || !frame.isBranch() ||
                    ram.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != resume ||
                    ram.inspectInt(reg("B3")) != resume || ram.inspectInt(reg("B15")) != sp) {
                throw new IllegalStateException("Bad APF reset return");
            }
            return true;
        }
    }

    private byte[] executeApf(ApfRuns runs) throws Exception {
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            byte[] control = new byte[120], filter = new byte[2856];
            Arrays.fill(control, (byte)(seed == 0 ? 0xa5 : 0x5a));
            Arrays.fill(filter, (byte)(seed == 0 ? 0x5a : 0xa5));
            var c = toAddr(APF_CONTROL - 4);
            var f = toAddr(APF_FILTER - 4);
            for (int entry : new int[]{APF_INIT, APF_UPDATE, APF_PROCESS, APF_RUN}) {
                int[] commands = switch (entry) {
                    case APF_INIT -> new int[]{0, 0, 1, 1, 0xffff};
                    case APF_UPDATE -> new int[]{0, 1, 1, 2, 0xfff, 0x1000, 0x1000, 0x8001, 0xffff, 0};
                    case APF_PROCESS -> new int[]{0, 1, 1, 1, 2, 0xfff, 0x1000, 0x8001, 0xffff};
                    default -> new int[]{0, 1, 0x1000, 0x1001, 0x2fff, 0x3001, 0x4001, 0xffff};
                };
                for (int i = 0; i < commands.length; i++) {
                    var state = initialState(seed, new AddressSet());
                    state.setVar(c, control.length, false, control);
                    state.setVar(f, filter.length, false, filter);
                    // Two explicit cache hits with the same command and opposite gate outcomes.
                    if (entry == APF_PROCESS && (i == 2 || i == 3)) {
                        state.setShort(toAddr(APF_CONTROL), (short)commands[i]);
                        state.setShort(toAddr(APF_CONTROL + 108), (short)(i == 2 ? 0 : 2));
                    }
                    var trial = new ApfTrial(state, runs, commands[i]);
                    boolean returned = trial.executeWindow(entry, SP, RETURN);
                    trial.events.writeTo(result);
                    byte[] next = state.inspectConcrete(c, control.length);
                    byte[] bank = state.inspectConcrete(f, filter.length);
                    result.writeBytes(next);
                    result.writeBytes(bank);
                    // Carry RAM, never an incomplete frame, into the next invocation.
                    if (returned) { control = next; filter = bank; }
                }
            }
        }
        return result.toByteArray();
    }

    private byte[] apfLinked(ApfRuns runs, Map<Integer, C6000PipelineCompiler.Result> tangentRuns) throws Exception {
        var result = new ByteArrayOutputStream();
        var base = toAddr(APF_CONTROL - 4);
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            byte[] control = new byte[120];
            Arrays.fill(control, (byte)(seed == 0 ? 0xa5 : 0x5a));
            for (int word : new int[]{0, 1, 1, 2, 11, 12, 299, 300, 301, 899, 900, 901, 1199, 1200, 1201,
                    0xfff, 0xfff, 0, 1, 0x1000, 0x1000, 0x8001, 0xffff, 0}) {
                var state = initialState(seed, new AddressSet());
                state.setVar(base, control.length, false, control);
                loadTangentTables(state, result);
                for (int a = SP - 180; a <= SP + 4; a += 4) state.setInt(toAddr(a), seed ^ a);
                var trial = new ApfTrial(state, runs, word) {
                    @Override
                    void tangent(int link, int sp) throws Exception {
                        // Keep the caller's live registers and stack, including its angle in A4.
                        runTangent(tangentRuns, this, link, sp);
                    }
                };
                var before = savedRegisters(state);
                boolean returned = trial.executeWindow(APF_UPDATE, SP, RETURN);
                var after = savedRegisters(state);
                if (!returned || !Arrays.equals(before, 10, 16, after, 10, 16) ||
                        !Arrays.equals(before, 42, 48, after, 42, 48)) {
                    throw new IllegalStateException("Bad linked APF return or clobbered register");
                }
                trial.events.writeTo(result);
                control = state.inspectConcrete(base, control.length);
                result.writeBytes(control);
                result.writeBytes(state.inspectConcrete(toAddr(SP - 180), 4));
                result.writeBytes(state.inspectConcrete(toAddr(SP + 4), 4));
            }
        }
        return result.toByteArray();
    }

    private static final int APF_SINE = 0x11813dc0, APF_REDUCE = 0x11813e40, APF_POLY = 0x11813f1c;
    private static final int APF_WEIGHTS = 0x118333f0;

    private record ApfSampleRuns(C6000PipelineCompiler.Result sample, C6000PipelineCompiler.Result sine,
        C6000PipelineCompiler.Result reduce, C6000PipelineCompiler.Result fir, C6000PipelineCompiler.Result restore) {}

    private class ApfSampleTrial extends InputCpu {
        final BytesPcodeExecutorState ram;
        final ApfSampleRuns runs;
        final int seed;

        ApfSampleTrial(int seed, ApfSampleRuns runs, BytesPcodeExecutorState ram) throws Exception {
            super(ram);
            this.ram = ram;
            this.seed = seed;
            this.runs = runs;
            initAudioFloat(ram);
            fill(SP - 116, SP + 4);
            fill(APF_WEIGHTS - 4, APF_WEIGHTS + 16);
            loadCoefficients(ram, APF_WEIGHTS, 16, 0x1181a998);
        }

        void fill(int first, int last) {
            for (int a = first; a <= last; a += 4) ram.setInt(toAddr(a), seed ^ a);
        }

        void floats(int a, float... values) {
            for (float x : values) {
                ram.setInt(toAddr(a), Float.floatToRawIntBits(x));
                a += 4;
            }
        }

        void setup(int selector, float[] phases) {
            fill(APF_FILTER - 4, APF_FILTER + 2848);
            fill(FIR_TAPS - 4, FIR_TAPS + 84);
            ram.setShort(toAddr(APF_FILTER + 2846), (short)selector);
            floats(APF_FILTER + 16, phases);
            // Keep the seven descriptor locations and three shared lines from
            // init. Supply short asymmetric filters with staggered wrap points.
            int[] offsets = {40, 1252, 56, 1268, 72, 1284, 2464};
            for (int i = 0; i < offsets.length; i++) {
                int desc = APF_FILTER + offsets[i], taps = FIR_TAPS + 12 * i;
                ram.setInt(toAddr(desc), APF_FILTER + (i == 6 ? 2480 : i % 2 == 0 ? 88 : 1300));
                ram.setInt(toAddr(desc + 4), taps);
                ram.setInt(toAddr(desc + 8), 3);
                ram.setInt(toAddr(desc + 12), i == 6 ? 0 : 1 + i % 2);
                floats(taps, (i + 1) / 16f, -.25f, .75f);
            }
            floats(APF_FILTER + 88, .375f, -.25f, .125f);
            floats(APF_FILTER + 1300, -.5f, .25f, -.125f);
            floats(APF_FILTER + 2480, .125f, -.375f, .5f);
        }

        Address reg(String name) { return currentProgram.getRegister(name).getAddress(); }

        void boundary(int pc, String... args) {
            for (int i = 0; i < 4; i++) events.write(pc >>> (8 * i));
            events.write(0);
            events.writeBytes(ram.inspectConcrete(reg("B3"), 4));
            events.writeBytes(ram.inspectConcrete(reg("B15"), 4));
            for (String arg : args) events.writeBytes(ram.inspectConcrete(reg(arg), 4));
        }

        int helper(C6000PipelineCompiler.Result run, int link) throws Exception {
            var lib = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), lib.getSymbols(getLanguage()));
            boolean remainder = false;
            for (int i = 0; !frame.isFinished() && i < 50000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == ROUNDF) throw new IllegalStateException("Unexpected APF range reduction");
                if (pc == APF_SINE || pc == TRUNCF) boundary(pc, "A4");
                if (pc == MODFF || pc == FIR_MOD) boundary(pc, "A4", "B4");
                if (pc == APF_POLY) boundary(pc, "A3");
                if (pc == REMI) {
                    if (ram.inspectInt(reg("A8")) != link) throw new IllegalStateException("Bad APF FIR link");
                    boundary(pc, "A4", "B4");
                    remainder = true;
                }
                // FIR_LINK labels idle cycles before the actual remainder call too.
                if (pc == FIR_LINK && remainder) boundary(pc, "A4");
                step(frame, lib);
            }
            if (!frame.isBranch()) throw new IllegalStateException("Incomplete APF helper");
            int end = ram.inspectInt(getLanguage().getProgramCounter().getAddress());
            boundary(end, "A4");
            return end;
        }

        void call(int entry, int link) throws Exception {
            int end = helper(entry == FIR_MOD ? runs.fir() : runs.sine(), link);
            if (entry == APF_SINE && end == APF_REDUCE) end = helper(runs.reduce(), link);
            if (end != link) throw new IllegalStateException("Unexpected APF helper return");
        }

        void sample() throws Exception {
            var run = runs.sample();
            var lib = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), lib.getSymbols(getLanguage()));
            int pending = 0, link = 0;
            for (int i = 0; !frame.isFinished() && i < 50000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == APF_SAMPLE) boundary(pc, "A4");
                if (pc == APF_SINE || pc == FIR_MOD) {
                    pending = pc;
                    link = ram.inspectInt(reg("B3"));
                } else if (pending != 0 && pc == link) {
                    // CALLP cannot nest. Run the stock helper on the same state
                    // before issuing the continuation. FIR returns via A8, leaving
                    // B3 at the remainder link, not the caller's dispatch link.
                    call(pending, link);
                    pending = 0;
                } else if (pc == RESTORE) {
                    if (pending != 0 || ram.inspectInt(reg("A3")) != APF_PROCESS || ram.inspectInt(reg("B15")) != SP - 56) {
                        throw new IllegalStateException("Bad APF sample epilogue");
                    }
                    runRoutine(runs.restore(), ram, this, 0);
                    boundary(RETURN, "A4");
                    return;
                }
                step(frame, lib);
            }
            throw new IllegalStateException("Incomplete APF sample");
        }

        void trial(int entry, float input, ByteArrayOutputStream result) throws Exception {
            ram.setInt(reg("A4"), Float.floatToRawIntBits(input));
            if (entry == APF_SAMPLE) sample();
            else call(APF_SINE, RETURN);
            if (ram.inspectInt(reg("B14")) != 0x11835d28) throw new IllegalStateException("Bad APF data pointer");
            for (String name : List.of("B2", "A10", "A11", "A12", "A13", "A14", "A15", "B10", "B11", "B12", "B13")) {
                var at = reg(name);
                if (ram.inspectInt(at) != (seed == 0 ? 0 : seed ^ (int)at.getOffset())) {
                    throw new IllegalStateException("Clobbered APF register");
                }
            }
            events.writeTo(result);
            events.reset();
            result.writeBytes(ram.inspectConcrete(toAddr(SP - 116), 124));
            result.writeBytes(ram.inspectConcrete(toAddr(APF_WEIGHTS - 4), 24));
            if (entry == APF_SAMPLE) {
                result.writeBytes(ram.inspectConcrete(toAddr(APF_FILTER - 4), 2856));
                result.writeBytes(ram.inspectConcrete(toAddr(FIR_TAPS - 4), 92));
            }
        }
    }

    private byte[] apfSamples(C6000PipelineCompiler.Result restore) throws Exception {
        var body = new AddressSet(toAddr(APF_SAMPLE), toAddr(APF_PROCESS - 1));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        // Above pi/2 the ordinary return out of truncf ends the first schedule.
        var sine = new AddressSet(toAddr(APF_SINE), toAddr(APF_REDUCE - 1));
        sine.add(toAddr(0x11813e80), toAddr(0x11813e87));
        sine.add(toAddr(APF_POLY), toAddr(0x11813fc3));
        sine.add(toAddr(ROUNDF), toAddr(0x11816ef3));
        sine.add(toAddr(TRUNCF), toAddr(0x118173db));
        sine.add(toAddr(MODFF), toAddr(0x11816fd7));
        var reduce = new AddressSet(toAddr(APF_REDUCE), toAddr(0x11813e7f));
        reduce.add(toAddr(0x11813edc), toAddr(0x11813fc3));
        var runs = new ApfSampleRuns(compileToRestore(APF_SAMPLE, body, Set.of(APF_SINE, FIR_MOD), new AddressSet()),
            compileRoutine(APF_SINE, sine), compileRoutine(APF_REDUCE, reduce), compileFirMod(), restore);
        var result = new ByteArrayOutputStream();
        float turn = (float)(2 * Math.PI);
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (float x : new float[]{0, .5f, 1.5f, (float)(Math.PI / 2), 2.25f, (float)Math.PI,
                    (float)(1.5 * Math.PI), turn}) {
                for (float angle : new float[]{x, -x}) {
                    new ApfSampleTrial(seed, runs, initialState(seed, new AddressSet())).trial(APF_SINE, angle, result);
                }
            }
            float[] initial = {.25f, .25f, 1, 1.25f, -.5f, -.25f};
            for (int selector : new int[]{1, 2, 3, 0, 4, 0x101}) {
                var trial = new ApfSampleTrial(seed, runs, initialState(seed, new AddressSet()));
                trial.setup(selector, initial);
                trial.trial(APF_SAMPLE, .75f, result);
                if (selector >= 1 && selector <= 3) {
                    trial.trial(APF_SAMPLE, -.5f, result);
                    trial.trial(APF_SAMPLE, 0, result);
                }
            }
            // Fresh selector 1 controls: reverse the sample, vary each step
            // separately, then contrast a single wrap, equality and three wraps.
            for (int control = 0; control < 5; control++) {
                float[] pairs = initial.clone();
                if (control == 1) pairs[1] = .5f;
                if (control == 2) pairs[3] = turn - .25f;
                if (control == 3) pairs[5] = 1;
                if (control == 4) pairs = new float[]{turn, .5f, turn, 0, 20, 1};
                var trial = new ApfSampleTrial(seed, runs, initialState(seed, new AddressSet()));
                trial.setup(1, pairs);
                trial.trial(APF_SAMPLE, control == 0 ? -.75f : .75f, result);
            }
        }
        return result.toByteArray();
    }

    private static final int AF_RESET = 0x1181180c, BIQUAD_RESET = 0x1181190c;
    private static final int DELAY_RESET = 0x11811958, BAND = 0x11813164;

    private C6000PipelineCompiler.Result compileAfReset() throws Exception {
        var body = new AddressSet(toAddr(AF_RESET), toAddr(0x1181190b));
        body.add(toAddr(0x11814b20), toAddr(0x11814b4f)); // FIR init
        body.add(toAddr(0x11813140), toAddr(BAND - 1)); // stage clear
        return compileWithRestore(AF_RESET, body, BIQUAD_RESET, 0x1181192f);
    }

    private C6000PipelineCompiler.Result compileWithRestore(int first, AddressSet body,
            int link, int decodedEnd) throws Exception {
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(RESTORE), toAddr(RESTORE + 3));
        var memory = currentProgram.getMemory();
        var at = toAddr(RESTORE);
        int word = memory.getInt(at), header = memory.getInt(at.add(28));
        try {
            // As for CW, stop before the graph-closing loop and run the stock
            // restore separately. Decoding past the final call is not execution.
            memory.setInt(at.add(28), 0);
            memory.setInt(at, (5 << 13) | 0x120);
            var decoded = new AddressSet(body);
            decoded.add(toAddr(link), toAddr(decodedEnd));
            return compileRoutine(first, body, decoded);
        } finally {
            memory.setInt(at, word);
            memory.setInt(at.add(28), header);
        }
    }

    private void executeAfReset(C6000PipelineCompiler.Result reset, C6000PipelineCompiler.Result restore,
            BytesPcodeExecutorState state, InputCpu cpu, int target, int sp) throws Exception {
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(reset.code()), library.getSymbols(cpu.getLanguage()));
        int inits = 0, clears = 0, idle = 0;
        for (int i = 0; !frame.isFinished() && i < 110000; i++) {
            long pc = reset.cycleStarts().getOrDefault(frame.index(), -1L);
            if (pc == 0x11814b20) inits++;
            if (pc == 0x11813140) clears++;
            if (pc == 0x1181190c) idle++;
            if (pc > BIQUAD_RESET && pc < DELAY_RESET) {
                throw new IllegalStateException("Past AF epilogue");
            }
            if (pc == RESTORE) {
                if (inits != 2 || clears != 1 || idle != 5 ||
                    state.inspectInt(currentProgram.getRegister("A3").getAddress()) != 0x1181190c) {
                    throw new IllegalStateException("Unexpected AF reset path");
                }
                runRoutine(restore, state, cpu, 0, target, sp);
                return;
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("AF reset did not reach restore");
    }

    private BytesPcodeExecutorState filterState(int mode, int selector, int seed) throws Exception {
        var state = initialState(seed, new AddressSet());
        // Only these two command words exist. In particular, no 0x52.
        state.setShort(toAddr(0x118320ae), (short)mode);
        state.setShort(toAddr(0x118320b6), (short)selector);
        loadFilterTables(state);
        return state;
    }

    private void loadFilterTables(BytesPcodeExecutorState state) throws Exception {
        var memory = currentProgram.getMemory();
        for (int i = 0; i < 7; i++) {
            state.setInt(toAddr(0x11831a30 + 4 * i), memory.getInt(toAddr(0x11819970 + 4 * i)));
            state.setInt(toAddr(0x11831a50 + 4 * i), memory.getInt(toAddr(0x11819998 + 4 * i)));
            state.setShort(toAddr(0x11831a70 + 2 * i), memory.getShort(toAddr(0x118199c0 + 2 * i)));
        }
    }

    private void executeFilters(C6000PipelineCompiler.Result update, C6000PipelineCompiler.Result delay,
            C6000PipelineCompiler.Result biquad, C6000PipelineCompiler.Result reset,
            C6000PipelineCompiler.Result restore, int seed, ByteArrayOutputStream result) throws Exception {
        for (int mode = 0; mode < 10; mode++) {
            for (int selector : new int[]{0, 1, 2, 3, 4, 5, 6, 7, 8, 255, 256, 32767, 32768, 65535}) {
                var state = filterState(mode, selector, seed);
                var cpu = new InputCpu(state);
                runRoutine(update, state, cpu, 0);
                if (mode == 9 && selector == 6) {
                    // Separate calls in the TX dispatch order, sharing RAM. The
                    // resampler clears history, not the just-selected filter.
                    var cache = toAddr(0x11831560);
                    var before = state.inspectConcrete(cache, 32);
                    runRoutine(delay, state, cpu, 0);
                    runRoutine(biquad, state, cpu, 0);
                    executeAfReset(reset, restore, state, cpu, RETURN, SP);
                    if (!Arrays.equals(before, state.inspectConcrete(cache, 32))) {
                        throw new IllegalStateException("AF reset changed passband state");
                    }
                }
                cpu.events.writeTo(result);
            }
        }
    }

    // Half-open windows include both sides of each clear, the internal gaps and the stack frame.
    private static final int[][] AF_INIT_WINDOWS = {{0x1182a898, 0x1182b0a8}, {0x11831018, 0x11831608},
        {0x11832220, 0x11832238}, {0x11835e90, 0x11835ec0}, {SP - 72, SP + 8}};
    private static final int[][] CUT_INIT_WINDOWS = {{0x118330a0, 0x11833170}, {SP - 12, SP + 8}};

    private class AfInitTrial extends InputCpu {
        final BytesPcodeExecutorState ram;
        final int[][] windows;

        AfInitTrial(BytesPcodeExecutorState ram, int seed, int[][] windows) {
            super(ram);
            this.ram = ram;
            this.windows = windows;
            for (var window : windows) {
                byte[] data = new byte[window[1] - window[0]];
                for (int i = 0; i < data.length; i++) data[i] = (byte)(0x80 | (seed ^ (window[0] + i)));
                ram.setVar(toAddr(window[0]), data.length, false, data);
            }
        }

        void boundary(int pc) {
            for (int i = 0; i < 4; i++) events.write(pc >>> (8 * i));
            events.write(0);
            for (var name : pc == MEMSET ? List.of("B3", "B15", "A4", "B4", "A6") : List.of("B3", "B15")) {
                events.writeBytes(ram.inspectConcrete(currentProgram.getRegister(name).getAddress(), 4));
            }
        }

        void run(C6000PipelineCompiler.Result caller, int link, C6000PipelineCompiler.Result reset,
                C6000PipelineCompiler.Result restore, ByteArrayOutputStream result) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(caller.code()), library.getSymbols(getLanguage()));
            var before = savedRegisters(ram);
            int idle = 0;
            boolean called = false, resumed = false;
            events.reset();
            for (int i = 0; !frame.isFinished() && i < 100000; i++) {
                int pc = caller.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == link && !called) {
                    idle++;
                } else if (pc == (reset == null ? MEMSET : AF_RESET)) {
                    if (idle != 5 || called) throw new IllegalStateException("Unexpected AF init call");
                    called = true;
                    boundary(pc);
                    // The cut schedules include memset. For the nested CALLP, execute the real
                    // resampler on live state before the caller's synthetic B3 return edge.
                    if (reset != null) executeAfReset(reset, restore, ram, this, link, SP - 16);
                } else if (pc == link) {
                    if (resumed) throw new IllegalStateException("Repeated AF init continuation");
                    resumed = true;
                    boundary(pc);
                }
                step(frame, library);
            }
            var after = savedRegisters(ram);
            if (!resumed || !frame.isBranch() || ram.inspectInt(getLanguage().getProgramCounter().getAddress()) != RETURN ||
                ram.inspectInt(currentProgram.getRegister("B3").getAddress()) != RETURN ||
                !Arrays.equals(before, 10, 16, after, 10, 16) || !Arrays.equals(before, 42, 48, after, 42, 48)) {
                throw new IllegalStateException("Bad AF init return or changed A10-A15/B10-B15");
            }
            events.writeTo(result);
            for (var window : windows) result.writeBytes(ram.inspectConcrete(toAddr(window[0]), window[1] - window[0]));
        }
    }

    private byte[] afCutInit(C6000PipelineCompiler.Result reset, C6000PipelineCompiler.Result restore) throws Exception {
        var body = new AddressSet(toAddr(0x118119a0), toAddr(0x11811a6f));
        var chain = compileDispatch(0x118119a0, body, Set.of(AF_RESET));
        var high = compileInitializer(0x11811588, 0x118115c8);
        var low = compileInitializer(0x11810cf8, 0x11810d38);
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            // Isolated entries, not contiguous execution from main. Repeat on the returned state.
            var af = new AfInitTrial(initialState(seed, new AddressSet()), seed, AF_INIT_WINDOWS);
            for (int pass = 0; pass < 2; pass++) af.run(chain, 0x11811a28, reset, restore, result);
            for (var cut : List.of(high, low)) {
                var trial = new AfInitTrial(initialState(seed, new AddressSet()), seed, CUT_INIT_WINDOWS);
                int link = cut == high ? 0x118115a8 : 0x11810d18;
                for (int pass = 0; pass < 2; pass++) trial.run(cut, link, null, null, result);
            }
        }
        return result.toByteArray();
    }

    private static final int BAND_RUN = 0x118132cc, APPLY = 0x11813200;

    private C6000PipelineCompiler.Result compileBandRun() throws Exception {
        var body = new AddressSet(toAddr(BAND_RUN), toAddr(0x11813423));
        var memory = currentProgram.getMemory();
        var entry = toAddr(APPLY);
        body.add(entry, entry.add(3));
        int word = memory.getInt(entry), header = memory.getInt(entry.add(28));
        try {
            // Capture the real call arguments, but return without filtering.
            memory.setInt(entry.add(28), 0);
            memory.setInt(entry, (1 << 23) | (3 << 18) | (5 << 13) | 0x362);
            return compileRoutine(BAND_RUN, body);
        } finally {
            memory.setInt(entry, word);
            memory.setInt(entry.add(28), header);
        }
    }

    private void passbandCall(C6000PipelineCompiler.Result run, BytesPcodeExecutorState state,
            int mode, int selector, int buffer, ByteArrayOutputStream result) throws Exception {
        state.setShort(toAddr(0x118320ae), (short)mode);
        state.setShort(toAddr(0x118320b6), (short)selector);
        runPassband(run, state, buffer, result, null, null);
    }

    private int runPassband(C6000PipelineCompiler.Result run, BytesPcodeExecutorState state,
            int buffer, ByteArrayOutputStream result, C6000PipelineCompiler.Result cascade,
            C6000PipelineCompiler.Result restore) throws Exception {
        int calls = 0;
        state.setInt(currentProgram.getRegister("A4").getAddress(), buffer);
        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        for (int i = 0; !frame.isFinished() && i < 50000; i++) {
            if (run.cycleStarts().getOrDefault(frame.index(), -1L) == APPLY) {
                if (state.inspectInt(currentProgram.getRegister("B3").getAddress()) != 0x11813418 ||
                    state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP - 8) {
                    throw new IllegalStateException("Unexpected passband apply link or stack");
                }
                calls++;
                // A width-zero target distinguishes a call from a RAM access.
                for (int j = 0; j < 4; j++) cpu.events.write(APPLY >>> (8 * j));
                cpu.events.write(0);
                int[] args = new int[6];
                for (int k = 0; k < args.length; k++) {
                    int value = state.inspectInt(currentProgram.getRegister(FILTER_ARGS[k]).getAddress());
                    args[k] = value;
                    for (int j = 0; j < 4; j++) cpu.events.write(value >>> (8 * j));
                }
                if (cascade != null) {
                    if (args[3] != HISTORY || args[4] != buffer || args[5] != buffer) {
                        throw new IllegalStateException("Unexpected live passband buffers");
                    }
                    // Run the stock callee and its restore on live state, then
                    // let the caller schedule's return stub resume at the link.
                    runCascade(cascade, restore, state, args[0], args[1], args[2], 0x11813418, SP - 8);
                }
            }
            cpu.step(frame, library);
        }
        if (!frame.isBranch() ||
            state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != RETURN ||
            state.inspectInt(currentProgram.getRegister("B3").getAddress()) != RETURN ||
            state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
            throw new IllegalStateException("Unexpected passband return");
        }
        cpu.events.writeTo(result);
        return calls;
    }

    private void executeBandRun(C6000PipelineCompiler.Result update, C6000PipelineCompiler.Result run,
            int seed, ByteArrayOutputStream result) throws Exception {
        int buffer = seed == 0 ? 0x11827ca0 : 0x118282a0;
        for (int start = 0; start < 10; start++) {
            var state = filterState(start, 4, seed);
            var cpu = new InputCpu(state);
            runRoutine(update, state, cpu, 0);
            cpu.events.writeTo(result);
            // Visit and return from every mode without replacing the cache.
            for (int other = 0; other < 10; other++) {
                passbandCall(run, state, other, 4, buffer, result);
                passbandCall(run, state, start, 4, buffer, result);
            }
            for (int selector : new int[]{0, 1, 2, 3, 4, 5, 6, 7, 7, 32767, 32767, 32768, 32768,
                    65535, 65535, 999, 999, 4}) {
                passbandCall(run, state, start, selector, buffer, result);
            }
            passbandCall(run, state, (start + 1) % 10, 999, buffer, result);
            passbandCall(run, state, start, 999, buffer, result);
            passbandCall(run, state, start, 999, buffer, result);
        }
    }

    private static final int SECTION = 0x11811aa8, HISTORY = 0x11831580;

    private C6000PipelineCompiler.Result compileCascade() throws Exception {
        var body = new AddressSet(toAddr(APPLY), toAddr(BAND_RUN - 1));
        body.add(toAddr(SECTION), toAddr(0x11811be3));
        return compileWithRestore(APPLY, body, BAND_RUN, 0x118132f7);
    }

    private static final String[] FILTER_ARGS = {"A4", "B4", "A6", "B6", "A8", "B8"};

    private void checkBiquadArgs(BytesPcodeExecutorState state, int src, int b, int a,
            int history, int dst, int count) {
        int[] expected = {src, b, a, history, dst, count};
        for (int j = 0; j < expected.length; j++) {
            if (state.inspectInt(currentProgram.getRegister(FILTER_ARGS[j]).getAddress()) != expected[j]) {
                throw new IllegalStateException("Unexpected biquad argument " + j);
            }
        }
    }

    private void runCascade(C6000PipelineCompiler.Result cascade, C6000PipelineCompiler.Result restore,
            BytesPcodeExecutorState state, int n, int b, int a, int link, int sp) throws Exception {
        var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(cascade.code()), library.getSymbols(cpu.getLanguage()));
        int sections = 0, idle = 0;
        for (int i = 0; !frame.isFinished() && i < 450000; i++) {
            long pc = cascade.cycleStarts().getOrDefault(frame.index(), -1L);
            if (pc == SECTION) {
                int src = (sections & 1) == 0 ? sp - 88 : sp - 72;
                int dst = (sections & 1) == 0 ? sp - 72 : sp - 88;
                checkBiquadArgs(state, src, b + 12 * sections, a + 8 * sections,
                    HISTORY + 8 * sections, dst, 4);
                sections++;
            }
            // CALLP links to BAND_RUN, but never issue the next routine.
            if (pc == BAND_RUN) idle++;
            if (pc > BAND_RUN && pc <= 0x118132f7) throw new IllegalStateException("Past apply epilogue");
            if (pc == RESTORE) {
                if (sections != n || idle != 5 ||
                    state.inspectInt(currentProgram.getRegister("A3").getAddress()) != BAND_RUN) {
                    throw new IllegalStateException("Unexpected cascade path " + sections + "/" + idle);
                }
                runRoutine(restore, state, cpu, 0, link, sp);
                return;
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("Passband cascade did not reach restore");
    }

    private void loadCoefficients(BytesPcodeExecutorState state, int at, int size, int source)
            throws Exception {
        var memory = currentProgram.getMemory();
        if (memory.getInt(toAddr(source - 8)) != size || memory.getInt(toAddr(source - 4)) != at) {
            throw new IllegalStateException("Unexpected coefficient record");
        }
        // The three FM stage counts occupy six bytes. Do not import alignment padding.
        for (int offset = 0; offset < size; offset += 4) {
            if (size - offset == 2) {
                state.setShort(toAddr(at + offset), memory.getShort(toAddr(source + offset)));
            } else {
                state.setInt(toAddr(at + offset), memory.getInt(toAddr(source + offset)));
            }
        }
    }

    private static final int FIR_STEP = 0x11814b50, FIR_MOD = 0x11814c10, FIR_LINK = 0x11814c32, REMI = 0x11816a00;
    private static final int FIR_DESC = 0x11830000, FIR_LINE = 0x11830200, FIR_TAPS = 0x11830400;

    private class FirTrial extends InputCpu {
        final BytesPcodeExecutorState ram;
        final int seed;

        FirTrial(int seed) {
            this(seed, initialState(seed, new AddressSet()));
        }

        FirTrial(int seed, BytesPcodeExecutorState ram) {
            super(ram);
            this.seed = seed;
            this.ram = ram;
            initAudioFloat(ram);
            ram.setInt(reg("A10"), seed ^ 1);
            ram.setInt(reg("B10"), seed ^ 2);
            for (int a = SP - 8; a <= SP + 4; a += 4) ram.setInt(toAddr(a), seed ^ a);
        }

        Address reg(String name) {
            return currentProgram.getRegister(name).getAddress();
        }

        void boundary(int pc, String... registers) {
            for (int i = 0; i < 4; i++) events.write(pc >>> (8 * i));
            events.write(0);
            for (String name : registers) events.writeBytes(ram.inspectConcrete(reg(name), 4));
        }

        void call(C6000PipelineCompiler.Result run, int entry, int a, int b, ByteArrayOutputStream result)
                throws Exception {
            ram.setInt(reg("B3"), RETURN);
            ram.setInt(reg("A4"), a);
            ram.setInt(reg("B4"), b);
            events.reset();
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int idle = 0;
            boolean called = false, resumed = false;
            for (int i = 0; !frame.isFinished() && i < 120000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == entry) {
                    boundary(pc, "B3", "B15", "A4", "B4");
                } else if (pc == REMI) {
                    if (entry != FIR_MOD || called || idle != 5 || ram.inspectInt(reg("A8")) != RETURN) {
                        throw new IllegalStateException("Unexpected FIR remainder call");
                    }
                    called = true;
                    boundary(pc, "B3", "B15", "A4", "B4");
                } else if (pc == FIR_LINK) {
                    // Five idle cycles have the same label as the actual continuation.
                    if (!called) idle++;
                    else {
                        resumed = true;
                        boundary(pc, "B3", "B15", "A4");
                    }
                } else if (pc >= SQRT && pc < REMI) {
                    throw new IllegalStateException("Past FIR return");
                }
                step(frame, library);
            }
            if (!frame.isBranch() || ram.inspectInt(getLanguage().getProgramCounter().getAddress()) != RETURN ||
                    resumed != (entry == FIR_MOD) || ram.inspectInt(reg("A10")) != (seed ^ 1) ||
                    ram.inspectInt(reg("B10")) != (seed ^ 2)) {
                throw new IllegalStateException("Bad FIR or remainder return");
            }
            boundary(RETURN, "B3", "B15", "A4");
            events.writeTo(result);
            result.writeBytes(ram.inspectConcrete(toAddr(SP - 8), 16));
        }

        void guard(int address, int count) {
            int end = address + 4 * count;
            ram.setInt(toAddr(address - 4), seed ^ (address - 4));
            ram.setInt(toAddr(end), seed ^ end);
        }

        void series(C6000PipelineCompiler.Result run, int entry, int index, float[] delay, float[] taps,
                float[] samples, ByteArrayOutputStream result) throws Exception {
            int table = FIR_TAPS, count = taps.length;
            if (count == 0) {
                // The two private .cinit records have different tap-to-delay ratios.
                table = entry == FIR_STEP ? 0x11831150 : 0x1182c350;
                count = entry == FIR_STEP ? 36 : 91;
                loadCoefficients(ram, table, 4 * count, entry == FIR_STEP ? 0x11819dd0 : 0x11818678);
            }
            guard(FIR_DESC, 4);
            guard(FIR_LINE, delay.length);
            guard(table, count);
            ram.setInt(toAddr(FIR_DESC), FIR_LINE);
            ram.setInt(toAddr(FIR_DESC + 4), table);
            ram.setInt(toAddr(FIR_DESC + 8), delay.length);
            ram.setInt(toAddr(FIR_DESC + 12), index);
            for (int i = 0; i < delay.length; i++) ram.setInt(toAddr(FIR_LINE + 4 * i), Float.floatToRawIntBits(delay[i]));
            for (int i = 0; i < taps.length; i++) ram.setInt(toAddr(table + 4 * i), Float.floatToRawIntBits(taps[i]));
            for (float sample : samples) {
                // Keep the actual descriptor and line across drained invocations.
                call(run, entry, FIR_DESC, Float.floatToRawIntBits(sample), result);
                result.writeBytes(ram.inspectConcrete(toAddr(FIR_DESC - 4), 24));
                result.writeBytes(ram.inspectConcrete(toAddr(FIR_LINE - 4), 4 * delay.length + 8));
                result.writeBytes(ram.inspectConcrete(toAddr(table - 4), 4 * count + 8));
            }
        }
    }

    private C6000PipelineCompiler.Result compileFirMod() throws Exception {
        var helper = new AddressSet(toAddr(REMI), toAddr(0x11816abb));
        var body = helper.union(new AddressSet(toAddr(FIR_MOD), toAddr(0x11814cbb)));
        // Decode lookahead includes the next function, not part of the executed window.
        var decoded = body.union(new AddressSet(toAddr(0x11814cbc), toAddr(SQRT + 7)));
        return compileRoutine(FIR_MOD, body, decoded);
    }

    private byte[] firSteps() throws Exception {
        var step = compileRoutine(FIR_STEP, FIR_MOD, false);
        var helper = new AddressSet(toAddr(REMI), toAddr(0x11816abb));
        var remainder = compileRoutine(REMI, helper);
        var linked = compileFirMod();
        var result = new ByteArrayOutputStream();
        int[][] controls = {{17, 5}, {-17, 5}, {17, -5}, {-17, -5}, {-2, 5}, {0, -5}, {-15, 5},
            {Integer.MAX_VALUE, -91}, {Integer.MIN_VALUE, 91}};
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int[] pair : controls) new FirTrial(seed).call(remainder, REMI, pair[0], pair[1], result);
            for (int entry : new int[]{FIR_STEP, FIR_MOD}) {
                boolean mod = entry == FIR_MOD;
                var run = mod ? linked : step;
                float[] taps = mod ? new float[]{2, -3, 5, -7, 11} : new float[]{2, -3, 5};
                new FirTrial(seed).series(run, entry, 3, new float[5], taps, new float[]{1, 0, 0, 0, 0, 0}, result);
                new FirTrial(seed).series(run, entry, 2, new float[]{3, -2, 5, -8, 13}, taps,
                    new float[]{-1, 4, 2, .5f, -5}, result);
                float x = Math.nextUp(1f);
                float[] rounding = mod ? new float[]{1, 1, x, 1, 1} : new float[]{1, x, 1};
                new FirTrial(seed).series(run, entry, 2, new float[]{x, 0, 0, -Math.nextUp(x), 0}, rounding,
                    new float[]{0}, result);
                Arrays.fill(rounding, 1);
                new FirTrial(seed).series(run, entry, 2, new float[]{0x1p-24f, 0, 0, 1, 0}, rounding,
                    new float[]{-1}, result);
                float[] delay = new float[mod ? 91 : 71];
                for (int i = 0; i < delay.length; i++) delay[i] = (i - 33) / 64f;
                new FirTrial(seed).series(run, entry, delay.length - 2, delay, new float[0],
                    new float[]{-.75f, .125f, 1, -1.5f}, result);
            }
        }
        return result.toByteArray();
    }

    private void executeLiveBand(C6000PipelineCompiler.Result init, C6000PipelineCompiler.Result rings,
            C6000PipelineCompiler.Result task, C6000PipelineCompiler.Result update,
            C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result cascade,
            C6000PipelineCompiler.Result restore, ByteArrayOutputStream result) throws Exception {
        int buffer = 0x11827ca0;
        for (int value : new int[]{0x0032, 0xab57}) {
            var trial = new CommandTrial(0x5a5a5a5a, task, restore, new ByteArrayOutputStream());
            var state = trial.state;
            runUart(init, state, 1);
            runUart(rings, state, 2);
            state.setInt(toAddr(LSR), 0x20);
            initAudioFloat(state);
            loadFilterTables(state);
            for (int i = 0; i < 7; i++) {
                int b = state.inspectInt(toAddr(0x11831a30 + 4 * i));
                int a = state.inspectInt(toAddr(0x11831a50 + 4 * i));
                int n = state.inspectShort(toAddr(0x11831a70 + 2 * i));
                loadFilter(state, i, b, a, n);
            }
            // Receive-ring input, not ISR or simulated radio traffic.
            trial.feed(0xf0, 0x51, 0, 0, 0x55, 4, 0);
            runUart(update, state, 0);
            int[][] chunks = {
                {}, {0x55}, {0}, {0}, {0x52, value & 255, value >> 8}, {0x55, 4, 0},
                {0x51, 1, 0}, {0x51, 7, 0, 0x55, 3, 0}, {0x51, 6, 0}, {0x55, 2, 0}, {0x51, 5, 0}
            };
            for (int block = 0; block < chunks.length; block++) {
                if (block != 0) trial.feed(chunks[block]);
                if (block == 4 && trial.touchedSlot() != 0x52) {
                    throw new IllegalStateException("Missing slot 0x52 write");
                }
                for (int i = 0; i < 4; i++) {
                    state.setInt(toAddr(buffer + 4 * i), Float.floatToIntBits(i == 0 ? 1 : 0));
                }
                int count = runPassband(run, state, buffer, new ByteArrayOutputStream(), cascade, restore);
                for (int word : new int[]{state.inspectShort(toAddr(0x118320ae)), state.inspectShort(toAddr(SLOT52)),
                        state.inspectShort(toAddr(0x118320b6)), count}) {
                    result.write(word);
                    result.write(word >>> 8);
                }
                result.writeBytes(state.inspectConcrete(toAddr(buffer), 16));
                result.writeBytes(state.inspectConcrete(toAddr(HISTORY), 128));
            }
        }
    }

    private static final Set<Integer> MOD_CALLS = Set.of(
        0x11816400, 0x11816470, 0x1181226c, 0x118120cc,
        0x11814ae8, 0x11814980, 0x118126c8, 0x118123e0);

    private void executeModDispatch(ByteArrayOutputStream result) throws Exception {
        var body = new AddressSet(toAddr(0x11815b94), toAddr(0x11815c9b));
        body.add(toAddr(0x11816400), toAddr(0x1181646f)); // CW
        body.add(toAddr(0x118126c8), toAddr(0x1181277b)); // SSB
        body.add(toAddr(0x1181226c), toAddr(0x118122a7)); // FM
        body.add(toAddr(0x11814ae8), toAddr(0x11814b03)); // AM
        // Execute the initializers. Only the four sample routines return immediately.
        var schedule = compileDispatch(0x11815b94, body,
            Set.of(0x11816470, 0x118120cc, 0x11814980, 0x118123e0));
        int[] modes = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0x105, 0x8000, 0xffff};
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int last : modes) {
                for (int mode : modes) {
                    for (int dirty : new int[]{0, 1, 2, 0x8000}) {
                        var state = initialState(seed, new AddressSet());
                        state.setShort(toAddr(0x11835ece), (short)last);
                        state.setShort(toAddr(0x118320ae), (short)mode);
                        state.setShort(toAddr(0x11835ecc), (short)dirty);
                        initAudioFloat(state);
                        state.setShort(toAddr(0x118320be), (short)(seed == 0 ? 0 : 70));
                        modBlock(schedule, state, result);
                    }
                }
            }
        }
    }

    private void modBlock(C6000PipelineCompiler.Result schedule, BytesPcodeExecutorState state,
            ByteArrayOutputStream result) throws Exception {
        // Distinct sentinels, not sample buffers. The sample routines are not run.
        state.setInt(currentProgram.getRegister("A4").getAddress(), 0x1000);
        state.setInt(currentProgram.getRegister("B4").getAddress(), 0x2000);
        state.setInt(currentProgram.getRegister("A6").getAddress(), 0x3000);
        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(schedule.code()), library.getSymbols(cpu.getLanguage()));
        for (int i = 0; !frame.isFinished() && i < 10000; i++) {
            int pc = schedule.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (MOD_CALLS.contains(pc)) {
                // Width zero is a call record, followed by arguments, link and SP.
                for (int j = 0; j < 4; j++) cpu.events.write(pc >>> (8 * j));
                cpu.events.write(0);
                for (String reg : List.of("A4", "B4", "A6", "B3", "B15")) {
                    int arg = state.inspectInt(currentProgram.getRegister(reg).getAddress());
                    for (int j = 0; j < 4; j++) cpu.events.write(arg >>> (8 * j));
                }
            }
            cpu.step(frame, library);
        }
        if (!frame.isBranch() ||
            state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != RETURN ||
            state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
            throw new IllegalStateException("Bad TX modulator dispatch return");
        }
        cpu.events.writeTo(result);
    }

    private static final int PROC_INIT = 0x1180a044, PROC_UPDATE = 0x11809e00;
    private static final int PROC_COPY = 0x1180a3ac, PROC_MAIN = 0x1180a544, COMPRESS = 0x1180a0c4;
    private static final int PROC_STATE = 0x11832b58, PROC_GAIN = 0x11832ba8, PROC_LEVEL = 0x118320b8;
    private static final int TX_DIV = 0x11816fe0;

    private C6000PipelineCompiler.Result compileProcessor(int entry) throws Exception {
        if (entry == PROC_INIT) {
            return compileDispatch(entry, new AddressSet(toAddr(entry), toAddr(COMPRESS - 1)), Set.of(PROC_UPDATE));
        }
        if (entry == PROC_UPDATE) {
            return compileDispatch(entry, new AddressSet(toAddr(entry), toAddr(0x11809f7f)), Set.of(POW10, TX_DIV));
        }
        int end = entry == COMPRESS ? PROC_COPY : entry == PROC_COPY ? PROC_MAIN : 0x1180a6d8;
        var body = new AddressSet(toAddr(entry), toAddr(end - 1));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        // Wrappers still stop at compression or bypass. The standalone
        // compressor switches to the real helpers and restore at these edges.
        var at = toAddr(RESTORE);
        body.add(at, at.add(3));
        var memory = currentProgram.getMemory();
        int saved = memory.getInt(at), header = memory.getInt(at.add(28));
        try {
            memory.setInt(at.add(28), 0);
            memory.setInt(at, (5 << 13) | 0x120);
            if (entry == COMPRESS) return compileDispatch(entry, body, Set.of(SQRT, TX_DIV));
            return compileDispatch(entry, body, Set.of(POW10, TX_DIV, COMPRESS));
        } finally {
            memory.setInt(at, saved);
            memory.setInt(at.add(28), header);
        }
    }

    private void processorMath(BytesPcodeExecutorState state, InputCpu cpu, int entry,
            int word, int pc, int call, int link, int seed) throws Exception {
        int[] links = switch (entry) {
            case PROC_UPDATE -> new int[]{0x11809ef4, 0x11809f0c, 0x11809f50};
            case PROC_COPY -> new int[]{0x1180a4ac, 0x1180a4c8, 0x1180a50a};
            case PROC_MAIN -> new int[]{0x1180a638, 0x1180a654, 0x1180a696};
            default -> throw new IllegalStateException("Unexpected processor caller");
        };
        int level = Math.min(word & 0x7fff, 100);
        float power = seed == 0 ? 2f : 8f;
        var a4 = currentProgram.getRegister("A4").getAddress();
        var b4 = currentProgram.getRegister("B4").getAddress();
        float numerator = call == 0 ? level * .12f * .05f : 1f;
        float divisor = call == 2 ? 2f * Short.toUnsignedInt(state.inspectShort(toAddr(PROC_GAIN + 2 * level))) : power;
        if (call >= links.length || link != links[call] || pc != (call == 0 ? POW10 : TX_DIV) ||
            state.inspectInt(a4) != Float.floatToRawIntBits(numerator) ||
            (call != 0 && state.inspectInt(b4) != Float.floatToRawIntBits(divisor))) {
            throw new IllegalStateException("Unexpected TX processor math call");
        }
        cpu.events.writeBytes(state.inspectConcrete(currentProgram.getRegister("B3").getAddress(), 4));
        cpu.events.writeBytes(state.inspectConcrete(a4, 4));
        if (call != 0) cpu.events.writeBytes(state.inspectConcrete(b4, 4));
        // Distinguishable supplied values, not implementations of the helpers.
        state.setInt(a4, Float.floatToRawIntBits(power + call));
    }

    private void runProcessor(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result update,
            BytesPcodeExecutorState state, InputCpu cpu, int entry, int word, int seed) throws Exception {
        boolean copy = entry == PROC_COPY, wrapper = copy || entry == PROC_MAIN;
        var sp = currentProgram.getRegister("B15").getAddress();
        var link = currentProgram.getRegister("B3").getAddress();
        int stack = state.inspectInt(sp), resume = state.inspectInt(link);
        int comparison = copy ? 0x1180a3da : wrapper ? 0x1180a568 : 0x11809e26;
        int checks = 0, calls = 0;
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        for (int i = 0; !frame.isFinished() && i < 20000; i++) {
            int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (entry == PROC_INIT && pc == PROC_UPDATE) {
                if (++checks != 1 || state.inspectInt(link) != 0x1180a0c0 || state.inspectInt(sp) != SP - 8) {
                    throw new IllegalStateException("Bad processor initializer call");
                }
                // No nested CALLP in one schedule. Execute the stock updater on
                // this frame's RAM and registers, then resume via the B3 stub.
                runProcessor(update, update, state, cpu, PROC_UPDATE, word, seed);
            } else if (pc == comparison) {
                // Two idle cycles share the updater's comparison address.
                int issued = wrapper ? 1 : 3;
                if (++checks == issued) {
                    int command = state.inspectInt(currentProgram.getRegister(copy ? "B1" : "A0").getAddress());
                    int cache = state.inspectInt(currentProgram.getRegister("B0").getAddress());
                    if (command != (short)word || cache != Short.toUnsignedInt(state.inspectShort(toAddr(PROC_STATE)))) {
                        throw new IllegalStateException("Bad processor cache operands");
                    }
                }
            } else if (pc == POW10 || pc == TX_DIV) {
                if (state.inspectInt(sp) != stack - (wrapper ? 56 : 24)) {
                    throw new IllegalStateException("Bad processor math frame");
                }
                processorMath(state, cpu, entry, word, pc, calls++, state.inspectInt(link), seed);
            } else if (wrapper && (pc == COMPRESS || pc == RESTORE)) {
                if (checks != 1 || state.inspectInt(sp) != TX_SP - 56) {
                    throw new IllegalStateException("Bad processor wrapper frame");
                }
                for (int j = 0; j < 4; j++) cpu.events.write(pc >>> (8 * j));
                for (String reg : pc == COMPRESS ? List.of("B3", "A4", "B4", "B6") : List.of("A3")) {
                    cpu.events.writeBytes(state.inspectConcrete(currentProgram.getRegister(reg).getAddress(), 4));
                }
                return;
            }
            cpu.step(frame, library);
        }
        if (wrapper || checks != (entry == PROC_INIT ? 1 : 3) || !frame.isBranch() || state.inspectInt(sp) != stack ||
            state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != resume) {
            throw new IllegalStateException("Bad processor return");
        }
    }

    private void executeProcessor(ByteArrayOutputStream result) throws Exception {
        var update = compileProcessor(PROC_UPDATE);
        var memory = currentProgram.getMemory();
        int source = 0x1181a210;
        if (memory.getInt(toAddr(source - 8)) != 202 || memory.getInt(toAddr(source - 4)) != PROC_GAIN) {
            throw new IllegalStateException("Bad processor table record");
        }
        byte[] gain = new byte[202];
        if (memory.getBytes(toAddr(source), gain) != gain.length) throw new IllegalStateException("Short gain table");
        byte[][] images = new byte[2][];
        for (int entry : new int[]{PROC_INIT, PROC_UPDATE, PROC_MAIN, PROC_COPY}) {
            var run = entry == PROC_UPDATE ? update : compileProcessor(entry);
            boolean copy = entry == PROC_COPY, wrapper = copy || entry == PROC_MAIN;
            int[] modes = copy ? new int[]{2, 3, 4, 6, 7, 8, 9} : new int[]{0, 1, 5};
            int[] words = entry == PROC_INIT ? new int[]{999, 37, 0} :
                new int[]{0, 1, 37, 99, 100, 101, 256, 999, 0x7fff, 0x8000, 0x8001, 0x8065, 0xffff, 0};
            int repeats = entry == PROC_INIT ? 1 : 2;
            int[] gates = wrapper ? new int[]{2, 0x8000, 0} : new int[0];
            int count = words.length * repeats;
            for (int bank = 0; bank < 2; bank++) {
                int seed = bank == 0 ? 0 : 0x5a5a5a5a;
                for (int i = 0; i < count + gates.length; i++) {
                    // Only carry the guarded state across isolated entries. A
                    // wrapper stopped at compression has no completed frame.
                    var state = initialState(seed, new AddressSet());
                    initAudioFloat(state);
                    var start = toAddr(PROC_STATE - 4);
                    if (images[bank] == null) {
                        int fill = seed == 0 ? 0xa5a5a5a5 : seed;
                        for (int a = PROC_STATE - 4; a < PROC_GAIN; a += 4) state.setInt(toAddr(a), fill ^ a);
                    } else {
                        state.setVar(start, images[bank].length, false, images[bank]);
                    }
                    state.setVar(toAddr(PROC_GAIN), gain.length, false, gain);
                    int word = i < count ? words[i / repeats] : 0;
                    state.setShort(toAddr(PROC_LEVEL), (short)word);
                    if (wrapper) {
                        // Break the normal level/gate correlation on cache hits.
                        if (word == 37 && i % 2 == 1) state.setShort(toAddr(PROC_STATE + 44), (short)0);
                        if (i >= count) state.setShort(toAddr(PROC_STATE + 44), (short)gates[i - count]);
                        state.setShort(toAddr(0x118320ae), (short)modes[i % modes.length]);
                        state.setInt(currentProgram.getRegister("B15").getAddress(), TX_SP);
                        state.setInt(currentProgram.getRegister("B3").getAddress(), copy ? 0x1180ba2c : 0x1180ba38);
                        state.setInt(currentProgram.getRegister("A4").getAddress(), TX_FLOATS + (copy ? 16 : 0));
                        for (int j = 0; j < 8; j++) {
                            float sample = (j - 3) * (bank == 0 ? .25f : -.125f);
                            state.setInt(toAddr(TX_FLOATS + 4 * j), Float.floatToRawIntBits(sample));
                        }
                    }
                    var cpu = new InputCpu(state);
                    runProcessor(run, update, state, cpu, entry, word, seed);
                    cpu.events.writeTo(result);
                    images[bank] = state.inspectConcrete(start, PROC_GAIN - PROC_STATE + 4);
                    result.writeBytes(images[bank]);
                    if (wrapper) result.writeBytes(state.inspectConcrete(toAddr(TX_FLOATS), 32));
                }
            }
        }
    }

    private static final int EQ_INIT = 0x118111c4, EQ_UPDATE = 0x118110b0, EQ_RUN = 0x118112c4;
    private static final int EQ_COEFF = 0x11810f60;
    private static final int EQ_STATE = 0x11832d60, EQ_COMMAND = 0x118320c4, EQ_GAIN = 0x118327d0;

    private C6000PipelineCompiler.Result compileEq(int entry) throws Exception {
        boolean caller = entry == EQ_RUN;
        var body = new AddressSet(toAddr(entry), toAddr(caller ? 0x11811397 : EQ_UPDATE - 1));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        var lookahead = new AddressSet();
        if (caller) {
            body.add(toAddr(SECTION), toAddr(0x11811be3));
            lookahead.add(toAddr(0x11811398), toAddr(0x118113b3));
        }
        return compileToRestore(entry, body, caller ? Set.of(EQ_UPDATE) : Set.of(TX_DIV, RTS_COSINE), lookahead);
    }

    private C6000PipelineCompiler.Result compileToRestore(int entry, AddressSet body,
            Set<Integer> calls, AddressSet lookahead) throws Exception {
        // As for the passband, close the graph but execute the real restore separately.
        var at = toAddr(RESTORE);
        body.add(at, at.add(3));
        var memory = currentProgram.getMemory();
        int saved = memory.getInt(at), header = memory.getInt(at.add(28));
        try {
            memory.setInt(at.add(28), 0);
            memory.setInt(at, (5 << 13) | 0x120);
            return compileDispatch(entry, body, calls, lookahead);
        } finally {
            memory.setInt(at, saved);
            memory.setInt(at.add(28), header);
        }
    }

    private record EqRuns(C6000PipelineCompiler.Result init, C6000PipelineCompiler.Result update,
            C6000PipelineCompiler.Result coeff, C6000PipelineCompiler.Result caller,
            C6000PipelineCompiler.Result restore) {}

    private class EqTrial extends InputCpu {
        final EqRuns runs;
        final BytesPcodeExecutorState ram;
        final int seed;
        int stack;

        EqTrial(EqRuns runs, BytesPcodeExecutorState ram, int seed) throws Exception {
            super(ram);
            this.runs = runs;
            this.ram = ram;
            this.seed = seed;
            initAudioFloat(ram);
            loadCoefficients(ram, EQ_GAIN, 324, 0x11819e68);
            int fill = seed == 0 ? 0xa5a5a5a5 : seed;
            for (int a = EQ_STATE - 4; a < EQ_STATE + 220; a += 4) ram.setInt(toAddr(a), fill ^ a);
            for (int a = TX_FLOATS - 4; a < TX_FLOATS + 36; a += 4) ram.setInt(toAddr(a), fill ^ a);
        }

        // Omit only the nested save areas, not the caller's two sample blocks.
        private boolean inFrame(byte[] off, int size, Purpose purpose) {
            long address = arithmetic.toLong(off, purpose);
            return address >= stack - (stack == SP ? 88 : 120) && address + size <= stack + 4;
        }

        @Override
        protected void afterLoad(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            if (!inFrame(off, size, Purpose.LOAD)) super.afterLoad(op, space, off, size, data);
        }

        @Override
        protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            if (!inFrame(off, size, Purpose.STORE)) super.afterStore(op, space, off, size, data);
        }

        private Address reg(String name) {
            return currentProgram.getRegister(name).getAddress();
        }

        private void math(int base, int pc, int call) {
            int level = ram.inspectShort(toAddr(base + 2));
            if (level < -40 || level > 40 || call > 2) throw new IllegalStateException("Unexpected EQ setup");
            float gain = Float.intBitsToFloat(ram.inspectInt(toAddr(EQ_GAIN + 4 * (level + 40))));
            float freq = Float.intBitsToFloat(ram.inspectInt(toAddr(base + 8)));
            float width = Float.intBitsToFloat(ram.inspectInt(toAddr(base + 16)));
            float angle = freq * (float)(2 * Math.PI) * (1f / 12000);
            float[] supplied = seed == 0 ? new float[]{.375f, .25f, .5f} : new float[]{.125f, .375f, -.25f};
            float top = call == 1 ? 1 - supplied[0] : angle;
            float bottom = call == 1 ? 1 + supplied[0] : 2 * width * Math.min(1f, gain);
            int[] links = {0x11810ff0, 0x11811004, 0x1181100c};
            if (pc != (call == 2 ? RTS_COSINE : TX_DIV) || ram.inspectInt(reg("B3")) != links[call] ||
                ram.inspectInt(reg("A4")) != Float.floatToRawIntBits(top) ||
                (call != 2 && ram.inspectInt(reg("B4")) != Float.floatToRawIntBits(bottom))) {
                throw new IllegalStateException("Unexpected EQ math operands");
            }
            events.writeBytes(ram.inspectConcrete(reg("B3"), 4));
            events.writeBytes(ram.inspectConcrete(reg("A4"), 4));
            if (call != 2) events.writeBytes(ram.inspectConcrete(reg("B4"), 4));
            ram.setInt(reg("A4"), Float.floatToRawIntBits(supplied[call]));
        }

        private void executeEq(int entry, int base) throws Exception {
            var run = switch (entry) {
                case EQ_INIT -> runs.init();
                case EQ_UPDATE -> runs.update();
                case EQ_COEFF -> runs.coeff();
                case EQ_RUN -> runs.caller();
                default -> throw new IllegalStateException("Unexpected EQ entry");
            };
            int sp = ram.inspectInt(reg("B15")), link = ram.inspectInt(reg("B3"));
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int calls = 0, idle = 0;
            for (int i = 0; !frame.isFinished() && i < 100000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == EQ_UPDATE && (entry == EQ_INIT || entry == EQ_RUN)) {
                    if (calls >= 3 || ram.inspectInt(reg("B15")) != sp - (entry == EQ_INIT ? 24 : 56)) {
                        throw new IllegalStateException("Bad EQ update frame");
                    }
                    // Run nested stock schedules on this same state. Only the B3
                    // return edges are supplied in the enclosing schedule.
                    for (String name : List.of("B3", "A4", "B4")) events.writeBytes(ram.inspectConcrete(reg(name), 4));
                    executeEq(EQ_UPDATE, EQ_STATE + 72 * calls++);
                } else if (pc == EQ_COEFF && entry == EQ_UPDATE) {
                    if (++calls != 1 || ram.inspectInt(reg("B15")) != sp - 8 || ram.inspectInt(reg("B3")) != 0x11811188 ||
                        ram.inspectInt(reg("A4")) != base) throw new IllegalStateException("Bad EQ setup frame");
                    executeEq(EQ_COEFF, base);
                } else if (pc == TX_DIV || pc == RTS_COSINE) {
                    if (ram.inspectInt(reg("B15")) != sp - 56) throw new IllegalStateException("Bad EQ math frame");
                    math(base, pc, calls++);
                } else if (pc == SECTION) {
                    if (calls != 3 || ram.inspectInt(reg("B15")) != sp - 56) {
                        throw new IllegalStateException("Bad EQ section frame");
                    }
                    int band = switch (ram.inspectInt(reg("B3"))) {
                        case 0x11811338 -> 0;
                        case 0x11811368 -> 1;
                        case 0x11811394 -> 2;
                        default -> throw new IllegalStateException("Bad EQ section link");
                    };
                    int at = EQ_STATE + 72 * band;
                    checkBiquadArgs(ram, TX_FLOATS, at + 40, at + 60, at + 24, TX_FLOATS, 4);
                    events.writeBytes(ram.inspectConcrete(reg("B3"), 4));
                } else if (pc == RESTORE) {
                    if (calls != 3 || idle != 5 || ram.inspectInt(reg("B15")) != sp - 56 ||
                        ram.inspectInt(reg("A3")) != (entry == EQ_RUN ? 0x11811398 : EQ_UPDATE)) {
                        throw new IllegalStateException("Bad EQ epilogue");
                    }
                    runRoutine(runs.restore(), ram, this, 0, link, sp);
                    return;
                } else if ((entry == EQ_COEFF && pc == EQ_UPDATE) || (entry == EQ_RUN && pc == 0x11811398)) {
                    idle++;
                } else if (entry == EQ_RUN && pc > 0x11811398 && pc <= 0x118113b3) {
                    throw new IllegalStateException("Past EQ caller epilogue");
                }
                step(frame, library);
            }
            if ((entry != EQ_UPDATE && (entry != EQ_INIT || calls != 3)) || !frame.isBranch() ||
                ram.inspectInt(reg("B15")) != sp ||
                ram.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != link) {
                throw new IllegalStateException("Bad EQ return");
            }
        }

        void block(ByteArrayOutputStream result, boolean init, int[] words, int... gates) throws Exception {
            for (int i = 0; i < 9; i++) ram.setShort(toAddr(EQ_COMMAND + 2 * i), (short)words[i]);
            for (int i = 0; i < gates.length; i++) ram.setShort(toAddr(EQ_STATE + 72 * i + 20), (short)gates[i]);
            for (int i = 0; i < 8; i++) {
                float sample = (i - 3) * (seed == 0 ? .25f : -.125f);
                ram.setInt(toAddr(TX_FLOATS + 4 * i), Float.floatToRawIntBits(sample));
            }
            stack = init ? SP : TX_SP;
            ram.setInt(reg("B15"), stack);
            ram.setInt(reg("B3"), init ? RETURN : 0x1180ba40);
            ram.setInt(reg("A4"), init ? seed : TX_FLOATS);
            events.reset();
            executeEq(init ? EQ_INIT : EQ_RUN, EQ_STATE);
            events.writeTo(result);
            result.writeBytes(ram.inspectConcrete(toAddr(EQ_STATE - 4), 224));
            result.writeBytes(ram.inspectConcrete(toAddr(TX_FLOATS - 4), 40));
        }
    }

    private void executeTxEq(C6000PipelineCompiler.Result restore, ByteArrayOutputStream result) throws Exception {
        var coeff = compileEq(EQ_COEFF);
        var update = compileDispatch(EQ_UPDATE, new AddressSet(toAddr(EQ_UPDATE), toAddr(0x1181118b)), Set.of(EQ_COEFF));
        var init = compileDispatch(EQ_INIT, new AddressSet(toAddr(EQ_INIT), toAddr(EQ_RUN - 1)), Set.of(EQ_UPDATE));
        var runs = new EqRuns(init, update, coeff, compileEq(EQ_RUN), restore);
        int[] sentinel = new int[9], off = new int[9];
        Arrays.fill(sentinel, 9999);
        int[] active = {1, -6, 0, 5, 0, 2, 17, 4, 3};
        int[] changes = {2, -6, 0, 5, 2, 2, 17, 4, 4};
        int[] skip = {2, -6, 0, 0, 2, 2, 17, 4, 4};
        int[] limits = {0x8000, -40, 1, 2, -1, 0x8000, 0xffff, 40, 0xffff};
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            var trial = new EqTrial(runs, initialState(seed, new AddressSet()), seed);
            trial.block(result, true, sentinel);
            trial.block(result, false, sentinel);
            trial.block(result, true, active);
            trial.block(result, false, active);
            trial.block(result, false, active);
            trial.block(result, false, changes);
            trial.block(result, false, changes);
            trial.block(result, false, skip);
            trial.block(result, false, skip);
            trial.block(result, false, skip, 0, 2, 0x8000);
            trial.block(result, false, off);
            trial.block(result, false, off);
            trial.block(result, false, limits);
            trial.block(result, false, limits);
            trial.block(result, true, sentinel);
            trial.block(result, true, off);
        }
    }

    private record Nco(int step, int stepEnd, int link, int math, int mathEnd, int reduced) {}

    private static final Nco SINE = new Nco(0x118147e0, 0x118148b0, 0x118148aa, 0x11815ef4, 0x11815fec, 0x11815fcc);
    private static final Nco COSINE = new Nco(0x118148b0, 0x11814980, 0x11814976, 0x11815dc0, 0x11815ecc, 0x11815eac);

    private C6000PipelineCompiler.Result compileNco(Nco path) throws Exception {
        var body = new AddressSet(toAddr(path.step()), toAddr(path.stepEnd() - 1));
        body.add(toAddr(path.math()), toAddr(path.mathEnd() - 1));
        return compileRoutine(path.step(), body);
    }

    private class NcoTrial extends InputCpu {
        final BytesPcodeExecutorState ram;

        NcoTrial(BytesPcodeExecutorState ram) {
            super(ram);
            this.ram = ram;
            initAudioFloat(ram);
        }

        void boundary(int pc, String... registers) {
            for (int i = 0; i < 4; i++) events.write(pc >>> (8 * i));
            events.write(0);
            for (String name : registers) {
                events.writeBytes(ram.inspectConcrete(currentProgram.getRegister(name).getAddress(), 4));
            }
        }

        void execute(Nco path, C6000PipelineCompiler.Result run, int target) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            boolean called = false;
            for (int i = 0; !frame.isFinished() && i < 100000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == path.step()) boundary(pc, "B3", "B15", "A4", "B4");
                if (pc == path.math()) {
                    called = true;
                    boundary(pc, "B3", "B15", "A4");
                }
                if (pc == path.reduced()) boundary(pc, "B3", "B15", "A4", "B5", "A3", "B1");
                // The link address also labels idle cycles before entering the helper.
                if (pc == path.link() && called) boundary(pc, "B3", "B15", "A4");
                step(frame, library);
            }
            if (!frame.isBranch() || ram.inspectInt(getLanguage().getProgramCounter().getAddress()) != target) {
                throw new IllegalStateException("Missing NCO return");
            }
            boundary(target, "B3", "B15", "A4");
        }

        void execute(Nco path, C6000PipelineCompiler.Result run, ByteArrayOutputStream result) throws Exception {
            execute(path, run, RETURN);
            events.writeTo(result);
            events.reset();
        }
    }

    private byte[] ncoMath(C6000PipelineCompiler.Result cosine, C6000PipelineCompiler.Result sine) throws Exception {
        var result = new ByteArrayOutputStream();
        var a4 = currentProgram.getRegister("A4").getAddress();
        var b4 = currentProgram.getRegister("B4").getAddress();
        float turn = (float)(2 * Math.PI), quarter = (float)(Math.PI / 2);
        var magnitudes = new ArrayList<>(List.of(0f, .375f, .75f, 1.25f, 2.25f));
        // Straddle the small-residue selector directly for sine and after cosine's shift.
        for (float x : new float[]{0x1p-12f, quarter - 0x1p-12f, quarter, (float)Math.PI,
                (float)(3 * Math.PI / 2), turn}) {
            magnitudes.addAll(List.of(Math.nextDown(x), x, Math.nextUp(x)));
        }
        // Initial phase, then one or more steps on the same word.
        float[][] sequences = {
            {.25f, .5f, -.5f, .25f}, {.5f, .25f}, {.25f, .25f}, {6, .5f, .5f},
            {0, quarter, quarter, quarter, quarter},
            {0, Math.nextDown(turn)}, {0, turn, turn}, {.25f, turn}, {.25f, Math.nextUp(turn)},
            {turn, 0x1p-23f}, {turn, 0x1p-22f}, {turn, 0x1p-21f},
            {-.5f, Math.nextDown(.5f)}, {-.5f, .5f}, {-.5f, Math.nextUp(.5f)}, {-20, 1}, {20, 1},
            {-0f, -0f}, {.5f, -Float.MIN_NORMAL, -Float.MIN_VALUE, 0f, Float.MIN_VALUE, Float.MIN_NORMAL}
        };
        for (Nco path : List.of(SINE, COSINE)) {
            var math = new AddressSet(toAddr(path.math()), toAddr(path.mathEnd() - 1));
            var isolated = compileRoutine(path.math(), math);
            var linked = path == COSINE ? cosine : sine;
            for (int seed : new int[]{0, 0x5a5a5a5a}) {
                for (float magnitude : magnitudes) {
                    for (float angle : new float[]{magnitude, -magnitude}) {
                        var trial = new NcoTrial(initialState(seed, new AddressSet()));
                        trial.ram.setInt(a4, Float.floatToRawIntBits(angle));
                        trial.execute(path, isolated, result);
                    }
                }
                int phase = seed == 0 ? 0x118270a0 : 0x118276a0;
                for (float[] sequence : sequences) {
                    var trial = new NcoTrial(initialState(seed, new AddressSet()));
                    var ram = trial.ram;
                    for (int addr = SP - 8; addr <= SP + 4; addr += 4) ram.setInt(toAddr(addr), seed ^ addr);
                    ram.setInt(toAddr(phase - 4), seed ^ (phase - 4));
                    ram.setInt(toAddr(phase + 4), seed ^ (phase + 4));
                    ram.setInt(toAddr(phase), Float.floatToRawIntBits(sequence[0]));
                    for (int i = 1; i < sequence.length; i++) {
                        ram.setInt(a4, phase);
                        ram.setInt(b4, Float.floatToRawIntBits(sequence[i]));
                        trial.execute(path, linked, result);
                        result.writeBytes(ram.inspectConcrete(toAddr(phase - 4), 12));
                        result.writeBytes(ram.inspectConcrete(toAddr(SP - 8), 16));
                    }
                }
            }
        }
        return result.toByteArray();
    }

    private static final int CW_RUN = 0x11816470, CW_SETUP = 0x11816400, CW_STEP_LINK = 0x118164b4;
    private static final int CW_CACHE = 0x11835e80, CW_SHIFT = 0x118320be;
    private static final int[] CW_BUFFERS = {0x118270a0, 0x118276a0, 0x11827ca0};
    private static final int[][] CW_WINDOWS = {{CW_SHIFT - 2, 8}, {CW_CACHE - 4, 24}, {SP - 64, 72},
        {CW_BUFFERS[0] - 4, 136}, {CW_BUFFERS[1] - 4, 136}, {CW_BUFFERS[2] - 4, 136}};

    private class CwCarrierTrial extends NcoTrial {
        CwCarrierTrial(int seed, boolean rejected) {
            super(initialState(seed, new AddressSet()));
            for (var area : CW_WINDOWS) {
                for (int a = area[0]; a < area[0] + area[1]; a += 4) ram.setInt(toAddr(a), seed ^ a);
            }
            // A cache hit with deliberately inconsistent carrier and step words.
            ram.setShort(toAddr(CW_CACHE), (short)(rejected ? -70 : 186));
            ram.setInt(toAddr(CW_CACHE + 4), Float.floatToRawIntBits(seed == 0 ? -3.25f : 7.75f));
            float step = seed == 0 ? .25f : .5f;
            if (rejected) step = seed == 0 ? -.5f : Math.nextUp((float)(2 * Math.PI));
            ram.setInt(toAddr(CW_CACHE + 8), Float.floatToRawIntBits(step));
            ram.setInt(toAddr(CW_CACHE + 12), Float.floatToRawIntBits(seed == 0 ? 1f : 6f));
        }

        void snapshot() {
            for (var area : CW_WINDOWS) events.writeBytes(ram.inspectConcrete(toAddr(area[0]), area[1]));
        }

        void block(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result cosine,
                C6000PipelineCompiler.Result restore, int shift, int bank) throws Exception {
            ram.setShort(toAddr(CW_SHIFT), (short)shift);
            ram.setInt(currentProgram.getRegister("A4").getAddress(), CW_BUFFERS[bank]);
            ram.setInt(currentProgram.getRegister("B4").getAddress(), CW_BUFFERS[(bank + 1) % 3]);
            ram.setInt(currentProgram.getRegister("A6").getAddress(), CW_BUFFERS[(bank + 2) % 3]);
            snapshot();
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            boolean setup = false;
            int steps = 0;
            for (int i = 0; !frame.isFinished() && i < 50000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == CW_RUN) boundary(pc, "B3", "B15", "A4", "B4", "A6");
                if (pc == SAVE) boundary(pc, "A3", "B15", "B3");
                if (pc == CW_SETUP) {
                    setup = true;
                    boundary(pc, "B3", "B15");
                } else if (pc == 0x11816492 && setup) {
                    boundary(pc, "B3", "B15"); // The increment store is still pending.
                    setup = false;
                } else if (pc == COSINE.step()) {
                    // The compiler cannot follow the nested B3 return. Reconnect
                    // only after the real step and fast cosine return on this state.
                    if (++steps > 32) throw new IllegalStateException("Extra CW step");
                    execute(COSINE, cosine, CW_STEP_LINK);
                } else if (pc == RESTORE) {
                    if (steps != 32 || setup) throw new IllegalStateException("Incomplete CW block");
                    boundary(pc, "A3", "B15", "B3");
                    runRoutine(restore, ram, this, 0);
                    boundary(RETURN, DEMOD_SAVED);
                    snapshot();
                    return;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing CW carrier return");
        }
    }

    private byte[] txCw(C6000PipelineCompiler.Result cosine, C6000PipelineCompiler.Result restore) throws Exception {
        var body = new AddressSet(toAddr(CW_SETUP), toAddr(0x118164cb));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        var run = compileToRestore(CW_RUN, body, Set.of(COSINE.step()), new AddressSet());
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            int bank = seed == 0 ? 0 : 1;
            var trial = new CwCarrierTrial(seed, false);
            for (int shift : new int[]{186, -70, -70, 70, 0, 2399, 2400, 2401, -7199, -7200, -7201}) {
                trial.block(run, cosine, restore, shift, bank);
                bank = (bank + 1) % 3;
            }
            trial.events.writeTo(result);
            var rejected = new CwCarrierTrial(seed, true);
            rejected.block(run, cosine, restore, -70, bank);
            rejected.events.writeTo(result);
        }
        return result.toByteArray();
    }

    private static final int MULHI = 0x11814420, MULHI_END = 0x11814608;
    private static final int MULHI_RECORD_BYTES = 286;

    private byte[] rtsMulhi() throws Exception {
        var run = compileStoreTailLeaf(MULHI, new AddressSet(toAddr(MULHI), toAddr(MULHI_END - 1)));
        var boundaries = new HashMap<Integer, C6000PipelineCompiler.StoreTailBoundary>();
        for (var boundary : run.boundaries()) {
            if (boundaries.putIfAbsent(boundary.pcodeIndex(), boundary) != null) {
                throw new IllegalStateException("Ambiguous RTS mulhi transfer marker");
            }
        }
        long[][] inputs = {
            {0x0000_0002_8000_0001L, 0xc000_0000_8000_0003L},
            {0, -1L}, {0x1_0000_0000L, 0x1_0000_0000L},
            {0xffff_ffff_0000_0000L, 0xffff_ffffL}, {0xffff_ffffL, 0xffff_ffff_0000_0000L},
            {0x1_ffff_ffffL, 0x1_ffff_ffffL},
            {1, Long.MAX_VALUE}, {1, Long.MIN_VALUE}, {1, Long.MIN_VALUE + 1}, {3, Long.MIN_VALUE},
            {0x1_ffff_ffffL, -1L}, {0x2_ffff_ffffL, -1L}, {-1L, 0x2_ffff_ffffL}, {Long.MAX_VALUE, -1L},
        };
        var out = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            int sp = seed == 0 ? SP : SP - 256, link = seed == 0 ? RETURN : RETURN + 32;
            for (var pair : inputs) {
                var ram = initialState(seed, new AddressSet());
                new MulhiTrial(ram, out).execute(run.schedule(), boundaries, seed, sp, link, pair[0], pair[1]);
            }
        }
        if (out.size() != 8008) throw new IllegalStateException("Bad RTS mulhi report size");
        return out.toByteArray();
    }

    private record MulhiAccess(int advance, boolean store, int width, byte[] address, byte[] value) {
        void writeTo(ByteArrayOutputStream out) {
            out.write(advance);
            out.write(store ? 1 : 0);
            out.write(width);
            out.writeBytes(address);
            out.writeBytes(value);
        }
    }

    private class MulhiTrial extends PcodeExecutor<byte[]> {
        private final BytesPcodeExecutorState ram;
        private final AddressSpace ramSpace = currentProgram.getAddressFactory().getDefaultAddressSpace();
        private final ByteArrayOutputStream out;
        private final List<Long> anchors = new ArrayList<>();
        private final List<MulhiAccess> accesses = new ArrayList<>();
        private Address scratch;
        private int transferAdvance = -1, idle1Advance = -1, idle2Advance = -1;
        private int transferAccessCount, idle1End;

        MulhiTrial(BytesPcodeExecutorState ram, ByteArrayOutputStream out) {
            super(ram, Reason.EXECUTE_READ);
            this.ram = ram;
            this.out = out;
        }

        @Override
        protected void afterLoad(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            access(false, space, off, size, data);
        }

        @Override
        protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            access(true, space, off, size, data);
        }

        private void access(boolean store, AddressSpace space, byte[] off, int size, byte[] data) {
            int advance = anchors.size() - 1;
            if (advance < 0 || (transferAdvance >= 0 && idle1Advance < 0) || idle2Advance >= 0 ||
                accesses.size() >= (idle1Advance < 0 ? 4 : 5) || !ramSpace.equals(space) ||
                space.getSize() != 32 || space.getAddressableUnitSize() != 1 ||
                off.length != 4 || size != 8 || data.length != size) {
                throw new IllegalStateException("Unexpected RTS mulhi executed memory access");
            }
            accesses.add(new MulhiAccess(advance, store, size, off.clone(), data.clone()));
        }

        void execute(C6000PipelineCompiler.Result schedule,
                Map<Integer, C6000PipelineCompiler.StoreTailBoundary> boundaries,
                int seed, int sp, int link, long x, long y) throws Exception {
            int start = out.size();
            Register pc = currentProgram.getLanguage().getProgramCounter();
            ram.setInt(pc.getAddress(), MULHI);
            setWord("A4", (int)x);
            setWord("A5", (int)(x >>> 32));
            setWord("B4", (int)y);
            setWord("B5", (int)(y >>> 32));
            setWord("B3", link);
            setWord("B15", sp);
            for (int address = sp - 32; address < sp + 8; address += 4) {
                ram.setInt(toAddr(address), seed ^ address);
            }

            var code = schedule.code();
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(code), library.getSymbols(getLanguage()));
            for (int n = 0; !frame.isFinished() && n < 50000; n++) {
                int index = frame.index();
                var boundary = boundaries.get(index);
                if (boundary != null) recordTransfer(boundary);
                Long anchor = schedule.cycleStarts().get(index);
                if (anchor != null) {
                    int advance = anchors.size();
                    if (advance > 255) throw new IllegalStateException("RTS mulhi advance exceeds wire width");
                    anchors.add(anchor);
                    if (anchor == C6000PipelineCompiler.POST_RETURN_IDLE_PC) {
                        recordIdle(advance);
                    } else if (transferAdvance >= 0 || anchor < MULHI || anchor >= MULHI_END) {
                        throw new IllegalStateException("Unexpected RTS mulhi in-leaf anchor");
                    } else if (advance == 0) {
                        recordEntry(seed, anchor);
                    }
                }
                step(frame, library);
                if (frame.isBranch() && (code[index].getOpcode() != PcodeOp.RETURN || idle2Advance < 0)) {
                    throw new IllegalStateException("RTS mulhi did not exit by RETURN after both idles");
                }
            }
            if (!frame.isBranch() || idle2Advance < 0 || accesses.size() != idle1End) {
                throw new IllegalStateException("Incomplete RTS mulhi store-tail execution");
            }
            out.write(idle2Advance);
            out.write(accesses.size() - idle1End);
            out.writeBytes(word(pc));
            recordWords("B3", "B15", "A4", "A5");
            out.writeBytes(ram.inspectConcrete(scratch, 40));
            if (out.size() - start != MULHI_RECORD_BYTES) throw new IllegalStateException("Bad RTS mulhi record size");
        }

        private void recordEntry(int seed, long entry) {
            mulhiU32(seed);
            mulhiU32(entry);
            recordWords("A4", "A5", "B4", "B5", "B3");
            byte[] stack = word(currentProgram.getRegister("B15"));
            out.writeBytes(stack);
            long sp = arithmetic.toLong(stack, Purpose.INSPECT);
            if (sp < 32 || sp > 0xffff_fff8L || (sp % 8) != 0) {
                throw new IllegalStateException("Unrepresentable RTS mulhi scratch span");
            }
            scratch = ramSpace.getAddress(sp - 32);
            out.writeBytes(ram.inspectConcrete(scratch, 40));
        }

        private void recordTransfer(C6000PipelineCompiler.StoreTailBoundary boundary) {
            if (scratch == null || transferAdvance >= 0 || accesses.size() != 4 || accesses.get(3).store()) {
                throw new IllegalStateException("Unexpected RTS mulhi transfer or pre-transfer accesses");
            }
            transferAdvance = anchors.size() - 1;
            transferAccessCount = accesses.size();
            // Only the reached E3 reload and B3 landing identify their physical issue advances.
            // Other cycle labels can name a future packet while BNOP or PROT is still idling.
            int reloadIssue = accesses.get(3).advance() - 2;
            int returnIssue = transferAdvance - 5;
            if (reloadIssue < 0 || reloadIssue >= returnIssue) {
                throw new IllegalStateException("Missing RTS mulhi issue history");
            }
            long reloadPacket = anchors.get(reloadIssue), returnPacket = anchors.get(returnIssue);
            long returnSlot = boundary.returnBranchPc();
            if (!(reloadPacket == 0x118145b4 && returnPacket == 0x118145c4 && returnSlot == 0x118145c4) &&
                !(reloadPacket == 0x118145d0 && returnPacket == 0x118145e0 && returnSlot == 0x118145e4)) {
                throw new IllegalStateException("Unexpected RTS mulhi reload/return packet history");
            }
            mulhiU32(reloadPacket);
            mulhiU32(returnPacket);
            mulhiU32(returnSlot);
            out.write(reloadIssue);
            out.write(returnIssue);
            out.write(transferAdvance);
            out.write(transferAccessCount);
            for (var access : accesses) access.writeTo(out);
            recordAAndAbi();
            out.writeBytes(ram.inspectConcrete(scratch.add(16), 16));

            var stores = boundary.stores();
            if (stores.size() != 1 || stores.get(0).writes().size() != 1) {
                throw new IllegalStateException("Unexpected RTS mulhi pending instruction/write count");
            }
            var store = stores.get(0);
            var write = store.writes().get(0);
            out.write(stores.size());
            out.write(store.writes().size());
            mulhiU8(store.age());
            mulhiU8(store.remainingAdvances());
            var predicate = inspectCapture(store.predicate(), 1);
            var enabled = inspectCapture(write.enabled(), 1);
            if ((predicate[0] != 0 && predicate[0] != 1) || (enabled[0] != 0 && enabled[0] != 1)) {
                throw new IllegalStateException("Non-boolean RTS mulhi capture");
            }
            out.writeBytes(predicate);
            out.writeBytes(enabled);
            byte[] value = inspectCapture(write.value(), 8);
            out.write(write.value().getSize());
            mulhiU32(store.pc());
            out.writeBytes(inspectCapture(write.address(), 4));
            out.writeBytes(value);
        }

        private void recordIdle(int advance) {
            if (transferAdvance < 0 || idle2Advance >= 0) {
                throw new IllegalStateException("Unexpected RTS mulhi post-return idle");
            }
            if (idle1Advance < 0) {
                idle1Advance = advance;
                out.write(idle1Advance);
                // The boundary precedes the copy into the return latch.
                recordWords("C6000_PIPE_RET");
            } else {
                idle2Advance = advance;
                idle1End = accesses.size();
                int count = idle1End - transferAccessCount;
                if (count != 1) throw new IllegalStateException("Unexpected RTS mulhi first-idle access count");
                out.write(count);
                accesses.get(transferAccessCount).writeTo(out);
            }
        }

        private void setWord(String name, int value) {
            ram.setInt(currentProgram.getRegister(name).getAddress(), value);
        }

        private void recordAAndAbi() {
            recordWords("A4", "A5", "B3", "B15");
        }

        private void recordWords(String... names) {
            for (String name : names) out.writeBytes(word(currentProgram.getRegister(name)));
        }

        private byte[] word(Register reg) {
            if (reg.getBitLength() != 32) throw new IllegalStateException("Unsupported RTS mulhi register width");
            return ram.inspectConcrete(reg.getAddress(), 4);
        }

        private byte[] inspectCapture(Varnode capture, int width) {
            if (capture.getSize() != width) throw new IllegalStateException("Unexpected RTS mulhi capture width");
            byte[] value = ram.getVar(capture, Reason.INSPECT);
            if (value.length != width) throw new IllegalStateException("Unexpected RTS mulhi capture size");
            return value;
        }

        private void mulhiU8(int value) {
            if (value < 0 || value > 255) throw new IllegalStateException("RTS mulhi u8 overflow");
            out.write(value);
        }

        private void mulhiU32(long value) {
            if (value < 0 || value > 0xffff_ffffL) throw new IllegalStateException("RTS mulhi u32 overflow");
            for (int i = 0; i < 4; i++) out.write((int)(value >>> (8 * i)));
        }
    }

    private static final int MODF_D = 0x11816cc0;

    private void writeRtsModfD(Path output) throws Exception {
        // Include the final return delay packet but not the neighboring fast-root entry.
        var run = compileRoutine(MODF_D, 0x11816d48, false);
        long[] inputs = {
            0x3ff0_0000_0000_0000L, 0xbff0_0000_0000_0000L, 0x3fe0_0000_0000_0000L, 0xbfe0_0000_0000_0000L,
            0x3fef_ffff_ffff_ffffL, 0x3ff0_0000_0000_0001L, 0x3ff1_2345_6789_abcdL, 0xbfcf_edcb_a987_6543L,
            0x0010_0000_0000_0000L, 0x8010_0000_0000_0001L, 0x7fef_ffff_ffff_ffffL, 0xffef_ffff_ffff_ffffL,
            0x3ffc_0000_0000_0000L, 0xbffc_0000_0000_0000L, 0x3fc0_0000_0000_0000L,
            0x432f_ffff_ffff_ffffL, 0x4330_0000_0000_0000L, 0x4330_0000_0000_0001L,
            0xc32f_ffff_ffff_ffffL, 0xc330_0000_0000_0000L, 0xc330_0000_0000_0001L,
            0x412a_bcdf_8000_0000L, 0xc13a_bcdf_4000_0000L, 0x414a_bcdf_a000_0000L, 0xc1ba_bcde_96ab_cd01L,
        };
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            int sp = seed == 0 ? SP : SP - 256;
            int cell = sp - (seed == 0 ? 24 : 16);
            for (int i = 0; i < inputs.length; i++) {
                rtsModfDTrial(run, seed, sp, cell, i, inputs[i], result);
            }
        }
        Files.write(output.resolveSibling("rts-modf-d"), result.toByteArray(),
            java.nio.file.StandardOpenOption.CREATE_NEW);
    }

    private void rtsModfDTrial(C6000PipelineCompiler.Result run, int seed, int sp, int cell, int index,
            long input, ByteArrayOutputStream result) throws Exception {
        var writes = new AddressSet();
        var state = initialState(seed, writes);
        initAudioFloat(state);
        var a4 = currentProgram.getRegister("A4").getAddress();
        var a5 = currentProgram.getRegister("A5").getAddress();
        var b4 = currentProgram.getRegister("B4").getAddress();
        var link = currentProgram.getRegister("B3").getAddress();
        var stack = currentProgram.getRegister("B15").getAddress();
        var pc = currentProgram.getLanguage().getProgramCounter().getAddress();
        state.setInt(pc, MODF_D);
        state.setInt(stack, sp);
        state.setInt(a4, (int)input);
        state.setInt(a5, (int)(input >>> 32));
        state.setInt(b4, cell);
        var saved = List.of("A10", "A11", "A12", "A13", "A14", "A15", "B10", "B11", "B12", "B13", "B14")
            .stream().map(name -> currentProgram.getRegister(name).getAddress()).toList();
        int[] before = saved.stream().mapToInt(state::inspectInt).toArray();
        int[][] guards = {{sp - 32, sp + 8}, {ERRNO - 4, ERRNO + 8}};
        for (var window : guards) {
            for (int a = window[0]; a < window[1]; a += 4) state.setInt(toAddr(a), seed ^ a);
        }
        state.setInt(toAddr(cell), seed ^ 0x13579bdf);
        state.setInt(toAddr(cell + 4), seed ^ 0x2468ace0);
        writes.clear();
        writeRtsModfDWords(result, state.inspectInt(pc), seed, index, state.inspectInt(a4), state.inspectInt(a5),
            state.inspectInt(b4));
        var cpu = new InputCpu(state);
        runRoutine(run, state, cpu, 0, RETURN, sp);
        if (!Arrays.equals(before, saved.stream().mapToInt(state::inspectInt).toArray())) {
            throw new IllegalStateException("Clobbered RTS modf callee-saved register");
        }
        var expectedWrites = new AddressSet(toAddr(cell), toAddr(cell + 7));
        if (!writes.hasSameAddresses(expectedWrites)) throw new IllegalStateException("Unexpected RTS modf writes");
        writeRtsModfDWords(result, state.inspectInt(pc), state.inspectInt(link), state.inspectInt(stack),
            state.inspectInt(a4), state.inspectInt(a5), cpu.events.size());
        cpu.events.writeTo(result);
        for (var window : guards) {
            for (int a = window[0]; a < window[1]; a += 4) {
                if ((a < cell || a >= cell + 8) && state.inspectInt(toAddr(a)) != (seed ^ a)) {
                    throw new IllegalStateException("Clobbered RTS modf guard");
                }
            }
            result.writeBytes(state.inspectConcrete(toAddr(window[0]), window[1] - window[0]));
        }
    }

    private static void writeRtsModfDWords(ByteArrayOutputStream out, int... words) {
        for (int word : words) for (int i = 0; i < 4; i++) out.write(word >>> (8 * i));
    }

    private static final int EXPF = 0x11815360, POW10F = 0x118151ac;

    private void writeExpf(Path output) throws Exception {
        // after() covers the trailing physical compact header, but does not execute it.
        var run = compileRoutine(EXPF, 0x11815480, false);
        int[] inputs = {
            0x00000000, 0x80000000, 0x38000000, 0xb8000000, 0x3a800000, 0xba800000,
            0x3e000000, 0xbe000000, 0x3f000000, 0xbf000000, 0x3f800000, 0xbf800000,
            0x3d317218, 0xbd317218, 0x3db17218, 0xbdb17218, 0x3e051592, 0xbe051592,
            0x3e317218, 0xbe317218, 0x3e5dce9e, 0xbe5dce9e, 0x3e851592, 0xbe851592,
            0x3e9b43d5, 0xbe9b43d5, 0x3eb17218, 0xbeb17218, 0x3ec7a05b, 0xbec7a05b,
            0x3eddce9e, 0xbeddce9e, 0x3ef3fce1, 0xbef3fce1, 0x3f051592, 0xbf051592,
            0x3f102cb3, 0xbf102cb3, 0x3f1b43d5, 0xbf1b43d5, 0x3f265af6, 0xbf265af6,
            0x3f317218, 0xbf317218,
            0xbf36fdac, 0xbf36fdaa, 0xbf36fda9, 0xbf36fda8, 0xbf36fda6,
            0xbe47a05e, 0xbe47a05c, 0xbe47a05b, 0xbe47a05a, 0xbe47a058,
            0xbcb1721b, 0xbcb17219, 0xbcb17218, 0xbcb17217, 0xbcb17215,
            0x3cb17215, 0x3cb17217, 0x3cb17218, 0x3cb17219, 0x3cb1721b,
            0x3e1b43d2, 0x3e1b43d4, 0x3e1b43d5, 0x3e1b43d6, 0x3e1b43d8,
            0x3f2be684, 0x3f2be686, 0x3f2be687, 0x3f2be688, 0x3f2be68a,
        };
        writeExponential(output.resolveSibling("expf"), run, EXPF, 0x118153a8, 0x1181ebc0, 0x118172c0, inputs);
    }

    private void writePow10f(Path output) throws Exception {
        // Initial B plus its delay packets, and the separate landing through return.
        var body = new AddressSet(toAddr(POW10F), toAddr(0x118151db));
        body.add(toAddr(0x11815204), toAddr(0x118152fb));
        var run = compileRoutine(POW10F, body);
        int[] inputs = {
            0x00000000, 0x80000000, 0x38000000, 0xb8000000, 0x3a800000, 0xba800000,
            0x3e000000, 0xbe000000, 0x3f000000, 0xbf000000, 0x3f800000, 0xbf800000,
            0x3c9a209b, 0xbc9a209b, 0x3d1a209b, 0xbd1a209b, 0x3d6730e8, 0xbd6730e8,
            0x3d9a209b, 0xbd9a209b, 0x3dc0a8c1, 0xbdc0a8c1, 0x3de730e8, 0xbde730e8,
            0x3e06dc87, 0xbe06dc87, 0x3e1a209b, 0xbe1a209b, 0x3e2d64ae, 0xbe2d64ae,
            0x3e40a8c1, 0xbe40a8c1, 0x3e53ecd4, 0xbe53ecd4, 0x3e6730e8, 0xbe6730e8,
            0x3e7a74fb, 0xbe7a74fb, 0x3e86dc87, 0xbe86dc87, 0x3e907e91, 0xbe907e91,
            0x3e9a209b, 0xbe9a209b,
            0xbe9ef1a2, 0xbe9ef1a0, 0xbe9ef19f, 0xbe9ef19e, 0xbe9ef19c,
            0xbdad64b1, 0xbdad64af, 0xbdad64ae, 0xbdad64ad, 0xbdad64ab,
            0xbc1a209e, 0xbc1a209c, 0xbc1a209b, 0xbc1a209a, 0xbc1a2098,
            0x3c1a2098, 0x3c1a209a, 0x3c1a209b, 0x3c1a209c, 0x3c1a209e,
            0x3d86dc84, 0x3d86dc86, 0x3d86dc87, 0x3d86dc88, 0x3d86dc8a,
            0x3e954f93, 0x3e954f95, 0x3e954f96, 0x3e954f97, 0x3e954f99,
        };
        writeExponential(output.resolveSibling("pow10f"), run, POW10F, 0x11815224, 0x1181ebb0, 0x1181eb60, inputs);
    }

    private byte[] exponentialWindow(ByteArrayOutputStream result, int address, int length) throws Exception {
        byte[] data = new byte[length];
        if (currentProgram.getMemory().getBytes(toAddr(address), data) != length) {
            throw new IllegalStateException("Incomplete exponential table window");
        }
        writeExponentialWords(result, address, length);
        result.writeBytes(data);
        return data;
    }

    private void writeExponential(Path output, C6000PipelineCompiler.Result run, int entry, int tinyReturn,
            int coefficients, int lookup, int[] inputs) throws Exception {
        var result = new ByteArrayOutputStream();
        byte[] coefficientBytes = exponentialWindow(result, coefficients, 12);
        byte[] lookupBytes = exponentialWindow(result, lookup, 56);
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int i = 0; i < inputs.length; i++) {
                var writes = new AddressSet();
                var state = initialState(seed, writes);
                state.setVar(toAddr(coefficients), coefficientBytes.length, false, coefficientBytes);
                state.setVar(toAddr(lookup), lookupBytes.length, false, lookupBytes);
                exponentialCall(run, state, writes, entry, tinyReturn, seed, i, inputs[i], result);
            }
        }
        Files.write(output, result.toByteArray(), java.nio.file.StandardOpenOption.CREATE_NEW);
    }

    private void exponentialCall(C6000PipelineCompiler.Result run, BytesPcodeExecutorState state, AddressSet writes,
            int entry, int tinyReturn, int seed, int index, int input, ByteArrayOutputStream result) throws Exception {
        initAudioFloat(state);
        var pc = currentProgram.getLanguage().getProgramCounter().getAddress();
        var a4 = currentProgram.getRegister("A4").getAddress();
        var link = currentProgram.getRegister("B3").getAddress();
        var stack = currentProgram.getRegister("B15").getAddress();
        var fadcr = currentProgram.getRegister("FADCR").getAddress();
        int sp = seed == 0 ? SP : SP - 256;
        state.setInt(pc, entry);
        state.setInt(a4, input);
        state.setInt(stack, sp);
        if (seed != 0) state.setInt(fadcr, 0x00800000); // Pre-existing side-2 INEX, not a rounding control.
        var saved = List.of("A10", "A11", "A12", "A13", "A14", "A15", "B10", "B11", "B12", "B13", "B14")
            .stream().map(name -> currentProgram.getRegister(name).getAddress()).toList();
        for (int i = 0; i < 10; i++) state.setInt(saved.get(i), seed ^ (i + 1));
        int[][] guards = {{sp - 32, sp + 8}, {ERRNO - 4, ERRNO + 8}};
        for (var window : guards) {
            for (int a = window[0]; a < window[1]; a += 4) state.setInt(toAddr(a), seed ^ a);
        }
        writes.clear();
        writeExponentialWords(result, state.inspectInt(pc), seed, index, state.inspectInt(a4));

        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var code = run.code();
        var frame = cpu.begin(Arrays.asList(code), library.getSymbols(cpu.getLanguage()));
        // Keep only the issue-cycle PC five delays back and the final cycle's evidence.
        int[] tail = new int[6];
        int cycles = 0, a4Writes = 0;
        for (int step = 0; !frame.isFinished() && step < 50000; step++) {
            var at = run.cycleStarts().get(frame.index());
            if (at != null) {
                if (entry == POW10F && cycles == 6 && at != 0x11815204L) {
                    throw new IllegalStateException("Unexpected pow10f entry-branch landing cycle");
                }
                tail[cycles++ % tail.length] = at.intValue();
                a4Writes = 0;
            }
            var dest = code[frame.index()].getOutput();
            if (dest != null && dest.getAddress().equals(a4) && dest.getSize() == 4) a4Writes++;
            cpu.step(frame, library);
        }
        if (cycles < tail.length || !frame.isBranch() || state.inspectInt(pc) != RETURN ||
                state.inspectInt(link) != RETURN || state.inspectInt(stack) != sp) {
            throw new IllegalStateException("Incomplete exponential return");
        }
        int returnPacket = tail[cycles % tail.length];
        writeExponentialWords(result, state.inspectInt(pc), state.inspectInt(link), state.inspectInt(stack),
            state.inspectInt(a4), returnPacket, tail[(cycles - 1) % tail.length],
            returnPacket == tinyReturn ? 0 : a4Writes, (int)writes.getNumAddresses(), cpu.events.size());
        for (String name : List.of("FADCR", "FAUCR", "FMCR", "CSR", "AMR")) {
            writeExponentialWords(result, state.inspectInt(currentProgram.getRegister(name).getAddress()));
        }
        for (var reg : saved) writeExponentialWords(result, state.inspectInt(reg));
        for (var window : guards) {
            result.writeBytes(state.inspectConcrete(toAddr(window[0]), window[1] - window[0]));
        }
        cpu.events.writeTo(result);
    }

    private static void writeExponentialWords(ByteArrayOutputStream out, int... words) {
        for (int word : words) for (int i = 0; i < 4; i++) out.write(word >>> (8 * i));
    }

    private static final int SQRT = 0x11814cc0, FREXP = 0x118166a0, LDEXP = 0x11816100;
    private static final int SPLIT_RETURN = 0x11814d34, SCALE_RETURN = 0x11814d80, ERRNO = 0x1182cfdc;

    private record GainRuns(C6000PipelineCompiler.Result split, C6000PipelineCompiler.Result scale,
            C6000PipelineCompiler.Result first, C6000PipelineCompiler.Result second) {}

    private GainRuns compileGainMath() throws Exception {
        var split = compileRoutine(FREXP, 0x11816764, false);
        var scale = compileRoutine(LDEXP, 0x11816200, false);
        // The split helper exits to the linked continuation. Keep its complete
        // return delay window and carry the same executor state across that edge.
        var first = new AddressSet(toAddr(SQRT), toAddr(SPLIT_RETURN - 1));
        first.add(toAddr(0x11814e28), toAddr(0x11814e43)); // early exit
        first.add(toAddr(FREXP), toAddr(0x11816763));
        var second = new AddressSet(toAddr(SPLIT_RETURN), toAddr(0x11814e27));
        second.add(toAddr(LDEXP), toAddr(0x118161ff));
        return new GainRuns(split, scale, compileRoutine(SQRT, first), compileRoutine(SPLIT_RETURN, second));
    }

    private void executeGainMath(GainRuns runs, ByteArrayOutputStream result) throws Exception {
        int[] magnitudes = {0, 1, 0x7fffff, 0x800000, 0x800001, 0x3dcccccd, 0x3e800000,
            0x3f000000, 0x3f7fffff, 0x3f800000, 0x3f800001, 0x3fd183ef, 0x40000000,
            0x40400000, 0x40671c00, 0x40800000, 0x41100000, 0x41800000, 0x42c80000,
            0x7effffff, 0x7f000000, 0x7f7fffff};
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int magnitude : magnitudes) {
                for (int x : new int[]{magnitude, magnitude | Integer.MIN_VALUE}) {
                    gainCall(runs, FREXP, seed, x, SP - 28, result);
                    for (int power : new int[]{-128, -127, -126, -24, -23, -2, -1, 0, 1, 2, 127, 128}) {
                        gainCall(runs, LDEXP, seed, x, power, result);
                    }
                    gainCall(runs, SQRT, seed, x, seed, result);
                }
            }
        }
    }

    private void gainCall(GainRuns runs, int entry, int seed, int x, int b, ByteArrayOutputStream result)
            throws Exception {
        var state = initialState(seed, new AddressSet());
        initAudioFloat(state);
        for (int a = SP - 36; a <= SP + 4; a += 4) state.setInt(toAddr(a), seed ^ a);
        for (int a = ERRNO - 4; a <= ERRNO + 4; a += 4) state.setInt(toAddr(a), seed ^ a);
        String[] saved = {"A10", "A11", "B10", "B11"};
        for (int i = 0; i < saved.length; i++) {
            state.setInt(currentProgram.getRegister(saved[i]).getAddress(), seed ^ i);
        }
        var a4 = currentProgram.getRegister("A4").getAddress();
        state.setInt(a4, x);
        state.setInt(currentProgram.getRegister("B4").getAddress(), b);
        var cpu = new InputCpu(state);
        switch (entry) {
            case FREXP -> runRoutine(runs.split(), state, cpu, 0);
            case LDEXP -> runRoutine(runs.scale(), state, cpu, 0);
            case SQRT -> runRoot(runs, state, cpu, SP, RETURN);
            default -> throw new IllegalStateException("Bad gain math entry");
        }
        for (int i = 0; i < saved.length; i++) {
            if (state.inspectInt(currentProgram.getRegister(saved[i]).getAddress()) != (seed ^ i)) {
                throw new IllegalStateException("Clobbered gain math register");
            }
        }
        cpu.events.writeTo(result);
        result.writeBytes(state.inspectConcrete(a4, 4));
        result.writeBytes(state.inspectConcrete(toAddr(SP - 36), 44));
        result.writeBytes(state.inspectConcrete(toAddr(ERRNO - 4), 12));
    }

    private static final int ISNAN_D = 0x11817080, ISNAN_D_BRANCH = 0x11817096;

    private byte[] rtsIsnanD() throws Exception {
        var run = compileRoutine(ISNAN_D, 0x118170a8, false);
        // Raw low/high words; neither NaN kind nor its payload goes through Java doubles.
        int[][] inputs = {
            {0x00000000, 0x00000000}, {0x00000000, 0x80000000},
            {0x6789abcd, 0x3ff12345}, {0x6789abcd, 0xbff12345},
            {0x00000000, 0x00100000}, {0x00000000, 0x80100000},
            {0x00000001, 0x00000000}, {0x00000001, 0x80000000},
            {0x00000000, 0x00000001}, {0x00000000, 0x80000001},
            {0xffffffff, 0x000fffff}, {0xffffffff, 0x800fffff},
            {0x00000000, 0x7ff00000}, {0x00000000, 0xfff00000},
            {0x11112222, 0x7ff80000}, {0x33334444, 0xfff80001},
            {0x00000000, 0x7ff00001}, {0x00000000, 0xfff00002},
            {0x00000001, 0x7ff00000}, {0x89abcdef, 0xfff00000},
        };
        int[][] bControls = {{0x54442d18, 0x400921fb}, {0x89abcdef, 0xfff81234}};
        var out = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int i = 0; i < inputs.length; i++) {
                for (int b = 0; b < bControls.length; b++) {
                    rtsIsnanDCall(run, seed, i, b, inputs[i], bControls[b], out);
                }
            }
        }
        return out.toByteArray();
    }

    private void rtsIsnanDCall(C6000PipelineCompiler.Result run, int seed, int index, int control,
            int[] input, int[] bInput, ByteArrayOutputStream out) throws Exception {
        var writes = new AddressSet();
        var state = initialState(seed, writes);
        int sp = seed == 0 ? SP : SP - 256;
        int target = seed == 0 ? RETURN : RETURN + 4;
        var pc = currentProgram.getLanguage().getProgramCounter().getAddress();
        state.setInt(pc, ISNAN_D);
        String[] entries = {"A4", "A5", "B4", "B5", "FAUCR"};
        int[] values = {input[0], input[1], bInput[0], bInput[1], seed == 0 ? 0 : 0x00040201};
        for (int i = 0; i < entries.length; i++) {
            state.setInt(currentProgram.getRegister(entries[i]).getAddress(), values[i]);
        }
        state.setInt(currentProgram.getRegister("B3").getAddress(), target);
        state.setInt(currentProgram.getRegister("B15").getAddress(), sp);
        for (int a = sp - 24; a < sp + 8; a += 4) state.setInt(toAddr(a), seed ^ a);
        writes.clear();
        isnanDWords(out, state.inspectInt(pc), seed, index, control);
        for (String reg : entries) out.writeBytes(state.inspectConcrete(currentProgram.getRegister(reg).getAddress(), 4));

        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        var returnCycles = new ArrayList<Integer>();
        for (int i = 0; !frame.isFinished() && i < 50000; i++) {
            var cycle = run.cycleStarts().get(frame.index());
            if (cycle != null && (cycle == ISNAN_D_BRANCH || !returnCycles.isEmpty())) {
                returnCycles.add(cycle.intValue());
            }
            cpu.step(frame, library);
        }
        if (!frame.isBranch() || state.inspectInt(pc) != target) {
            throw new IllegalStateException("RTS double NaN predicate did not complete its return");
        }
        if (!writes.hasSameAddresses(new AddressSet(toAddr(sp - 8), toAddr(sp - 1)))) {
            throw new IllegalStateException("Unexpected RTS double NaN predicate write footprint");
        }
        isnanDWords(out, state.inspectInt(pc));
        for (String reg : List.of("B3", "B15", "A4", "A5", "B4", "B5", "B6", "B7", "FAUCR")) {
            out.writeBytes(state.inspectConcrete(currentProgram.getRegister(reg).getAddress(), 4));
        }
        isnanDWords(out, returnCycles.size());
        for (int cycle : returnCycles) isnanDWords(out, cycle);
        isnanDWords(out, cpu.events.size());
        cpu.events.writeTo(out);
        out.writeBytes(state.inspectConcrete(toAddr(sp - 24), 32));
    }

    private static void isnanDWords(ByteArrayOutputStream out, int... words) {
        for (int value : words) for (int i = 0; i < 4; i++) out.write(value >>> (8 * i));
    }

    private static final int LDEXP_D = 0x118158c0;

    private void writeRtsLdexpD(Path output) throws Exception {
        // The window includes the late return across the compact-header seam.
        // RX SSB's existing lookahead is primed first in the combined run.
        var run = compileRoutine(LDEXP_D, 0x11815a0c, false);
        long[] inputs = {0x3ff0000000000000L, 0xbff0000000000000L, 0x3fe0000000000000L,
            0xc000000000000000L, 0x3ff123456789abcdL, 0xbff123456789abcdL, 0x3ff0000000000001L,
            0x3fefffffffffffffL, 0x3ff0000000000000L, 0x3ff0000000000000L, 0x0010000000000000L,
            0x7fefffffffffffffL, 0x0010000000000000L, 0x7fefffffffffffffL};
        int[] scales = {0, 1, 1, -1, 11, -11, -1, 1, -1022, 1023, 1022, -1023, 0, 0};
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int i = 0; i < inputs.length; i++) {
                rtsLdexpDCall(run, seed, i, inputs[i], scales[i], result);
            }
        }
        Files.write(output.resolveSibling("rts-ldexp-d"), result.toByteArray(),
            java.nio.file.StandardOpenOption.CREATE_NEW);
    }

    private void rtsLdexpDCall(C6000PipelineCompiler.Result run, int seed, int index,
            long input, int scale, ByteArrayOutputStream result) throws Exception {
        var writes = new AddressSet();
        var state = initialState(seed, writes);
        initAudioFloat(state);
        int sp = seed == 0 ? SP : SP - 256;
        var a4 = currentProgram.getRegister("A4").getAddress();
        var a5 = currentProgram.getRegister("A5").getAddress();
        var b4 = currentProgram.getRegister("B4").getAddress();
        var link = currentProgram.getRegister("B3").getAddress();
        var stack = currentProgram.getRegister("B15").getAddress();
        var pc = currentProgram.getLanguage().getProgramCounter().getAddress();
        state.setInt(pc, LDEXP_D);
        state.setInt(stack, sp);
        state.setInt(a4, (int)input);
        state.setInt(a5, (int)(input >>> 32));
        state.setInt(b4, scale);
        // B14 is initialized by initialState; B5 and other scratch registers remain seeded.
        var saved = new java.util.HashMap<Address, Integer>();
        for (String side : List.of("A", "B")) {
            for (int i = 10; i <= (side.equals("A") ? 15 : 14); i++) {
                var reg = currentProgram.getRegister(side + i).getAddress();
                saved.put(reg, state.inspectInt(reg));
            }
        }
        int[][] guards = {{sp - 32, sp + 8}, {ERRNO - 4, ERRNO + 8}};
        for (var window : guards) {
            for (int a = window[0]; a < window[1]; a += 4) state.setInt(toAddr(a), seed ^ a);
        }
        writes.clear();
        rtsLdexpDWords(result, LDEXP_D, seed, index, state.inspectInt(a4), state.inspectInt(a5), state.inspectInt(b4));
        var cpu = new InputCpu(state);
        runRoutine(run, state, cpu, 0, RETURN, sp);
        for (var reg : saved.entrySet()) {
            if (state.inspectInt(reg.getKey()) != reg.getValue()) {
                throw new IllegalStateException("Clobbered RTS double scaler caller register");
            }
        }
        if (!writes.isEmpty()) throw new IllegalStateException("Unexpected RTS double scaler write");
        rtsLdexpDWords(result, state.inspectInt(pc), state.inspectInt(link), state.inspectInt(stack),
            state.inspectInt(a4), state.inspectInt(a5), cpu.events.size());
        cpu.events.writeTo(result);
        for (var window : guards) {
            for (int a = window[0]; a < window[1]; a += 4) {
                if (state.inspectInt(toAddr(a)) != (seed ^ a)) {
                    throw new IllegalStateException("Clobbered RTS double scaler guard");
                }
            }
            result.writeBytes(state.inspectConcrete(toAddr(window[0]), window[1] - window[0]));
        }
    }

    private static void rtsLdexpDWords(ByteArrayOutputStream out, int... words) {
        for (int value : words) for (int i = 0; i < 4; i++) out.write(value >>> (8 * i));
    }

    private void runRoot(GainRuns runs, BytesPcodeExecutorState state, InputCpu cpu,
            int stack, int resume) throws Exception {
        var library = PcodeUseropLibrary.<byte[]>nil();
        var pc = currentProgram.getLanguage().getProgramCounter().getAddress();
        var sp = currentProgram.getRegister("B15").getAddress();
        var link = currentProgram.getRegister("B3").getAddress();
        var a4 = currentProgram.getRegister("A4").getAddress();
        for (var run : List.of(runs.first(), runs.second())) {
            boolean first = run == runs.first();
            boolean called = false, resumed = false;
            var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
            for (int i = 0; !frame.isFinished() && i < 10000; i++) {
                int at = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (at == (first ? FREXP : LDEXP)) {
                    if (called || state.inspectInt(sp) != stack - 32 ||
                        state.inspectInt(link) != (first ? SPLIT_RETURN : SCALE_RETURN)) {
                        throw new IllegalStateException("Bad square root call");
                    }
                    called = true;
                    cpu.events.writeBytes(state.inspectConcrete(a4, 4));
                    cpu.events.writeBytes(state.inspectConcrete(currentProgram.getRegister("B4").getAddress(), 4));
                } else if (!first && called && at == SCALE_RETURN) {
                    // Delay cycles before the call also carry the resume address.
                    if (resumed || state.inspectInt(link) != SCALE_RETURN || state.inspectInt(sp) != stack - 32) {
                        throw new IllegalStateException("Bad ldexpf return");
                    }
                    resumed = true;
                    cpu.events.writeBytes(state.inspectConcrete(a4, 4));
                }
                cpu.step(frame, library);
            }
            int target = first && called ? SPLIT_RETURN : resume;
            if (!frame.isBranch() || state.inspectInt(pc) != target || state.inspectInt(link) != target ||
                state.inspectInt(sp) != (target == resume ? stack : stack - 32) || (!first && !resumed)) {
                throw new IllegalStateException("Bad square root or frexpf return");
            }
            if (target == resume) return;
            cpu.events.writeBytes(state.inspectConcrete(a4, 4));
        }
    }

    private static final int COMP_SP = TX_SP - 56;
    private record CompressionRuns(C6000PipelineCompiler.Result compressor, GainRuns gain,
            C6000PipelineCompiler.Result divide, C6000PipelineCompiler.Result restore) {}

    private void runCompression(CompressionRuns runs, BytesPcodeExecutorState state, InputCpu cpu,
            int resume) throws Exception {
        var run = runs.compressor();
        var sp = currentProgram.getRegister("B15").getAddress();
        var link = currentProgram.getRegister("B3").getAddress();
        var a4 = currentProgram.getRegister("A4").getAddress();
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        int roots = 0;
        for (int i = 0; !frame.isFinished() && i < 100000; i++) {
            int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (pc == SQRT || pc == TX_DIV) {
                // The B3 stubs reconnect the caller only after each real helper
                // returns on this same executor state. No result is supplied.
                int target = pc == SQRT ? 0x1180a234 : 0x1180a284;
                if (state.inspectInt(sp) != COMP_SP - 64 || state.inspectInt(link) != target) {
                    throw new IllegalStateException("Bad compression math call");
                }
                cpu.events.writeBytes(state.inspectConcrete(link, 4));
                cpu.events.writeBytes(state.inspectConcrete(a4, 4));
                if (pc == SQRT) {
                    roots++;
                    runRoot(runs.gain(), state, cpu, COMP_SP - 64, target);
                } else {
                    cpu.events.writeBytes(state.inspectConcrete(currentProgram.getRegister("B4").getAddress(), 4));
                    runRoutine(runs.divide(), state, cpu, 0, target, COMP_SP - 64);
                }
                cpu.events.writeBytes(state.inspectConcrete(a4, 4));
            } else if (pc == RESTORE) {
                if (roots != 4 || state.inspectInt(sp) != COMP_SP - 56 ||
                        state.inspectInt(currentProgram.getRegister("A3").getAddress()) != PROC_COPY) {
                    throw new IllegalStateException("Bad compression epilogue");
                }
                runRoutine(runs.restore(), state, cpu, 0, resume, COMP_SP);
                return;
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("Missing compression return");
    }

    private void executeCompression(GainRuns gain, C6000PipelineCompiler.Result restore,
            ByteArrayOutputStream result) throws Exception {
        var runs = new CompressionRuns(compileProcessor(COMPRESS), gain,
            compileRoutine(TX_DIV, 0x11817034, false), restore);
        var a4 = currentProgram.getRegister("A4").getAddress();
        var b4 = currentProgram.getRegister("B4").getAddress();
        float[] quiet = new float[4];
        float[][] blocks = {quiet, {1, 0, 0, 0}, {.125f, -.25f, .375f, -.5f},
            {.13f, -.2f, .07f, .01f}, quiet, quiet, quiet};
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (float numerator : new float[]{1, -1, .106f, .5f, 3, -7}) {
                for (float divisor : new float[]{.125f, -.5f, .75f, 1, 1.1f, 2.4f, 3, 7}) {
                    var state = initialState(seed, new AddressSet());
                    initAudioFloat(state);
                    state.setInt(a4, Float.floatToRawIntBits(numerator));
                    state.setInt(b4, Float.floatToRawIntBits(divisor));
                    var cpu = new InputCpu(state);
                    runRoutine(runs.divide(), state, cpu, 0);
                    if (cpu.events.size() != 0) throw new IllegalStateException("Unexpected divf memory access");
                    result.writeBytes(state.inspectConcrete(a4, 4));
                }
            }
            for (boolean copy : new boolean[]{false, true}) {
                byte[] image = null;
                for (int i = 0; i < blocks.length + 3; i++) {
                    var state = initialState(seed, new AddressSet());
                    initAudioFloat(state);
                    var start = toAddr(PROC_STATE - 4);
                    boolean edge = i >= blocks.length;
                    if (image == null || edge) {
                        // Three independent constant-energy trials straddle the
                        // threshold. Only the seven changing blocks carry RAM.
                        int limit = edge ? Float.floatToRawIntBits(.6f) + i - blocks.length - 1 :
                            Float.floatToRawIntBits(.106f);
                        state.setInt(start, seed ^ (PROC_STATE - 4));
                        state.setInt(toAddr(PROC_STATE), (37 << 16) | 37);
                        float[] fields = {2, .5f, .125f, .125f, 0, 1, 1, 0, Float.intBitsToFloat(limit), 0};
                        for (int j = 0; j < fields.length; j++) {
                            state.setInt(toAddr(PROC_STATE + 4 + 4 * j), Float.floatToRawIntBits(fields[j]));
                        }
                        state.setShort(toAddr(PROC_STATE + 44), (short)1);
                        state.setShort(toAddr(PROC_STATE + 46), (short)(edge ? 6 : 0));
                        for (int j = 0; j < 7; j++) {
                            state.setInt(toAddr(PROC_STATE + 48 + 4 * j), Float.floatToRawIntBits(edge ? .25f : 0));
                        }
                        for (int a = PROC_STATE + 76; a <= PROC_GAIN; a += 4) state.setInt(toAddr(a), seed ^ a);
                    } else {
                        state.setVar(start, image.length, false, image);
                    }
                    // Supply the active cache-hit boundary, not the wrappers.
                    int resume = copy ? 0x1180a540 : 0x1180a6d4;
                    int block = TX_FLOATS + (copy ? 16 : 0);
                    if (copy) state.setInt(toAddr(PROC_STATE + 24), 0);
                    state.setInt(currentProgram.getRegister("B15").getAddress(), COMP_SP);
                    state.setInt(currentProgram.getRegister("B3").getAddress(), resume);
                    state.setInt(a4, block);
                    state.setInt(b4, PROC_STATE + (copy ? 0 : 44));
                    for (int a = TX_FLOATS - 4; a <= TX_FLOATS + 32; a += 4) state.setInt(toAddr(a), seed ^ a);
                    for (int j = 0; j < 4; j++) {
                        float sample = edge ? .125f : blocks[i][j];
                        state.setInt(toAddr(block + 4 * j), Float.floatToRawIntBits(sample));
                    }
                    var cpu = new InputCpu(state);
                    runCompression(runs, state, cpu, resume);
                    cpu.events.writeTo(result);
                    image = state.inspectConcrete(start, PROC_GAIN - PROC_STATE + 8);
                    result.writeBytes(image);
                    result.writeBytes(state.inspectConcrete(toAddr(TX_FLOATS - 4), 40));
                }
            }
        }
    }

    private static final int TX_AM = 0x11814980, TX_AM_END = 0x11814ae8, TX_AM_LINK = 0x11815c60;
    private static final int TX_AM_SP = SP - 24, TX_AM_LOCAL = TX_AM_SP - 56 - 264;
    private static final int TX_AM_COS_LINK = 0x118149e4;
    private static final int TX_AM_INPUT = 0x11825f20, TX_AM_OUTPUT = 0x11826020;
    private static final int TX_AM_DC = 0x11833428, TX_AM_PHASE = 0x11835ed0, TX_AM_HISTORY = 0x11831068;
    private static final int[][] TX_AM_WINDOWS = {
        {TX_AM_INPUT - 8, 400}, {TX_AM_DC - 8, 24}, {TX_AM_PHASE - 4, 12}, {TX_AM_HISTORY - 8, 56},
        {TX_AM_LOCAL - 8, 8}, {TX_AM_SP + 4, 8}
    };

    private void txAmBlock(NcoTrial trial, C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result cosine,
            C6000PipelineCompiler.Result restore, boolean silent) throws Exception {
        var ram = trial.ram;
        ram.setInt(currentProgram.getRegister("A4").getAddress(), TX_AM_INPUT);
        ram.setInt(currentProgram.getRegister("B4").getAddress(), TX_AM_OUTPUT);
        for (int i = 0; i < 32; i++) {
            float x = silent ? 0 : ((17 * i + 3) % 67 - 33) / 83f;
            ram.setInt(toAddr(TX_AM_INPUT + 4 * i), Float.floatToRawIntBits(x));
        }
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = trial.begin(Arrays.asList(run.code()), library.getSymbols(trial.getLanguage()));
        int resume = 0, idle = 0, steps = 0;
        for (int i = 0; !frame.isFinished() && i < 750000; i++) {
            int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (pc == TX_AM) trial.boundary(pc, "B3", "B15", "A4", "B4");
            if (pc == resume && resume != 0) {
                if (pc == 0x118149d6) trial.boundary(pc, "B3", "B15", "A4");
                else trial.boundary(pc, "B15"); // The section's second history store is still pending.
                resume = 0;
            } else if (pc == SAVE) {
                trial.boundary(pc, "A3", "B15", "B3");
            } else if (pc == BLOCK_DC) {
                trial.boundary(pc, "B3", "B15", "A4", "B4");
                resume = ram.inspectInt(currentProgram.getRegister("B3").getAddress());
            } else if (pc == COSINE.step()) {
                // Reconnect only after the nested step and fast cosine return on this state.
                if (++steps > 32) throw new IllegalStateException("Extra TX AM step");
                trial.execute(COSINE, cosine, TX_AM_COS_LINK);
            } else if (pc == SECTION && resume == 0) {
                // The adjacent DC blocker's delay cycles also carry this address.
                trial.boundary(pc, "B3", "B15", "A4", "B4", "A6", "B6", "A8", "B8");
                resume = ram.inspectInt(currentProgram.getRegister("B3").getAddress());
            } else if (pc == TX_AM_END) {
                if (++idle > 5) throw new IllegalStateException("Past TX AM epilogue");
            } else if (pc == RESTORE) {
                if (idle != 5 || resume != 0 || steps != 32) throw new IllegalStateException("Bad TX AM restore boundary");
                trial.boundary(pc, "A3", "B15");
                runRoutine(restore, ram, trial, 0, TX_AM_LINK, TX_AM_SP);
                trial.boundary(TX_AM_LINK, DEMOD_SAVED);
                for (var window : TX_AM_WINDOWS) {
                    trial.events.writeBytes(ram.inspectConcrete(toAddr(window[0]), window[1]));
                }
                return;
            }
            trial.step(frame, library);
        }
        throw new IllegalStateException("Missing TX AM return");
    }

    private byte[] txAm(C6000PipelineCompiler.Result cosine, C6000PipelineCompiler.Result restore) throws Exception {
        var body = new AddressSet(toAddr(TX_AM), toAddr(TX_AM_END - 1));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(BLOCK_DC), toAddr(0x11811be3));
        var lookahead = new AddressSet(toAddr(TX_AM_END), toAddr(0x11814b03));
        var run = compileToRestore(TX_AM, body, Set.of(COSINE.step()), lookahead);
        var result = new ByteArrayOutputStream();
        for (int block = 0; block < 3; block++) {
            int seed = block == 2 ? 0x5a5a5a5a : 0;
            var ram = initialState(seed, new AddressSet());
            var trial = new NcoTrial(ram);
            for (var window : TX_AM_WINDOWS) {
                var guard = new byte[window[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | (seed ^ (window[0] + i)));
                ram.setVar(toAddr(window[0]), guard.length, false, guard);
            }
            loadCoefficients(ram, 0x11832af0, 60, 0x1181a080);
            loadCoefficients(ram, 0x11832b30, 40, 0x1181a0c8);
            if (block == 0) {
                // Only the private TX AM report carries these records. Omit the alignment gap.
                result.writeBytes(ram.inspectConcrete(toAddr(0x11832af0), 60));
                result.writeBytes(ram.inspectConcrete(toAddr(0x11832b30), 40));
            }
            ram.setInt(currentProgram.getRegister("B15").getAddress(), TX_AM_SP);
            ram.setInt(currentProgram.getRegister("B3").getAddress(), TX_AM_LINK);
            ram.setInt(toAddr(TX_AM_DC), Float.floatToRawIntBits(seed == 0 ? 0 : .125f));
            ram.setInt(toAddr(TX_AM_DC + 4), Float.floatToRawIntBits(seed == 0 ? 0 : -.375f));
            // At 5/8 radian, rounded quarter steps leave a different phase after 32 samples.
            ram.setInt(toAddr(TX_AM_PHASE), Float.floatToRawIntBits(seed == 0 ? 0 : .625f));
            for (int i = 0; i < 10; i++) {
                float x = seed == 0 ? 0 : ((i & 1) == 0 ? i + 1 : -i - 1) / 1024f;
                ram.setInt(toAddr(TX_AM_HISTORY + 4 * i), Float.floatToRawIntBits(x));
            }
            txAmBlock(trial, run, cosine, restore, block == 0);
            // Re-supply silence without clearing phase, DC, or any section history.
            if (block == 2) txAmBlock(trial, run, cosine, restore, true);
            trial.events.writeTo(result);
        }
        return result.toByteArray();
    }

    private static final int SUBTONE = 0x11816014, SUBTONE_LINK = 0x11812094, SUBTONE_STEP = 0x118160cc;
    private static final int SUBTONE_COMMAND = 0x118320ba, SUBTONE_STATE = 0x11833410, SUBTONE_VALUES = 0x1181e894;
    private static final int PRE_HISTORY = 0x11833208;
    private static final int[][] SUBTONE_WINDOWS = {
        {TX_FLOATS - 8, 48}, {SUBTONE_COMMAND - 2, 8}, {SUBTONE_STATE - 8, 28}, {PRE_HISTORY - 8, 32},
        {TX_SP - 72, 8}, {TX_SP + 4, 8}
    };

    private record TxFmRuns(C6000PipelineCompiler.Result preemph, C6000PipelineCompiler.Result subtone,
            C6000PipelineCompiler.Result cosine, C6000PipelineCompiler.Result restore) {}

    private class TxFmTrial extends NcoTrial {
        final TxFmRuns runs;

        TxFmTrial(TxFmRuns runs, int seed, int gate, int cached) throws Exception {
            super(initialState(seed, new AddressSet()));
            this.runs = runs;
            ram.setInt(currentProgram.getRegister("B15").getAddress(), TX_SP);
            ram.setInt(currentProgram.getRegister("B3").getAddress(), END_BASEBAND);
            for (var area : SUBTONE_WINDOWS) {
                var guard = new byte[area[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | (seed ^ (area[0] + i)));
                ram.setVar(toAddr(area[0]), guard.length, false, guard);
            }
            loadCoefficients(ram, 0x118331c8, 12, 0x1181a6e0);
            loadCoefficients(ram, 0x118331d8, 8, 0x1181a6f8);
            loadCoefficients(ram, 0x118331e8, 12, 0x1181a708);
            loadCoefficients(ram, 0x118331f8, 8, 0x1181a720);
            ram.setVar(toAddr(SUBTONE_VALUES), 200, false, getBytes(toAddr(SUBTONE_VALUES), 200));
            for (int i = 0; i < 4; i++) {
                float x = seed == 0 ? 0 : ((i & 1) == 0 ? i + 1 : -i - 1) / 64f;
                ram.setInt(toAddr(PRE_HISTORY + 4 * i), Float.floatToRawIntBits(x));
            }
            ram.setShort(toAddr(SUBTONE_STATE), (short)gate);
            ram.setShort(toAddr(SUBTONE_STATE + 2), (short)cached);
            // Deliberately inconsistent with the selector on a seeded cache hit.
            int quarter = Float.floatToRawIntBits(seed == 0 ? 0 : (float)(Math.PI / 2));
            ram.setInt(toAddr(SUBTONE_STATE + 4), quarter);
            ram.setInt(toAddr(SUBTONE_STATE + 8), quarter);
        }

        void subtone() throws Exception {
            var run = runs.subtone();
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int steps = 0;
            for (int i = 0; !frame.isFinished() && i < 100000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == SAVE) boundary(pc, "A3", "B15", "B3");
                if (pc == COSINE.step()) {
                    if (++steps > 4) throw new IllegalStateException("Extra TX FM subtone step");
                    execute(COSINE, runs.cosine(), SUBTONE_STEP);
                } else if (pc == RESTORE) {
                    if (steps != 0 && steps != 4) throw new IllegalStateException("Incomplete TX FM subtone");
                    boundary(pc, "A3", "B15");
                    runRoutine(runs.restore(), ram, this, 0, SUBTONE_LINK, TX_SP - 8);
                    boundary(SUBTONE_LINK, DEMOD_SAVED);
                    return;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing TX FM subtone return");
        }

        void block(int command, boolean silent, int input) throws Exception {
            ram.setInt(currentProgram.getRegister("A4").getAddress(), input);
            ram.setShort(toAddr(SUBTONE_COMMAND), (short)command);
            float[] samples = {.5f, -.25f, .125f, -.0625f};
            for (int i = 0; i < 4; i++) {
                ram.setInt(toAddr(input + 4 * i), Float.floatToRawIntBits(silent ? 0 : samples[i]));
            }
            var run = runs.preemph();
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int resume = 0, sections = 0, calls = 0;
            for (int i = 0; !frame.isFinished() && i < 100000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == PREEMPH) boundary(pc, "B3", "B15", "A4");
                if (pc == resume && resume != 0) {
                    boundary(pc, "B15"); // The second history store is pending.
                    resume = 0;
                } else if (pc == SECTION) {
                    sections++;
                    boundary(pc, "B3", "B15", "A4", "B4", "A6", "B6", "A8", "B8");
                    resume = ram.inspectInt(currentProgram.getRegister("B3").getAddress());
                } else if (pc == SUBTONE) {
                    if (++calls != 1 || sections != 1) throw new IllegalStateException("Misplaced TX FM subtone");
                    boundary(pc, "B3", "B15", "A4");
                    subtone();
                }
                step(frame, library);
            }
            if (!frame.isBranch() || calls != 1 || sections != 2 || resume != 0 ||
                ram.inspectInt(getLanguage().getProgramCounter().getAddress()) != END_BASEBAND ||
                ram.inspectInt(currentProgram.getRegister("B15").getAddress()) != TX_SP) {
                throw new IllegalStateException("Bad TX FM pre-emphasis return");
            }
            boundary(END_BASEBAND, DEMOD_SAVED);
            for (var area : SUBTONE_WINDOWS) events.writeBytes(ram.inspectConcrete(toAddr(area[0]), area[1]));
        }
    }

    private byte[] txFmSubtone(C6000PipelineCompiler.Result cosine, C6000PipelineCompiler.Result restore) throws Exception {
        // Both sections stay in the caller graph. Nested B3 calls use return bridges
        // only after their separate schedules have returned on the same executor.
        var inner = new AddressSet(toAddr(SUBTONE), toAddr(0x118160ff));
        inner.add(toAddr(SAVE), toAddr(SAVE + 19));
        var subtone = compileToRestore(SUBTONE, inner, Set.of(COSINE.step()), new AddressSet());
        var outer = new AddressSet(toAddr(PREEMPH), toAddr(0x118120cb));
        outer.add(toAddr(SECTION), toAddr(0x11811be3));
        var runs = new TxFmRuns(compileDispatch(PREEMPH, outer, Set.of(SUBTONE)), subtone, cosine, restore);
        var cold = new TxFmTrial(runs, 0, 0, 0);
        var result = new ByteArrayOutputStream();
        // Private report prefix: the four .cinit payloads and selector words 1..50.
        for (int b : new int[]{0x118331c8, 0x118331e8}) {
            result.writeBytes(cold.ram.inspectConcrete(toAddr(b), 12));
            result.writeBytes(cold.ram.inspectConcrete(toAddr(b + 16), 8));
        }
        result.writeBytes(cold.ram.inspectConcrete(toAddr(SUBTONE_VALUES), 200));
        for (int command : new int[]{0, 3, 3, 0, 0}) cold.block(command, true, TX_FLOATS);
        cold.events.writeTo(result);
        int seed = 0x5a5a5a5a;
        var held = new TxFmTrial(runs, seed, 1, 3);
        held.block(3, false, TX_FLOATS);
        held.block(3, false, TX_FLOATS);
        held.block(0, true, TX_FLOATS);
        held.block(0, false, TX_FLOATS);
        for (int command = 1; command <= 50; command++) held.block(command, false, TX_FLOATS);
        held.events.writeTo(result);
        // Independent hits: contradict the gate, contradict the selector, redirect A4.
        var off = new TxFmTrial(runs, seed, 0, 3);
        off.block(3, false, TX_FLOATS);
        off.events.writeTo(result);
        var on = new TxFmTrial(runs, seed, 1, 0);
        on.block(0, false, TX_FLOATS);
        on.events.writeTo(result);
        var copy = new TxFmTrial(runs, seed, 1, 3);
        copy.block(3, false, TX_FLOATS + 16);
        copy.events.writeTo(result);
        return result.toByteArray();
    }

    private static final int TX_FM = 0x118120cc, TX_FM_END = 0x1181226c, TX_FM_LINK = 0x11815c48;
    private static final int TX_FM_SP = SP - 24, TX_FM_DEV = 0x118320bc, TX_FM_CACHE = 0x11835dcc;
    private static final int TX_FM_X = 0x11825f20, TX_FM_Z = 0x11826020;
    private static final int[][] TX_FM_WINDOWS = {{TX_FM_X - 8, 400}, {TX_FM_DEV - 4, 12},
        {TX_FM_CACHE - 12, 32}, {TX_FM_SP - 64, 8}, {TX_FM_SP + 4, 8}};

    private class TxFmSampleTrial extends NcoTrial {
        final boolean reverse;

        TxFmSampleTrial(int seed) {
            super(initialState(seed, new AddressSet()));
            reverse = seed != 0;
            for (var window : TX_FM_WINDOWS) {
                var guard = new byte[window[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | (seed ^ (window[0] + i)));
                ram.setVar(toAddr(window[0]), guard.length, false, guard);
            }
            ram.setInt(currentProgram.getRegister("B15").getAddress(), TX_FM_SP);
            ram.setInt(currentProgram.getRegister("B3").getAddress(), TX_FM_LINK);
            // Start on a cache hit, with deliberately inconsistent gain and increment for the second seed.
            ram.setShort(toAddr(TX_FM_CACHE), (short)(seed == 0 ? 0 : 220));
            ram.setInt(toAddr(TX_FM_CACHE + 4), Float.floatToRawIntBits(seed == 0 ? 0 : -7.5f));
            ram.setInt(toAddr(TX_FM_CACHE + 8), Float.floatToRawIntBits(seed == 0 ? 0 : .25f));
            ram.setInt(toAddr(TX_FM_CACHE + 12), Float.floatToRawIntBits(seed == 0 ? 0 : .625f));
        }

        void block(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result cosine,
                C6000PipelineCompiler.Result restore, int dev, boolean silent) throws Exception {
            // Dispatcher X/Z with A6 still Z, then a control swapping buffers with A6 pointing at Y.
            int src = reverse ? TX_FM_Z : TX_FM_X, dst = reverse ? TX_FM_X : TX_FM_Z;
            ram.setInt(currentProgram.getRegister("A4").getAddress(), src);
            ram.setInt(currentProgram.getRegister("B4").getAddress(), dst);
            ram.setInt(currentProgram.getRegister("A6").getAddress(), reverse ? TX_FM_X + 128 : TX_FM_Z);
            ram.setShort(toAddr(TX_FM_DEV), (short)dev);
            for (int i = 0; i < 32; i++) {
                float x = silent ? 0 : ((17 * i + 3) % 67 - 33) / 37f;
                ram.setInt(toAddr(src + 4 * i), Float.floatToRawIntBits(x));
            }
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int idle = 0, steps = 0;
            for (int i = 0; !frame.isFinished() && i < 100000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == TX_FM) boundary(pc, "B3", "B15", "A4", "B4", "A6");
                if (pc == SAVE) {
                    boundary(pc, "A3", "B15", "B3");
                } else if (pc == COSINE.step()) {
                    // Only bridge the return after running the nested stock step on this same state.
                    if (++steps > 32) throw new IllegalStateException("Extra TX FM step");
                    execute(COSINE, cosine, 0x1181224c);
                } else if (pc == TX_FM_END) {
                    if (++idle > 5) throw new IllegalStateException("Past TX FM epilogue");
                } else if (pc == RESTORE) {
                    if (idle != 5 || steps != 32) throw new IllegalStateException("Bad TX FM restore boundary");
                    boundary(pc, "A3", "B15", "B3");
                    runRoutine(restore, ram, this, 0, TX_FM_LINK, TX_FM_SP);
                    boundary(TX_FM_LINK, DEMOD_SAVED);
                    for (var window : TX_FM_WINDOWS) events.writeBytes(ram.inspectConcrete(toAddr(window[0]), window[1]));
                    return;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing TX FM return");
        }
    }

    private byte[] txFm(C6000PipelineCompiler.Result cosine, C6000PipelineCompiler.Result restore) throws Exception {
        var body = new AddressSet(toAddr(TX_FM), toAddr(TX_FM_END - 1));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        var run = compileToRestore(TX_FM, body, Set.of(COSINE.step()), new AddressSet());
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            var trial = new TxFmSampleTrial(seed);
            int changed = seed == 0 ? 220 : 476;
            trial.block(run, cosine, restore, seed == 0 ? 0 : 220, false);
            trial.block(run, cosine, restore, changed, false);
            trial.block(run, cosine, restore, changed, true);
            trial.block(run, cosine, restore, seed == 0 ? 0 : -1024, false);
            trial.events.writeTo(result);
        }
        return result.toByteArray();
    }

    private static final int TX_SSB = 0x118123e0, TX_SSB_END = 0x118126c8, TX_SSB_LINK = 0x11815c7a;
    private static final int TX_SSB_SP = SP - 24, TX_SSB_LOCAL = TX_SSB_SP - 56 - 272;
    private static final int TX_SSB_CACHE = 0x11835ddc, TX_SSB_SHIFT = 0x118320be, TX_SSB_STATE = 0x118333d0;
    private static final int TX_SSB_X = 0x11825f20, TX_SSB_Y = 0x11825fa0, TX_SSB_Z = 0x11826020;
    private static final int TX_SSB_NUM = 0x11832a38, TX_SSB_DEN = 0x11832aa8, TX_SSB_HISTORY = 0x11831068;
    private static final int[][] TX_SSB_WINDOWS = {{TX_SSB_X - 8, 400}, {TX_SSB_SHIFT - 4, 12},
        {TX_SSB_CACHE - 4, 32}, {TX_SSB_STATE - 8, 32}, {TX_SSB_HISTORY - 8, 88},
        {TX_SSB_LOCAL - 8, 8}, {TX_SSB_SP + 4, 8}};

    private class TxSsbTrial extends NcoTrial {
        final int x, y, z;

        TxSsbTrial(int seed, float sign) throws Exception {
            super(initialState(seed, new AddressSet()));
            x = seed == 0 ? TX_SSB_X : TX_SSB_Z;
            y = seed == 0 ? TX_SSB_Y : TX_SSB_X;
            z = seed == 0 ? TX_SSB_Z : TX_SSB_Y;
            for (var window : TX_SSB_WINDOWS) {
                var guard = new byte[window[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | (seed ^ (window[0] + i)));
                ram.setVar(toAddr(window[0]), guard.length, false, guard);
            }
            loadCoefficients(ram, TX_SSB_NUM, 108, 0x11819fb8);
            loadCoefficients(ram, TX_SSB_DEN, 72, 0x1181a030);
            ram.setInt(currentProgram.getRegister("B15").getAddress(), TX_SSB_SP);
            ram.setInt(currentProgram.getRegister("B3").getAddress(), TX_SSB_LINK);
            ram.setShort(toAddr(TX_SSB_CACHE), (short)(seed == 0 ? -150 : 186));
            // Supply the zero-command setup result, or an inconsistent cache hit with unequal phases.
            float[] state = seed == 0 ? new float[]{-1500, 22500 * (1f / 96000) * 2 * (float)Math.PI, 0, 0, sign}
                                      : new float[]{-7.5f, .25f, .625f, 1.125f, sign};
            for (int i = 0; i < state.length; i++) put(TX_SSB_CACHE + 4 + 4 * i, state[i]);
            for (int i = 0; i < 4; i++) put(TX_SSB_STATE + 4 * i, seed == 0 ? 0 : (i - 2.5f) / 8);
            for (int i = 0; i < 16; i++) put(TX_SSB_HISTORY + 4 * i,
                seed == 0 ? 0 : ((i & 1) == 0 ? i + 1 : -i - 1) / 1024f);
            // Exercise both limits after section nine without changing any coefficients.
            put(TX_SSB_HISTORY + 64, seed == 0 ? 0 : 127f / 128);
            put(TX_SSB_HISTORY + 68, seed == 0 ? 0 : -1.25f);
        }

        void put(int at, float value) {
            ram.setInt(toAddr(at), Float.floatToRawIntBits(value));
        }

        void block(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result cosine,
                C6000PipelineCompiler.Result sine, C6000PipelineCompiler.Result restore,
                int shift, boolean silent) throws Exception {
            ram.setInt(currentProgram.getRegister("A4").getAddress(), x);
            ram.setInt(currentProgram.getRegister("B4").getAddress(), y);
            ram.setInt(currentProgram.getRegister("A6").getAddress(), z);
            ram.setShort(toAddr(TX_SSB_SHIFT), (short)shift);
            for (int i = 0; i < 32; i++) {
                put(x + 4 * i, silent ? 0 : ((17 * i + 3) % 67 - 33) / 83f);
                put(y + 4 * i, silent ? 0 : ((23 * i + 5) % 71 - 35) / 97f);
            }
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int resume = 0, idle = 0, steps = 0, sections = 0;
            boolean dc = false;
            for (int i = 0; !frame.isFinished() && i < 1500000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == TX_SSB) boundary(pc, "B3", "B15", "A4", "B4", "A6");
                if (pc == resume && resume != 0) {
                    if (dc) boundary(pc, "B3", "B15", "A4");
                    else boundary(pc, "B15");
                    resume = 0;
                } else if (pc == SAVE) {
                    boundary(pc, "A3", "B15", "B3");
                } else if (pc == BLOCK_DC || (pc == SECTION && resume == 0)) {
                    dc = pc == BLOCK_DC;
                    if (dc) boundary(pc, "B3", "B15", "A4", "B4");
                    else {
                        sections++;
                        boundary(pc, "B3", "B15", "A4", "B4", "A6", "B6", "A8", "B8");
                    }
                    resume = ram.inspectInt(currentProgram.getRegister("B3").getAddress());
                } else if (pc == COSINE.step() || pc == SINE.step()) {
                    if (++steps > 64) throw new IllegalStateException("Extra TX SSB step");
                    // Run the nested stock calls on this state before the B3 return bridge.
                    if (pc == COSINE.step()) execute(COSINE, cosine, 0x118124cc);
                    else execute(SINE, sine, 0x118124e0);
                } else if (pc == TX_SSB_END) {
                    if (++idle > 5) throw new IllegalStateException("Past TX SSB epilogue");
                } else if (pc == RESTORE) {
                    if (idle != 5 || resume != 0 || steps != 64 || sections != 9) {
                        throw new IllegalStateException("Bad TX SSB restore boundary");
                    }
                    boundary(pc, "A3", "B15", "B3");
                    runRoutine(restore, ram, this, 0, TX_SSB_LINK, TX_SSB_SP);
                    boundary(TX_SSB_LINK, DEMOD_SAVED);
                    for (var w : TX_SSB_WINDOWS) events.writeBytes(ram.inspectConcrete(toAddr(w[0]), w[1]));
                    return;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing TX SSB return");
        }
    }

    private byte[] txSsb(C6000PipelineCompiler.Result cosine, C6000PipelineCompiler.Result sine,
            C6000PipelineCompiler.Result restore) throws Exception {
        var body = new AddressSet(toAddr(TX_SSB), toAddr(TX_SSB_END - 1));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(BLOCK_DC), toAddr(0x11811be3));
        // The I/O group primes the adjacent SSB initializer. Give a TX-only import
        // the same lookahead, without issuing setup after the five idle cycles.
        var lookahead = new AddressSet(toAddr(TX_SSB_END), toAddr(0x1181277b));
        C6000PacketContext.prime(currentProgram, lookahead, monitor);
        var run = compileToRestore(TX_SSB, body, Set.of(COSINE.step(), SINE.step()), lookahead);
        var result = new ByteArrayOutputStream();
        for (int sequence = 0; sequence < 3; sequence++) {
            var trial = new TxSsbTrial(sequence == 2 ? 0x5a5a5a5a : 0, sequence == 0 ? 1 : -1);
            if (sequence == 0) {
                result.writeBytes(trial.ram.inspectConcrete(toAddr(TX_SSB_NUM), 108));
                result.writeBytes(trial.ram.inspectConcrete(toAddr(TX_SSB_DEN), 72));
            }
            int[] shifts = sequence == 2 ? new int[]{186, -70, -70, 0} : new int[]{0, 0, -150};
            for (int i = 0; i < shifts.length; i++) {
                trial.block(run, cosine, sine, restore, shifts[i], i == 2);
            }
            trial.events.writeTo(result);
        }
        return result.toByteArray();
    }

    private static final int BASEBAND = 0x1180b8b0, END_BASEBAND = 0x1180ba60;
    private static final int BLOCK_DC = 0x11811a70, PREEMPH = 0x11812058;
    private static final Set<Integer> BASEBAND_CALLS = Set.of(
        0x1180a3ac, 0x1180a544, 0x118112c4, BAND_RUN, 0x1180ad50, PREEMPH);

    private C6000PipelineCompiler.Result compileBaseband(int entry) throws Exception {
        // The decoder looks through 0x1180ba97. Never issue the next packet
        // at END_BASEBAND: a temporary self-loop only closes the graph.
        var body = new AddressSet(toAddr(entry), toAddr(END_BASEBAND + 3));
        var memory = currentProgram.getMemory();
        var end = toAddr(END_BASEBAND);
        int word = memory.getInt(end), header = memory.getInt(end.add(28));
        try {
            memory.setInt(end.add(28), 0);
            memory.setInt(end, (5 << 13) | 0x120);
            if (entry == TX_VOICE_CALL) {
                return compileDispatch(entry, body, Set.of(TX_VOICE, PREEMPH));
            }
            body.add(toAddr(SAVE), toAddr(SAVE + 19));
            body.add(toAddr(BLOCK_DC), toAddr(0x11811be3)); // DC blocker and biquad
            var lookahead = new AddressSet(toAddr(END_BASEBAND + 4), toAddr(0x1180ba97));
            return compileDispatch(BASEBAND, body, BASEBAND_CALLS, lookahead);
        } finally {
            memory.setInt(end, word);
            memory.setInt(end.add(28), header);
        }
    }

    private void basebandBlock(C6000PipelineCompiler.Result run, int seed, int mode,
            ByteArrayOutputStream result) throws Exception {
        var writes = new AddressSet();
        var state = initialState(seed, writes);
        initAudioFloat(state);
        loadCoefficients(state, 0x11833268, 48, 0x1181a680);
        loadCoefficients(state, 0x11833298, 32, 0x1181a6b8);
        state.setShort(toAddr(0x118320ae), (short)mode);
        state.setInt(currentProgram.getRegister("A4").getAddress(), 0x11827ca0);
        state.setInt(currentProgram.getRegister("B4").getAddress(), 0x118282a0);
        state.setInt(currentProgram.getRegister("A6").getAddress(), 0x11828aa0);
        for (int i = 0; i < 32; i++) {
            float sample = seed == 0 ? (i == 0 ? 1 : 0) : ((i * 7 + 4) % 29 - 11) / 16f;
            state.setInt(toAddr(0x11827ca0 + 4 * i), Float.floatToRawIntBits(sample));
        }
        for (int i = 0; i < 8; i++) {
            float value = seed == 0 ? 0 : (i - 3) / 256f;
            state.setInt(toAddr(0x118310b0 + 4 * i), Float.floatToRawIntBits(value));
        }
        state.setInt(toAddr(0x11832228), Float.floatToRawIntBits(seed == 0 ? 0 : 0.125f));
        state.setInt(toAddr(0x1183222c), Float.floatToRawIntBits(seed == 0 ? 0 : -0.375f));
        int sp = SP - 384, dc = 0, sections = 0, idle = 0, calls = 0;
        writes.clear();
        var expected = new AddressSet(toAddr(sp + 8), toAddr(sp + 319));
        expected.add(toAddr(SP - 48), toAddr(SP + 3));
        expected.add(toAddr(0x11832228), toAddr(0x1183222f));
        expected.add(toAddr(0x118310b0), toAddr(0x118310cf));
        boolean preemphasis = false;
        var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        var link = currentProgram.getRegister("B3").getAddress();
        for (int i = 0; !frame.isFinished() && i < 750000; i++) {
            int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (pc == BLOCK_DC) {
                if (state.inspectInt(link) != 0x1180b8ec ||
                    state.inspectInt(currentProgram.getRegister("B4").getAddress()) != 0x11832228) {
                    throw new IllegalStateException("Bad DC blocker call");
                }
                dc++;
            }
            // Pending cycles at the end of the adjacent DC blocker also
            // carry the SECTION address but still have the DC return link.
            if (pc == SECTION && state.inspectInt(link) != 0x1180b8ec) {
                int src = sp + ((sections & 1) == 0 ? 8 : 136);
                int dst = sp + ((sections & 1) == 0 ? 136 : 8);
                checkBiquadArgs(state, src, 0x11833268 + 12 * sections, 0x11833298 + 8 * sections,
                    0x118310b0 + 8 * sections, dst, 32);
                result.writeBytes(state.inspectConcrete(toAddr(src), 128));
                sections++;
            }
            if (BASEBAND_CALLS.contains(pc)) {
                if (calls++ == 0) {
                    result.writeBytes(state.inspectConcrete(toAddr(sp + 8), 128));
                    result.writeBytes(state.inspectConcrete(toAddr(0x11832228), 8));
                    result.writeBytes(state.inspectConcrete(toAddr(0x118310b0), 32));
                    result.writeBytes(state.inspectConcrete(toAddr(sp + 264), 32));
                }
                int arg = state.inspectInt(currentProgram.getRegister("A4").getAddress());
                for (int word : new int[]{pc, arg, state.inspectInt(link)}) {
                    for (int j = 0; j < 4; j++) result.write(word >>> (8 * j));
                }
                if (pc == PREEMPH) preemphasis = true;
            }
            if (pc == END_BASEBAND) {
                // The last CALLP also uses this address for five idle cycles.
                if (!preemphasis && state.inspectInt(link) == END_BASEBAND) {
                    if (++idle > 5) throw new IllegalStateException("Late pre-emphasis call");
                } else {
                    if (!writes.hasSameAddresses(expected)) throw new IllegalStateException("Bad baseband writes");
                    if (dc != 32 || sections != 4 || calls != (preemphasis ? 5 : 4) ||
                        idle != (preemphasis ? 5 : 0) ||
                        state.inspectInt(currentProgram.getRegister("B15").getAddress()) != sp) {
                        throw new IllegalStateException("Unexpected baseband path");
                    }
                    return;
                }
            }
            if (pc > END_BASEBAND && pc <= 0x1180ba97) {
                throw new IllegalStateException("Past baseband prefix");
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("Incomplete baseband prefix");
    }

    private void executeModResets(ByteArrayOutputStream result) throws Exception {
        var baseband = compileLeaf(0x1180b840, 0x1180b8b0);
        var dirty = compileLeaf(0x11813450, 0x11813460);
        var cw = compileLeaf(0x11816400, 0x11816470);
        var ssb = compileLeaf(0x118126c8, 0x1181277c);
        var body = new AddressSet(toAddr(0x11815b80), toAddr(0x11815b93));
        body.add(toAddr(0x118126c8), toAddr(0x1181277b));
        var reset = compileRoutine(0x11815b80, body);
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (var leaf : List.of(baseband, dirty)) {
                var state = initialState(seed, new AddressSet());
                var cpu = new InputCpu(state);
                runRoutine(leaf, state, cpu, 0);
                cpu.events.writeTo(result);
            }
            for (int shift : new int[]{-32768, -2401, -2400, -2399, -150, -70, -1, 0,
                    1, 70, 150, 2399, 2400, 2401, 32767}) {
                modSetup(cw, seed, shift, 0, result);
                // Nonzero A4 on entry to the wrapper distinguishes its own
                // argument setup from the standalone SSB initializer below.
                modSetup(reset, seed, shift, 1, result);
                for (int side : new int[]{0, 1, -1, 0x10000}) {
                    modSetup(ssb, seed, shift, side, result);
                }
            }
        }
    }

    private void modSetup(C6000PipelineCompiler.Result routine, int seed, int shift, int side,
            ByteArrayOutputStream result) throws Exception {
        var state = initialState(seed, new AddressSet());
        initAudioFloat(state);
        state.setShort(toAddr(0x118320be), (short) shift);
        state.setInt(currentProgram.getRegister("A4").getAddress(), side);
        var cpu = new InputCpu(state);
        runRoutine(routine, state, cpu, 0);
        cpu.events.writeTo(result);
    }

    private void initAudioFloat(BytesPcodeExecutorState state) {
        for (String reg : List.of("FADCR", "FAUCR", "FMCR")) {
            state.setInt(currentProgram.getRegister(reg).getAddress(), 0);
        }
        state.setInt(currentProgram.getRegister("CSR").getAddress(), 1);
    }

    private void loadFilter(BytesPcodeExecutorState state, int index, int b, int a, int n) throws Exception {
        // Private .cinit payload addresses. Check each header before copying.
        int[] numerators = {0x118194d0, 0x11819580, 0x11819630, 0x118196f8, 0x118197c0, 0x118198b0, 0x11819910};
        int[] denominators = {0x11819538, 0x118195e8, 0x118196a8, 0x11819770, 0x11819850, 0x118198e8, 0x11819948};
        loadCoefficients(state, b, 12 * n, numerators[index]);
        loadCoefficients(state, a, 8 * n, denominators[index]);
    }

    private void executeCascade(C6000PipelineCompiler.Result cascade, C6000PipelineCompiler.Result restore,
            int seed, ByteArrayOutputStream result) throws Exception {
        var memory = currentProgram.getMemory();
        int in = 0x11827ca0, out = seed == 0 ? in : 0x118282a0;
        for (int index = -1; index < 7; index++) {
            var writes = new AddressSet();
            var state = initialState(seed, writes);
            initAudioFloat(state);
            int slot = Math.max(0, index);
            int b = memory.getInt(toAddr(0x11819970 + 4 * slot));
            int a = memory.getInt(toAddr(0x11819998 + 4 * slot));
            int n = index < 0 ? 1 : memory.getShort(toAddr(0x118199c0 + 2 * index));
            if (index < 0) {
                // One asymmetric synthetic section with nonzero initial state.
                state.setInt(toAddr(b), Float.floatToIntBits(.5f));
                state.setInt(toAddr(b + 4), Float.floatToIntBits(.25f));
                state.setInt(toAddr(b + 8), Float.floatToIntBits(.125f));
                state.setInt(toAddr(a), Float.floatToIntBits(.125f));
                state.setInt(toAddr(a + 4), Float.floatToIntBits(-.0625f));
                state.setInt(toAddr(HISTORY), Float.floatToIntBits(.25f));
                state.setInt(toAddr(HISTORY + 4), Float.floatToIntBits(-.5f));
            } else {
                loadFilter(state, index, b, a, n);
                for (int i = 0; i < 8 * n; i += 4) state.setInt(toAddr(HISTORY + i), 0);
            }
            var expected = new AddressSet(toAddr(SP - 88), toAddr(SP - 57));
            expected.add(toAddr(SP - 48), toAddr(SP + 3));
            expected.add(toAddr(out), toAddr(out + 15));
            expected.add(toAddr(HISTORY), toAddr(HISTORY + 8 * n - 1));
            for (int block = 0; block < 4; block++) {
                int[] args = {n, b, a, HISTORY, in, out};
                for (int j = 0; j < args.length; j++) {
                    state.setInt(currentProgram.getRegister(FILTER_ARGS[j]).getAddress(), args[j]);
                }
                for (int i = 0; i < 4; i++) {
                    float x = block == 0 ? (i == 0 ? 1 : 0) : ((4 * block + i) * 7 % 17 - 8) / 16f;
                    state.setInt(toAddr(in + 4 * i), Float.floatToIntBits(x));
                }
                writes.clear();
                runCascade(cascade, restore, state, n, b, a, RETURN, SP);
                if (!writes.hasSameAddresses(expected)) throw new IllegalStateException("Bad cascade writes");
                result.writeBytes(state.inspectConcrete(toAddr(out), 16));
                result.writeBytes(state.inspectConcrete(toAddr(HISTORY), n * 8));
            }
        }
    }

    private static final int WAVE = 0x1180c240, ENV = 0x11831a80;
    private static final int WAVE_INIT = 0x1180c100, SHAPE = 0x118320c0;

    private C6000PipelineCompiler.Result compileWave(boolean init) throws Exception {
        int first = init ? WAVE_INIT : WAVE;
        var body = new AddressSet(toAddr(first), toAddr(init ? DOWN - 1 : 0x1180c84b));
        if (!init) body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(FIX), toAddr(0x11816e7b));
        var memory = currentProgram.getMemory();
        var saved = new java.util.HashMap<Address, Integer>();
        // Supply a checked division result at the helper boundary. Keep the
        // stock float-to-integer conversion and run the epilogue separately.
        try {
            for (int entry : init ? new int[]{DIVF} : new int[]{DIVF, RESTORE}) {
                var at = toAddr(entry);
                var header = at.add(28);
                saved.put(at, memory.getInt(at));
                saved.put(header, memory.getInt(header));
                memory.setInt(header, 0);
                int returnB3 = (1 << 23) | (3 << 18) | (5 << 13) | 0x362;
                memory.setInt(at, entry == DIVF ? returnB3 : (5 << 13) | 0x120);
                body.add(at, at.add(3));
            }
            // As in stream setup, the compiler decodes beyond the last CALLP.
            var decoded = new AddressSet(body);
            if (!init) decoded.add(toAddr(0x1180c84c), toAddr(0x1180c883));
            return compileRoutine(first, body, decoded);
        } finally {
            for (var word : saved.entrySet()) memory.setInt(word.getKey(), word.getValue());
        }
    }

    private int subdivisions(int shape) {
        return switch (shape) {
            case 1, 2 -> 2;
            case 4 -> 6;
            default -> 4;
        };
    }

    private void checkWaveCache(BytesPcodeExecutorState state, int shape) {
        if (Short.toUnsignedInt(state.inspectShort(toAddr(ENV + 24))) != shape ||
            state.inspectInt(toAddr(0x11835ec4)) != 0x11831aa0) {
            throw new IllegalStateException("Unexpected CW shape or curve pointer");
        }
        if (shape == 999) return; // No parameter writes expected from init.
        int n = subdivisions(shape);
        for (int offset : new int[]{4, 12}) {
            if (state.inspectInt(toAddr(ENV + offset)) != Float.floatToIntBits(1f / n) ||
                state.inspectShort(toAddr(ENV + offset + 4)) != n) {
                throw new IllegalStateException("Unexpected CW interpolation parameters");
            }
        }
    }

    private void addParameters(AddressSet expected) {
        expected.add(toAddr(ENV + 4), toAddr(ENV + 9));
        expected.add(toAddr(ENV + 12), toAddr(ENV + 17));
    }

    private BytesPcodeExecutorState initWave(C6000PipelineCompiler.Result init, int seed, int shape,
            AddressSet writes) throws Exception {
        var state = initialState(seed, writes);
        for (String reg : List.of("FADCR", "FAUCR", "FMCR")) {
            state.setInt(currentProgram.getRegister(reg).getAddress(), 0);
        }
        state.setInt(currentProgram.getRegister("CSR").getAddress(), 1);
        state.setShort(toAddr(SHAPE), (short)shape);
        writes.clear();
        runWave(init, null, state, shape == 999 ? 0 : subdivisions(shape));
        var expected = new AddressSet(toAddr(SP - 16), toAddr(SP - 13));
        expected.add(toAddr(SP - 8), toAddr(SP + 3));
        expected.add(toAddr(ENV), toAddr(ENV + 1));
        expected.add(toAddr(ENV + 24), toAddr(ENV + 25));
        expected.add(toAddr(ENV + 28), toAddr(ENV + 29));
        expected.add(toAddr(0x11835ec4), toAddr(0x11835ec7));
        if (shape != 999) addParameters(expected);
        if (!writes.hasSameAddresses(expected) || state.inspectShort(toAddr(ENV)) != 0 ||
            state.inspectShort(toAddr(ENV + 28)) != 0) {
            throw new IllegalStateException("Unexpected CW init state");
        }
        checkWaveCache(state, shape);
        return state;
    }

    private void runWave(C6000PipelineCompiler.Result wave, C6000PipelineCompiler.Result restore,
            BytesPcodeExecutorState state, int divisor) throws Exception {
        var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(wave.code()), library.getSymbols(cpu.getLanguage()));
        int idle = 0, divisions = 0, conversions = 0;
        boolean restored = false;
        var a4 = currentProgram.getRegister("A4").getAddress();
        for (int i = 0; !frame.isFinished() && i < 180000; i++) {
            long pc = wave.cycleStarts().getOrDefault(frame.index(), -1L);
            if (pc == DIVF) {
                if (divisor == 0 || ++divisions != 1 || state.inspectInt(a4) != Float.floatToIntBits(1f) ||
                    state.inspectInt(currentProgram.getRegister("B4").getAddress()) != Float.floatToIntBits(divisor)) {
                    throw new IllegalStateException("Unexpected CW division");
                }
                state.setInt(a4, Float.floatToIntBits(1f / divisor));
            }
            if (pc == FIX && (divisions != 1 || ++conversions != 1 ||
                    state.inspectInt(a4) != Float.floatToIntBits(divisor))) {
                throw new IllegalStateException("Unexpected CW conversion");
            }
            if (pc == 0x1180c84c) idle++;
            if (pc > 0x1180c84c && pc <= 0x1180c883) throw new IllegalStateException("Past CW epilogue");
            if (pc == RESTORE) {
                if (restore == null || idle != 5 || state.inspectInt(currentProgram.getRegister("A3").getAddress()) != 0x1180c84c) {
                    throw new IllegalStateException("Unexpected CW restore link");
                }
                runRoutine(restore, state, cpu, 0);
                restored = true;
                break;
            }
            cpu.step(frame, library);
        }
        if (conversions != (divisor == 0 ? 0 : 1) || divisions != conversions ||
            (restore == null ? !frame.isBranch() : !restored) ||
            state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != RETURN ||
            state.inspectInt(currentProgram.getRegister("B3").getAddress()) != RETURN ||
            state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
            throw new IllegalStateException("Incomplete CW setup or update");
        }
    }

    private void executeWave(C6000PipelineCompiler.Result init, C6000PipelineCompiler.Result wave,
            C6000PipelineCompiler.Result restore, C6000PipelineCompiler.Result edge, int seed,
            int shape, int next, boolean down, ByteArrayOutputStream result) throws Exception {
        var writes = new AddressSet();
        var state = initWave(init, seed, shape, writes);
        // Copy just the private .cinit payload. Leave both curves absent
        // on the arithmetic path and the adjacent linear curve absent on all paths.
        if (shape != 1 || next != 1) {
            for (int i = 0; i < 99; i++) {
                state.setInt(toAddr(0x11831aa0 + 4*i), currentProgram.getMemory().getInt(toAddr(0x118199d8 + 4*i)));
            }
        }
        executeLeaf(edge, state, writes, 2, 6);
        int buffer = 0x11827ca0;
        int blocks = shape == 1 ? 14 : 3 * subdivisions(shape);
        // Include one full call after the ramp completes. Distinguish leaving
        // the input alone from writing identical samples or clearing it.
        // For changed selections check the block on either side of the change.
        for (int b = 0; b < (shape == next ? blocks + 1 : 2); b++) {
            boolean changed = b == 1 && shape != next;
            int current = b == 0 ? shape : next;
            if (changed) state.setShort(toAddr(SHAPE), (short)next);
            state.setInt(currentProgram.getRegister("A4").getAddress(), buffer);
            for (int i = 0; i < 32; i++) {
                float input = seed == 0 ? 1 : (1 + (b * 11 + i) % 31) / 32f;
                state.setInt(toAddr(buffer + 4*i), Float.floatToIntBits(input));
            }
            writes.clear();
            runWave(wave, restore, state, changed ? subdivisions(next) : 0);
            checkWaveCache(state, current);
            var expected = new AddressSet(toAddr(SP - 48), toAddr(SP + 3));
            if (changed) {
                expected.add(toAddr(ENV + 24), toAddr(ENV + 25));
                addParameters(expected);
            }
            if (b < blocks || !down) expected.add(toAddr(buffer), toAddr(buffer + 127));
            if (b < blocks) {
                if (current == 1) expected.add(toAddr(ENV + 20), toAddr(ENV + 23));
                else {
                    expected.add(toAddr(ENV), toAddr(ENV + 1));
                    expected.add(toAddr(ENV + 18), toAddr(ENV + 19));
                }
            }
            if (b == blocks - 1) expected.add(toAddr(ENV + 26), toAddr(ENV + 27));
            if (!writes.hasSameAddresses(expected)) throw new IllegalStateException("Unexpected CW ramp writes");
            result.writeBytes(state.inspectConcrete(toAddr(buffer), 128));
            result.writeBytes(state.inspectConcrete(toAddr(ENV + 26), 2));
        }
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

    private static final int IF_NOTCH = 0x11832430, AF_NOTCH = 0x11832c78, DNF = 0x11822000;
    private static final int IF_INDEX = 0x11835e34, NOTCH_UPDATE = 0x1180afc0;
    private static final int UPDATE_START = NOTCH_UPDATE + 4, UPDATE_END = 0x1180b0c0;

    private C6000PipelineCompiler.Result compileNotchUpdate() throws Exception {
        // Enter just after the register save. Close the graph before the
        // coefficient math. Never issue this temporary loop.
        var at = toAddr(UPDATE_END);
        var memory = currentProgram.getMemory();
        int saved = memory.getInt(at);
        try {
            memory.setInt(at, (5 << 13) | 0x120);
            return compileRoutine(UPDATE_START, UPDATE_END + 4, false);
        } finally {
            memory.setInt(at, saved);
        }
    }

    private void notchRegisters(BytesPcodeExecutorState state, int mode, int notch, int shift) {
        state.setShort(toAddr(0x1183206e), (short)mode);
        state.setShort(toAddr(0x11832082), (short)notch);
        state.setShort(toAddr(0x1183208e), (short)shift);
    }

    private void notchReset(C6000PipelineCompiler.Result run, int seed, int base, int size, int near,
            int mode, int notch, int shift, ByteArrayOutputStream result) throws Exception {
        var state = initialState(seed, new AddressSet());
        int fill = seed == 0 ? 0xa5a5a5a5 : 0x5a5a5a5a;
        for (int p = base - 4; p < base + size + 4; p += 4) state.setInt(toAddr(p), fill);
        for (int p = near - 4; p < near + 16; p += 4) state.setInt(toAddr(p), fill);
        notchRegisters(state, mode, notch, shift);
        for (int pass = 0; pass < 2; pass++) {
            var cpu = new InputCpu(state);
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
            int clears = 0;
            // Two 3,612-byte DNF clears exceed runRoutine's 50k-step bound.
            for (int step = 0; !frame.isFinished() && step < 350000; step++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == MEMSET) clears++;
                if (pc == NOTCH_UPDATE) {
                    // Record the link at the temporary return, not an update result.
                    cpu.events.writeBytes(state.inspectConcrete(currentProgram.getRegister("B3").getAddress(), 4));
                    cpu.events.write(0);
                }
                cpu.step(frame, library);
            }
            if (clears != 2 || !frame.isBranch() ||
                state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != RETURN ||
                state.inspectInt(currentProgram.getRegister("B3").getAddress()) != RETURN ||
                state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
                throw new IllegalStateException("Unexpected notch reset return");
            }
            cpu.events.writeTo(result);
            result.writeBytes(state.inspectConcrete(toAddr(base - 4), size + 8));
            result.writeBytes(state.inspectConcrete(toAddr(near - 4), 20));
        }
    }

    private void notchUpdate(C6000PipelineCompiler.Result run, int seed, int bank, int mode,
            int notch, int shift, ByteArrayOutputStream result) throws Exception {
        var state = initialState(seed, new AddressSet());
        initAudioFloat(state);
        notchRegisters(state, mode, notch, shift);
        state.setShort(toAddr(IF_INDEX), (short)bank);
        state.setInt(toAddr(0x11835e40), 0x3f800000);
        state.setInt(toAddr(0x11835e44), 0x40000000);
        var cpu = new InputCpu(state);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        for (int step = 0; !frame.isFinished() && step < 10000; step++) {
            if (run.cycleStarts().getOrDefault(frame.index(), -1L) == UPDATE_END) {
                cpu.events.writeTo(result);
                for (var reg : List.of("A0", "A5", "A11", "A10")) {
                    result.writeBytes(state.inspectConcrete(currentProgram.getRegister(reg).getAddress(), 4));
                }
                return;
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("Missing IF notch update boundary");
    }

    private static final int DNF_ADAPT = 0x11806b74, DNF_ADAPT_END = 0x11806ccc;
    // Guard the work buffer, both banks, adaptation header, delay ring, command and near data.
    private static final int[][] DNF_ADAPT_WINDOWS = {
        {0x1181fff8, 0x11825c80}, {0x11832090, 0x118320a8}, {0x11835e68, 0x11835e84}
    };

    private byte[] rxAutoNotchAdapt() throws Exception {
        var adapt = compileLeaf(DNF_ADAPT, DNF_ADAPT_END);
        var out = new ByteArrayOutputStream();
        var sha = MessageDigest.getInstance("SHA-256");
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            var state = initialState(seed, new AddressSet());
            for (var window : DNF_ADAPT_WINDOWS) {
                for (int p = window[0]; p < window[1]; p += 4) {
                    state.setInt(toAddr(p), p ^ seed ^ 0x53535353);
                }
            }
            boolean dirty = seed != 0;
            state.setShort(toAddr(0x11832098), (short)(dirty ? 0x8001 : 0));
            state.setShort(toAddr(DNF + 6), (short)(dirty ? 0x1234 : 0xabcd));
            state.setShort(toAddr(0x11835e74), (short)(dirty ? 0xffff : 0));
            state.setShort(toAddr(0x11835e76), (short)(dirty ? 0x8001 : 0));
            state.setInt(toAddr(0x11835e78), dirty ? 0x80000000 : 0x7f800001);
            state.setInt(toAddr(DNF + 0x40c), dirty ? 0x80000000 : 0x7fc12345);
            state.setInt(toAddr(DNF + 0x1228), dirty ? 0x7fc12345 : 0x80000000);
            // Repeat with the returned state, including its scratch registers. The call
            // must still perform all stores, even when the destinations already match.
            for (int pass = 0; pass < 2; pass++) {
                var cpu = new InputCpu(state);
                var library = PcodeUseropLibrary.<byte[]>nil();
                var frame = cpu.begin(Arrays.asList(adapt.code()), library.getSymbols(cpu.getLanguage()));
                int step = 0;
                while (!frame.isFinished() && step++ < 1500000) cpu.step(frame, library);
                if (!frame.isFinished() || !frame.isBranch() ||
                    state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != RETURN ||
                    state.inspectInt(currentProgram.getRegister("B3").getAddress()) != RETURN ||
                    state.inspectInt(currentProgram.getRegister("B14").getAddress()) != 0x11835d28 ||
                    state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
                    throw new IllegalStateException("Incomplete DNF adaptation reset or bad return");
                }
                cpu.events.writeTo(out);
                for (var window : DNF_ADAPT_WINDOWS) {
                    sha.update(state.inspectConcrete(toAddr(window[0]), window[1] - window[0]));
                }
                out.writeBytes(sha.digest());
            }
        }
        return out.toByteArray();
    }

    private byte[] rxAutoNotchFilter() throws Exception {
        var routine = compileLeaf(0x11806f20, 0x11807240);
        int src = 0x11826100, dst = 0x11826300, leak = 0x11835e70;
        var out = new ByteArrayOutputStream();
        var sha = MessageDigest.getInstance("SHA-256");
        for (int trial = 0; trial < 2; trial++) {
            int bank = trial == 0 ? 0x11822000 : 0x11822e1c;
            int[][] windows = {{bank - 8, bank + 0xe24}, {src - 8, dst + 384 + 8}, {leak - 8, leak + 20}};
            var writes = new AddressSet();
            var state = initialState(trial == 0 ? 0 : 0x5a5a5a5a, writes);
            initAudioFloat(state);
            for (var window : windows) {
                for (int p = window[0]; p < window[1]; p += 4) state.setInt(toAddr(p), 0x53535353);
            }
            for (int i = 0; i < 0xe1c / 4; i++) {
                float sample = (((i * 29 + 5 + trial * 11) & 127) - 64) / 128f;
                state.setInt(toAddr(bank + 4 * i), Float.floatToRawIntBits(sample));
            }
            for (int i = 0; i < 96; i++) {
                float sample = (((i * 43 + 17 + trial * 7) & 63) - 32) / 32f;
                state.setInt(toAddr(src + 4 * i), Float.floatToRawIntBits(sample));
            }
            state.setShort(toAddr(bank + 4), (short)(trial == 0 ? 255 : 128));
            state.setShort(toAddr(bank + 8), (short)(19999 + trial));
            if (trial != 0) {
                state.setInt(toAddr(bank + 0xe14), Float.floatToRawIntBits(0.875f));
                state.setInt(toAddr(bank + 0xe18), Float.floatToRawIntBits(0.0625f));
            }
            state.setInt(toAddr(leak), trial == 0 ? 0x3f7ffff8 : 0x3dcccccd);
            // Like both runner call sites, supply distinct input, bank and output addresses.
            state.setInt(currentProgram.getRegister("A4").getAddress(), bank);
            state.setInt(currentProgram.getRegister("B4").getAddress(), src);
            state.setInt(currentProgram.getRegister("A6").getAddress(), dst);
            writes.clear();
            var cpu = new InputCpu(state);
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = cpu.begin(Arrays.asList(routine.code()), library.getSymbols(cpu.getLanguage()));
            for (int step = 0; !frame.isFinished() && step < 40_000_000; step++) cpu.step(frame, library);
            var allowed = new AddressSet(toAddr(bank), toAddr(bank + 0xe1b));
            allowed.add(toAddr(dst), toAddr(dst + 383));
            if (!frame.isFinished() || !frame.isBranch() || !allowed.contains(writes) ||
                state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != RETURN ||
                state.inspectInt(currentProgram.getRegister("B14").getAddress()) != 0x11835d28 ||
                state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
                throw new IllegalStateException("Incomplete DNF sample filter, unexpected writes or bad return");
            }
            // A raw ordered access stream exceeds the checker transport limit for one call.
            for (int i = 0; i < 4; i++) out.write(cpu.events.size() >>> (8 * i));
            out.writeBytes(sha.digest(cpu.events.toByteArray()));
            for (var window : windows) {
                sha.update(state.inspectConcrete(toAddr(window[0]), window[1] - window[0]));
            }
            out.writeBytes(sha.digest());
        }
        return out.toByteArray();
    }

    private static final int DNF_RUN = 0x118072c0, DNF_SWITCH = 0x118072f4, DNF_UPDATE_RETURN = 0x118072d0;
    private static final int DNF_FILTER = 0x11806f20;
    private static final int DNF_TABLE = 0x1181ec34;
    private static final int DNF_COUNTER = 0x11835e74, DNF_FLAG = DNF_COUNTER + 2, DNF_STEP = DNF_COUNTER + 4;
    private static final int DNF_LEAK = DNF_COUNTER - 4, DNF_INDEX = DNF_COUNTER + 8;
    private static final int DNF_BANK_BYTES = 0xe1c, DNF_HEAD = 0x11823c38, DNF_RING = 0x11823c78;
    private static final int DNF_B = 0x11833030, DNF_A = 0x11833078;
    private static final int DNF_STACK = SP - 56 - 0x608, DNF_INPUT = 0x118264a0;
    private static final int DNF_FILTER_BYTES = 96 * 4;

    private record DnfRun(C6000PipelineCompiler.Result schedule, PcodeOp[] branch, int target) {}

    private DnfRun compileDnfRun(int target) throws Exception {
        var body = new AddressSet(toAddr(DNF_RUN), toAddr(0x1180779f));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(DNF_ADAPT), toAddr(DNF_UPDATE_END - 1)); // Reset and update are separate linked leaves.
        body.add(toAddr(SECTION), toAddr(0x11811be3));
        body.add(toAddr(MEMCPY), toAddr(0x11816cb7));
        var decoder = new ghidra.app.util.PseudoDisassembler(currentProgram);
        var jump = toAddr(DNF_SWITCH);
        var memory = currentProgram.getMemory();
        C6000PacketContext.prime(currentProgram, body, monitor);
        var original = decoder.disassemble(jump);
        int switchWord = memory.getInt(jump);
        if (original.getLength() != 4 || (switchWord & 1) != 0 || !original.toString().equals("BNOP.S2 B1,0x5")) {
            throw new IllegalStateException("Unexpected DNF counter branch");
        }
        var branch = original.getPcode();
        var saved = new java.util.HashMap<Address, Integer>();
        try {
            // Specialize only the indirect edge for scheduling. Check the original
            // branch against live B1 at issue, then observe the chosen landing.
            int displacement = (target - (DNF_SWITCH & ~31)) / 4;
            saved.put(jump, switchWord);
            memory.setInt(jump, (displacement << 16) | (5 << 13) | 0x122);
            var specialized = decoder.disassemble(jump);
            if (!specialized.getMnemonicString().equals("BNOP.S2") || !toAddr(target).equals(specialized.getAddress(0)) ||
                    specialized.getScalar(1).getUnsignedValue() != 5 || specialized.getLength() != original.getLength()) {
                throw new IllegalStateException("Bad DNF counter branch specialization at " + specialized);
            }
            for (int callee : new int[]{DNF_FILTER, RESTORE}) {
                var at = toAddr(callee);
                var header = at.add(28);
                saved.put(at, memory.getInt(at));
                saved.put(header, memory.getInt(header));
                memory.setInt(header, 0);
                // Execute the stock restore separately. Each filter gets supplied
                // output and a B3 return with no bank or scratch-register effects.
                memory.setInt(at, callee == RESTORE ? (5 << 13) | 0x120 :
                    (1 << 23) | (3 << 18) | (5 << 13) | 0x362);
                body.add(at, at.add(3));
            }
            C6000PacketContext.prime(currentProgram, body, monitor);
            var functions = currentProgram.getFunctionManager();
            var owner = functions.createFunction("probe_dnf_run", toAddr(DNF_RUN), body, SourceType.USER_DEFINED);
            try {
                // Other counter arms are outside the specialized graph; stock
                // callees that do run must stay inside this bounded body.
                var run = new C6000PipelineCompiler(currentProgram, owner, Set.of()).compile(monitor);
                var decoded = new AddressSet(body);
                decoded.add(toAddr(0x118077a0), toAddr(0x118077ab)); // Epilogue lookahead, not executed.
                if (!decoded.contains(run.covered())) {
                    throw new IllegalStateException("Unexpected DNF runner scope: " + run.covered().subtract(decoded));
                }
                return new DnfRun(run, branch, target);
            } finally {
                functions.removeFunction(toAddr(DNF_RUN));
            }
        } finally {
            for (var word : saved.entrySet()) memory.setInt(word.getKey(), word.getValue());
        }
    }

    private record DnfCase(int command, int cache, int counter, int flag, float step,
            float gain0, float gain1, int index, boolean clipped) {}

    private byte[] rxAutoNotchRun(C6000PipelineCompiler.Result restore) throws Exception {
        var reset = compileDnfRun(0x118074d4);
        var ramp = compileDnfRun(0x11807344);
        var gain = compileDnfRun(0x118072f8);
        var out = new ByteArrayOutputStream();
        var cases = List.of(
            new DnfCase(0, 1, 4, 1, .25f, .25f, .75f, 2047, false),
            new DnfCase(0, 0, 2, 0, .25f, .25f, .75f, 17, true),
            new DnfCase(1, 0, 3, 1, .25f, .25f, .75f, 2000, false),
            new DnfCase(0x100, 0x100, 3, 0, .25f, 1f, .75f, 0, false),
            new DnfCase(0x100, 0x100, 3, 1, .25f, 1f, .75f, 111, true),
            new DnfCase(1, 1, 2, 0, 1f, .25f, .75f, 2046, false),
            new DnfCase(1, 1, 2, 1, 1f, .25f, .75f, 952, false),
            new DnfCase(1, 1, 0, 1, .5f, .25f, .75f, 1960, false));
        for (int i = 0; i < cases.size(); i++) {
            var controls = cases.get(i);
            var run = controls.counter() == 2 ? ramp : controls.counter() == 3 && controls.command() == controls.cache() ? gain : reset;
            new DnfTrial(i, controls, out, new AddressSet()).block(run, restore);
        }
        return out.toByteArray();
    }

    private class DnfTrial extends PcodeExecutor<byte[]> {
        final BytesPcodeExecutorState ram;
        final AddressSet writes;
        final ByteArrayOutputStream out;
        final MessageDigest sha = MessageDigest.getInstance("SHA-256");
        final int input, guard;

        DnfTrial(int trial, DnfCase controls, ByteArrayOutputStream out, AddressSet writes) throws Exception {
            this(trial, controls, out, writes, initialState((trial & 1) == 0 ? 0 : 0x5a5a5a5a, writes));
        }

        private DnfTrial(int trial, DnfCase c, ByteArrayOutputStream out, AddressSet writes,
                BytesPcodeExecutorState ram) throws Exception {
            super(ram, Reason.EXECUTE_READ);
            this.ram = ram;
            this.out = out;
            this.writes = writes;
            input = DNF_INPUT + (trial & 1) * 0x600;
            guard = (trial & 1) == 0 ? 0x53535353 : 0x27272727;
            initAudioFloat(ram);
            fill(input - 8, 208, guard);
            fill(DNF - 8, DNF_RING + 8192 + 8 - (DNF - 8), guard);
            fill(DNF_COMMAND - 4, 12, guard);
            fill(DNF_LEAK - 4, 24, guard);
            fill(DNF_B - 4, 128, guard);
            fill(DNF_HEAD, 64, c.counter() == 0 || (c.command() != 0 && c.command() != c.cache()) ? guard : 0);
            fill(DNF_B, 120, 0);
            for (int i = 0; i < 6; i++) put(DNF_B + 12 * i, (i & 1) == 0 ? .5f : .25f);
            for (int i = 0; i < 48; i++) {
                float x = ((11 * i + trial) & 15) / 32f;
                if (c.clipped() && (i & 7) == 3) x = trial == 1 ? -1.25f : -0.25f;
                if (c.clipped() && (i & 7) == 6) x = 1.25f;
                put(input + 4 * i, x);
            }
            ram.setShort(toAddr(DNF_COMMAND), (short)c.command());
            ram.setShort(toAddr(DNF_COMPARE), (short)c.cache());
            ram.setShort(toAddr(DNF_COUNTER), (short)c.counter());
            ram.setShort(toAddr(DNF_FLAG), (short)c.flag());
            put(DNF_STEP, c.step());
            put(DNF + 0xe14, c.gain0());
            put(DNF + DNF_BANK_BYTES + 0xe14, c.gain1());
            ram.setInt(toAddr(DNF_INDEX), c.index());
            for (int i = 0; i < 4; i++) {
                var slot = toAddr(DNF_TABLE + 4 * i);
                int value = currentProgram.getMemory().getInt(slot);
                if (value != new int[]{0x118074d4, 0x118073ac, 0x11807344, 0x118072f8}[i]) {
                    throw new IllegalStateException("Unexpected DNF counter table");
                }
                ram.setInt(slot, value);
            }
            ram.setInt(reg("A4"), input);
            writes.clear();
        }

        void fill(int at, int bytes, int word) {
            for (int p = at; p < at + bytes; p += 4) ram.setInt(toAddr(p), word);
        }
        void put(int at, float value) { ram.setInt(toAddr(at), Float.floatToRawIntBits(value)); }
        Address reg(String name) { return currentProgram.getRegister(name).getAddress(); }
        int get(String name) { return ram.inspectInt(reg(name)); }
        int half(int at) { return Short.toUnsignedInt(ram.inspectShort(toAddr(at))); }
        int data(int at) { return ram.inspectInt(toAddr(at)); }
        void words(int... words) {
            for (int word : words) for (int i = 0; i < 4; i++) out.write(word >>> (8 * i));
        }
        void snapshot(int at, int size) { sha.update(ram.inspectConcrete(toAddr(at), size)); }
        void digest() { out.writeBytes(sha.digest()); }

        void block(DnfRun run, C6000PipelineCompiler.Result restore) throws Exception {
            var schedule = run.schedule();
            var library = PcodeUseropLibrary.<byte[]>nil();
            var symbols = library.getSymbols(getLanguage());
            var frame = begin(Arrays.asList(schedule.code()), symbols);
            int switchCycles = 0, target = 0, sections = 0, filters = 0, copies = 0, resetDelay = 0;
            boolean updaterEntered = false, updaterReturned = false, resetEntered = false;
            int a13 = get("A13"), b10 = get("B10"), b14 = get("B14");
            words(DNF_RUN, get("A4"), get("B3"), get("B15"));
            for (int i = 0; !frame.isFinished() && i < 4_000_000; i++) {
                int pc = schedule.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == SAVE) {
                    words(pc, get("A3"), get("B3"), get("B15"));
                } else if (pc == DNF_UPDATE) {
                    // The adjacent reset's final branch has five delay cycles
                    // labeled with the updater's entry PC; none issues it.
                    if (!updaterEntered) {
                        updaterEntered = true;
                        words(pc, get("B3"), get("B15"));
                    } else if (!resetEntered || ++resetDelay > 5) {
                        throw new IllegalStateException("Repeated DNF updater");
                    }
                } else if (pc == DNF_ADAPT) {
                    if (target != 0x118074d4 || resetEntered) throw new IllegalStateException("Unexpected DNF reset");
                    resetEntered = true;
                    words(pc, get("B3"), get("B15"));
                } else if (pc == DNF_UPDATE_RETURN && updaterEntered && !updaterReturned) {
                    // The CALLP delay cycles have this PC too, before entry.
                    updaterReturned = true;
                    words(pc, half(DNF_COMPARE), half(DNF_COUNTER), half(DNF_FLAG), data(DNF_STEP));
                } else if (pc == DNF_SWITCH && ++switchCycles == 6) {
                    var transfer = begin(Arrays.asList(run.branch()), symbols);
                    for (int j = 0; !transfer.isFinished() && j < 10; j++) step(transfer, library);
                    target = ram.inspectInt(getLanguage().getProgramCounter().getAddress());
                    if (!transfer.isBranch() || target != run.target()) throw new IllegalStateException("Unexpected DNF switch target");
                    words(pc, target);
                } else if (pc == 0x118074d0 && target == 0) {
                    target = pc;
                    words(pc, target);
                } else if (pc == SECTION) {
                    if (++sections == 1) words(half(DNF_COUNTER), half(DNF_FLAG), data(DNF_STEP), data(DNF_LEAK));
                    words(pc, get("B3"), get("B15"), get("A4"), get("B4"), get("A6"), get("B6"), get("A8"), get("B8"));
                } else if (pc == MEMCPY) {
                    copies++;
                    words(pc, get("B3"), get("B15"), get("A4"), get("B4"), get("A6"));
                } else if (pc == DNF_FILTER) {
                    int src = get("B4"), dst = get("A6");
                    words(pc, get("B3"), get("B15"), get("A4"), src, dst);
                    int block = DNF_STACK + 8;
                    if (filters > 1 || src != block + 2 * filters * DNF_FILTER_BYTES ||
                            dst != block + (1 + 2 * filters) * DNF_FILTER_BYTES) {
                        throw new IllegalStateException("Unexpected DNF filter buffers");
                    }
                    snapshot(src, DNF_FILTER_BYTES);
                    digest();
                    for (int j = 0; j < 96; j++) put(dst + 4 * j, filters == 0 ? (j + 1) / 128f : (j - 33) / 256f);
                    filters++;
                } else if (pc >= 0x118077a0 && pc <= 0x118077ab) {
                    throw new IllegalStateException("DNF runner issued past epilogue");
                } else if (pc == RESTORE) {
                    if (!updaterReturned || (resetEntered && resetDelay != 5) || target == 0 ||
                            sections != 6 || copies != 1 || filters != 2 || get("B15") != SP - 56) {
                        throw new IllegalStateException("Incomplete DNF runner");
                    }
                    words(pc, get("A3"), get("B15"));
                    runRoutine(restore, ram, this, 0);
                    if (get("A13") != a13 || get("B10") != b10 || get("B14") != b14) {
                        throw new IllegalStateException("DNF restore changed saved registers");
                    }
                    words(ram.inspectInt(getLanguage().getProgramCounter().getAddress()), get("B3"), get("B15"));
                    finish();
                    return;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing DNF runner return");
        }

        void finish() {
            var allowed = new AddressSet(toAddr(DNF_STACK), toAddr(SP + 3));
            allowed.add(toAddr(DNF), toAddr(DNF_RING + 8191));
            allowed.add(toAddr(DNF_LEAK), toAddr(DNF_INDEX + 3));
            allowed.add(toAddr(input), toAddr(input + 191));
            if (!allowed.contains(writes)) throw new IllegalStateException("Unexpected DNF runner write");
            long written = 0;
            for (int i = 0; i < 48; i++) {
                var lo = toAddr(input + 4 * i);
                var hi = lo.add(3);
                if (writes.intersects(lo, hi)) {
                    if (!writes.contains(lo, hi)) throw new IllegalStateException("Partial DNF sample write");
                    written |= 1L << i;
                }
            }
            words((int)written, (int)(written >>> 32));
            snapshot(input - 8, 208);
            digest();
            snapshot(DNF - 8, DNF_RING + 8192 + 8 - (DNF - 8));
            digest();
            snapshot(DNF_COMMAND - 4, 12);
            snapshot(DNF_LEAK - 4, 24);
            snapshot(DNF_B - 4, 128);
            digest();
        }
    }

    private void executeNotches(ByteArrayOutputStream result) throws Exception {
        var automatic = compileInitializer(0x11807240, 0x118072c0);
        var af = compileInitializer(0x1180ca2c, 0x1180ca8c);
        var body = new AddressSet(toAddr(0x1180b694), toAddr(0x1180b837));
        body.add(toAddr(MEMSET), toAddr(0x1181684f));
        var manual = compileDispatch(0x1180b694, body, Set.of(NOTCH_UPDATE));
        var update = compileNotchUpdate();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            notchReset(automatic, seed, DNF, 0x1c78, 0x11835e74, 9, 0xffff, -17, result);
            notchReset(af, seed, AF_NOTCH, 0xe8, 0x11835ea0, 9, 0xffff, -17, result);
            for (int mode : new int[]{0, 9}) {
                for (int shift : new int[]{0, -17}) {
                    for (int notch : new int[]{0, 0x8000, 2, 0x1002, 0x7fff, 0x8001, 0xffff}) {
                        notchReset(manual, seed, IF_NOTCH, 0x1d0, IF_INDEX, mode, notch, shift, result);
                    }
                }
            }
            for (int bank = 0; bank < 2; bank++) {
                for (int mode = 0; mode < 10; mode++) {
                    for (int shift : new int[]{-17, 0, 23}) {
                        for (int notch : new int[]{0, 1, 319, 320, 321, 0xfff, 0x1000, 0x1141, 0x8001, 0xffff}) {
                            notchUpdate(update, seed, bank, mode, notch, shift, result);
                        }
                    }
                }
            }
        }
    }

    private static final int DNF_UPDATE = 0x11806ccc, DNF_UPDATE_END = 0x11806e44;
    private static final int DNF_COMMAND = 0x11832098, DNF_COMPARE = DNF + 6;
    // Work buffer, both banks, adaptation header and delay ring; command and near-data guards.
    private static final int[][] DNF_UPDATE_WINDOWS = {
        {0x1181fff8, 0x11825c80}, {0x11832090, 0x118320a8}, {0x11835e68, 0x11835e84}
    };

    private byte[] rxAutoNotchUpdate() throws Exception {
        var update = compileLeaf(DNF_UPDATE, DNF_UPDATE_END);
        var out = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            autoNotchSequence(update, out, seed, 0,
                0, 1, 1, 0x0101, 0x240c, 0x8000, 0, 0, 0x240c, 0x240c, 0xffff, 0);
            autoNotchSequence(update, out, seed, 0x1234, 0x1234, 0);
            autoNotchSequence(update, out, seed, 0x8000, 0x8000);
        }
        return out.toByteArray();
    }

    private void autoNotchSequence(C6000PipelineCompiler.Result update, ByteArrayOutputStream out,
            int seed, int initialCompare, int... commands) throws Exception {
        var state = initialState(seed, new AddressSet());
        for (var window : DNF_UPDATE_WINDOWS) {
            for (int p = window[0]; p < window[1]; p += 4) {
                state.setInt(toAddr(p), p ^ seed ^ 0x53535353);
            }
        }
        state.setShort(toAddr(DNF_COMPARE), (short)initialCompare);
        var sha = MessageDigest.getInstance("SHA-256");
        for (int i = 0; i < commands.length; i++) {
            state.setShort(toAddr(DNF_COMMAND), (short)commands[i]);
            // Inject live state between calls without executing adaptation or a sample path.
            int stamp = 0xa5a55010 + i;
            for (int at : new int[]{DNF + 12, DNF + 0xe28, 0x11823c38, 0x11835e74}) {
                state.setInt(toAddr(at), stamp);
            }
            var cpu = new InputCpu(state);
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = cpu.begin(Arrays.asList(update.code()), library.getSymbols(cpu.getLanguage()));
            // The complete software-loop schedule exceeds runRoutine's leaf budget.
            for (int step = 0; !frame.isFinished() && step < 1500000; step++) cpu.step(frame, library);
            if (!frame.isFinished()) {
                throw new IllegalStateException("DNF update operation budget exceeded at sequence index " + i +
                    " (" + cpu.events.size() + " access bytes)");
            }
            if (!frame.isBranch() ||
                state.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress()) != RETURN ||
                state.inspectInt(currentProgram.getRegister("B3").getAddress()) != RETURN ||
                state.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
                throw new IllegalStateException("Unexpected DNF update return");
            }
            cpu.events.writeTo(out);
            for (var window : DNF_UPDATE_WINDOWS) {
                sha.update(state.inspectConcrete(toAddr(window[0]), window[1] - window[0]));
            }
            out.writeBytes(sha.digest());
        }
    }

    private static final int IF_NOTCH_RUN = 0x1180b28c, IF_NOTCH_END = 0x1180b694;
    private static final int IF_NOTCH_MPY = 0x1180b2ac, IF_NOTCH_DECODE_END = 0x1180b6a4;
    private static final int IF_NOTCH_FRAME = SP - 56 - 520, IF_NOTCH_BANK_BYTES = 232;
    private static final int IF_NOTCH_COUNT = IF_INDEX + 4, IF_NOTCH_GAIN = IF_INDEX + 8;
    private static final int IF_NOTCH_SAMPLES = 128;
    private static final int[] IF_NOTCH_HISTORY = {0x64, 0x6c, 0x74, 0xa4, 0xac, 0xb4};

    private record IfNotchCase(int mode, int command, int bank, boolean currentReady, boolean previousReady,
            int count, float gain, int seed, int blocks) {}

    private record IfNotchRun(C6000PipelineCompiler.Result schedule, PcodeOp[] bankOffset) {}

    private IfNotchRun compileIfNotchRun() throws Exception {
        var body = new AddressSet(toAddr(IF_NOTCH_RUN), toAddr(IF_NOTCH_END - 1));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(SECTION), toAddr(0x11811be3));
        var lookahead = new AddressSet(toAddr(IF_NOTCH_END), toAddr(IF_NOTCH_DECODE_END - 1));
        C6000PacketContext.prime(currentProgram, body, monitor);
        var at = toAddr(IF_NOTCH_MPY);
        var op = new ghidra.app.util.PseudoDisassembler(currentProgram).disassemble(at);
        var memory = currentProgram.getMemory();
        int saved = memory.getInt(at);
        if (op.getLength() != 4 || (saved & 1) != 0 || !op.toString().equals("MPY32.M2 B0,B1,B0")) {
            throw new IllegalStateException("Unexpected IF notch bank multiply");
        }
        var arithmetic = op.getPcode();
        try {
            // As in the stream probe, issue the original SLEIGH arithmetic separately:
            // the packet compiler does not schedule MPY32. No latency claim.
            memory.setInt(at, 0);
            // The update substitute must never issue. Keep the sections inline so their
            // delayed stores retire into the caller schedule.
            return new IfNotchRun(compileToRestore(IF_NOTCH_RUN, body, Set.of(NOTCH_UPDATE), lookahead), arithmetic);
        } finally {
            memory.setInt(at, saved);
        }
    }

    private byte[] rxManualNotch(C6000PipelineCompiler.Result restore) throws Exception {
        var run = compileIfNotchRun();
        var out = new ByteArrayOutputStream();
        int seeded = 0x5a5a5a5a;
        for (var controls : List.of(
                new IfNotchCase(5, 0x1003, 1, true, true, 2879, .5f, seeded, 1),
                new IfNotchCase(0, 0, 0, true, true, 0, 0, 0, 1),
                new IfNotchCase(9, 0x8000, 1, true, true, 2880, .5f, seeded, 1),
                new IfNotchCase(4, 5, 0, false, false, 2880, .5f, seeded, 1),
                new IfNotchCase(2, 7, 0, true, true, 2880, 1, 0, 2),
                new IfNotchCase(8, 9, 1, false, true, 2880, .25f, seeded, 1),
                new IfNotchCase(9, 0x1003, 1, true, true, 2848, .25f, seeded, 2),
                new IfNotchCase(6, 3, 0, true, true, 2880, 0x1.ffep-1f, seeded, 2))) {
            var trial = new IfNotchTrial(controls, new AddressSet(), out);
            for (int block = 0; block < controls.blocks(); block++) trial.block(run, restore, block != 0);
        }
        return out.toByteArray();
    }

    private class IfNotchTrial extends PcodeExecutor<byte[]> {
        final BytesPcodeExecutorState ram;
        final AddressSet writes;
        final ByteArrayOutputStream out;
        final IfNotchCase controls;
        final int samples;
        final int[][] snapshots;

        IfNotchTrial(IfNotchCase controls, AddressSet writes, ByteArrayOutputStream out) {
            this(controls, writes, out, initialState(controls.seed(), writes));
        }

        private IfNotchTrial(IfNotchCase controls, AddressSet writes, ByteArrayOutputStream out,
                BytesPcodeExecutorState ram) {
            super(ram, Reason.EXECUTE_READ);
            this.ram = ram;
            this.writes = writes;
            this.out = out;
            this.controls = controls;
            samples = controls.seed() == 0 ? 0x118264a0 : 0x11826aa0;
            snapshots = new int[][]{{samples - 8, 144}, {IF_NOTCH - 8, 480}, {IF_INDEX - 4, 24},
                {0x1183206c, 40}, {IF_NOTCH_FRAME - 8, 8}, {SP + 4, 8}};
            for (var area : snapshots) {
                var guard = new byte[area[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | (controls.seed() ^ (area[0] + i)));
                ram.setVar(toAddr(area[0]), area[1], false, guard);
            }
            int shift = controls.seed() == 0 ? 0 : -17;
            notchRegisters(ram, controls.mode(), controls.command(), shift);
            half(IF_INDEX, controls.bank());
            ram.setInt(toAddr(IF_NOTCH_COUNT), controls.count());
            put(IF_NOTCH_GAIN, controls.gain());
            for (int bank = 0; bank < 2; bank++) {
                int base = IF_NOTCH + IF_NOTCH_BANK_BYTES * bank;
                boolean current = bank == controls.bank();
                boolean prepared = (controls.command() & 0xfff) != 0 && controls.mode() != 5;
                boolean ready = current ? controls.currentReady() : controls.previousReady();
                int readyFlag = bank == 0 ? 2 : 0x8001;
                half(base, current ? shift : 27);
                half(base + 2, current ? (prepared ? controls.command() : 0x123) : 0);
                half(base + 8, current ? controls.mode() : 1);
                half(base + 0xe4, ready ? readyFlag : 0);
                put(base + 0x24, bank == 0 ? .5f : .75f);
                put(base + 0x28, bank == 0 ? .125f : -.0625f);
                put(base + 0x2c, bank == 0 ? -.0625f : .03125f);
                put(base + 0x48, bank == 0 ? -.125f : .0625f);
                put(base + 0x4c, bank == 0 ? .0625f : -.03125f);
                for (int j = 0; j < IF_NOTCH_HISTORY.length; j++) {
                    int at = base + IF_NOTCH_HISTORY[j];
                    put(at, controls.seed() == 0 ? 0 : (1 + j + 8 * bank) / 512f);
                    put(at + 4, controls.seed() == 0 ? 0 : -(3 + j + 8 * bank) / 1024f);
                }
            }
        }

        void half(int at, int value) { ram.setShort(toAddr(at), (short)value); }
        void put(int at, float value) { ram.setInt(toAddr(at), Float.floatToRawIntBits(value)); }
        Address reg(String name) { return currentProgram.getRegister(name).getAddress(); }
        int get(String name) { return ram.inspectInt(reg(name)); }

        void word(int value) { for (int i = 0; i < 4; i++) out.write(value >>> (8 * i)); }

        void boundary(int pc, String... registers) {
            word(pc);
            out.write(0);
            for (String name : registers) word(get(name));
        }

        int recordWrites(int at, int size, AddressSet accounted, int bit) {
            var start = toAddr(at);
            var end = start.add(size - 1);
            if (!writes.intersects(start, end)) return 0;
            if (!writes.contains(start, end)) throw new IllegalStateException("Partial IF notch write window");
            accounted.add(start, end);
            return 1 << bit;
        }

        void finish() throws Exception {
            boundary(RETURN, DEMOD_SAVED);
            word(get("B15"));
            var accounted = new AddressSet(toAddr(IF_NOTCH_FRAME), toAddr(SP + 3));
            int mask = recordWrites(samples, IF_NOTCH_SAMPLES, accounted, 0);
            for (int b = 0; b < 2; b++) {
                int base = IF_NOTCH + b * IF_NOTCH_BANK_BYTES;
                mask |= recordWrites(base + 2, 2, accounted, 1 + b);
                for (int j = 0; j < IF_NOTCH_HISTORY.length; j++) {
                    mask |= recordWrites(base + IF_NOTCH_HISTORY[j], 8, accounted, 3 + 6 * b + j);
                }
            }
            mask |= recordWrites(IF_NOTCH_COUNT, 4, accounted, 15);
            mask |= recordWrites(IF_NOTCH_GAIN, 4, accounted, 16);
            if (!accounted.contains(writes)) throw new IllegalStateException("Unexpected IF notch write");
            word(mask);
            for (var area : snapshots) out.writeBytes(ram.inspectConcrete(toAddr(area[0]), area[1]));
            for (int b = 0; b < 2; b++) {
                if ((mask & (0x3f << (3 + 6 * b))) != 0) {
                    int result = IF_NOTCH_FRAME + (b == controls.bank() ? 0x108 : 0x188);
                    out.writeBytes(ram.inspectConcrete(toAddr(result), IF_NOTCH_SAMPLES));
                }
            }
        }

        void block(IfNotchRun run, C6000PipelineCompiler.Result restore, boolean silent) throws Exception {
            initAudioFloat(initializeRegisters(controls.seed(), ram));
            ram.setInt(reg("A4"), samples);
            int[] raw = {0x80000000, 0x7fc12345, 1, 0x3f800001};
            for (int i = 0; i < 32; i++) {
                if (controls.mode() == 5 || (controls.command() & 0xfff) == 0 ||
                    (!controls.currentReady() && !controls.previousReady())) {
                    ram.setInt(toAddr(samples + 4 * i), raw[i % raw.length]);
                } else {
                    float x = controls.seed() != 0 ? ((17 * i + 3) % 67 - 33) / 83f :
                        i == 0 ? 1 : i == 30 ? -.5f : i == 31 ? .25f : 0;
                    put(samples + 4 * i, silent ? 0 : x);
                }
            }
            writes.clear();
            boundary(IF_NOTCH_RUN, "B3", "B15", "A4");
            var library = PcodeUseropLibrary.<byte[]>nil();
            var schedule = run.schedule();
            var frame = begin(Arrays.asList(schedule.code()), library.getSymbols(getLanguage()));
            int calls = 0, resume = 0, idle = 0, products = 0;
            for (int i = 0; !frame.isFinished() && i < 4000000; i++) {
                int pc = schedule.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == NOTCH_UPDATE) throw new IllegalStateException("IF notch trial requested coefficient generation");
                if (pc == IF_NOTCH_MPY) {
                    if (++products != 1 || get("B0") != IF_NOTCH_BANK_BYTES || get("B1") != controls.bank()) {
                        throw new IllegalStateException("Unexpected IF notch multiply inputs");
                    }
                    var multiply = begin(Arrays.asList(run.bankOffset()), library.getSymbols(getLanguage()));
                    for (int j = 0; !multiply.isFinished() && j < 100; j++) step(multiply, library);
                    if (!multiply.isFinished() || multiply.isBranch() || get("B0") != IF_NOTCH_BANK_BYTES * controls.bank()) {
                        throw new IllegalStateException("Bad IF notch bank offset");
                    }
                }
                if (resume != 0 && pc == resume) {
                    resume = 0;
                } else if (pc == SECTION && resume == 0) {
                    if (++calls > 12 || get("B8") != 32) throw new IllegalStateException("Unexpected IF notch section");
                    boundary(pc, "B3", "B15", "A4", "B4", "A6", "B6", "A8", "B8");
                    out.writeBytes(ram.inspectConcrete(toAddr(get("A4")), IF_NOTCH_SAMPLES));
                    resume = get("B3");
                } else if (pc >= IF_NOTCH_END && pc < IF_NOTCH_DECODE_END) {
                    if (pc != IF_NOTCH_END || ++idle > 5) throw new IllegalStateException("Past IF notch epilogue");
                } else if (pc == RESTORE) {
                    if (products != 1 || resume != 0 || idle != 5 || get("A3") != IF_NOTCH_END || get("B15") != SP - 56) {
                        throw new IllegalStateException("Incomplete IF notch epilogue");
                    }
                    runRoutine(restore, ram, this, 0);
                    finish();
                    return;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing IF notch return");
        }
    }

    private static final int IF_STATE = 0x1182db8c, SSB_BUILD = 0x118024d0, IF_STAGE_LOAD = 0x11802320;

    private byte[] rxIfWidths() throws Exception {
        var out = new ByteArrayOutputStream();
        record Selector(int entry, int end, int command, int mode, int lastIndex, int helper) {}
        for (var path : List.of(
                new Selector(0x11802698, 0x11802718, 0x33, 0, 20, SSB_BUILD),
                new Selector(0x11802718, 0x11802798, 0x32, 1, 20, SSB_BUILD),
                new Selector(0x11802798, 0x118028a0, 0x38, 6, 1, IF_STAGE_LOAD),
                new Selector(0x11802c68, 0x11802f04, 0x37, 5, 3, 0))) {
            var body = new AddressSet(toAddr(path.entry()), toAddr(path.end() - 1));
            var run = path.helper() == 0 ? compileLeaf(path.entry(), body) :
                compileDispatch(path.entry(), body, Set.of(path.helper()), new AddressSet(), true);
            for (int seed : new int[]{0, 0x5a5a5a5a}) {
                for (int width = 0; width <= path.lastIndex() + 1; width++) {
                    rxIfWidth(run, out, seed, IF_STATE, path.command(), path.mode(), width, 999, -1);
                }
                for (int width : new int[]{256, 999, 0x7fff, 0x8000, 0xffff}) {
                    rxIfWidth(run, out, seed, IF_STATE, path.command(), path.mode(), width, 999, -1);
                }
                // Vary the slot independently of the selector, including a relocated A4.
                int base = seed == 0 ? IF_STATE : IF_STATE + 0x1000;
                for (int mode = 0; mode < 10; mode++) {
                    for (int old : new int[]{1, 999}) {
                        rxIfWidth(run, out, seed, base, path.command(), mode, 1, old, -1);
                    }
                }
                if (path.command() == 0x37) {
                    for (int width : new int[]{0, 2}) {
                        for (int mask = 0; mask < 4; mask++) {
                            rxIfWidth(run, out, seed, base, path.command(), path.mode(), width, 999, mask);
                        }
                    }
                }
            }
        }
        return out.toByteArray();
    }

    private void rxIfWidth(C6000PipelineCompiler.Result run, ByteArrayOutputStream out, int seed,
            int base, int command, int mode, int width, int old, int matches) throws Exception {
        var ram = initialState(seed, new AddressSet());
        initAudioFloat(ram);
        ram.setInt(currentProgram.getRegister("A4").getAddress(), base);
        // At the stock base the next window already covers the trailing guard.
        int[][] windows = {{base - 4, base + (base == IF_STATE ? 2016 : 2020)}, {0x1182e36c, 0x1182e4f4},
            {0x1183206c, 0x11832080}, {0x11835df0, 0x11835e0c}};
        for (var window : windows) {
            byte[] guard = new byte[window[1] - window[0]];
            for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | (seed ^ (window[0] + i)));
            ram.setVar(toAddr(window[0]), guard.length, false, guard);
        }
        // The last FM pointer also guards the ordinary state block on the left.
        loadCoefficients(ram, 0x1182db80, 12, 0x118194b8);
        if (command == 0x33) loadCoefficients(ram, 0x1182d038, 84, 0x11818850);
        if (command == 0x32) loadCoefficients(ram, 0x1182cfe0, 84, 0x118187f0);
        if (command == 0x38) {
            loadCoefficients(ram, 0x1182db68, 6, 0x11819490);
            loadCoefficients(ram, 0x1182db70, 12, 0x118194a0);
        }
        if (command == 0x37) {
            loadCoefficients(ram, 0x1182da08, 8, 0x118192e8);
            loadCoefficients(ram, 0x1182da10, 16, 0x118192f8);
            loadCoefficients(ram, 0x1182da20, 16, 0x11819310);
            loadCoefficients(ram, 0x1182d6a0, 104, 0x11818f40);
            loadCoefficients(ram, 0x1182d7c8, 68, 0x11819078);
            loadCoefficients(ram, 0x1182d888, 68, 0x11819148);
            loadCoefficients(ram, 0x1182d948, 68, 0x11819218);
            if (matches >= 0) {
                for (int bank = 0; bank < 2; bank++) {
                    // Hold the old count at 15, even on a pointer hit for the 24-section row.
                    int previous = (matches & (1 << bank)) == 0 ? 1 : width;
                    int descriptor = base + 36 + 988 * bank;
                    ram.setShort(toAddr(descriptor), (short)15);
                    ram.setInt(toAddr(descriptor + 8), ram.inspectInt(toAddr(0x1182da10 + 4 * previous)));
                }
            }
        }
        ram.setShort(toAddr(BANK + 2 * command), (short)width);
        ram.setShort(toAddr(base), (short)mode);
        var slot = toAddr(base + 2 + 2 * mode);
        ram.setShort(slot, (short)old);
        out.writeBytes(ram.inspectConcrete(slot, 2)); // Distinguish hit/miss even when overwritten identically.
        var cpu = new InputCpu(ram);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        for (int step = 0; !frame.isFinished() && step < 100000; step++) {
            long pc = run.cycleStarts().getOrDefault(frame.index(), -1L);
            if (pc == SSB_BUILD || pc == IF_STAGE_LOAD) {
                // Record the real transfer before the return substitute. No supplied result.
                for (int i = 0; i < 4; i++) cpu.events.write((int)pc >>> (8 * i));
                for (String name : List.of("B3", "B15", "A4", "B4")) {
                    cpu.events.writeBytes(ram.inspectConcrete(currentProgram.getRegister(name).getAddress(), 4));
                }
                if (pc == IF_STAGE_LOAD) {
                    cpu.events.writeBytes(ram.inspectConcrete(currentProgram.getRegister("A6").getAddress(), 4));
                }
            }
            if (pc == C6000PipelineCompiler.POST_RETURN_IDLE_PC) cpu.events.write(0);
            cpu.step(frame, library);
        }
        if (!frame.isBranch() || ram.inspectInt(cpu.getLanguage().getProgramCounter().getAddress()) != RETURN ||
                ram.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
            throw new IllegalStateException("Bad RX IF width return");
        }
        cpu.events.writeTo(out);
        for (var window : windows) out.writeBytes(ram.inspectConcrete(toAddr(window[0]), window[1] - window[0]));
    }

    private byte[] rxIfStages() throws Exception {
        var out = new ByteArrayOutputStream();
        var load = compileLeaf(IF_STAGE_LOAD, SSB_BUILD);
        // Keep pending writes in flight through the real call and return.
        var body = new AddressSet(toAddr(IF_STAGE_LOAD), toAddr(0x11802697));
        var build = compileLeaf(SSB_BUILD, body);
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int layout = 0; layout < 4; layout++) {
                for (int mask = 0; mask < 4; mask++) {
                    var trial = new IfStageTrial(seed);
                    trial.descriptors(layout, mask);
                    trial.execute(load, out);
                }
            }
            for (int mode : new int[]{0, 1}) {
                for (int width = 0; width <= 20; width++) {
                    var trial = new IfStageTrial(seed);
                    trial.controls(mode, width, width, mode, 0, 0);
                    trial.execute(build, out);
                }
                for (int shift : new int[]{1, -1, 32767, -32768}) {
                    var trial = new IfStageTrial(seed);
                    trial.controls(mode, 20, 0, 1 - mode, shift, 0);
                    trial.execute(build, out);
                }
                for (int mask = 0; mask < 4; mask++) {
                    var trial = new IfStageTrial(seed);
                    trial.controls(mode, 3, 19, 1 - mode, -7, mask);
                    trial.execute(build, out);
                }
            }
        }
        return out.toByteArray();
    }

    private class IfStageTrial extends InputCpu {
        final BytesPcodeExecutorState ram;
        final int base;
        final int[][] windows;

        IfStageTrial(int seed) throws Exception {
            this(seed, initialState(seed, new AddressSet()));
        }

        IfStageTrial(int seed, BytesPcodeExecutorState ram) throws Exception {
            super(ram);
            this.ram = ram;
            initAudioFloat(ram);
            base = IF_STATE + (seed == 0 ? 0 : 4096);
            ram.setInt(currentProgram.getRegister("A4").getAddress(), base);
            windows = new int[][]{{base - 4, 2024}, {0x1182e36c, 392}, {0x1183208c, 8}, {0x11835df0, 28}};
            for (var window : windows) {
                var guard = new byte[window[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | (seed ^ (window[0] + i)));
                ram.setVar(toAddr(window[0]), guard.length, false, guard);
            }
            loadCoefficients(ram, 0x1182d448, 56, 0x11818cb8);
            loadCoefficients(ram, 0x1182d608, 56, 0x11818e98);
        }

        void descriptors(int layout, int mask) throws Exception {
            loadCoefficients(ram, 0x1182da30, 36, 0x11819328);
            loadCoefficients(ram, 0x1182da90, 36, 0x11819398);
            // First two layouts supply FM-like descriptors. Mix counts and poison
            // B4/A6 in the others to distinguish arguments from incidental registers.
            boolean fm = layout < 2;
            ram.setInt(currentProgram.getRegister("B4").getAddress(), fm ? base + 1024 : 0);
            ram.setInt(currentProgram.getRegister("A6").getAddress(), fm ? 0x1182db70 : -1);
            for (int i = 0; i < 2; i++) {
                int bank = base + 36 + i * 988;
                int count = fm ? 7 : (i == layout - 2 ? 1 : 12);
                int src = fm ? (layout == 0 ? 0x1182da30 : 0x1182da90) :
                    (i == 0 ? 0x1182d448 : 0x1182d608);
                ram.setShort(toAddr(bank), (short)count);
                ram.setInt(toAddr(bank + 4), src);
                if ((mask & (1 << i)) != 0) ram.setInt(toAddr(bank + 8), src);
                if (fm) ram.setInt(toAddr(bank + 12), layout == 0 ? 0x1182da58 : 0x1182dab8);
            }
        }

        void controls(int mode, int width, int cached, int offsets, int shift, int mask) throws Exception {
            loadCoefficients(ram, 0x1182d090, 84, 0x118188b0);
            loadCoefficients(ram, 0x1182d0e8, 84, 0x11818910);
            loadCoefficients(ram, 0x1182d218, 84, 0x11818a60);
            loadCoefficients(ram, 0x1182d270, 84, 0x11818ac0);
            ram.setInt(currentProgram.getRegister("B4").getAddress(), width);
            ram.setShort(toAddr(base), (short)mode);
            ram.setShort(toAddr(base + 2 + 2 * mode), (short)cached);
            ram.setInt(toAddr(0x11835df8), offsets == 0 ? 0x1182d270 : 0x1182d218);
            ram.setShort(toAddr(0x1183208e), (short)shift);
            if ((mask & 1) != 0) ram.setInt(toAddr(base + 44), 0x1182d448);
            if ((mask & 2) != 0) ram.setInt(toAddr(base + 1032), 0x1182d608);
        }

        void execute(C6000PipelineCompiler.Result run, ByteArrayOutputStream out) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            for (int i = 0; !frame.isFinished() && i < 100000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                // The loader's return delay also maps to SSB_BUILD. Observe
                // the actual loader entry, not those adjacent delay cycles.
                if (pc == IF_STAGE_LOAD) {
                    for (int j = 0; j < 4; j++) events.write(pc >>> (8 * j));
                    events.write(0);
                    for (String reg : List.of("B3", "B15", "A4", "B4", "A6")) {
                        events.writeBytes(ram.inspectConcrete(currentProgram.getRegister(reg).getAddress(), 4));
                    }
                }
                if (pc == C6000PipelineCompiler.POST_RETURN_IDLE_PC) events.write(0);
                step(frame, library);
            }
            if (!frame.isBranch() || ram.inspectInt(getLanguage().getProgramCounter().getAddress()) != RETURN ||
                    ram.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP) {
                throw new IllegalStateException("Bad RX IF stage return");
            }
            events.writeTo(out);
            for (var window : windows) out.writeBytes(ram.inspectConcrete(toAddr(window[0]), window[1]));
        }
    }

    private static final int CW_DATA_BUILD = 0x118028a0, IF_APPLY = 0x118032d8;

    private static final int IF_CASCADE = 0x11802fa8, IF_LOCAL = SP - 320;
    private static final int IF_INPUT = 0x11830000, IF_OUTPUT = 0x11830100;
    private static final int[] IF_DEN = {0x11830400, 0x11830500};

    private C6000PipelineCompiler.Result compileIfCascade() throws Exception {
        var body = new AddressSet(toAddr(IF_CASCADE), toAddr(IF_APPLY - 1));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(SECTION), toAddr(0x11811be3));
        // Only decode the adjacent caller for the final CALLP delay, never enter it.
        var lookahead = new AddressSet(toAddr(IF_APPLY), toAddr(0x118032f7));
        return compileToRestore(IF_CASCADE, body, Set.of(COSINE.step()), lookahead);
    }

    private byte[] rxIfCascade(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result cosine,
            C6000PipelineCompiler.Result restore) throws Exception {
        var out = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (var counts : new int[][]{{0, 0}, {1, 0}, {0, 1}, {1, 2}, {2, 1},
                    {7, 7}, {12, 12}, {15, 15}, {24, 24}}) {
                var trial = new IfCascadeTrial(seed, counts);
                trial.block(run, cosine, restore, false);
                if ((counts[0] == 1 && counts[1] == 2) || counts[0] == 24) {
                    trial.block(run, cosine, restore, true);
                }
                trial.events.writeTo(out);
            }
        }
        return out.toByteArray();
    }

    private class IfCascadeTrial extends NcoTrial {
        final int base, src;
        final int[] counts;
        final int[][] windows;
        final boolean impulse;

        IfCascadeTrial(int seed, int[] counts) {
            super(initialState(seed, new AddressSet()));
            this.counts = counts;
            base = IF_STATE + (seed == 0 ? 0 : 4096);
            src = seed == 0 ? IF_INPUT : IF_OUTPUT;
            int[] den = seed == 0 ? IF_DEN : new int[]{IF_DEN[1], IF_DEN[0]};
            impulse = seed == 0 && counts[0] + counts[1] <= 1;
            windows = new int[][]{{base - 4, 2024}, {IF_DEN[0] - 8, 208}, {IF_DEN[1] - 8, 208},
                {IF_INPUT - 8, 144}, {IF_OUTPUT - 8, 144}, {IF_LOCAL - 8, 8}, {SP + 4, 8}};
            for (var window : windows) {
                var guard = new byte[window[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | (seed ^ (window[0] + i)));
                ram.setVar(toAddr(window[0]), guard.length, false, guard);
            }
            int[] steps = {28, 1016, 2008};
            float[] phases = {6, .625f, 1.125f};
            for (int i = 0; i < steps.length; i++) {
                put(base + steps[i], impulse ? 0 : (i + 1) / 8f);
                put(base + steps[i] + 4, seed == 0 ? 0 : phases[i]);
            }
            for (int i = 0; i < 2; i++) {
                int bank = base + 36 + 988 * i;
                ram.setShort(toAddr(bank), (short)counts[i]);
                // Leave the two source pointers poisoned. Supply expanded triples directly.
                ram.setInt(toAddr(bank + 12), den[i]);
                for (int j = 0; j < counts[i]; j++) {
                    int k = 24 * i + j + 1;
                    put(bank + 16 + 12 * j, 1 - k / 256f);
                    put(bank + 20 + 12 * j, k / 512f);
                    put(bank + 24 + 12 * j, -k / 1024f);
                    put(den[i] + 8 * j, -(k + 1) / 256f);
                    put(den[i] + 8 * j + 4, (49 - k) / 512f);
                    put(bank + 592 + 8 * j, seed == 0 ? 0 : k / 512f);
                    put(bank + 596 + 8 * j, seed == 0 ? 0 : -(k + 1) / 1024f);
                }
            }
        }

        void put(int at, float sample) {
            ram.setInt(toAddr(at), Float.floatToRawIntBits(sample));
        }

        void block(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result cosine,
                C6000PipelineCompiler.Result restore, boolean silent) throws Exception {
            ram.setInt(currentProgram.getRegister("A4").getAddress(), base);
            ram.setInt(currentProgram.getRegister("B4").getAddress(), src);
            ram.setInt(currentProgram.getRegister("A6").getAddress(), IF_OUTPUT);
            for (int i = 0; i < 32; i++) {
                float x = silent ? 0 : ((17 * i + 3) % 67 - 33) / 83f;
                if (impulse) x = switch (i) { case 0 -> 1; case 30 -> -.5f; case 31 -> .25f; default -> 0; };
                put(src + 4 * i, x);
            }
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int steps = 0, sections = 0, resume = 0, idle = 0;
            for (int i = 0; !frame.isFinished() && i < 6500000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == IF_CASCADE) boundary(pc, "B3", "B15", "A4", "B4", "A6");
                if (pc == resume && resume != 0) {
                    boundary(pc, "B15");
                    resume = 0;
                } else if (pc == SAVE) {
                    boundary(pc, "A3", "B15", "B3");
                } else if (pc == COSINE.step()) {
                    if (++steps > 96) throw new IllegalStateException("Extra RX IF cosine step");
                    // Execute the stock oscillator and fast cosine on this state before the B3 bridge.
                    execute(COSINE, cosine, steps <= 32 ? 0x11802fd4 : steps <= 64 ? 0x118030d8 : 0x118032a0);
                } else if (pc == SECTION && resume == 0) {
                    if (++sections > counts[0] + counts[1]) throw new IllegalStateException("Extra RX IF section");
                    boundary(pc, "B3", "B15", "A4", "B4", "A6", "B6", "A8", "B8");
                    resume = ram.inspectInt(currentProgram.getRegister("B3").getAddress());
                } else if (pc >= IF_APPLY && pc <= 0x118032f7) {
                    if (pc != IF_APPLY || ++idle > 5) throw new IllegalStateException("Past RX IF epilogue");
                } else if (pc == RESTORE) {
                    if (idle != 5 || steps != 96 || sections != counts[0] + counts[1] || resume != 0) {
                        throw new IllegalStateException("Bad RX IF cascade return");
                    }
                    boundary(pc, "A3", "B15", "B3");
                    runRoutine(restore, ram, this, 0);
                    boundary(RETURN, DEMOD_SAVED);
                    for (var w : windows) events.writeBytes(ram.inspectConcrete(toAddr(w[0]), w[1]));
                    return;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Incomplete RX IF cascade");
        }
    }

    private static final int IF_APPLY_END = 0x118036e4;
    private static final int IF_POST_B = 0x11830f68, IF_POST_A = 0x11830fd8, IF_POST_HISTORY = 0x11831020;
    private static final int IF_REF = 0x1182d040, IF_OFFSET = 0x1182d060, IF_SHIFT_COMMAND = 0x1183208e;
    private static final int IF_APPLY_LOW = SP - 696;
    private static final int[][] IF_APPLY_WINDOWS = {{IF_STATE - 4, 2024}, {IF_POST_B - 4, 332},
        {IF_DEN[0] - 8, 208}, {IF_DEN[1] - 8, 208}, {IF_REF - 4, 72}, {IF_SHIFT_COMMAND - 4, 10},
        {0x11835df0, 28}, {IF_APPLY_LOW - 8, 8}, {SP + 4, 8}};

    private byte[] rxIfApply(C6000PipelineCompiler.Result cascade, C6000PipelineCompiler.Result cosine,
            C6000PipelineCompiler.Result restore) throws Exception {
        var body = new AddressSet(toAddr(IF_APPLY), toAddr(IF_APPLY_END - 1));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(SECTION), toAddr(0x11811be3));
        var lookahead = new AddressSet(toAddr(IF_APPLY_END), toAddr(0x1180376b));
        var run = compileToRestore(IF_APPLY, body, Set.of(IF_CASCADE), lookahead);
        var out = new ByteArrayOutputStream();
        // seed, first/second bank counts, mode, width, ready word, initial shift cache; then one command per block.
        for (int[] trial : new int[][]{{0, 1, 2, 0, 3, 0, 0, 0}, {0, 1, 2, 7, 4, 0, 0, -32768, -32768},
                {0, 0, 0, 1, 0, 1, 0, 0}, {1, 2, 1, 9, 6, 0, -1, 32767},
                {1, 1, 2, 2, 3, 0x100, 0, 0, 5, 5}, {1, 12, 24, 4, 6, 0xffff, 249, -7, -7}}) {
            var block = new IfApplyTrial(trial);
            for (int i = 7; i < trial.length; i++) {
                block.block(run, cascade, cosine, restore, trial[i], i - 7);
            }
            block.events.writeTo(out);
        }
        return out.toByteArray();
    }

    private class IfApplyTrial extends NcoTrial {
        final int seed, input, ready, sections;
        final AddressSet writes = new AddressSet();
        boolean refresh, traceNco;

        IfApplyTrial(int[] trial) {
            super(initialState(trial[0] == 0 ? 0 : 0x5a5a5a5a, new AddressSet()));
            seed = trial[0] == 0 ? 0 : 0x5a5a5a5a;
            input = seed == 0 ? IF_INPUT : IF_OUTPUT;
            sections = trial[1] + trial[2];
            ready = trial[5];
            for (var area : IF_APPLY_WINDOWS) guard(area[0], area[1]);
            guard(input - 8, 144);
            ram.setShort(toAddr(IF_STATE), (short)trial[3]);
            // Populate every width slot, not only the one indexed by active mode.
            for (int i = 0; i < 10; i++) {
                ram.setShort(toAddr(IF_STATE + 2 + 2 * i), (short)(i == trial[3] ? trial[4] : (i + 1) % 8));
            }
            for (int i = 0; i < 8; i++) {
                put(IF_REF + 4 * i, 1600.25f + 13.125f * i);
                put(IF_OFFSET + 4 * i, 12.625f - 1.375f * i);
            }
            ram.setInt(toAddr(0x11835df4), IF_REF);
            ram.setInt(toAddr(0x11835df8), IF_OFFSET);
            ram.setShort(toAddr(0x11835dfc), (short)trial[6]);
            put(0x11835e00, 42.125f);
            ram.setShort(toAddr(0x11835e06), (short)ready);
            put(IF_STATE + 2000, 1111.25f);
            put(IF_STATE + 2004, 2222.5f);
            for (int i = 0; i < 9; i++) {
                put(IF_POST_B + 12 * i, 1 - i / 64f);
                put(IF_POST_B + 12 * i + 4, (i + 1) / 128f);
                put(IF_POST_B + 12 * i + 8, -(i + 2) / 256f);
                put(IF_POST_A + 8 * i, -(i + 1) / 128f);
                put(IF_POST_A + 8 * i + 4, (9 - i) / 256f);
            }
            for (int i = 0; i < 36; i++) put(IF_POST_HISTORY + 4 * i, seed == 0 ? 0 : (i - 17) / 1024f);
            for (int i = 0; i < 3; i++) {
                int at = IF_STATE + new int[]{28, 1016, 2008}[i];
                put(at, seed == 0 ? 0 : (i + 1) / 16f);
                put(at + 4, seed == 0 ? 0 : new float[]{6, .625f, 1.125f}[i]);
            }
            for (int i = 0; i < 2; i++) {
                int bank = IF_STATE + 36 + i * 988, den = IF_DEN[seed == 0 ? i : 1 - i];
                ram.setShort(toAddr(bank), (short)trial[1 + i]);
                ram.setInt(toAddr(bank + 12), den);
                for (int j = 0; j < trial[1 + i]; j++) {
                    int k = 24 * i + j + 1;
                    put(bank + 16 + 12 * j, 1 - k / 256f);
                    put(bank + 20 + 12 * j, k / 512f);
                    put(bank + 24 + 12 * j, -k / 1024f);
                    put(den + 8 * j, -(k + 1) / 256f);
                    put(den + 8 * j + 4, (49 - k) / 512f);
                    put(bank + 592 + 8 * j, seed == 0 ? 0 : k / 512f);
                    put(bank + 596 + 8 * j, seed == 0 ? 0 : -(k + 1) / 1024f);
                }
            }
        }

        void put(int at, float v) { ram.setInt(toAddr(at), Float.floatToRawIntBits(v)); }
        int get(String name) { return ram.inspectInt(currentProgram.getRegister(name).getAddress()); }

        void guard(int at, int size) {
            var bytes = new byte[size];
            for (int i = 0; i < size; i++) bytes[i] = (byte)(0x80 | (seed ^ (at + i)));
            ram.setVar(toAddr(at), size, false, bytes);
        }

        boolean trace(byte[] address) {
            int at = (int)arithmetic.toLong(address, Purpose.LOAD);
            return traceNco || (refresh && (at < IF_APPLY_LOW || at > SP));
        }

        @Override
        protected void afterLoad(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            if (trace(off)) super.afterLoad(op, space, off, size, data);
        }

        @Override
        protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            var at = toAddr(arithmetic.toLong(off, Purpose.STORE));
            writes.add(at, at.add(size - 1));
            if (trace(off)) super.afterStore(op, space, off, size, data);
        }

        void section() {
            boundary(SECTION, "B3", "B15", "A4", "B4", "A6", "B6", "A8", "B8");
            events.writeBytes(ram.inspectConcrete(toAddr(get("A4")), 128));
        }

        void cascade(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result cosine,
                C6000PipelineCompiler.Result restore) throws Exception {
            int link = get("B3"), sp = get("B15");
            boundary(IF_CASCADE, "B3", "B15", "A4", "B4", "A6");
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int steps = 0, calls = 0, resume = 0, idle = 0;
            for (int i = 0; !frame.isFinished() && i < 6500000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == resume && resume != 0) {
                    resume = 0;
                } else if (pc == SECTION && resume == 0) {
                    if (++calls > sections) throw new IllegalStateException("Extra linked RX IF section");
                    section();
                    resume = get("B3");
                } else if (pc == COSINE.step()) {
                    if (++steps > 96) throw new IllegalStateException("Extra linked RX IF cosine step");
                    traceNco = true;
                    execute(COSINE, cosine, steps <= 32 ? 0x11802fd4 : steps <= 64 ? 0x118030d8 : 0x118032a0);
                    traceNco = false;
                } else if (pc >= IF_APPLY && pc <= 0x118032f7) {
                    if (pc != IF_APPLY || ++idle > 5) throw new IllegalStateException("Past linked RX IF epilogue");
                } else if (pc == RESTORE) {
                    if (idle != 5 || steps != 96 || calls != sections || resume != 0) {
                        throw new IllegalStateException("Bad linked RX IF cascade return");
                    }
                    runRoutine(restore, ram, this, 0, link, sp);
                    boundary(link, "B3", "B15");
                    return;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Incomplete linked RX IF cascade");
        }

        void block(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result cascade,
                C6000PipelineCompiler.Result cosine, C6000PipelineCompiler.Result restore, int command, int block)
                throws Exception {
            initAudioFloat(initializeRegisters(seed, ram));
            ram.setInt(currentProgram.getRegister("A4").getAddress(), input);
            ram.setShort(toAddr(IF_SHIFT_COMMAND), (short)command);
            for (int i = 0; i < 32; i++) {
                put(input + 4 * i, block == 0 ? ((17 * i + 3) % 67 - 33) / 83f : block == 1 ? 0 : (31 - i) / 128f);
            }
            writes.clear();
            boundary(IF_APPLY, "B3", "B15", "A4");
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int calls = 0, nested = 0, resume = 0;
            for (int i = 0; !frame.isFinished() && i < 6500000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc >= 0) refresh = pc >= 0x11803458 && pc < 0x118035b4;
                if (pc == resume && resume != 0) {
                    resume = 0;
                } else if (pc == SECTION && resume == 0) {
                    if (++calls > 18) throw new IllegalStateException("Extra RX IF application section");
                    section();
                    resume = get("B3");
                } else if (pc == IF_CASCADE) {
                    if (++nested != 1 || calls != 9) throw new IllegalStateException("Misplaced RX IF cascade");
                    cascade(cascade, cosine, restore);
                } else if (pc == RESTORE) {
                    if (calls != 18 || nested != (ready == 0 ? 0 : 1) || resume != 0) {
                        throw new IllegalStateException("Bad RX IF application return");
                    }
                    runRoutine(restore, ram, this, 0);
                    boundary(RETURN, DEMOD_SAVED);
                    checkWrites();
                    events.writeBytes(ram.inspectConcrete(toAddr(input - 8), 144));
                    for (var area : IF_APPLY_WINDOWS) events.writeBytes(ram.inspectConcrete(toAddr(area[0]), area[1]));
                    return;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Incomplete RX IF application");
        }

        void checkWrites() {
            var allowed = new AddressSet(toAddr(IF_APPLY_LOW), toAddr(SP + 3));
            allowed.add(toAddr(input), toAddr(input + 127));
            allowed.add(toAddr(IF_POST_HISTORY), toAddr(IF_POST_HISTORY + 143));
            allowed.add(toAddr(0x11835dfc), toAddr(0x11835dfd));
            allowed.add(toAddr(0x11835e00), toAddr(0x11835e03));
            allowed.add(toAddr(IF_STATE + 2000), toAddr(IF_STATE + 2015));
            for (int bank : new int[]{36, 1024}) {
                allowed.add(toAddr(IF_STATE + bank - 4), toAddr(IF_STATE + bank - 1));
                allowed.add(toAddr(IF_STATE + bank + 592), toAddr(IF_STATE + bank + 783));
            }
            if (!allowed.contains(writes)) throw new IllegalStateException("RX IF application wrote outside its windows");
        }
    }

    private static final int IF_AM_FM_APPLY = IF_APPLY_END, IF_AM_FM_END = 0x118037b4, IF_AM_FM_DECODE_END = 0x118037c4;
    private static final int IF_AM_FM_SP = SP - 320, IF_AM_FM_BYTES = 128;
    private static final int IF_AM_FM_NUM = 0x11830400, IF_AM_FM_DEN = 0x11830600, IF_AM_FM_HIST = 0x11830800;
    private static final int[][] IF_AM_FM_WINDOWS = {{IF_INPUT - 8, 144}, {IF_OUTPUT - 8, 144},
        {IF_AM_FM_NUM - 8, 304}, {IF_AM_FM_DEN - 8, 208}, {IF_AM_FM_HIST - 8, 208},
        {IF_AM_FM_SP - 8, 8}, {SP + 4, 8}};

    private record IfAmFmCase(int sections, int seed, boolean inPlace, int blocks) {}

    private byte[] rxIfAmFmApply(C6000PipelineCompiler.Result restore) throws Exception {
        var copy = compileFloatCopy();
        var memcpy = compileLeaf(MEMCPY, 0x11816cb8);
        var body = new AddressSet(toAddr(IF_AM_FM_APPLY), toAddr(IF_AM_FM_END - 1));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(SECTION), toAddr(0x11811be3));
        // Reconnect the real copy helpers at B3. Keep sections inline so their delayed stores drain normally.
        // Decode past the final CALLP for its delay slots; allow only its five idle cycles there.
        var lookahead = new AddressSet(toAddr(IF_AM_FM_END), toAddr(IF_AM_FM_DECODE_END - 1));
        var run = compileToRestore(IF_AM_FM_APPLY, body, Set.of(COPY_FLOAT_BLOCK, MEMCPY), lookahead);
        var out = new ByteArrayOutputStream();
        for (var controls : List.of(new IfAmFmCase(0, 0, false, 1), new IfAmFmCase(1, 0, true, 2),
                new IfAmFmCase(2, 0x5a5a5a5a, false, 2), new IfAmFmCase(7, 0x5a5a5a5a, true, 1),
                new IfAmFmCase(9, 0x5a5a5a5a, false, 1), new IfAmFmCase(15, 0, false, 1),
                new IfAmFmCase(24, 0x5a5a5a5a, true, 2))) {
            var trial = new IfAmFmTrial(controls, new AddressSet());
            for (int block = 0; block < controls.blocks(); block++) {
                trial.block(run, copy, memcpy, restore, block == 1);
            }
            trial.events.writeTo(out);
        }
        return out.toByteArray();
    }

    private class IfAmFmTrial extends PcodeExecutor<byte[]> {
        final BytesPcodeExecutorState ram;
        final ByteArrayOutputStream events = new ByteArrayOutputStream();
        final AddressSet writes, allowed;
        final IfAmFmCase controls;
        final int input, output;

        IfAmFmTrial(IfAmFmCase controls, AddressSet writes) {
            this(controls, writes, initialState(controls.seed(), writes));
        }

        private IfAmFmTrial(IfAmFmCase controls, AddressSet writes, BytesPcodeExecutorState ram) {
            super(ram, Reason.EXECUTE_READ);
            this.ram = ram;
            this.controls = controls;
            this.writes = writes;
            input = controls.seed() == 0 ? IF_INPUT : IF_OUTPUT;
            output = controls.inPlace() ? input : input == IF_INPUT ? IF_OUTPUT : IF_INPUT;
            allowed = new AddressSet(toAddr(IF_AM_FM_SP), toAddr(SP + 3));
            allowed.add(toAddr(output), toAddr(output + IF_AM_FM_BYTES - 1));
            for (var area : IF_AM_FM_WINDOWS) {
                var guard = new byte[area[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | (controls.seed() ^ (area[0] + i)));
                ram.setVar(toAddr(area[0]), guard.length, false, guard);
            }
            for (int j = 0; j < controls.sections(); j++) {
                put(IF_AM_FM_NUM + 12 * j, (8 + j % 3) / 16f);
                put(IF_AM_FM_NUM + 12 * j + 4, (j + 1) / 128f);
                put(IF_AM_FM_NUM + 12 * j + 8, -(j + 3) / 256f);
                put(IF_AM_FM_DEN + 8 * j, -(j + 2) / 128f);
                put(IF_AM_FM_DEN + 8 * j + 4, (24 - j) / 256f);
                put(IF_AM_FM_HIST + 8 * j, controls.seed() == 0 ? 0 : (j + 1) / 512f);
                put(IF_AM_FM_HIST + 8 * j + 4, controls.seed() == 0 ? 0 : -(j + 3) / 1024f);
            }
            if (controls.sections() > 0) {
                allowed.add(toAddr(IF_AM_FM_HIST), toAddr(IF_AM_FM_HIST + 8 * controls.sections() - 1));
            }
        }

        void put(int at, float value) { ram.setInt(toAddr(at), Float.floatToRawIntBits(value)); }
        Address reg(String name) { return currentProgram.getRegister(name).getAddress(); }
        int get(String name) { return ram.inspectInt(reg(name)); }

        void boundary(int pc, String... registers) {
            for (int i = 0; i < 4; i++) events.write(pc >>> (8 * i));
            events.write(0);
            for (String name : registers) events.writeBytes(ram.inspectConcrete(reg(name), 4));
        }

        void block(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result copy,
                C6000PipelineCompiler.Result memcpy, C6000PipelineCompiler.Result restore, boolean silent) throws Exception {
            initAudioFloat(initializeRegisters(controls.seed(), ram));
            ram.setInt(reg("A4"), controls.sections());
            ram.setInt(reg("B4"), IF_AM_FM_NUM);
            ram.setInt(reg("A6"), IF_AM_FM_DEN);
            ram.setInt(reg("B6"), IF_AM_FM_HIST);
            ram.setInt(reg("A8"), input);
            ram.setInt(reg("B8"), output);
            int[] copyWords = {0x80000000, 0x7fc12345, 1, 0x3f800001};
            for (int i = 0; i < 32; i++) {
                if (controls.sections() == 0) {
                    ram.setInt(toAddr(input + 4 * i), copyWords[i % copyWords.length]);
                } else {
                    float sample = controls.seed() != 0 ? ((17 * i + 3) % 67 - 33) / 83f :
                        i == 0 ? 1 : i == 30 ? -.5f : i == 31 ? .25f : 0;
                    put(input + 4 * i, silent ? 0 : sample);
                }
            }
            // Keep the supplied coefficients and live history across blocks, but do not count setup writes.
            writes.clear();
            boundary(IF_AM_FM_APPLY, "B3", "B15", "A4", "B4", "A6", "B6", "A8", "B8");
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int sections = 0, resume = 0, idle = 0;
            boolean copiedIn = false, copiedOut = false;
            // This is a p-code step cap, not a cycle bound. It must cover all 24 linked sections.
            for (int i = 0; !frame.isFinished() && i < 6500000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (resume != 0 && pc == resume) {
                    resume = 0;
                } else if (pc == COPY_FLOAT_BLOCK && resume == 0) {
                    if (copiedIn || sections != 0) throw new IllegalStateException("Misplaced RX IF input copy");
                    copiedIn = true;
                    boundary(pc, "B3", "B15", "A4", "B4", "A6");
                    resume = get("B3");
                    runRoutine(copy, ram, this, 0, resume, IF_AM_FM_SP);
                } else if (pc == SECTION && resume == 0) {
                    if (!copiedIn || copiedOut || ++sections > controls.sections()) {
                        throw new IllegalStateException("Misplaced RX IF AM/FM section");
                    }
                    boundary(pc, "B3", "B15", "A4", "B4", "A6", "B6", "A8", "B8");
                    events.writeBytes(ram.inspectConcrete(toAddr(get("A4")), IF_AM_FM_BYTES));
                    resume = get("B3");
                } else if (pc == MEMCPY && resume == 0) {
                    if (!copiedIn || copiedOut || sections != controls.sections()) {
                        throw new IllegalStateException("Misplaced RX IF output copy");
                    }
                    copiedOut = true;
                    boundary(pc, "B3", "B15", "A4", "B4", "A6");
                    events.writeBytes(ram.inspectConcrete(toAddr(get("B4")), IF_AM_FM_BYTES));
                    resume = get("B3");
                    runRoutine(memcpy, ram, this, 0, resume, IF_AM_FM_SP);
                } else if (pc >= IF_AM_FM_END && pc < IF_AM_FM_DECODE_END) {
                    if (pc != IF_AM_FM_END || ++idle > 5) throw new IllegalStateException("Past RX IF AM/FM epilogue");
                } else if (pc == RESTORE) {
                    if (!copiedOut || resume != 0 || idle != 5) throw new IllegalStateException("Incomplete RX IF AM/FM block");
                    runRoutine(restore, ram, this, 0);
                    boundary(RETURN, DEMOD_SAVED);
                    events.writeBytes(ram.inspectConcrete(reg("B15"), 4));
                    if (!allowed.contains(writes) || !writes.contains(toAddr(output), toAddr(output + IF_AM_FM_BYTES - 1)) ||
                            (sections > 0 && !writes.contains(toAddr(IF_AM_FM_HIST), toAddr(IF_AM_FM_HIST + 8 * sections - 1)))) {
                        throw new IllegalStateException("Unexpected RX IF AM/FM write coverage");
                    }
                    for (var area : IF_AM_FM_WINDOWS) events.writeBytes(ram.inspectConcrete(toAddr(area[0]), area[1]));
                    return;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing RX IF AM/FM return after " + sections + " of " + controls.sections() + " sections");
        }
    }

    private static final int IF_DISPATCH = 0x118037ec, IF_MODE_CHANGE = 0x11802f04;
    private static final int IF_SWITCH = 0x1180384a, IF_DEFAULT = 0x118039d8, IF_ROUTES = 0x1181ebe4;
    private static final int IF_MODE_COMMAND = 0x1183206e, IF_WIDTH_GATE = 0x11835e0a;
    private static final int[][] IF_MODE_HISTORIES = {{0x1182dbac, 4}, {0x1182de00, 384}, {0x1182df88, 4},
        {0x1182e1dc, 384}, {0x1182e368, 4}, {0x1182e370, 384}};

    private byte[] rxIfDispatch() throws Exception {
        var body = new AddressSet(toAddr(IF_DISPATCH), toAddr(IF_SWITCH + 1));
        body.add(toAddr(IF_MODE_CHANGE), toAddr(IF_CASCADE - 1));
        body.add(toAddr(IF_DEFAULT), toAddr(IF_DEFAULT + 7)); // Include the compact fetch header.
        C6000PacketContext.prime(currentProgram, body, monitor);
        var memory = currentProgram.getMemory();
        var indirect = toAddr(IF_SWITCH);
        var fallback = toAddr(IF_DEFAULT);
        var original = new ghidra.app.util.PseudoDisassembler(currentProgram).disassemble(indirect);
        var transfer = original.getPcode();
        var b1 = currentProgram.getRegister("B1").getAddress();
        short switchInsn = memory.getShort(indirect);
        int defaultInsn = memory.getInt(fallback);
        if (!original.getMnemonicString().equals("BNOP.S2") || original.getLength() != 2 ||
                original.getScalar(1).getUnsignedValue() != 5 || (switchInsn >> 7 & 15) != 1 ||
                c6000.C6000ExecutionPackets.parallelWithNext(currentProgram, original) ||
                transfer.length != 2 || transfer[0].getOpcode() != PcodeOp.COPY ||
                !transfer[0].getInput(0).getAddress().equals(b1) ||
                !transfer[0].getOutput().isUnique() || transfer[1].getOpcode() != PcodeOp.BRANCHIND ||
                !transfer[1].getInput(0).equals(transfer[0].getOutput())) {
            throw new IllegalStateException("Unexpected RX IF indirect transfer");
        }
        C6000PipelineCompiler.Result run;
        try {
            // The scheduler refuses an unresolved B1 jump. Use B3 for graph closure
            // and the original branch p-code for the captured target and transfer.
            memory.setShort(indirect, (short)(switchInsn | 2 << 7));
            // The default branch lands here. No instruction on that path is issued.
            memory.setInt(fallback, (1 << 23) | (3 << 18) | (5 << 13) | 0x362);
            run = compileRoutine(IF_DISPATCH, body);
        } finally {
            memory.setShort(indirect, switchInsn);
            memory.setInt(fallback, defaultInsn);
        }

        var out = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            var trial = new IfDispatchTrial(seed, new AddressSet());
            for (int command : new int[]{999, 7, 7, 0, 0, 7, 1, 1, 2, 2, 3, 3, 4, 4,
                    5, 5, 6, 6, 8, 8, 9, 9, 10, 0x0105, 0x8000, 0xffff, 9}) {
                trial.dispatch(run, transfer, command, out);
            }
        }
        return out.toByteArray();
    }

    private class IfDispatchTrial extends InputCpu {
        final int seed;
        final AddressSet writes;
        final BytesPcodeExecutorState ram;

        IfDispatchTrial(int seed, AddressSet writes) throws Exception {
            this(seed, writes, initialState(seed, writes));
        }

        private IfDispatchTrial(int seed, AddressSet writes, BytesPcodeExecutorState ram) throws Exception {
            super(ram);
            this.seed = seed;
            this.writes = writes;
            this.ram = ram;
            ram.setShort(toAddr(IF_STATE), (short)999);
            for (int mode = 0; mode < 10; mode++) {
                ram.setShort(toAddr(IF_STATE + 2 + 2 * mode), (short)(10 + mode));
                int slot = IF_ROUTES + 4 * mode;
                ram.setInt(toAddr(slot), currentProgram.getMemory().getInt(toAddr(slot)));
            }
            ram.setShort(toAddr(IF_WIDTH_GATE), (short)(seed == 0 ? 0 : 0x0100));
        }

        @Override
        protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            // The write set includes same-value stores; snapshots check their effects.
        }

        Address reg(String name) { return currentProgram.getRegister(name).getAddress(); }

        void word(int value) {
            for (int i = 0; i < 4; i++) events.write(value >>> (8 * i));
        }

        void dispatch(C6000PipelineCompiler.Result run, PcodeOp[] transfer, int command,
                ByteArrayOutputStream out) throws Exception {
            initializeRegisters(seed, ram);
            ram.setInt(reg("A4"), seed == 0 ? 0x11830000 : 0x11830100);
            ram.setShort(toAddr(IF_MODE_COMMAND), (short)command);
            // Keep live active mode and width caches. Supply fresh nonzero history so
            // retention on a hit and clearing on a miss are separately observable.
            for (var region : IF_MODE_HISTORIES) {
                var poison = new byte[region[1]];
                Arrays.fill(poison, (byte)(seed == 0 ? 0x5a : 0xa5));
                ram.setVar(toAddr(region[0]), poison.length, false, poison);
            }
            events.reset();
            writes.clear();
            var expectedWrites = new AddressSet(toAddr(SP - 16), toAddr(SP - 13));
            expectedWrites.add(toAddr(SP - 8), toAddr(SP + 3));
            var library = PcodeUseropLibrary.<byte[]>nil();
            var symbols = library.getSymbols(getLanguage());
            var frame = begin(Arrays.asList(run.code()), symbols);
            var branch = begin(Arrays.asList(transfer), symbols);
            boolean changed = false;
            int target = 0, switchCycles = 0;
            for (int i = 0; !frame.isFinished() && i < 50000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == IF_MODE_CHANGE) {
                    if (changed) throw new IllegalStateException("Repeated RX IF mode-change call");
                    changed = true;
                    word(pc);
                    events.write(0); // This is a linked call, not a RAM read.
                    word(ram.inspectInt(reg("B3")));
                    word(ram.inspectInt(reg("B15")));
                } else if (pc == IF_DEFAULT) {
                    target = pc;
                    break;
                } else if (pc == IF_SWITCH && ++switchCycles == 3) {
                    // The preceding NOP 3 gives this PC two idle advances before issue.
                    step(branch, library); // Capture original B1 at issue, before its delay.
                }
                if (run.code()[frame.index()].getOpcode() == PcodeOp.RETURN) {
                    if (branch.index() != 1) throw new IllegalStateException("Missing RX IF switch issue");
                    step(branch, library); // Transfer using the original operand, never the graph closer's B3.
                    if (!branch.isBranch()) throw new IllegalStateException("Missing RX IF switch transfer");
                    target = ram.inspectInt(getLanguage().getProgramCounter().getAddress());
                    break;
                }
                step(frame, library);
            }
            int active = Short.toUnsignedInt(ram.inspectShort(toAddr(IF_STATE)));
            if (changed) {
                int widthSlot = IF_STATE + 2 + 2 * active;
                expectedWrites.add(toAddr(IF_STATE), toAddr(IF_STATE + 1));
                expectedWrites.add(toAddr(widthSlot), toAddr(widthSlot + 1));
                for (var region : IF_MODE_HISTORIES) {
                    expectedWrites.add(toAddr(region[0]), toAddr(region[0] + region[1] - 1));
                }
            }
            if (target == 0 || !writes.hasSameAddresses(expectedWrites)) {
                throw new IllegalStateException("Missing RX IF dispatch boundary or unexpected write footprint");
            }
            word(target);
            for (String name : List.of("B15", "A10", "B10", "B11", "B3")) word(ram.inspectInt(reg(name)));
            events.writeBytes(ram.inspectConcrete(toAddr(SP - 16), 4));
            events.writeBytes(ram.inspectConcrete(toAddr(SP - 8), 12));
            events.writeBytes(ram.inspectConcrete(toAddr(IF_STATE), 22));
            for (var region : IF_MODE_HISTORIES) {
                events.writeBytes(ram.inspectConcrete(toAddr(region[0]), region[1]));
            }
            events.writeTo(out);
        }
    }

    private byte[] rxIfCwData() throws Exception {
        var result = new ByteArrayOutputStream();
        int[] arms = {0x118038ac, 0x11803880, 0x1180384c};
        for (int arm = 0; arm < arms.length; arm++) {
            // Start at a switch target. Keep the real call, builder and return in
            // one schedule. The sample-entry substitute is never issued.
            var body = new AddressSet(toAddr(arms[arm]), toAddr(0x118038d5));
            body.add(toAddr(CW_DATA_BUILD), toAddr(0x11802c67));
            body.add(toAddr(0x118039d4), toAddr(0x11803a0b));
            var lookahead = new AddressSet(toAddr(0x118038d6), toAddr(0x118038ef));
            var run = compileDispatch(arms[arm], body, Set.of(IF_APPLY), lookahead);
            for (int seed : new int[]{0, 0x5a5a5a5a}) {
                for (int mode : new int[]{2 + arm, 7 + arm}) {
                    for (int width = 0; width <= 17; width++) {
                        new CwDataTrial(seed).select(run, result, mode, mode, width, 999, width - 8, 0, -1);
                    }
                    // Compare a high-byte-only change as well as misses whose
                    // limited row already equals the cached width.
                    new CwDataTrial(seed).select(run, result, mode, mode, 256, 0, 0, 0, -1);
                    for (int width : new int[]{999, 32767, 32768, 65535}) {
                        new CwDataTrial(seed).select(run, result, mode, mode, width, 16, 0, 0, -1);
                    }
                    for (int width : new int[]{10, 999, 65535}) {
                        new CwDataTrial(seed).select(run, result, mode, mode, width, width, 12, 0, -1);
                    }
                    new CwDataTrial(seed).select(run, result, mode, mode, 10, 999, 12, 1, -1);
                    int other = mode < 5 ? mode + 5 : mode - 5;
                    for (int old : new int[]{16, 17}) {
                        new CwDataTrial(seed).select(run, result, mode, other, 17, old, -7, 0, -1);
                    }
                }
                if (arm == 0) {
                    int[] shifts = {-32768, -7, 1, 32767};
                    for (int width : new int[]{9, 10}) {
                        for (int mask = 0; mask < 4; mask++) {
                            new CwDataTrial(seed).select(run, result, 7, 7, width, 999, shifts[mask], 0, mask);
                        }
                    }
                }
            }
        }
        return result.toByteArray();
    }

    private class CwDataTrial extends InputCpu {
        final BytesPcodeExecutorState ram;
        final int base;
        final int[][] windows;

        CwDataTrial(int seed) throws Exception {
            this(seed, initialState(seed, new AddressSet()));
        }

        CwDataTrial(int seed, BytesPcodeExecutorState ram) throws Exception {
            super(ram);
            this.ram = ram;
            initAudioFloat(ram);
            base = IF_STATE + (seed == 0 ? 0 : 4096);
            windows = new int[][]{{base - 4, 2024}, {0x1182e36c, 392}, {0x1183206c, 40}, {0x11835df0, 28}};
            for (var window : windows) {
                var guard = new byte[window[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | (seed ^ (window[0] + i)));
                ram.setVar(toAddr(window[0]), guard.length, false, guard);
            }
            loadCoefficients(ram, 0x1182d140, 68, 0x11818970);
            loadCoefficients(ram, 0x1182d188, 68, 0x118189c0);
            loadCoefficients(ram, 0x1182d1d0, 68, 0x11818a10);
            loadCoefficients(ram, 0x1182d2c8, 84, 0x11818b20);
            loadCoefficients(ram, 0x1182d320, 104, 0x11818b80);
            loadCoefficients(ram, 0x1182d4e0, 104, 0x11818d60);
            loadCoefficients(ram, 0x1182d448, 56, 0x11818cb8);
            loadCoefficients(ram, 0x1182d608, 56, 0x11818e98);
        }

        void select(C6000PipelineCompiler.Result run, ByteArrayOutputStream out, int mode, int slot,
                int width, int old, int shift, int gate, int mask) throws Exception {
            ram.setInt(currentProgram.getRegister("A5").getAddress(), 0x1183206e);
            ram.setInt(currentProgram.getRegister("A10").getAddress(), 0x11830000);
            ram.setInt(currentProgram.getRegister("B0").getAddress(), gate);
            ram.setInt(currentProgram.getRegister("B3").getAddress(), slot);
            ram.setInt(currentProgram.getRegister("B10").getAddress(), base);
            ram.setShort(toAddr(base), (short)mode);
            ram.setShort(toAddr(base + 2 + 2 * slot), (short)old);
            ram.setShort(toAddr(0x1183206e), (short)mode);
            ram.setShort(toAddr(0x1183208e), (short)shift);
            for (int i = 0; i < 3; i++) {
                int word = i == mode % 5 - 2 ? width : width + 1 + i;
                ram.setShort(toAddr(0x11832074 + 2 * i), (short)word);
            }
            if (mask >= 0) {
                // Separate normally equal rows and the normally zero offset.
                ram.setInt(toAddr(0x1182d140 + 4 * width), Float.floatToIntBits(200.5f));
                ram.setInt(toAddr(0x1182d188 + 4 * width), Float.floatToIntBits(800.75f));
                ram.setInt(toAddr(0x1182d1d0 + 4 * width), Float.floatToIntBits(105.25f));
                ram.setInt(toAddr(0x1182d2c8 + 4 * width), Float.floatToIntBits(-31f));
                if ((mask & 1) != 0) ram.setInt(toAddr(base + 44), width == 9 ? 0x1182d320 : 0x1182d448);
                if ((mask & 2) != 0) ram.setInt(toAddr(base + 1032), width == 9 ? 0x1182d4e0 : 0x1182d608);
            }
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            for (int i = 0; !frame.isFinished() && i < 100000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == CW_DATA_BUILD || pc == IF_APPLY) {
                    for (int j = 0; j < 4; j++) events.write(pc >>> (8 * j));
                    events.write(0);
                    for (String name : List.of("B3", "B15", "A4")) {
                        events.writeBytes(ram.inspectConcrete(currentProgram.getRegister(name).getAddress(), 4));
                    }
                    if (pc == IF_APPLY) {
                        events.writeTo(out);
                        for (var window : windows) out.writeBytes(ram.inspectConcrete(toAddr(window[0]), window[1]));
                        return;
                    }
                    events.writeBytes(ram.inspectConcrete(currentProgram.getRegister("B4").getAddress(), 4));
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing CW/RTTY/DATA RX IF sample boundary");
        }
    }

    private byte[] rxDnrInit() throws Exception {
        // Own the complete return delay window, including the last compact packet.
        var schedule = compileLeaf(0x1180d800, 0x1180d900);
        var out = new ByteArrayOutputStream();
        var pc = currentProgram.getLanguage().getProgramCounter().getAddress();
        int trial = 0;
        for (int seed : new int[]{0x5a5a5a5a, 0xa5a5a5a5}) {
            int link = RETURN + 32 * trial, sp = SP - 256 * trial;
            var ram = initialState(seed, new AddressSet());
            ram.setInt(currentProgram.getRegister("B3").getAddress(), link);
            ram.setInt(currentProgram.getRegister("B15").getAddress(), sp);
            // DNR working RAM with guards, alpha/gain floor and neighbors, opcode
            // 0x45 and neighbors, and stack guards. No firmware RAM is imported.
            int[][] windows = {{0x1182f570, 0x118303e0}, {0x11835eb0, 0x11835ec8},
                {0x11832090, 0x118320a0}, {sp - 8, sp + 8}};
            for (int i = 0; i < 4; i++) out.write(seed >>> (8 * i));
            for (var window : windows) {
                byte[] data = new byte[window[1] - window[0]];
                for (int i = 0; i < data.length; i++) {
                    int address = window[0] + i;
                    data[i] = (byte)(0x80 | ((37 * address + (address >>> 7) + seed) & 0x7f));
                }
                ram.setVar(toAddr(window[0]), data.length, false, data);
                out.writeBytes(ram.inspectConcrete(toAddr(window[0]), data.length));
            }
            var cpu = new InputCpu(ram);
            runRoutine(schedule, ram, cpu, 0, link, sp);
            for (int i = 0; i < 4; i++) out.write(cpu.events.size() >>> (8 * i));
            cpu.events.writeTo(out);
            out.writeBytes(ram.inspectConcrete(pc, 4));
            for (String name : List.of("B3", "B15", "B14")) {
                out.writeBytes(ram.inspectConcrete(currentProgram.getRegister(name).getAddress(), 4));
            }
            for (var window : windows) {
                out.writeBytes(ram.inspectConcrete(toAddr(window[0]), window[1] - window[0]));
            }
            trial++;
        }
        return out.toByteArray();
    }

    private static final int DNR_UPDATE = 0x1180da0c, DNR_FIRST_SECTION_LINK = 0x1180da98;
    private static final int DNR_CACHE = 0x1182f5c4, DNR_COMMAND = 0x11832096;

    private C6000PipelineCompiler.Result compileDnrUpdatePrefix() throws Exception {
        var body = new AddressSet(toAddr(DNR_UPDATE), toAddr(DNR_FIRST_SECTION_LINK - 1));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        var at = toAddr(SECTION);
        var header = toAddr((SECTION & ~31) + 28);
        body.add(at, at.add(3));
        var memory = currentProgram.getMemory();
        int saved = memory.getInt(at), savedHeader = memory.getInt(header);
        try {
            // Close the graph at the first biquad (two words into its fetch packet).
            // Stop before issuing the temporary loop.
            memory.setInt(header, 0);
            memory.setInt(at, (2 << 16) | (5 << 13) | 0x120);
            return compileRoutine(DNR_UPDATE, body);
        } finally {
            memory.setInt(at, saved);
            memory.setInt(header, savedHeader);
        }
    }

    private byte[] rxDnrUpdate() throws Exception {
        var run = compileDnrUpdatePrefix();
        var out = new ByteArrayOutputStream();
        int[] commands = {0, 0, 1, 2, 3, 4, 5, 6, 7, 7, 8, 8, 9, 10, 11, 12, 13, 14, 15, 15, 16, 16,
            0x7fff, 0x7fff, 0x8000, 0x8000, 0xffff, 0xffff, 0, 0};
        for (int variant = 0; variant < 2; variant++) {
            int cache = 999;
            for (int trial = 0; trial < commands.length; trial++) {
                cache = rxDnrUpdatePrefix(run, variant, commands[trial], cache, trial, out);
            }
        }
        return out.toByteArray();
    }

    private int rxDnrUpdatePrefix(C6000PipelineCompiler.Result run, int variant, int command, int cache,
            int trial, ByteArrayOutputStream out) throws Exception {
        int seed = variant == 0 ? 0x5a5a5a5a : 0xa5a5a5a5;
        int sp = SP - 0x200 * variant, samples = 0x118264a0 + 0x600 * variant;
        int[][] windows = {{0x1182f570, 112}, {0x11832090, 16}, {samples - 8, 208},
            {sp - 456, 464}, {0x11835eb0, 16}};
        var ram = initialState(seed, new AddressSet());
        ram.setInt(currentProgram.getRegister("A4").getAddress(), samples);
        ram.setInt(currentProgram.getRegister("B15").getAddress(), sp);
        ram.setInt(currentProgram.getRegister("B3").getAddress(), RETURN + 32 * variant);
        for (var area : windows) {
            var bytes = new byte[area[1]];
            for (int i = 0; i < bytes.length; i++) bytes[i] = (byte)(0x80 | ((13 * (area[0] + i) + seed) & 0x7f));
            ram.setVar(toAddr(area[0]), bytes.length, false, bytes);
        }
        ram.setShort(toAddr(DNR_CACHE), (short)cache);
        ram.setShort(toAddr(DNR_COMMAND), (short)command);
        for (int i = 0; i < 48; i++) {
            float value = (i == 0 ? trial - 16 : i - 24) / 8f;
            ram.setInt(toAddr(samples + 4 * i), Float.floatToRawIntBits(variant == 0 ? value : -value));
        }
        for (int i = 0; i < 4; i++) out.write(seed >>> (8 * i));
        for (var area : windows) out.writeBytes(ram.inspectConcrete(toAddr(area[0]), area[1]));

        var cpu = new InputCpu(ram);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        for (int step = 0; !frame.isFinished() && step < 20000; step++) {
            long pc = run.cycleStarts().getOrDefault(frame.index(), -1L);
            if (pc == SECTION) {
                for (int i = 0; i < 4; i++) out.write(cpu.events.size() >>> (8 * i));
                cpu.events.writeTo(out);
                for (int i = 0; i < 4; i++) out.write((int)pc >>> (8 * i));
                for (var name : List.of("A3", "B3", "B15", "B14", "A10", "A4", "B4", "A6", "B6", "A8", "B8")) {
                    out.writeBytes(ram.inspectConcrete(currentProgram.getRegister(name).getAddress(), 4));
                }
                for (var area : windows) out.writeBytes(ram.inspectConcrete(toAddr(area[0]), area[1]));
                return Short.toUnsignedInt(ram.inspectShort(toAddr(DNR_CACHE)));
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("DNR update did not reach the first biquad boundary");
    }

    private static final int SCOPE_GAIN = 0x1180e0d0, SCOPE_STATE = 0x118329d0;
    private static final int SCOPE_COMMAND = 0x118320ec, SCOPE_LOG_DOUBLE = 0x118171c0;
    private static final int SCOPE_FRAME = SP - 56 - 0x188;

    private byte[] rxScopeGain(C6000PipelineCompiler.Result restore) throws Exception {
        var body = new AddressSet(toAddr(SCOPE_GAIN), toAddr(0x1180e4ff));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        // The earlier RX reset probe has primed this adjacent routine. Its
        // packets extend the decode lookahead but are not part of this call.
        var lookahead = new AddressSet(toAddr(0x1180e500), toAddr(0x1180e517));
        var run = compileToRestore(SCOPE_GAIN, body, Set.of(SECTION, SCOPE_LOG_DOUBLE, SQRT, LOG10), lookahead);
        var root = compileGainMath();
        var out = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            var ram = initialState(seed, new AddressSet());
            for (int a = SCOPE_STATE - 4; a < SCOPE_STATE + 108; a += 4) {
                ram.setInt(toAddr(a), a ^ seed ^ 0x6e51a20c);
            }
            ram.setInt(toAddr(SCOPE_STATE), 0); // supplied idle cache and active flag, not the reset routine
            ram.setShort(toAddr(SCOPE_STATE + 4), (short)(seed == 0 ? 0x707f : 0x7f80));
            int on = seed == 0 ? 0x1000 : 0x107f;
            int signedOn = seed == 0 ? 0x8080 : 0x8f81;
            int[] commands = {0, 0xff, 0xff, on, on, 0x1100, 0x1100, signedOn, 0, 0, 0x1100, 0x1100};
            for (int i = 0; i < commands.length; i++) {
                ram.setShort(toAddr(SCOPE_COMMAND), (short)commands[i]);
                new ScopeGainCpu(ram, false).call(run, restore, root, seed, i, out);
            }
        }
        return out.toByteArray();
    }

    private class ScopeGainCpu extends InputCpu {
        final BytesPcodeExecutorState ram;
        final boolean inRoot;

        ScopeGainCpu(BytesPcodeExecutorState ram, boolean inRoot) {
            super(ram);
            this.ram = ram;
            this.inRoot = inRoot;
        }

        Address reg(String name) { return currentProgram.getRegister(name).getAddress(); }
        int get(String name) { return ram.inspectInt(reg(name)); }
        void set(String name, int value) { ram.setInt(reg(name), value); }

        boolean reportAccess(byte[] off, int size, Purpose purpose) {
            int a = (int)arithmetic.toLong(off, purpose);
            // Include the reads of the supplied final block, not stack housekeeping.
            if (!inRoot && a >= SCOPE_FRAME + 8 && a + size <= SCOPE_FRAME + 8 + 128) return true;
            int stackLo = inRoot ? SCOPE_FRAME - 32 : SCOPE_FRAME;
            int stackHi = inRoot ? SCOPE_FRAME + 4 : SP + 4;
            if (a >= stackLo && a + size <= stackHi) return false;
            if (!inRoot && ((a == SCOPE_COMMAND && size == 2 && purpose == Purpose.LOAD) ||
                (a >= SCOPE_STATE && a + size <= SCOPE_STATE + 104))) return true;
            throw new IllegalStateException("Unexpected scope-gain access");
        }

        @Override
        protected void afterLoad(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            if (reportAccess(off, size, Purpose.LOAD)) super.afterLoad(op, space, off, size, data);
        }

        @Override
        protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            if (reportAccess(off, size, Purpose.STORE)) super.afterStore(op, space, off, size, data);
        }

        void boundary(int pc, String... registers) {
            scopeWord(events, pc);
            events.write(0);
            for (String name : registers) scopeWord(events, get(name));
        }

        void supplyBlock(int call) {
            float[] lanes = switch (call) {
                case 3, 6 -> new float[]{1, -2, 2, -4};
                case 4, 7, 11 -> new float[]{0, 0, 0, -.5f};
                case 5 -> new float[4];
                case 10 -> new float[]{2, 0x1p-11f, 0x1p-11f, 0x1p-11f};
                default -> throw new IllegalStateException("Unexpected scope filter block");
            };
            for (int i = 0; i < 32; i++) {
                ram.setInt(toAddr(SCOPE_FRAME + 8 + 4 * i), Float.floatToRawIntBits(lanes[i % 4]));
            }
        }

        void call(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result restore, GainRuns root,
                int seed, int call, ByteArrayOutputStream out) throws Exception {
            initAudioFloat(initializeRegisters(seed, ram));
            set("A4", seed == 0 ? 0x118264a0 : 0x11826aa0);
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            for (int i = 0; !frame.isFinished() && i < 100000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == SCOPE_LOG_DOUBLE) {
                    boundary(pc, "B3", "A4", "A5");
                    // Deliberately supplied boundary returns, including a conversion rounding case.
                    double log = switch (call) {
                        case 3 -> seed == 0 ? 0x1.8000018p-1 : -1.25;
                        case 5 -> 1.5;
                        case 7 -> -2;
                        case 10 -> 2.5;
                        default -> throw new IllegalStateException("Unexpected scope setup log");
                    };
                    long word = Double.doubleToRawLongBits(log);
                    set("A4", (int)word);
                    set("A5", (int)(word >>> 32));
                } else if (pc == SECTION) {
                    boundary(pc, "B3", "A4", "B4", "A6", "B6", "A8", "B8");
                    // Section bodies and coefficient RAM are not executed/read. Only the
                    // last output is needed by the caller's reduction; supply that block.
                    if (get("A8") == SCOPE_FRAME + 8) supplyBlock(call);
                } else if (pc == SQRT) {
                    boundary(pc, "B3", "A4");
                    int resume = get("B3");
                    runRoot(root, ram, new ScopeGainCpu(ram, true), SCOPE_FRAME, resume);
                    boundary(resume, "A4");
                } else if (pc == LOG10) {
                    boundary(pc, "B3", "A4");
                    float log = switch (call) {
                        case 3 -> -3.9375f;
                        case 4 -> 2;
                        case 5 -> -5;
                        case 6 -> 0;
                        case 7 -> -3.96875f;
                        case 10 -> .171875f;
                        case 11 -> 4;
                        default -> throw new IllegalStateException("Unexpected scope output log");
                    };
                    set("A4", Float.floatToRawIntBits(log));
                } else if (pc == RESTORE) {
                    if (get("A3") != 0x1180e500 || get("B15") != SP - 56) {
                        throw new IllegalStateException("Bad scope-gain frame");
                    }
                    runRoutine(restore, ram, this, 0);
                    for (String name : List.of("A10", "A11", "A12", "A13", "A14", "A15", "B10", "B11", "B12", "B13")) {
                        if (get(name) != (seed == 0 ? 0 : seed ^ (int)reg(name).getOffset())) {
                            throw new IllegalStateException("Scope-gain clobbered a saved register");
                        }
                    }
                    scopeWord(out, events.size());
                    events.writeTo(out);
                    scopeWord(out, get("A4"));
                    out.writeBytes(ram.inspectConcrete(toAddr(SCOPE_STATE - 4), 112));
                    return;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing scope-gain return");
        }
    }

    private static void scopeWord(ByteArrayOutputStream out, int value) {
        for (int i = 0; i < 4; i++) out.write(value >>> (8 * i));
    }

    private void executeRxResets(ByteArrayOutputStream result) throws Exception {
        // Each schedule owns its call to the same stock memset. Include
        // the complete return delay slots, not the following padding.
        var scope = compileInitializer(0x1180e500, 0x1180e518);
        var filter = compileInitializer(0x11803a0c, 0x11803a74);
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int pattern = 0; pattern < 3; pattern++) {
                rxReset(scope, true, seed, pattern, result);
                rxReset(filter, false, seed, pattern, result);
            }
        }
    }

    private void rxReset(C6000PipelineCompiler.Result run, boolean scope, int seed, int pattern,
            ByteArrayOutputStream result) throws Exception {
        int start = scope ? 0x118329d0 : 0x1182db8c;
        int size = scope ? 104 : 2016;
        int lo = start - (scope ? 40 : 12), hi = start + size + (scope ? 108 : 388);
        var writes = new AddressSet();
        var state = initialState(seed, writes);
        int poison = new int[]{0xa5a5a5a5, 0x5a5a5a5a, -1}[pattern];
        for (int a = lo; a < hi; a += 4) state.setInt(toAddr(a), poison);
        for (int a = 0x11835df8; a < 0x11835e0c; a += 4) state.setInt(toAddr(a), 0x4c314d23);
        if (scope) {
            state.setShort(toAddr(start + 2), (short)new int[]{0, 0x8000, -1}[pattern]);
            state.setShort(toAddr(start + 86), (short)new int[]{0x1234, -2, -1}[pattern]);
        } else if (pattern == 1) {
            state.setShort(toAddr(start), (short)9);
            for (int i = 1; i <= 10; i++) state.setShort(toAddr(start + 2 * i), (short)i);
        }
        var footprint = new AddressSet(toAddr(start), toAddr(start + size - 1));
        footprint.add(toAddr(scope ? SP : SP - 4), toAddr(SP + 3));
        if (!scope) {
            footprint.add(toAddr(0x11835dfc), toAddr(0x11835dfd));
            footprint.add(toAddr(0x11835e00), toAddr(0x11835e03));
            footprint.add(toAddr(0x11835e06), toAddr(0x11835e07));
        }
        // Re-enter against the completed reset. Check even same-value
        // stores, including any crossing into adjacent coefficient tables.
        for (int pass = 0; pass < 2; pass++) {
            writes.clear();
            var cpu = new InputCpu(state);
            runRoutine(run, state, cpu, 1);
            if (!writes.hasSameAddresses(footprint)) throw new IllegalStateException("RX reset footprint");
            cpu.events.writeTo(result);
            result.writeBytes(state.inspectConcrete(toAddr(lo), hi - lo));
            result.writeBytes(state.inspectConcrete(toAddr(0x11835df8), 20));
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

    private static final int ISTP = 0x11802000;

    private byte[] istpVectors() throws Exception {
        var result = new ByteArrayOutputStream();
        var memory = currentProgram.getMemory();
        var decoder = new ghidra.app.util.PseudoDisassembler(currentProgram);
        for (int slot = 0; slot < 16; slot++) {
            int entry = ISTP + 32 * slot;
            var body = new AddressSet(toAddr(entry), toAddr(entry + 31));
            C6000PacketContext.prime(currentProgram, body, monitor);
            var at = toAddr(entry + 12);
            var terminal = currentProgram.getRegister("c_branch_terminal");
            currentProgram.getProgramContext().setValue(terminal, at, at, java.math.BigInteger.ONE);
            var jump = decoder.disassemble(at);
            var branch = jump.getPcode();
            int saved = memory.getInt(at);
            if (!jump.getMnemonicString().equals("B.S2") || jump.getLength() != 4 || (saved & 1) != 0 ||
                branch.length != 2 || branch[0].getOpcode() != PcodeOp.COPY ||
                !branch[0].getInput(0).getAddress().equals(currentProgram.getRegister("B0").getAddress()) ||
                !branch[0].getOutput().isUnique() || branch[1].getOpcode() != PcodeOp.BRANCHIND ||
                !branch[1].getInput(0).equals(branch[0].getOutput())) {
                throw new IllegalStateException("Unexpected ISTP branch");
            }
            // The compiler refuses unresolved B0 jumps. Use B3 only to schedule
            // the same-unit delay window. Never issue the resulting RETURN.
            C6000PipelineCompiler.Result schedule;
            try {
                memory.setInt(at, saved | (3 << 18));
                schedule = compileRoutine(entry, body);
            } finally {
                memory.setInt(at, saved);
            }
            executeVector(entry, schedule, branch, 0x13579bdf ^ slot, SP, result);
            executeVector(entry, schedule, branch, 0xeca86420 ^ slot, SP - 0x100, result);
        }
        return result.toByteArray();
    }

    private void executeVector(int entry, C6000PipelineCompiler.Result schedule, PcodeOp[] branch,
            int seed, int sp, ByteArrayOutputStream result) throws Exception {
        var writes = new AddressSet();
        // Keep B0 distinct from A0 and the other scratch-register guards.
        var ram = initialState(seed ^ Integer.MIN_VALUE, writes);
        var b0 = currentProgram.getRegister("B0").getAddress();
        var b15 = currentProgram.getRegister("B15").getAddress();
        ram.setInt(b0, seed);
        ram.setInt(b15, sp);
        var controls = Map.of("ISTP", ISTP, "CSR", seed & 3, "IER", seed & 0xfff2,
            "IFR", seed & 0xfff0, "IRP", sp + 8, "NRP", sp + 16, "TSR", seed & 1);
        controls.forEach((name, value) -> ram.setInt(currentProgram.getRegister(name).getAddress(), value));
        var before = savedRegisters(ram);
        ram.setInt(toAddr(sp - 8), seed ^ 0xaaaaaaaa);
        ram.setInt(toAddr(sp - 4), ~seed);
        ram.setInt(toAddr(sp), seed ^ 0x55555555);
        writes.clear();

        var cpu = new InputCpu(ram);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var symbols = library.getSymbols(cpu.getLanguage());
        var frame = cpu.begin(Arrays.asList(schedule.code()), symbols);
        var transfer = cpu.begin(Arrays.asList(branch), symbols);
        int cycles = 0;
        for (int step = 0; !frame.isFinished() && step < 512; step++) {
            int pc = schedule.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            if (pc != -1) {
                if (pc < entry || pc >= entry + 32) throw new IllegalStateException("Left ISTP slot");
                cycles++;
                if (cycles == 1 || cycles == 4 || cycles == 9) {
                    for (int i = 0; i < 4; i++) cpu.events.write(pc >>> (8 * i));
                    cpu.events.writeBytes(ram.inspectConcrete(b0, 4));
                    cpu.events.writeBytes(ram.inspectConcrete(b15, 4));
                }
                if (cycles == 4) {
                    if (pc != entry + 12) throw new IllegalStateException("Missed ISTP issue");
                    // Execute the original target capture now, before the delay load restores B0.
                    cpu.step(transfer, library);
                }
            }
            if (schedule.code()[frame.index()].getOpcode() == PcodeOp.RETURN) {
                if (cycles != 9 || transfer.index() != 1) throw new IllegalStateException("Bad ISTP delay");
                cpu.step(transfer, library); // Original indirect transfer, even for NMI. No target packet.
                break;
            }
            cpu.step(frame, library);
        }
        if (!transfer.isBranch() || !Arrays.equals(before, savedRegisters(ram)) ||
            !writes.hasSameAddresses(new AddressSet(toAddr(sp - 4), toAddr(sp - 1)))) {
            throw new IllegalStateException("Incomplete ISTP transfer, bad restore or unexpected write");
        }
        for (var control : controls.entrySet()) {
            if (ram.inspectInt(currentProgram.getRegister(control.getKey()).getAddress()) != control.getValue()) {
                throw new IllegalStateException("Changed ISTP control register");
            }
        }
        cpu.events.writeTo(result);
        result.writeBytes(ram.inspectConcrete(cpu.getLanguage().getProgramCounter().getAddress(), 4));
        result.writeBytes(ram.inspectConcrete(b0, 4));
        result.writeBytes(ram.inspectConcrete(b15, 4));
        result.writeBytes(ram.inspectConcrete(toAddr(sp - 8), 12));
    }

    private static final int DSP_MAIN = 0x11815000, PLLC0 = 0x11814258, PLL_DELAY = 0x11814200;
    private static final int TX_BASEBAND_INIT = 0x1180b840;
    private static final Set<Integer> STARTUP_CALLS = Set.of(
        SAVE, PSC_CONFIG, 0x11815d84, PLLC0, GPIO_INIT, 0x1180f810, TIMER_INIT, 0x11814e84, SPI_INIT,
        UART_SETUP, CODEC_INIT, 0x1180c100, 0x118119a0, ENTRY, 0x11804800, 0x11813440, 0x11803a0c,
        0x11808194, 0x1180b694, 0x11808ba0, 0x1181190c, 0x1180e520, 0x1180ca2c, 0x11807240,
        0x11811588, 0x11810cf8, 0x1180d800, 0x1180e500, 0x1180a044, 0x11811e6c, STREAM,
        0x11808a34, 0x1180af44, TX_BASEBAND_INIT, TASK, 0x11804a84);

    private class StartupTrial extends PcodeExecutor<byte[]> {
        final BytesPcodeExecutorState ram;
        final ByteArrayOutputStream result;
        final Set<Address> controls = Set.of(reg("CSR"), reg("TSR"), reg("IER"), reg("ISTP"), reg("IFR"), reg("ICR"));
        int delay = -1, reads, writes, counter;

        StartupTrial(BytesPcodeExecutorState ram, ByteArrayOutputStream result) {
            super(ram, Reason.EXECUTE_READ);
            this.ram = ram;
            this.result = result;
        }

        Address reg(String name) { return currentProgram.getRegister(name).getAddress(); }
        int get(String name) { return ram.inspectInt(reg(name)); }

        void words(int... values) {
            for (int value : values) {
                for (int shift = 0; shift < 32; shift += 8) result.write(value >>> shift);
            }
        }

        void snapshot(int pc) {
            words(pc, get("CSR"), get("TSR"), get("IER"), get("ISTP"), get("ICR"), get("IFR"));
        }

        @Override
        protected void beforeLoad(PcodeOp op, AddressSpace space, byte[] off, int size) {
            int address = (int)arithmetic.toLong(off, Purpose.LOAD);
            if (size != 4) throw new IllegalStateException("Bad startup read width");
            if (address == SP - 4 && delay >= 0) reads++;
            else words(address);
        }

        @Override
        protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            int address = (int)arithmetic.toLong(off, Purpose.STORE);
            int value = (int)arithmetic.toLong(data, Purpose.STORE);
            if (size != 4) throw new IllegalStateException("Bad startup write width");
            if (address == SP - 4 && delay >= 0) {
                if (value != delay - writes++) throw new IllegalStateException("Bad PLL delay decrement");
                counter = value;
            } else words(address | Integer.MIN_VALUE, value);
        }

        void runPll(C6000PipelineCompiler.Result pll, int link) throws Exception {
            snapshot(link);
            // Plain memory with both PLL status polls ready. No clock or peripheral model.
            for (int address : new int[]{0x01c1417c, 0x01c14188, 0x01c11100, 0x01c11138, 0x01c1113c}) {
                ram.setInt(toAddr(address), 0);
            }
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(pll.code()), library.getSymbols(getLanguage()));
            int previous = -1, resume = 0, tail = 0, tsr = get("TSR");
            for (int i = 0; !frame.isFinished() && i < 350000; i++) {
                int pc = pll.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == -2) tail++; // Store-tail idle advance, not an instruction.
                else if (pc != -1 && pc != previous) {
                    if (pc == PLL_DELAY) {
                        if (resume != 0 || get("B15") != SP) throw new IllegalStateException("Bad PLL delay entry");
                        resume = get("B3");
                        delay = get("A4");
                        reads = writes = 0;
                        words(resume, delay);
                    } else if (pc >= PLLC0 && resume != 0) {
                        if (pc != resume || get("A2") != pc || get("B15") != SP) {
                            throw new IllegalStateException("Bad PLL delay return");
                        }
                        words(pc, get("A2"), get("B15"), writes, reads, counter);
                        resume = 0;
                        delay = -1;
                    }
                    previous = pc;
                }
                var dest = pll.code()[frame.index()].getOutput();
                step(frame, library);
                if (dest != null && dest.isRegister() && controls.contains(dest.getAddress())) {
                    if (!dest.getAddress().equals(reg("TSR"))) throw new IllegalStateException("PLL control write");
                    if (tsr != get("TSR")) {
                        tsr = get("TSR");
                        words(tsr);
                    }
                }
            }
            int target = ram.inspectInt(currentProgram.getLanguage().getProgramCounter().getAddress());
            if (!frame.isBranch() || resume != 0 || target != link || get("A16") != link || get("B15") != SP) {
                throw new IllegalStateException("Missing PLL return");
            }
            words(target, get("A16"), get("B3"), get("B15"), tail);
            snapshot(target);
        }

        void runMain(C6000PipelineCompiler.Result main, C6000PipelineCompiler.Result pll,
                boolean bridge, int callback) throws Exception {
            snapshot(DSP_MAIN);
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(main.code()), library.getSymbols(getLanguage()));
            int previous = -1, resume = 0, idle = 0, tasks = 0;
            for (int i = 0; !frame.isFinished() && i < 6000; i++) {
                int pc = main.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (resume != 0 && pc == previous + 4) idle++;
                else if (pc != -1 && pc != previous) {
                    if (resume != 0) {
                        if (pc != resume || idle != 5 || get("B15") != SP) {
                            throw new IllegalStateException("Bad startup callback return");
                        }
                        words(pc, idle);
                        resume = idle = 0;
                    }
                    if (STARTUP_CALLS.contains(pc)) {
                        if (get("B15") != SP) throw new IllegalStateException("Bad startup stack");
                        resume = get(pc == SAVE ? "A3" : "B3");
                        words(pc, resume, get("CSR"), get("TSR"), get("IER"));
                        if (pc == PSC_CONFIG || pc == PLLC0) words(get("A4"), get("B4"), get("A6"), get("B6"));
                        if (pc == PLLC0) {
                            words(get("A8"), get("B8"), get("A10"));
                            if (bridge) {
                                // No nested CALLP in a single schedule. Only the scheduling stub
                                // needs B3 rearmed after the real A16 return and two idle advances.
                                new StartupTrial(ram, result).runPll(pll, resume);
                                ram.setInt(reg("B3"), resume);
                            }
                        }
                        if (callback != 0 && (pc == SPI_INIT || pc == TX_BASEBAND_INIT)) {
                            ram.setInt(reg("CSR"), pc == SPI_INIT ? 0x11000003 : callback);
                        }
                        if (pc == TASK && ++tasks == 2) {
                            snapshot(pc);
                            return;
                        }
                    } else if (pc == 0x11815020 || pc == 0x11815150 || pc == 0x11815170) {
                        words(pc, get("CSR"));
                    } else if (pc == 0x11815154 || pc == 0x11815158) {
                        words(pc, get("CSR"), get("B0"));
                    }
                    previous = pc;
                }
                // 0x11815020 also labels idle cycles BEFORE controller entry. Record actual
                // destinations, including same-value writes, not just changes or PC hits.
                var dest = main.code()[frame.index()].getOutput();
                step(frame, library);
                if (dest != null && dest.isRegister() && controls.contains(dest.getAddress())) {
                    if (dest.getAddress().equals(reg("CSR"))) words(1);
                    else if (dest.getAddress().equals(reg("TSR"))) words(2);
                    else throw new IllegalStateException("Unexpected startup control write");
                    snapshot(previous);
                }
            }
            throw new IllegalStateException("Missing second command dispatch");
        }
    }

    private StartupTrial startupTrial(int seed, int low, ByteArrayOutputStream result) {
        var trial = new StartupTrial(initialState(seed, new AddressSet()), result);
        trial.ram.setInt(trial.reg("CSR"), (seed == 0 ? 0 : 0x12340040) | low);
        trial.ram.setInt(trial.reg("TSR"), 0x50000000 | (low ^ (seed == 0 ? 0 : 1)));
        trial.ram.setInt(trial.reg("IER"), seed == 0 ? 0 : 0x3fa);
        trial.ram.setInt(trial.reg("ISTP"), 0x11800000);
        trial.ram.setInt(trial.reg("ICR"), 0);
        trial.ram.setInt(trial.reg("IFR"), 0x150);
        return trial;
    }

    private byte[] startupInterrupts() throws Exception {
        var body = new AddressSet(toAddr(DSP_MAIN), toAddr(0x11815177));
        var main = compileDispatch(DSP_MAIN, body, STARTUP_CALLS);
        var pll = compileLeaf(PLLC0, new AddressSet(toAddr(PLL_DELAY), toAddr(0x11814413)));
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int low = 0; low < 4; low++) {
                boolean bridge = low == (seed == 0 ? 0 : 3);
                startupTrial(seed, low, result).runMain(main, pll, bridge, 0);
            }
        }
        // Counterexamples to preserving callbacks: let SPI set GIE before UART setup,
        // then replace CSR just before the caller reads it, once clear and once set.
        for (int gie : new int[]{0, 1}) {
            var trial = startupTrial(0, gie, result);
            trial.ram.setInt(trial.reg("TSR"), 0x50000002 | gie);
            trial.runMain(main, pll, false, 0x24000002 | gie);
        }
        // GIE-set PLL entry is a separate control, not a path through main's DINT.
        var direct = new StartupTrial(initialState(0x5a5a5a5a, new AddressSet()), result);
        direct.ram.setInt(direct.reg("CSR"), 3);
        direct.ram.setInt(direct.reg("TSR"), 2);
        direct.ram.setInt(direct.reg("IER"), 0x130);
        for (String name : List.of("ISTP", "ICR", "IFR")) direct.ram.setInt(direct.reg(name), 0);
        int[] args = {1, 0x27, 0, 1, 0, 4, 5};
        int index = 0;
        for (String name : List.of("A4", "B4", "A6", "B6", "A8", "B8", "A10")) {
            direct.ram.setInt(direct.reg(name), args[index++]);
        }
        direct.runPll(pll, RETURN);
        return result.toByteArray();
    }

    private static final int PROCESS = 0x11804a84, SCOPE_CHECK = 0x1180e08c, DVS_CHECK = 0x1180af30;
    private static final int FRAME_READY = 0x11825c9c, DEMOD = 0x11813460, DEMOD_LINK = 0x11804b16;
    private static final int AM_INIT = 0x11815600, FM_INIT = 0x118101a0, SSB_INIT = 0x11815760;
    private static final int AM_RUN = 0x1181562c, FM_RUN = 0x11810270, SSB_RUN = 0x11815784;
    private static final Set<Integer> DEMOD_CALLS = Set.of(SSB_INIT, SSB_RUN, FM_INIT, FM_RUN, AM_INIT, AM_RUN);
    private static final Set<Integer> SSB_CONTINUATIONS = Set.of(0x118134ee, 0x1181352e,
        0x1181356e, 0x11813636, 0x11813676);

    private C6000PipelineCompiler.Result compileFrameTask() throws Exception {
        var body = new AddressSet(toAddr(PROCESS), toAddr(0x11804cc3));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(SCOPE_CHECK), toAddr(SCOPE_CHECK + 19));
        var memory = currentProgram.getMemory();
        var saved = new java.util.HashMap<Address, Integer>();
        try {
            // Close the graph in the disposable import. Never issue these loops:
            // switch schedules at two drained calls and stop at the third.
            for (int target : new int[]{RESTORE, DEMOD, DVS_CHECK}) {
                var at = toAddr(target);
                var header = toAddr((target & ~31) + 28);
                saved.put(at, memory.getInt(at));
                saved.put(header, memory.getInt(header));
                memory.setInt(header, 0);
                memory.setInt(at, (5 << 13) | 0x120);
                body.add(at, at.add(3));
            }
            var decoded = new AddressSet(body);
            decoded.add(toAddr(0x11804cc4), toAddr(0x11804cf7));
            decoded.add(toAddr(0x1180af20), toAddr(DVS_CHECK - 1));
            return compileRoutine(PROCESS, body, decoded);
        } finally {
            for (var word : saved.entrySet()) memory.setInt(word.getKey(), word.getValue());
        }
    }

    private record FrameRuns(C6000PipelineCompiler.Result task, C6000PipelineCompiler.Result restore,
            C6000PipelineCompiler.Result demod) {}

    private class FrameTrial extends InputCpu {
        final BytesPcodeExecutorState ram;

        FrameTrial(BytesPcodeExecutorState ram, int slot) {
            super(ram);
            this.ram = ram;
            ram.setShort(toAddr(SLOT52), (short)slot);
            if ((ram.inspectShort(toAddr(0x118320b0)) & 0xffff) != slot) {
                throw new IllegalStateException("Bad frame slot 0x52 input");
            }
        }

        void guard(long address, int size) {
            if (address < SLOT52 + 2 && address + size > SLOT52) {
                throw new IllegalStateException("Frame window touched slot 0x52");
            }
        }

        @Override
        protected void beforeLoad(PcodeOp op, AddressSpace space, byte[] off, int size) {
            guard(arithmetic.toLong(off, Purpose.LOAD), size);
        }

        @Override
        protected void afterStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] data) {
            guard(arithmetic.toLong(off, Purpose.STORE), size);
            super.afterStore(op, space, off, size, data);
        }

        void boundary(int pc, String... registers) {
            for (int i = 0; i < 4; i++) events.write(pc >>> (8 * i));
            events.write(0); // Width zero: actual entry, continuation or stop, then register words.
            for (String name : registers) {
                events.writeBytes(ram.inspectConcrete(currentProgram.getRegister(name).getAddress(), 4));
            }
        }

        void process(FrameRuns runs) throws Exception {
            var task = runs.task();
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(task.code()), library.getSymbols(getLanguage()));
            int popDelay = 0, demodDelay = 0;
            boolean scope = false;
            for (int i = 0; !frame.isFinished() && i < 5000; i++) {
                int pc = task.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == 0x11804cc4) popDelay++;
                if (pc == DEMOD_LINK) demodDelay++;
                if (pc == SAVE) boundary(pc, "A3", "B15");
                if (pc == RESTORE) {
                    if (popDelay != 5) throw new IllegalStateException("Bad frame restore delay");
                    boundary(pc, "A3", "B15");
                    runRoutine(runs.restore(), ram, this, 0);
                    return;
                }
                if (pc == SCOPE_CHECK) {
                    boundary(pc, "B3", "B15");
                    scope = true;
                }
                if (scope && pc == 0x11804ac4) {
                    boundary(pc, "B3", "B15", "A4");
                    scope = false;
                }
                if (pc == DEMOD) {
                    if (demodDelay != 5) throw new IllegalStateException("Bad frame demod delay");
                    boundary(pc, "B3", "B15", "A4", "B4");
                    demod(runs.demod());
                    return;
                }
                // Scope, RX filter state or TX path: stop before any sample work or DVS call.
                if (pc == 0x11804c88 || pc == 0x11804b20 || pc == 0x11804bf4 || pc == DVS_CHECK) {
                    boundary(pc, "B3", "B15");
                    return;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing frame exit");
        }

        void demod(C6000PipelineCompiler.Result run) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            for (int i = 0; !frame.isFinished() && i < 5000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                // A skipped SSB init reaches the continuation with the original B3.
                // On a taken CALLP the same PC labels five idle cycles before entry.
                if (DEMOD_CALLS.contains(pc) || (SSB_CONTINUATIONS.contains(pc) &&
                        ram.inspectInt(currentProgram.getRegister("B3").getAddress()) == DEMOD_LINK)) {
                    boundary(pc, "B3", "B15", "A4", "B4");
                    return; // No dispatch stub, initializer or sample body issues here.
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing RX demod dispatch");
        }

        void inputs(int ready, int scope, int tx, int key, int filter, int bank, int mode) {
            ram.setShort(toAddr(FRAME_READY), (short)ready);
            ram.setShort(toAddr(SCOPE), (short)scope);
            ram.setShort(toAddr(TX_ACTIVE), (short)tx);
            ram.setShort(toAddr(SYNC), (short)key);
            ram.setShort(toAddr(0x11832a34), (short)filter);
            ram.setInt(toAddr(0x11835d64), 0x118264a0 + 1536 * bank);
            ram.setShort(toAddr(0x1183206e), (short)mode);
        }

        void cache(int last, int dirty) {
            ram.setShort(toAddr(0x11835ec8), (short)last);
            ram.setShort(toAddr(0x11835eca), (short)dirty);
        }
    }

    private byte[] rxFrames(C6000PipelineCompiler.Result frameTask, C6000PipelineCompiler.Result restore)
            throws Exception {
        var init = compileLeaf(0x11813440, 0x11813450);
        var body = new AddressSet(toAddr(DEMOD), toAddr(0x118136c7));
        var runs = new FrameRuns(frameTask, restore, compileDispatch(DEMOD, body, DEMOD_CALLS));
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int slot : new int[]{0x0032, 0xab57}) {
                // Two separate invocations sharing initialized RAM, not a boot sequence.
                var cold = new FrameTrial(initialState(seed, new AddressSet()), slot);
                runRoutine(init, cold.ram, cold, 0);
                cold.inputs(1, 0, 0, 0, 0, 0, 5);
                cold.process(runs);
                cold.events.writeTo(result);
                // Ready, scope, TX, saved key level and scope filter tail.
                for (int[] g : new int[][]{
                        {0, 0, 0, 0, 0}, {1, 0, 0, 0, 0}, {2, 0, 0, 0, 0}, {0x8000, 0, 0, 0, 0},
                        {1, 1, 0, 0, 0}, {1, 0x8000, 1, 0, 0}, {1, 0, 1, 0, 0}, {1, 0, 1, 1, 0},
                        {1, 0, 0x8000, 0, 0}, {1, 0, 0, 0, 1}, {1, 0, 0, 0, 0x8000}}) {
                    var trial = new FrameTrial(initialState(seed, new AddressSet()), slot);
                    trial.inputs(g[0], g[1], g[2], g[3], g[4], 0, 5);
                    trial.cache(5, 0);
                    trial.process(runs);
                    trial.events.writeTo(result);
                }
                for (int mode : new int[]{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0x105, 0xffff}) {
                    for (int[] cache : new int[][]{{mode, 0}, {mode ^ 0x100, 0}, {mode, 2}, {mode ^ 1, 0x8000}}) {
                        var trial = new FrameTrial(initialState(seed, new AddressSet()), slot);
                        trial.inputs(1, 0, 0, 0, 0, 1, mode);
                        trial.cache(cache[0], cache[1]);
                        trial.process(runs);
                        trial.events.writeTo(result);
                    }
                }
            }
        }
        return result.toByteArray();
    }

    private static final Map<Integer, Integer> DEMOD_INITS = Map.of(
        AM_INIT, AM_RUN, FM_INIT, FM_RUN, SSB_INIT, SSB_RUN);
    // Guard all three histories and near-data fields even when only one mode is active.
    private static final int[][] DEMOD_WINDOWS = {{0x118325f8, 288}, {0x11833160, 112}, {0x118333b0, 40},
        {0x11835e18, 36}, {0x11835e68, 16}, {0x11835ed8, 16}};

    private C6000PipelineCompiler.Result compileDemodSetup() throws Exception {
        var body = new AddressSet(toAddr(DEMOD), toAddr(0x118136c7));
        var memory = currentProgram.getMemory();
        var saved = new java.util.HashMap<Address, Integer>();
        try {
            // Keep each initializer and its return in the caller's schedule. The first
            // full word of each sample routine closes the graph only. Unlike compileDispatch,
            // preserve the compact header shared with the end of the initializer.
            for (var init : DEMOD_INITS.entrySet()) {
                var at = toAddr(init.getValue());
                body.add(toAddr(init.getKey()), at.add(3));
                saved.put(at, memory.getInt(at));
                memory.setInt(at, (1 << 23) | (3 << 18) | (5 << 13) | 0x362);
            }
            return compileRoutine(DEMOD, body);
        } finally {
            for (var word : saved.entrySet()) memory.setInt(word.getKey(), word.getValue());
        }
    }

    private class DemodTrial extends FrameTrial {
        DemodTrial(int seed, int slot) {
            super(initialState(seed, new AddressSet()), slot);
            for (var window : DEMOD_WINDOWS) {
                var poison = new byte[window[1]];
                for (int i = 0; i < poison.length; i++) poison[i] = (byte)(0x80 | ((window[0] + i) ^ seed));
                ram.setVar(toAddr(window[0]), poison.length, false, poison);
            }
            snapshot();
        }

        void snapshot() {
            for (var window : DEMOD_WINDOWS) events.writeBytes(ram.inspectConcrete(toAddr(window[0]), window[1]));
        }

        @Override
        void demod(C6000PipelineCompiler.Result run) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int sample = 0, resume = 0, idle = 0;
            for (int i = 0; !frame.isFinished() && i < 5000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                // Return-delay cycles carry the adjacent sample PC, not a new call.
                if (pc == sample && idle > 0) {
                    idle--;
                } else if (pc == resume && resume != 0) {
                    if (idle != 0) throw new IllegalStateException("Short demod return delay");
                    boundary(pc, "B3", "B15");
                    if (sample == SSB_RUN) return; // Caller starts reading samples here.
                    resume = 0;
                } else if (DEMOD_CALLS.contains(pc)) {
                    boundary(pc, "B3", "B15", "A4", "B4");
                    if (pc == sample && resume == 0) return; // Never issue a sample stub.
                    if (sample != 0 || !DEMOD_INITS.containsKey(pc)) throw new IllegalStateException("Bad demod call");
                    sample = DEMOD_INITS.get(pc);
                    resume = ram.inspectInt(currentProgram.getRegister("B3").getAddress());
                    idle = sample == FM_RUN ? 5 : sample == SSB_RUN ? 3 : 0;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing demod return");
        }
    }

    private byte[] rxDemodSetup(C6000PipelineCompiler.Result frameTask, C6000PipelineCompiler.Result restore)
            throws Exception {
        var runs = new FrameRuns(frameTask, restore, compileDemodSetup());
        var leaves = Map.of(AM_INIT, compileLeaf(AM_INIT, AM_RUN), FM_INIT, compileLeaf(FM_INIT, FM_RUN),
            SSB_INIT, compileLeaf(SSB_INIT, SSB_RUN));
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int slot : new int[]{0x0032, 0xab57}) {
                for (int mode = 0; mode <= 10; mode++) {
                    for (int narrow : mode == 6 ? new int[]{0, 1, 2, 0x100, 0x8000, 0xffff} : new int[]{0}) {
                        var trial = new DemodTrial(seed, slot);
                        trial.inputs(1, 0, 0, 0, 0, 1, mode);
                        trial.cache(mode ^ 1, 0x8000);
                        trial.ram.setShort(toAddr(0x11832092), (short)narrow);
                        trial.process(runs);
                        trial.snapshot();
                        trial.events.writeTo(result);
                        result.writeBytes(trial.ram.inspectConcrete(toAddr(0x11835ec8), 4));
                    }
                }
                // Attribute pending stores without a caller. For SSB also supply
                // full-width A4 controls which the dispatcher never produces.
                for (int init : new int[]{AM_INIT, FM_INIT, SSB_INIT}) {
                    int[] args = init == SSB_INIT ? new int[]{0, 1, 2, 0x100, 0x8000, 0x10000, Integer.MIN_VALUE, -1}
                        : new int[]{0x11826aa0};
                    for (int arg : args) {
                        var trial = new DemodTrial(seed, slot);
                        trial.ram.setShort(toAddr(0x11832092), (short)0x100);
                        trial.ram.setInt(currentProgram.getRegister("A4").getAddress(), arg);
                        trial.boundary(init, "B3", "B15", "A4");
                        runRoutine(leaves.get(init), trial.ram, trial, 0);
                        trial.boundary(RETURN, "B3", "B15");
                        trial.snapshot();
                        trial.events.writeTo(result);
                    }
                }
            }
        }
        return result.toByteArray();
    }

    private static final int AM_SOURCE = 0x11826aa0, AM_WORK = 0x118270a0, AM_STATE = 0x118333b8;
    private static final int AM_INDEX = 0x11835e6e, AM_SP = SP - 72, AM_LINK = 0x118135f8;
    private static final int FAST_SQRT = 0x11816d60, ROOT_LINK = 0x118156cc, DC_LINK = 0x118156d4;
    private static final String[] DEMOD_SAVED = {"B2", "B3", "A10", "A11", "B10", "B11", "A12", "A13",
        "B12", "B13", "A14", "A15", "B14"};

    private class AmTrial extends FrameTrial {
        final int seed;

        AmTrial(int seed, int slot) {
            super(initialState(seed, new AddressSet()), slot);
            this.seed = seed;
            initAudioFloat(ram);
            poison(AM_SP - 56, 68);
            poison(AM_STATE - 8, 40);
            poison(AM_INDEX - 2, 8);
            poison(AM_SOURCE - 8, 3088);
        }

        void poison(int at, int size) {
            byte[] guard = new byte[size];
            for (int i = 0; i < size; i++) guard[i] = (byte)(0x80 | (seed ^ (at + i)));
            ram.setVar(toAddr(at), size, false, guard);
        }

        void reg(String name, int value) {
            ram.setInt(currentProgram.getRegister(name).getAddress(), value);
        }

        void snapshot() {
            events.writeBytes(ram.inspectConcrete(toAddr(AM_STATE - 8), 40));
            events.writeBytes(ram.inspectConcrete(toAddr(AM_INDEX - 2), 8));
            events.writeBytes(ram.inspectConcrete(toAddr(AM_SOURCE - 8), 3088));
            events.writeBytes(ram.inspectConcrete(toAddr(AM_SP - 56), 68));
        }

        // A separate synthetic stack, not the frame produced by the save under test.
        void isolatedRestore(C6000PipelineCompiler.Result restore) throws Exception {
            for (int i = 0; i < DEMOD_SAVED.length; i++) {
                reg(DEMOD_SAVED[i], seed ^ (0x71710000 + i));
                ram.setInt(toAddr(AM_SP - 48 + 4 * i), i == 1 ? AM_LINK : seed ^ (0x32320000 + i));
            }
            reg("B15", AM_SP - 56);
            boundary(RESTORE, DEMOD_SAVED);
            runRoutine(restore, ram, this, 0, AM_LINK, AM_SP);
            boundary(AM_LINK, DEMOD_SAVED);
            events.writeBytes(ram.inspectConcrete(toAddr(AM_SP - 56), 68));
        }

        void block(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result restore, int block)
                throws Exception {
            // Re-supply only the caller and input on the follow-on. The ring, index and DC pair survive.
            if (block != 4) {
                float[] history = block == 3 ? new float[]{-0.125f, 0.5f, -0.75f, 0.25f, 0.375f, -0.0625f}
                    : new float[6];
                for (int i = 0; i < 6; i++) ram.setInt(toAddr(AM_STATE + 4 * i), Float.floatToRawIntBits(history[i]));
                ram.setShort(toAddr(AM_INDEX), (short)(block == 3 ? 3 : 0));
            }
            for (int i = 0; i < 384; i++) {
                float sample = switch (block) {
                    case 0 -> 0;
                    case 1 -> i == 2 ? 1 : 0;
                    case 4 -> ((i * 17 + 31) % 257 - 128) / 133f;
                    default -> ((i * 71 + 11) % 509 - 254) / 263f;
                };
                ram.setInt(toAddr(AM_SOURCE + 4 * i), Float.floatToRawIntBits(sample));
            }
            for (int i = 0; i < DEMOD_SAVED.length; i++) reg(DEMOD_SAVED[i], seed ^ (0x61610000 + i));
            reg("B14", 0x11835d28);
            reg("B15", AM_SP);
            reg("B3", AM_LINK);
            reg("A4", AM_SOURCE);
            reg("B4", AM_WORK);
            snapshot();
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int resume = 0, delay = 0;
            for (int i = 0; !frame.isFinished() && i < 2000000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == AM_RUN) boundary(pc, "B3", "B15", "A4", "B4");
                if (pc == resume && resume != 0) {
                    if (pc == AM_RUN + 4) boundary(pc, "A3", "B15");
                    else boundary(pc, "B3", "B15", "A4");
                    resume = 0;
                } else if (pc == AM_RUN + 4 || pc == ROOT_LINK || pc == DC_LINK || pc == 0x1181574c) {
                    delay++;
                } else if (pc == SAVE || pc == FAST_SQRT || pc == BLOCK_DC || pc == RESTORE) {
                    if (delay != 5 || resume != 0) throw new IllegalStateException("Bad AM call delay");
                    delay = 0;
                    if (pc == SAVE) {
                        boundary(pc, "A3", "B15", "B3");
                        resume = AM_RUN + 4;
                    } else if (pc == RESTORE) {
                        // Stop before the graph closer. Execute the stock pop on this same state.
                        boundary(pc, "A3", "B15", "B3");
                        runRoutine(restore, ram, this, 0, AM_LINK, AM_SP);
                        boundary(AM_LINK, DEMOD_SAVED);
                        snapshot();
                        return;
                    } else if (pc == FAST_SQRT) {
                        boundary(pc, "B3", "B15", "A4");
                        resume = ROOT_LINK;
                    } else {
                        boundary(pc, "B3", "B15", "A4", "B4");
                        resume = DC_LINK;
                    }
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing AM epilogue");
        }
    }

    private byte[] rxAmEnvelope(C6000PipelineCompiler.Result restore) throws Exception {
        var body = new AddressSet(toAddr(AM_RUN), toAddr(0x1181574b));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(FAST_SQRT), toAddr(0x11816deb));
        body.add(toAddr(BLOCK_DC), toAddr(0x11811aa7));
        var run = compileToRestore(AM_RUN, body, Set.of(), new AddressSet());
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            var isolated = new AmTrial(seed, 0x32);
            isolated.isolatedRestore(restore);
            isolated.events.writeTo(result);
            for (int slot : new int[]{0x32, 0xab57}) {
                for (int block = 0; block < 4; block++) {
                    var trial = new AmTrial(seed, slot);
                    trial.block(run, restore, block);
                    if (block == 3) trial.block(run, restore, 4);
                    trial.events.writeTo(result);
                }
            }
        }
        return result.toByteArray();
    }

    private static final int SSB_STATE = 0x11833168, SSB_PHASE = 0x11835edc, SSB_LINK = 0x118136b0;
    private static final int SSB_STACK = 0x11834a98, SSB_SOURCE = 0x11826aa0;
    private static final int[][] SSB_WINDOWS = {{SSB_SOURCE - 8, 4624}, {SSB_STATE - 8, 112},
        {0x11833260, 96}, {SSB_PHASE - 4, 12}, {SSB_STACK, SP - 64 - SSB_STACK}};
    private static final int[] SSB_LINKS = {SSB_RUN + 4, 0x11815850, 0x1181586c, 0x1181588c, 0x118158b4, 0x118158c0};

    // The 384-word sections spend most of their time tracking initialized spans
    // of p-code temporaries. Only UNIQUE uses these pages, never registers or RAM.
    private static class SsbTemporaries extends BytesPcodeExecutorStatePiece {
        static final int PAGE_BITS = 12, PAGE_SIZE = 1 << PAGE_BITS;
        // Bit 8 marks an initialized byte, including a stored zero.
        private final Map<Long, short[]> pages = new java.util.HashMap<>();

        SsbTemporaries(Language language, PcodeStateCallbacks callbacks) {
            super(language, callbacks);
        }

        @Override
        protected void setUnique(long offset, int size, byte[] value, PcodeStateCallbacks cb) {
            for (int i = 0; i < size;) {
                long at = offset + i;
                short[] page = pages.computeIfAbsent(at >>> PAGE_BITS, k -> new short[PAGE_SIZE]);
                for (int j = (int)at & (PAGE_SIZE - 1); j < PAGE_SIZE && i < size; j++, i++) {
                    page[j] = (short)(0x100 | (value[i] & 0xff));
                }
            }
            cb.dataWritten(this, uniqueSpace.getAddress(offset), size, value);
        }

        @Override
        protected byte[] getUnique(long offset, int size, Reason reason, PcodeStateCallbacks cb) {
            byte[] result = new byte[size];
            AddressSet missing = null;
            for (int i = 0; i < size;) {
                long at = offset + i;
                short[] page = pages.get(at >>> PAGE_BITS);
                for (int j = (int)at & (PAGE_SIZE - 1); j < PAGE_SIZE && i < size; j++, i++) {
                    if (page == null || page[j] == 0) {
                        if (missing == null) missing = new AddressSet();
                        missing.add(uniqueSpace.getAddress(offset + i));
                    } else result[i] = (byte)page[j];
                }
            }
            if (missing != null) {
                cb.readUninitialized(this, missing, reason);
                throw new IllegalStateException("Missing SSB temporary");
            }
            return result;
        }

        @Override
        public void clear() {
            super.clear();
            pages.clear();
        }
    }

    private static class SsbState extends BytesPcodeExecutorState {
        SsbState(Language language, PcodeStateCallbacks callbacks) {
            super(new SsbTemporaries(language, callbacks));
        }
    }

    private BytesPcodeExecutorState ssbState(int seed) {
        return initializeRegisters(seed, new SsbState(currentProgram.getLanguage(),
            stateCallbacks(new AddressSet(), null)));
    }

    private void requireMissingTemporary(BytesPcodeExecutorState state, Address at, int size) {
        try {
            state.getVar(at, size, false, Reason.EXECUTE_READ);
        } catch (IllegalStateException e) {
            if ("Uninitialized read".equals(e.getMessage())) return;
            throw e;
        }
        throw new IllegalStateException("SSB temporary hole went undetected");
    }

    private void checkSsbTemporaries() {
        var at = currentProgram.getLanguage().getAddressFactory().getUniqueSpace()
            .getAddress(SsbTemporaries.PAGE_SIZE - 4);
        var ssb = ssbState(0);
        requireMissingTemporary(ssb, at, 1);
        for (var state : List.of(initialState(0, new AddressSet()), ssb)) {
            byte[] input = {0, 1, 2, 3, 4, 5, 6, 7};
            state.setVar(at, 8, false, input);
            input[0] = 1;
            state.getVar(at, 8, false, Reason.EXECUTE_READ)[7] = 0;
            state.setVar(at.add(3), 2, false, new byte[]{-1, 0});
            byte[] expected = {0, 1, 2, -1, 0, 5, 6, 7};
            for (int width : new int[]{1, 2, 4, 8}) {
                for (int i = 0; i + width <= expected.length; i++) {
                    if (!Arrays.equals(state.getVar(at.add(i), width, false, Reason.EXECUTE_READ),
                            Arrays.copyOfRange(expected, i, i + width))) {
                        throw new IllegalStateException("SSB temporary overlap or alias");
                    }
                }
            }
            state.setVar(at.add(9), 1, false, new byte[]{0});
            requireMissingTemporary(state, at.add(6), 4);
            requireMissingTemporary(state, at.subtract(1), 8);
            state.clear();
            requireMissingTemporary(state, at, 8);
        }
    }

    private class SsbTrial extends FrameTrial {
        SsbTrial(int seed, int slot, int block) throws Exception {
            super(ssbState(seed), slot);
            initAudioFloat(ram);
            for (var window : SSB_WINDOWS) {
                var guard = new byte[window[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | ((window[0] + i) ^ seed));
                ram.setVar(toAddr(window[0]), guard.length, false, guard);
            }
            loadCoefficients(ram, SSB_STATE + 64, 16, 0x1181a7d0);
            loadCoefficients(ram, SSB_STATE + 80, 16, 0x1181a7e8);
            loadCoefficients(ram, 0x11833268, 48, 0x1181a680);
            loadCoefficients(ram, 0x11833298, 32, 0x1181a6b8);
            int mode = switch (block) { case 8 -> 1; case 9 -> 2; case 10 -> 7; default -> 0; };
            inputs(1, 0, 0, 0, 0, 1, mode);
            if (block >= 4 && block < 8) cache(mode, 0);
            else cache(mode ^ 1, 0x8000);
            ram.setShort(toAddr(SSB_PHASE), (short)(block < 8 ? block % 4 : 0));
            for (int i = 0; i < 16; i++) {
                float value = ((i & 1) == 0 ? i + 1 : -i - 1) / 1024f;
                if (i == 15 && block == 11) value = 0.375f;
                ram.setInt(toAddr(SSB_STATE + 4 * i), Float.floatToRawIntBits(value));
            }
            for (int i = 0; i < 384; i++) {
                float value = block == 12 ? (i == 352 ? 1 : i == 353 ? -1 : 0) : ((i * 71 + 11) % 509 - 254) / 263f;
                ram.setInt(toAddr(SSB_SOURCE + 4 * i), Float.floatToRawIntBits(value));
            }
        }

        void snapshot() {
            for (var window : SSB_WINDOWS) events.writeBytes(ram.inspectConcrete(toAddr(window[0]), window[1]));
        }

        @Override
        void demod(C6000PipelineCompiler.Result run) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            boolean initialized = false, scaling = false;
            int delay = 0;
            for (int i = 0; !frame.isFinished() && i < 500000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (SSB_CONTINUATIONS.contains(pc)) {
                    if (initialized) {
                        if (delay != 3) throw new IllegalStateException("Bad SSB init return delay");
                        boundary(pc, "B3", "B15");
                        delay = 0;
                        scaling = true;
                    } else if (ram.inspectInt(currentProgram.getRegister("B3").getAddress()) == DEMOD_LINK) {
                        boundary(pc, "B3", "B15", "A4", "B4");
                        scaling = true;
                    } else delay++;
                } else if (pc == SSB_INIT) {
                    if (delay != 5) throw new IllegalStateException("Bad SSB init call delay");
                    boundary(pc, "B3", "B15", "A4", "B4");
                    initialized = true;
                    delay = 0;
                } else if (pc == SSB_RUN && !scaling && initialized) {
                    delay++; // Adjacent PC during the initializer's return, not a call.
                } else if (pc == SSB_LINK) {
                    // The last scaled pair is still in flight on the first of these cycles.
                    if (++delay == 1) boundary(pc, "B3", "B15");
                } else if (DEMOD_CALLS.contains(pc)) {
                    if (pc != SSB_RUN || !scaling || delay != 5) throw new IllegalStateException("Bad SSB call");
                    boundary(pc, "B3", "B15", "A4", "B4", "A9");
                    return; // The nested CALLP needs its own schedule. Never issue the graph closer.
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing SSB entry");
        }

        void samples(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result restore) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int call = 0, delay = 0, resume = 0;
            for (int i = 0; !frame.isFinished() && i < 10000000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == resume && resume != 0) {
                    // The section uses B3 as scratch after taking its return branch.
                    if (call == 1) boundary(pc, "A3", "B15");
                    else boundary(pc, "B15");
                    resume = 0;
                } else if (pc == SSB_LINKS[call]) {
                    if (++delay == 1) boundary(pc, "B15");
                } else if (pc == SAVE || pc == SECTION || pc == RESTORE) {
                    int expected = call == 0 ? SAVE : call == 5 ? RESTORE : SECTION;
                    if (pc != expected || delay != 5 || resume != 0) throw new IllegalStateException("Bad SSB path");
                    if (pc == RESTORE) {
                        boundary(pc, "A3", "B15");
                        runRoutine(restore, ram, this, 0, SSB_LINK, SP - 72);
                        boundary(SSB_LINK, DEMOD_SAVED);
                        return;
                    }
                    if (pc == SAVE) boundary(pc, "A3", "B15", "B3");
                    else boundary(pc, "B3", "B15", "A4", "B4", "A6", "B6", "A8", "B8");
                    resume = SSB_LINKS[call++];
                    delay = 0;
                } else if (pc > 0x118158b4 && pc <= 0x118158c7) {
                    throw new IllegalStateException("Past SSB epilogue");
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing SSB restore");
        }
    }

    private void writeRxSsbQuadrature(Path output, C6000PipelineCompiler.Result frameTask,
            C6000PipelineCompiler.Result restore) throws Exception {
        checkSsbTemporaries();
        var runs = new FrameRuns(frameTask, restore, compileDemodSetup());
        var body = new AddressSet(toAddr(SSB_RUN), toAddr(0x118158b7));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(SECTION), toAddr(0x11811be3));
        var lookahead = new AddressSet(toAddr(0x118158b8), toAddr(0x118158c7));
        var run = compileToRestore(SSB_RUN, body, Set.of(), lookahead);
        int ordinal = 0;
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int slot : new int[]{0x32, 0xab57}) {
                for (var range : new int[][]{{0, 8}, {8, 13}}) {
                    int firstBlock = range[0], endBlock = range[1];
                    int expectedSize = firstBlock == 0 ? 706440 : 441851;
                    var result = new ByteArrayOutputStream(expectedSize);
                    for (int i = 0; i < 4; i++) result.write(ordinal >>> (8 * i));
                    for (int block = firstBlock; block < endBlock; block++) {
                        var trial = new SsbTrial(seed, slot, block);
                        if (block == firstBlock) {
                            // Take the coefficient prefix from initialized trial RAM before any DSP execution.
                            result.writeBytes(trial.ram.inspectConcrete(toAddr(SSB_STATE + 64), 16));
                            result.writeBytes(trial.ram.inspectConcrete(toAddr(SSB_STATE + 80), 16));
                            result.writeBytes(trial.ram.inspectConcrete(toAddr(0x11833268), 48));
                            result.writeBytes(trial.ram.inspectConcrete(toAddr(0x11833298), 32));
                        }
                        trial.snapshot();
                        trial.process(runs);
                        trial.samples(run, restore);
                        trial.snapshot();
                        trial.events.writeTo(result);
                    }
                    if (result.size() != expectedSize) throw new IllegalStateException("Unexpected RX SSB frame size");
                    var name = String.format(Locale.ROOT, "rx-ssb-%08x-%04x-%02d-%02d", seed, slot, firstBlock, endBlock);
                    Files.write(output.resolveSibling(name), result.toByteArray(),
                        java.nio.file.StandardOpenOption.CREATE_NEW);
                    ordinal++;
                }
            }
        }
    }

    private static final int FM_ATAN2 = 0x11814620, FM_REDUCED = 0x11814708, FM_LINK = 0x11810490;
    private static final int FM_WINDOW = 0x11810410, FM_STOP = 0x11810500, FM_STACK = SP - 160;
    private static final int FM_HISTORY = 0x11835e24, FM_WORK = 0x118270a0;
    private static final int[][] FM_RAM = {{FM_STACK, 128}, {FM_HISTORY - 4, 24}, {FM_WORK + 12, 24}};

    private class FmTrial extends InputCpu {
        final BytesPcodeExecutorState ram;

        FmTrial(int seed) {
            this(seed, initialState(seed, new AddressSet()));
        }

        FmTrial(int seed, BytesPcodeExecutorState ram) {
            super(ram);
            this.ram = ram;
            initAudioFloat(ram);
            for (int a = ERRNO - 4; a <= ERRNO + 4; a += 4) ram.setInt(toAddr(a), seed ^ a);
        }

        void boundary(int pc, String... registers) {
            for (int i = 0; i < 4; i++) events.write(pc >>> (8 * i));
            events.write(0);
            for (String name : registers) {
                events.writeBytes(ram.inspectConcrete(currentProgram.getRegister(name).getAddress(), 4));
            }
        }

        void window(int seed, float scale, float[] pairs) {
            for (var area : FM_RAM) {
                for (int a = area[0]; a < area[0] + area[1]; a += 4) ram.setInt(toAddr(a), seed ^ a);
            }
            ram.setInt(currentProgram.getRegister("B15").getAddress(), FM_STACK);
            ram.setInt(currentProgram.getRegister("A0").getAddress(), FM_WORK);
            ram.setInt(currentProgram.getRegister("A11").getAddress(), 4);
            ram.setInt(toAddr(FM_STACK + 80), 8);
            float[] history = {pairs[0], pairs[1], scale, pairs[2]};
            for (int i = 0; i < 4; i++) {
                ram.setInt(toAddr(FM_HISTORY + 4 * i), Float.floatToRawIntBits(history[i]));
                ram.setInt(toAddr(FM_STACK + 8 + 4 * i), Float.floatToRawIntBits(pairs[3 + 2 * i]));
                ram.setInt(toAddr(FM_STACK + 24 + 4 * i), Float.floatToRawIntBits(pairs[4 + 2 * i]));
            }
        }

        void execute(C6000PipelineCompiler.Result run, boolean isolated, ByteArrayOutputStream result) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            boolean called = false, stopped = false;
            int delay = 0;
            for (int i = 0; !frame.isFinished() && i < 200000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == FM_LINK) {
                    // The continuation also labels the five idle cycles before the call.
                    if (called) {
                        boundary(pc, "B3", "B15", "A4");
                        called = false;
                    } else delay++;
                } else if (pc == FM_ATAN2) {
                    if (called || delay != (isolated ? 0 : 5)) throw new IllegalStateException("Bad FM phase call");
                    delay = 0;
                    called = true;
                    boundary(pc, "B3", "B15", "A4", "B4");
                } else if (pc == FM_REDUCED) {
                    boundary(pc, "B3", "B15", "A4", "B0");
                } else if (pc == FM_STOP) {
                    boundary(pc, "B15", "B14", "A10", "B10", "A11", "B11", "A0", "B0");
                    stopped = true;
                    break; // No outer-loop issue, including the temporary graph closer.
                }
                step(frame, library);
            }
            if (delay != 0 || called != isolated || stopped == isolated) {
                throw new IllegalStateException("Missing FM boundary");
            }
            if (isolated) {
                if (!frame.isBranch() || ram.inspectInt(getLanguage().getProgramCounter().getAddress()) != RETURN) {
                    throw new IllegalStateException("Missing phase return");
                }
                boundary(RETURN, "B3", "B15", "A4");
            } else {
                for (var area : FM_RAM) events.writeBytes(ram.inspectConcrete(toAddr(area[0]), area[1]));
            }
            events.writeBytes(ram.inspectConcrete(toAddr(ERRNO - 4), 12));
            events.writeTo(result);
        }
    }

    private byte[] rxFmPhase() throws Exception {
        var math = new AddressSet(toAddr(FM_ATAN2), toAddr(0x118146bf));
        math.add(toAddr(FM_REDUCED), toAddr(0x118147db));
        var isolated = compileRoutine(FM_ATAN2, math);
        var body = math.union(new AddressSet(toAddr(FM_WINDOW), toAddr(FM_STOP + 3)));
        var memory = currentProgram.getMemory();
        var stop = toAddr(FM_STOP);
        int saved = memory.getInt(stop);
        C6000PipelineCompiler.Result linked;
        try {
            memory.setInt(stop, (5 << 13) | 0x120);
            linked = compileRoutine(FM_WINDOW, body);
        } finally {
            memory.setInt(stop, saved);
        }
        float cut = 1f / 256, below = Math.nextDown(1f);
        float[][] magnitudes = {{0, 0}, {0, 1}, {1, 0}, {cut, 1}, {1, cut}, {.5f, 1}, {1, .5f},
            {.75f, 1}, {1, 1}, {below, 1}, {1, below}, {.731f, .821f}, {.821f, .731f}, {.5f, .75f}, {cut, 9f / 16}};
        // Previous I/Q and held phase, then four synthetic pairs after filtering.
        float[][] windows = {
            {1, 0, .5f, cut, -1, 1, 0, 0, 0, 1, 0},
            {1, 0, .5f, -cut, 1, 1, 0, 0, 0, 1, 0},
            {1, 0, .5f, 1, 0, 0, 1, 0, -1, -1, 0},
            {1, 0, .5f, 0, 0, 0, 0, 1, 0, 1, 0},
            {1, 0, .5f, -.5f, -1, 0, 1, -1, 0, .5f, 1},
            {.5f, -.5f, -.25f, .5f, .5f, 1, .5f, .5f, 0, -.5f, 1}
        };
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (float[] pair : magnitudes) {
                for (float y : new float[]{pair[0], -pair[0]}) {
                    for (float x : new float[]{pair[1], -pair[1]}) {
                        var trial = new FmTrial(seed);
                        trial.ram.setInt(currentProgram.getRegister("A4").getAddress(), Float.floatToRawIntBits(y));
                        trial.ram.setInt(currentProgram.getRegister("B4").getAddress(), Float.floatToRawIntBits(x));
                        trial.execute(isolated, true, result);
                    }
                }
            }
            for (float scale : new float[]{2.4f, 4.8f}) {
                for (float[] pairs : windows) {
                    var trial = new FmTrial(seed);
                    trial.window(seed, scale, pairs);
                    trial.execute(linked, false, result);
                }
            }
        }
        return result.toByteArray();
    }

    private static final int FM_AF = 0x11810510, TAP = 0x1180ffa0, DETECT = 0x1180fca4;
    private static final int FM_AF_END = 0x11810654, TAP_END = 0x11810198;
    private static final int TAP_LINK = 0x11810524, TONE = 0x11832094, COLLECT = 0x1182e578;
    private static final Set<Integer> TAP_LINKS = Set.of(0x1180ffa4, 0x11810024, 0x11810040,
        0x11810064, 0x1181008c, 0x118101a0);
    private static final Set<Integer> AF_LINKS = Set.of(0x11810514, TAP_LINK, 0x11810550, 0x1181057c,
        0x118105c4, 0x11810610, 0x11810630, 0x11810650, 0x11810658);
    private static final int[][] AF_WINDOWS = {
        {FM_WORK - 8, 208}, {0x11832688, 80}, {0x1182e540, 4160}, {0x11828898, 8208},
        {0x11832050, 8}, {SP - 896, 8}, {SP + 4, 8}
    };

    private C6000PipelineCompiler.Result compileFmAf(boolean tap) throws Exception {
        // The tap needs its own nested calls. The outer graph has only a return
        // bridge there. No detector or restore graph closer may execute.
        int start = tap ? TAP : FM_AF, end = tap ? TAP_END : FM_AF_END;
        var body = new AddressSet(toAddr(start), toAddr(end - 1));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(SECTION), toAddr(0x11811be3));
        var lookahead = new AddressSet(toAddr(end), toAddr(tap ? 0x118101b3 : 0x1181065f));
        return compileToRestore(start, body, Set.of(tap ? DETECT : TAP), lookahead);
    }

    private record AfInput(int tone, int cache, int gate, int phase, int cursor, int mode, int slot) {}

    private class AfTrial extends FrameTrial {
        AfTrial(AfInput input, boolean impulse) throws Exception {
            super(initialState(impulse ? 0 : 0x5a5a5a5a, new AddressSet()), input.slot());
            initAudioFloat(ram);
            for (var area : AF_WINDOWS) {
                var guard = new byte[area[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | ((area[0] + i) ^ (impulse ? 0 : 0x5a)));
                ram.setVar(toAddr(area[0]), guard.length, false, guard);
            }
            loadCoefficients(ram, 0x1182e4f0, 48, 0x1181a620);
            loadCoefficients(ram, 0x1182e520, 32, 0x1181a658);
            loadCoefficients(ram, 0x11832720, 12, 0x1181a148);
            loadCoefficients(ram, 0x11832730, 8, 0x1181a160);
            loadCoefficients(ram, 0x11832740, 12, 0x1181a170);
            loadCoefficients(ram, 0x11832750, 8, 0x1181a188);
            loadCoefficients(ram, 0x11832760, 12, 0x1181a198);
            loadCoefficients(ram, 0x11832770, 8, 0x1181a1b0);
            loadCoefficients(ram, 0x11832780, 36, 0x1181a1c0);
            loadCoefficients(ram, 0x118327a8, 24, 0x1181a1f0);
            ram.setInt(currentProgram.getRegister("A4").getAddress(), FM_WORK);
            ram.setShort(toAddr(0x1183206e), (short)input.mode());
            ram.setShort(toAddr(TONE), (short)input.tone());
            ram.setShort(toAddr(0x1182e562), (short)input.phase());
            ram.setShort(toAddr(0x1182e564), (short)input.cursor());
            ram.setShort(toAddr(0x1182e566), (short)input.cache());
            ram.setShort(toAddr(0x1182e568), (short)input.gate());
            for (int i = 0; i < 48; i++) {
                float x = impulse ? (i == 0 ? 1 : 0) : ((i * 37 + 3) % 89 - 44) / 47f;
                ram.setInt(toAddr(FM_WORK + 4 * i), Float.floatToRawIntBits(x));
            }
            for (int i = 0; i < 24; i++) {
                float x = impulse ? 0 : ((i & 1) == 0 ? i + 1 : -i - 1) / 2048f;
                int address = i < 8 ? 0x1182e540 + 4 * i : 0x11832690 + 4 * (i - 8);
                ram.setInt(toAddr(address), Float.floatToRawIntBits(x));
            }
            for (int i = 0; i < 1024; i++) {
                ram.setInt(toAddr(COLLECT + 4 * i), Float.floatToRawIntBits((i - 511) / 512f));
            }
        }

        // Both schedules share the same RAM and registers. Stop the caller too
        // if the tap reaches the detector instead of returning.
        boolean executeAf(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result tap,
                C6000PipelineCompiler.Result restore) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            boolean inner = tap == null;
            int delay = 0, resume = 0, detectorLink = 0;
            boolean section = false;
            for (int i = 0; !frame.isFinished() && i < 1500000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == resume && resume != 0) {
                    if (section) boundary(pc, "B15"); // Before the second history store.
                    resume = 0;
                } else if (pc == 0x11810194) {
                    // Five idle labels on detector entry, or one actual restore call.
                    detectorLink++;
                } else if ((inner ? TAP_LINKS : AF_LINKS).contains(pc)) {
                    delay++;
                } else if (inner ? pc >= TAP_END && pc < FM_RUN : pc >= FM_AF_END && pc < 0x11810660) {
                    throw new IllegalStateException("Past FM AF or tap epilogue");
                } else if (pc == SAVE || pc == SECTION || pc == RESTORE || pc == DETECT || (pc == TAP && !inner)) {
                    int expected = pc == DETECT ? 5 : inner && pc == RESTORE ? 1 : 0;
                    if (detectorLink != expected || delay != (pc == DETECT ? 0 : 5) || resume != 0) {
                        throw new IllegalStateException("Bad FM AF call delay");
                    }
                    delay = 0;
                    section = pc == SECTION;
                    String link = pc == SAVE || pc == RESTORE ? "A3" : "B3";
                    resume = ram.inspectInt(currentProgram.getRegister(link).getAddress());
                    if (pc == SAVE) {
                        boundary(pc, "A3", "B15", "B3");
                    } else if (pc == TAP) {
                        boundary(pc, "B3", "B15", "A4");
                        if (!executeAf(tap, null, restore)) return false;
                    } else if (pc == RESTORE) {
                        boundary(pc, "A3", "B15");
                        int target = inner ? TAP_LINK : RETURN;
                        runRoutine(restore, ram, this, 0, target, inner ? SP - 448 : SP);
                        boundary(target, DEMOD_SAVED);
                        return true;
                    } else {
                        boundary(pc, "B3", "B15", "A4", "B4", "A6", "B6", "A8", "B8");
                        if (pc == DETECT) return false;
                    }
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing FM AF boundary");
        }
    }

    private byte[] rxFmAf(C6000PipelineCompiler.Result restore) throws Exception {
        var tap = compileFmAf(true);
        var af = compileFmAf(false);
        // Impulse pair, then asymmetric samples with distinct histories.
        // Cases 3-6 change only the cached gate, mode or slot relative to 3.
        var cases = List.of(
            new AfInput(0, 50, 1, 0, 41, 6, 0x32),
            new AfInput(3, 50, 1, 0, 41, 6, 0x32),
            new AfInput(0, 2, 1, 4, 1014, 6, 0x32),
            new AfInput(3, 2, 0, 4, 1014, 6, 0x32),
            new AfInput(3, 2, 1, 4, 1014, 6, 0x32),
            new AfInput(3, 2, 0, 4, 1014, 5, 0x32),
            new AfInput(3, 2, 0, 4, 1014, 6, 0xab57),
            new AfInput(3, 2, 1, 1, 1014, 6, 0x32),
            new AfInput(3, 1, 0, 0, 1015, 6, 0x32),
            new AfInput(3, 2, 1, 2, 503, 6, 0x32),
            new AfInput(3, 2, 1, 3, 0, 6, 0x32));
        var result = new ByteArrayOutputStream();
        for (int i = 0; i < cases.size(); i++) {
            var trial = new AfTrial(cases.get(i), i < 2);
            trial.executeAf(af, tap, restore);
            for (var area : AF_WINDOWS) trial.events.writeBytes(trial.ram.inspectConcrete(toAddr(area[0]), area[1]));
            trial.events.writeTo(result);
        }
        return result.toByteArray();
    }

    private static final int AF_NOTCH_ROUTE = 0x11809264, AF_NOTCH_LINK = 0x1180928c;
    private static final int AF_NOTCH_RUN = 0x1180ca8c, AF_NOTCH_END = 0x1180cfd0;
    private static final int AF_NOTCH_COMMAND = 0x11832082, AF_NOTCH_SELECTOR = 0x11835ea0;
    private static final int AF_NOTCH_BANK_BYTES = 116, AF_NOTCH_SAMPLE_BYTES = 192;
    private static final int AF_NOTCH_CALLER_SP = SP - 0x1000, AF_NOTCH_FRAME = AF_NOTCH_CALLER_SP - 56 - 0x308;
    private static final int AF_NOTCH_SAMPLES = AF_NOTCH_CALLER_SP + 0xc08;
    private static final int AF_NOTCH_REFRESH = 0x1180cb00, AF_NOTCH_DISABLE = 0x1180cc72;
    private static final int[][] AF_NOTCH_WINDOWS = {{AF_NOTCH_SAMPLES - 8, 208}, {AF_NOTCH - 8, 248},
        {AF_NOTCH_SELECTOR - 4, 20}, {AF_NOTCH_COMMAND - 4, 10}, {AF_NOTCH_FRAME - 8, 8},
        {AF_NOTCH_CALLER_SP + 4, 8}};

    private record AfNotchCase(int bank, int cache, int command, boolean currentReady, boolean previousReady,
            int count, float gain, int seed, int blocks) {}

    private C6000PipelineCompiler.Result compileAfNotchRoute() throws Exception {
        // Run the mode checks and stock caller packets. FM is a return bridge;
        // the first packet of each possible terminal callee is a stop, never issued.
        var body = new AddressSet(toAddr(AF_NOTCH_ROUTE), toAddr(AF_NOTCH_LINK - 1));
        var memory = currentProgram.getMemory();
        var saved = new java.util.HashMap<Address, Integer>();
        C6000PacketContext.prime(currentProgram, body, monitor);
        var decoder = new ghidra.app.util.PseudoDisassembler(currentProgram);
        try {
            for (int target : new int[]{AF_NOTCH_RUN, AF_NOTCH_LINK, FM_AF}) {
                var at = toAddr(target);
                if (decoder.disassemble(at).getLength() != 4) throw new IllegalStateException("Compact AF route target");
                saved.put(at, memory.getInt(at));
                // Preserve any compact header. A BNOP displacement is relative to the
                // fetch packet and counts halfwords only when a header is present.
                int header = memory.getInt(toAddr((target & ~31) + 28));
                int displacement = (target & 31) >> (header >>> 28 == 14 ? 1 : 2);
                int bridge = (1 << 23) | (3 << 18) | (5 << 13) | 0x362;
                memory.setInt(at, target == FM_AF ? bridge : (displacement << 16) | (5 << 13) | 0x120);
                body.add(at, at.add(3));
            }
            return compileRoutine(AF_NOTCH_ROUTE, body);
        } finally {
            for (var entry : saved.entrySet()) memory.setInt(entry.getKey(), entry.getValue());
        }
    }

    private C6000PipelineCompiler.Result compileAfNotchRun() throws Exception {
        var body = new AddressSet(toAddr(AF_NOTCH_RUN), toAddr(AF_NOTCH_REFRESH + 3));
        body.add(toAddr(AF_NOTCH_DISABLE), toAddr(AF_NOTCH_END - 1));
        body.add(toAddr(SAVE), toAddr(SAVE + 19));
        body.add(toAddr(SECTION), toAddr(0x11811be3));
        var lookahead = new AddressSet(toAddr(AF_NOTCH_REFRESH + 4), toAddr(0x1180cb27));
        var memory = currentProgram.getMemory();
        var refresh = toAddr(AF_NOTCH_REFRESH);
        int instruction = memory.getInt(refresh);
        try {
            // Close only the coefficient branch, which is not part of a prepared trial.
            // The dispatcher rejects reaching this packet before it issues the substitute.
            memory.setInt(refresh, (5 << 13) | 0x120);
            return compileToRestore(AF_NOTCH_RUN, body, Set.of(), lookahead);
        } finally {
            memory.setInt(refresh, instruction);
        }
    }

    private byte[] rxAfManualNotch(C6000PipelineCompiler.Result restore) throws Exception {
        var caller = compileAfNotchRoute();
        var run = compileAfNotchRun();
        var out = new ByteArrayOutputStream();
        for (int mode = 0; mode < 10; mode++) afNotchRoute(caller, mode, out);
        int seed = 0x5a5a5a5a;
        var cases = List.of(
            new AfNotchCase(0, 0x8000, 0x8000, true, true, 30, .25f, seed, 1),
            new AfNotchCase(1, 7, 7, false, false, 360, .5f, seed, 1),
            new AfNotchCase(0, 3, 3, true, false, 17, .5f, 0, 2),
            new AfNotchCase(1, 0x1003, 0x1003, false, true, 180, .25f, seed, 1),
            new AfNotchCase(1, 9, 0, true, false, 360, 1, seed, 1),
            new AfNotchCase(0, 0x1009, 0x8000, true, true, 360, .5f, seed, 1),
            new AfNotchCase(1, 7, 7, true, true, 359, .25f, seed, 2),
            new AfNotchCase(0, 5, 5, true, true, 360, 1, seed, 1));
        for (int i = 0; i < cases.size(); i++) {
            var trial = new AfNotchTrial(cases.get(i), new AddressSet());
            for (int block = 0; block < cases.get(i).blocks(); block++) trial.block(run, restore, i, block, out);
        }
        return out.toByteArray();
    }

    private void afNotchRoute(C6000PipelineCompiler.Result caller, int mode, ByteArrayOutputStream out)
            throws Exception {
        var writes = new AddressSet();
        var ram = initialState(0x5a5a5a5a, writes);
        ram.setInt(currentProgram.getRegister("A10").getAddress(), mode);
        ram.setInt(currentProgram.getRegister("A13").getAddress(), 0);
        ram.setInt(currentProgram.getRegister("B15").getAddress(), AF_NOTCH_CALLER_SP);
        var cpu = new PcodeExecutor<byte[]>(ram, Reason.EXECUTE_READ);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(caller.code()), library.getSymbols(cpu.getLanguage()));
        int fmLink = 0, fmSamples = 0;
        for (int i = 0; !frame.isFinished() && i < 10000; i++) {
            int pc = caller.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
            int link = ram.inspectInt(currentProgram.getRegister("B3").getAddress());
            int samples = ram.inspectInt(currentProgram.getRegister("A4").getAddress());
            if (pc == FM_AF) {
                if (fmLink != 0) throw new IllegalStateException("Repeated FM call in AF notch routing");
                fmLink = link;
                fmSamples = samples;
            } else if (pc == AF_NOTCH_RUN || pc == AF_NOTCH_LINK && link == RETURN) {
                if (!writes.isEmpty()) throw new IllegalStateException("Unexpected write from AF notch routing");
                afNotchWords(out, mode, fmLink, fmSamples, pc, link,
                    ram.inspectInt(currentProgram.getRegister("B15").getAddress()), pc == AF_NOTCH_RUN ? samples : 0);
                return;
            }
            cpu.step(frame, library);
        }
        throw new IllegalStateException("Missing AF notch routing stop");
    }

    private static void afNotchWords(ByteArrayOutputStream out, int... words) {
        for (int value : words) for (int i = 0; i < 4; i++) out.write(value >>> (8 * i));
    }

    private class AfNotchTrial extends PcodeExecutor<byte[]> {
        final BytesPcodeExecutorState ram;
        final AddressSet writes;
        final AfNotchCase controls;

        AfNotchTrial(AfNotchCase controls, AddressSet writes) {
            this(controls, writes, initialState(controls.seed(), writes));
        }

        private AfNotchTrial(AfNotchCase controls, AddressSet writes, BytesPcodeExecutorState ram) {
            super(ram, Reason.EXECUTE_READ);
            this.ram = ram;
            this.writes = writes;
            this.controls = controls;
            for (var window : AF_NOTCH_WINDOWS) {
                var guard = new byte[window[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | (controls.seed() ^ (window[0] + i)));
                ram.setVar(toAddr(window[0]), window[1], false, guard);
            }
            ram.setShort(toAddr(AF_NOTCH_COMMAND), (short)controls.command());
            ram.setShort(toAddr(AF_NOTCH_SELECTOR), (short)controls.bank());
            ram.setInt(toAddr(AF_NOTCH_SELECTOR + 4), controls.count());
            put(AF_NOTCH_SELECTOR + 8, controls.gain());
            for (int bank = 0; bank < 2; bank++) {
                int base = AF_NOTCH + bank * AF_NOTCH_BANK_BYTES;
                boolean current = bank == controls.bank();
                ram.setShort(toAddr(base), (short)(current ? controls.cache() : 0x8000));
                ram.setShort(toAddr(base + 112), (short)((current ? controls.currentReady() : controls.previousReady()) ? bank + 1 : 0));
                put(base + 32, bank == 0 ? .625f : .75f);
                put(base + 36, bank == 0 ? .125f : -.0625f);
                put(base + 40, bank == 0 ? -.0625f : .03125f);
                put(base + 52, bank == 0 ? -.125f : .0625f);
                put(base + 56, bank == 0 ? .0625f : -.03125f);
                for (int section = 0; section < 6; section++) {
                    int history = base + 64 + 8 * section;
                    put(history, controls.seed() == 0 ? 0 : (1 + section + 8 * bank) / 512f);
                    put(history + 4, controls.seed() == 0 ? 0 : -(3 + section + 8 * bank) / 1024f);
                }
            }
        }

        void put(int at, float value) { ram.setInt(toAddr(at), Float.floatToRawIntBits(value)); }
        Address reg(String name) { return currentProgram.getRegister(name).getAddress(); }
        int get(String name) { return ram.inspectInt(reg(name)); }

        int written(int at, int size, AddressSet allowed, int bit) {
            var start = toAddr(at);
            var end = start.add(size - 1);
            if (!writes.intersects(start, end)) return 0;
            if (!writes.contains(start, end)) throw new IllegalStateException("Partial AF notch write window");
            allowed.add(start, end);
            return 1 << bit;
        }

        void snapshot(ByteArrayOutputStream out) throws Exception {
            var allowed = new AddressSet(toAddr(AF_NOTCH_FRAME), toAddr(AF_NOTCH_CALLER_SP + 3));
            int mask = written(AF_NOTCH_SAMPLES, AF_NOTCH_SAMPLE_BYTES, allowed, 0);
            for (int bank = 0; bank < 2; bank++) {
                int base = AF_NOTCH + bank * AF_NOTCH_BANK_BYTES;
                mask |= written(base, 2, allowed, 1 + bank);
                for (int section = 0; section < 6; section++) {
                    mask |= written(base + 64 + 8 * section, 8, allowed, 3 + 6 * bank + section);
                }
            }
            mask |= written(AF_NOTCH_SELECTOR + 4, 4, allowed, 15);
            mask |= written(AF_NOTCH_SELECTOR + 8, 4, allowed, 16);
            if (!allowed.contains(writes)) throw new IllegalStateException("Unexpected AF notch write");
            afNotchWords(out, mask);
            for (var window : AF_NOTCH_WINDOWS) out.writeBytes(ram.inspectConcrete(toAddr(window[0]), window[1]));
        }

        void block(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result restore, int trial, int block,
                ByteArrayOutputStream out) throws Exception {
            initAudioFloat(initializeRegisters(controls.seed(), ram));
            ram.setInt(reg("A4"), AF_NOTCH_SAMPLES);
            ram.setInt(reg("B3"), AF_NOTCH_LINK);
            ram.setInt(reg("B15"), AF_NOTCH_CALLER_SP);
            int[] raw = {0x80000000, 0x7fc12345, 1, 0x3f800001};
            boolean rawInput = (controls.cache() & 0xfff) == 0 || controls.cache() != controls.command() ||
                (!controls.currentReady() && !controls.previousReady());
            for (int i = 0; i < 48; i++) {
                if (rawInput) ram.setInt(toAddr(AF_NOTCH_SAMPLES + 4 * i), raw[i % raw.length]);
                else {
                    float x = controls.seed() != 0 ? ((19 * i + 3) % 71 - 35) / 64f :
                        i == 0 ? 1 : i == 46 ? -.5f : i == 47 ? .25f : 0;
                    put(AF_NOTCH_SAMPLES + 4 * i, block == 0 ? x : 0);
                }
            }
            writes.clear();
            var calls = new ByteArrayOutputStream();
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int sections = 0, resume = 0, idle = 0;
            for (int i = 0; !frame.isFinished() && i < 5000000; i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == AF_NOTCH_REFRESH) throw new IllegalStateException("AF notch coefficient path entered");
                if (resume != 0 && pc == resume) {
                    resume = 0;
                } else if (pc == SECTION && resume == 0) {
                    if (++sections > 12 || get("B8") != 48) throw new IllegalStateException("Unexpected AF notch section");
                    resume = get("B3");
                    afNotchWords(calls, resume, get("B15"), get("A4"), get("B4"), get("A6"), get("B6"), get("A8"), get("B8"));
                    calls.writeBytes(ram.inspectConcrete(toAddr(get("A4")), AF_NOTCH_SAMPLE_BYTES));
                } else if (pc >= AF_NOTCH_END && pc < 0x1180cfe0) {
                    if (pc != AF_NOTCH_END || ++idle > 5) throw new IllegalStateException("Past AF notch epilogue");
                } else if (pc == RESTORE) {
                    if (resume != 0 || idle != 5 || get("A3") != AF_NOTCH_END || get("B15") != AF_NOTCH_CALLER_SP - 56) {
                        throw new IllegalStateException("Incomplete AF notch epilogue");
                    }
                    runRoutine(restore, ram, this, 0, AF_NOTCH_LINK, AF_NOTCH_CALLER_SP);
                    afNotchWords(out, trial, block, sections);
                    calls.writeTo(out);
                    snapshot(out);
                    return;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing AF notch return");
        }
    }

    private static final int DNR_SPECTRAL = 0x1180d900, DNR_ALPHA = 0x11835eb8;

    private record DnrSpectralCase(int variant, int rows, int taps, float alpha, float multiplier,
            float feedback, float previous, float[] source, float[] history, float[] reference) {}

    private byte[] rxDnrSpectral() throws Exception {
        var run = compileLeaf(DNR_SPECTRAL, 0x1180da0c);
        var out = new ByteArrayOutputStream();
        out.writeBytes(new byte[]{1, 0, 0, 0}); // Stock trials with synthetic RAM inputs, not the offline fixture.
        float[] source = new float[128 + 48 - 1], history = new float[128], reference = new float[48];
        for (int i = 0; i < source.length; i++) source[i] = (i * 17 % 31 - 15) / 13f;
        for (int i = 0; i < history.length; i++) history[i] = (i * 11 % 29 - 14) / 17f;
        for (int i = 0; i < reference.length; i++) reference[i] = (i * 7 % 43 - 21) / 3f;
        for (var trial : List.of(
                new DnrSpectralCase(0, 0, 2, .75f, .5f, .5f, .75f,
                    new float[]{1, -2}, new float[]{.25f, -.5f}, new float[]{3}),
                new DnrSpectralCase(1, -1, 2, .75f, .5f, .5f, -.75f,
                    new float[]{1, -2}, new float[]{.25f, -.5f}, new float[]{3}),
                new DnrSpectralCase(0, 2, 0, .75f, .5f, .5f, .75f,
                    new float[]{1}, new float[]{.25f}, new float[]{12, -12}),
                new DnrSpectralCase(1, 3, -1, .75f, .5f, .5f, -.75f,
                    new float[]{-1}, new float[]{-.25f}, new float[]{-10, 0, 10}),
                new DnrSpectralCase(0, 1, 1, .75f, .5f, .375f, -.5f,
                    new float[]{-.5f}, new float[]{.125f}, new float[]{.75f}),
                new DnrSpectralCase(1, 2, 2, 1, .5f, 1, 0,
                    new float[]{1, 1, -2}, new float[]{1, 0x1p-24f}, new float[]{3, -12}),
                new DnrSpectralCase(0, 3, 1, 1, 0, .5f, 3,
                    new float[]{1, 1, 1}, new float[]{10}, new float[]{20, -20, 1}),
                new DnrSpectralCase(1, 3, 1, 1, 0, .5f, 3,
                    new float[]{-2, -2, -2}, new float[]{6}, new float[]{-20, 20, -9}),
                new DnrSpectralCase(0, 1, 1, 1, 1, 1 + 0x1p-23f, 1,
                    new float[]{1 - 0x1p-23f}, new float[]{-1}, new float[]{1}),
                new DnrSpectralCase(1, 48, 128, .91f, .125f, .35f, -.4f, source, history, reference))) {
            rxDnrSpectralCall(run, trial, out);
        }
        return out.toByteArray();
    }

    private void rxDnrSpectralCall(C6000PipelineCompiler.Result run, DnrSpectralCase trial,
            ByteArrayOutputStream out) throws Exception {
        int variant = trial.variant();
        int seed = variant == 0 ? 0x5a5a5a5a : 0xa5a5a5a5;
        int source = 0x118264a0 + 0x1000 * variant, history = source + 0x400;
        int reference = source + 0x800, residual = source + 0xa00, estimate = source + 0xc00;
        int sp = SP - 0x100 * variant, link = RETURN + 32 * variant;
        var writes = new AddressSet();
        var ram = initialState(seed, writes);
        initAudioFloat(ram);
        int[][] windows = {{source - 4, trial.source().length + 2}, {history - 4, trial.history().length + 2},
            {reference - 4, trial.reference().length + 2}, {residual - 4, trial.reference().length + 2},
            {estimate - 4, trial.reference().length + 2}, {DNR_ALPHA - 4, 4}, {sp - 8, 4}, {0x1182f570, 28}};
        for (var window : windows) {
            for (int i = 0; i < window[1]; i++) {
                int at = window[0] + 4 * i;
                ram.setInt(toAddr(at), 0x5aa5c33c ^ seed ^ at);
            }
        }
        int[] inputs = {source, history, reference};
        float[][] values = {trial.source(), trial.history(), trial.reference()};
        for (int k = 0; k < inputs.length; k++) {
            for (int i = 0; i < values[k].length; i++) {
                ram.setInt(toAddr(inputs[k] + 4 * i), Float.floatToRawIntBits(values[k][i]));
            }
        }
        ram.setInt(toAddr(DNR_ALPHA), Float.floatToRawIntBits(trial.alpha()));
        ram.setInt(toAddr(DNR_ALPHA + 4), Float.floatToRawIntBits(trial.multiplier()));

        var names = List.of("A4", "B4", "A6", "B6", "A8", "B8", "A10", "A12", "B10", "B14", "B15", "B3",
            "AMR", "FADCR", "FMCR");
        int[] arguments = {source, history, reference, residual, estimate, Float.floatToRawIntBits(trial.feedback()),
            Float.floatToRawIntBits(trial.previous()), trial.rows(), trial.taps()};
        for (int i = 0; i < arguments.length; i++) {
            ram.setInt(currentProgram.getRegister(names.get(i)).getAddress(), arguments[i]);
        }
        ram.setInt(currentProgram.getRegister("B15").getAddress(), sp);
        ram.setInt(currentProgram.getRegister("B3").getAddress(), link);
        for (var name : names) out.writeBytes(ram.inspectConcrete(currentProgram.getRegister(name).getAddress(), 4));
        for (var window : windows) out.writeBytes(ram.inspectConcrete(toAddr(window[0]), 4 * window[1]));
        writes.clear();
        var cpu = new InputCpu(ram);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        int maxSteps = 100_000 + 5_000 * Math.max(0, trial.rows()) * Math.max(0, trial.taps());
        for (int step = 0; !frame.isFinished() && step < maxSteps; step++) cpu.step(frame, library);
        if (!frame.isFinished()) throw new IllegalStateException("DNR spectral p-code budget exhausted");
        var pc = cpu.getLanguage().getProgramCounter().getAddress();
        var footprint = new AddressSet(toAddr(sp), toAddr(sp + 3));
        if (trial.rows() > 0) {
            footprint.add(toAddr(residual), toAddr(residual + 4 * trial.rows() - 1));
            footprint.add(toAddr(estimate), toAddr(estimate + 4 * trial.rows() - 1));
            if (trial.taps() > 0) footprint.add(toAddr(history), toAddr(history + 4 * trial.taps() - 1));
        }
        if (!frame.isBranch() || ram.inspectInt(pc) != link) {
            throw new IllegalStateException("Unexpected DNR spectral return for " + trial.rows() + " × " + trial.taps());
        }
        if (!writes.hasSameAddresses(footprint)) {
            throw new IllegalStateException("Unexpected DNR spectral writes for " + trial.rows() + " × " + trial.taps()
                + ": " + writes + " (expected " + footprint + ")");
        }
        for (int i = 0; i < 4; i++) out.write(cpu.events.size() >>> (8 * i));
        cpu.events.writeTo(out);
        out.writeBytes(ram.inspectConcrete(pc, 4));
        for (var name : List.of("A1", "A4", "B3", "A10", "A12", "B10", "B14", "B15")) {
            out.writeBytes(ram.inspectConcrete(currentProgram.getRegister(name).getAddress(), 4));
        }
        for (var window : windows) out.writeBytes(ram.inspectConcrete(toAddr(window[0]), 4 * window[1]));
    }

    private static final int MEMCPY = 0x11816c20, COPY_FLOAT_BLOCK = 0x11817180;

    private C6000PipelineCompiler.Result compileFloatCopy() throws Exception {
        // The packet compiler refuses a B3 landing with a loop still draining.
        // Delay only the return by two idle cycles in the disposable import.
        var at = toAddr(0x118171ac);
        var memory = currentProgram.getMemory();
        int branch = memory.getInt(at);
        var jump = new ghidra.app.util.PseudoDisassembler(currentProgram).disassemble(at);
        if (!jump.getMnemonicString().equals("BNOP.S2") || jump.getLength() != 4 ||
                !currentProgram.getRegister("B3").equals(jump.getRegister(0)) ||
                jump.getScalar(1) == null || jump.getScalar(1).getUnsignedValue() != 5 ||
                (branch & 1) != 0 || memory.getLong(at.add(4)) != 0) {
            throw new IllegalStateException("Unexpected float copy return or padding");
        }
        try {
            memory.setInt(at, 0);
            memory.setInt(at.add(8), branch);
            return compileLeaf(COPY_FLOAT_BLOCK, 0x118171b8);
        } finally {
            memory.setInt(at, branch);
            memory.setInt(at.add(8), 0);
        }
    }

    private void memoryCall(C6000PipelineCompiler.Result run, int seed, int dst, int b4, int n,
            ByteArrayOutputStream result) throws Exception {
        int entry = (int)run.covered().getMinAddress().getOffset();
        var ram = initialState(seed, new AddressSet());
        int size = n + 16;
        byte[] target = new byte[size], source = new byte[size];
        for (int i = 0; i < size; i++) {
            target[i] = (byte)(0x40 | ((i ^ seed) & 63));
            source[i] = (byte)(0x80 | ((37 * i + seed) & 127));
        }
        ram.setVar(toAddr(dst - 8), size, false, target);
        if (entry != MEMSET) ram.setVar(toAddr(b4 - 8), size, false, source);
        if (entry == COPY_FLOAT_BLOCK) {
            ram.setInt(toAddr(b4), 0x80000000);
            ram.setInt(toAddr(b4 + 4), 0x3f800001);
            ram.setInt(toAddr(b4 + 8), 0x7fc12345);
            ram.setInt(toAddr(b4 + 12), 1);
        }
        ram.setInt(currentProgram.getRegister("A4").getAddress(), dst);
        ram.setInt(currentProgram.getRegister("B4").getAddress(), b4);
        ram.setInt(currentProgram.getRegister("A6").getAddress(), n);
        for (int i = 0; i < 4; i++) result.write(entry >>> (8 * i));
        for (String reg : List.of("A4", "B4", "A6")) {
            result.writeBytes(ram.inspectConcrete(currentProgram.getRegister(reg).getAddress(), 4));
        }
        var cpu = new InputCpu(ram);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        for (int i = 0; !frame.isFinished() && i < 100000; i++) {
            if (run.cycleStarts().getOrDefault(frame.index(), -1L) == C6000PipelineCompiler.POST_RETURN_IDLE_PC) {
                cpu.events.write(0xff); // Before each idle advance, not a data access.
            }
            cpu.step(frame, library);
        }
        var pc = cpu.getLanguage().getProgramCounter().getAddress();
        if (!frame.isBranch() || ram.inspectInt(pc) != RETURN) throw new IllegalStateException("Bad memory return");
        cpu.events.writeTo(result);
        result.writeBytes(ram.inspectConcrete(pc, 4));
        for (String reg : List.of("B3", "B15", "A4")) {
            result.writeBytes(ram.inspectConcrete(currentProgram.getRegister(reg).getAddress(), 4));
        }
        result.writeBytes(ram.inspectConcrete(toAddr(dst - 8), size));
        if (entry != MEMSET) result.writeBytes(ram.inspectConcrete(toAddr(b4 - 8), size));
    }

    private byte[] memoryHelpers() throws Exception {
        var fill = compileLeaf(MEMSET, 0x11816850);
        var copy = compileLeaf(MEMCPY, 0x11816cb8);
        var block = compileFloatCopy();
        var result = new ByteArrayOutputStream();
        int dst = 0x11820800, src = 0x11820200;
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            for (int n = 0; n <= 17; n++) memoryCall(fill, seed, dst, 0x123456a5, n, result);
            for (int gap = 1; gap <= 7; gap++) {
                for (int n : new int[]{gap - 1, gap, gap + 1, gap + 31}) {
                    memoryCall(fill, seed, dst + 8 - gap, 0x123456a5, n, result);
                }
            }
            memoryCall(fill, seed, dst, 0, 32, result);
            memoryCall(fill, seed, dst, -1, 33, result);
            for (int n = 0; n <= 32; n++) memoryCall(copy, seed, dst + n % 8, src + 3 * n % 8, n, result);
            for (int i = 0; i < 8; i++) memoryCall(copy, seed, dst + i, src + 7 - i, 48 + i, result);
            for (int n : new int[]{40, 128}) memoryCall(copy, seed, dst, src, n, result);
            // The delayed loop preloads four words. No zero or sub-four-word cases.
            for (int n : new int[]{16, 17, 18, 19, 20, 24, 28, 32, 35, 128}) {
                memoryCall(block, seed, dst + (n & 4), src + ((n >> 1) & 4), n, result);
            }
        }
        return result.toByteArray();
    }

    private static final int FFT_BUFFER = 0x118288a0, FFT_TEST_ROOTS = FFT_BUFFER + 0x400;

    private static final int CTCSS_BINS = 0x1181e960, CTCSS_AFTER_FFT = 0x1180fcd4;
    private static final int CTCSS_PEAK = 0x1180fe68, CTCSS_STATE = 0x1182e540;
    private static final int[][] CTCSS_WINDOWS = {
        {CTCSS_STATE - 8, 4168}, {0x11832050, 72}, {FFT_BUFFER - 16, 8216}
    };

    private C6000PipelineCompiler.Result compileCtcssSearch(int first) throws Exception {
        // Across the search backedge the compiler can't prove the following loop's
        // fixed count. A spurious short drain collides with its first post-loop ADD.
        // Drain four cycles here, stop before the graph closer, then start a fresh
        // schedule at the stock count setup. Leave the fetch packet's first two words intact.
        var body = new AddressSet(toAddr(first), toAddr(CTCSS_PEAK + 19));
        if (first == DETECT) {
            body.add(toAddr(0x11816200), toAddr(0x118162fb));
            body.add(toAddr(0x11816ac0), toAddr(0x11816b7b));
        }
        var memory = currentProgram.getMemory();
        var at = toAddr(CTCSS_PEAK);
        var saved = getBytes(at, 24);
        if ((memory.getInt(at.add(20)) & (7 << 20)) != 0 || (memory.getInt(at.subtract(4)) & 1) != 0) {
            throw new IllegalStateException("Shared CTCSS search packet");
        }
        try {
            memory.setBytes(at, new byte[24]);
            memory.setInt(at.add(16), (5 << 13) | 0x120);
            return compileRoutine(first, body);
        } finally {
            memory.setBytes(at, saved);
        }
    }

    private record CtcssBin(int bin, float real, float imag) {}
    private record CtcssWindow(int cache, int gate, int tone, CtcssBin... bins) {}

    private class CtcssTrial extends FrameTrial {
        CtcssTrial(int seed) {
            super(ssbState(seed), 0x32);
            initAudioFloat(ram);
            for (var area : CTCSS_WINDOWS) {
                var guard = new byte[area[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | ((area[0] + i) ^ seed));
                ram.setVar(toAddr(area[0]), guard.length, false, guard);
            }
        }

        Address reg(String name) { return currentProgram.getRegister(name).getAddress(); }

        void prepare(int cache, int gate, int tone) throws Exception {
            ram.setVar(toAddr(CTCSS_BINS), 100, false, getBytes(toAddr(CTCSS_BINS), 100));
            ram.setShort(toAddr(CTCSS_STATE + 38), (short)cache);
            ram.setShort(toAddr(CTCSS_STATE + 40), (short)gate);
            ram.setShort(toAddr(TONE), (short)tone);
            ram.setVar(toAddr(FFT_BUFFER), 8192, false, new byte[8192]);
        }

        void supply(CtcssWindow input) throws Exception {
            prepare(input.cache(), input.gate(), input.tone());
            // Enter after the permutation with an artificial saved frame and spectrum.
            ram.setInt(toAddr(SP), ram.inspectInt(reg("B10")));
            ram.setInt(toAddr(SP - 4), ram.inspectInt(reg("A11")));
            ram.setInt(toAddr(SP - 8), ram.inspectInt(reg("A10")));
            ram.setInt(reg("A10"), FFT_BUFFER);
            ram.setInt(reg("A11"), RETURN);
            ram.setInt(reg("B15"), SP - 16);
            for (var bin : input.bins()) {
                int at = FFT_BUFFER + bin.bin() * 8;
                ram.setInt(toAddr(at), Float.floatToRawIntBits(bin.real()));
                ram.setInt(toAddr(at + 4), Float.floatToRawIntBits(bin.imag()));
            }
        }

        void search(C6000PipelineCompiler.Result run, boolean linked) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int radix = 0, reverse = 0, drain = 0;
            for (int i = 0; !frame.isFinished() && i < (linked ? 40000000 : 100000); i++) {
                int pc = run.cycleStarts().getOrDefault(frame.index(), -1L).intValue();
                if (pc == 0x1180fcca) radix++;
                if (pc == CTCSS_AFTER_FFT) reverse++;
                if (pc == 0x11816200) {
                    if (radix != 5) throw new IllegalStateException("Bad FFT call delay");
                    boundary(pc, "B3", "B15", "A4", "B4", "A6");
                } else if (pc == 0x11816ac0) {
                    if (reverse != 5) throw new IllegalStateException("Bad permutation call delay");
                    boundary(pc, "B3", "B15", "A4", "B4");
                } else if (pc >= CTCSS_PEAK && pc < CTCSS_PEAK + 16) {
                    drain++;
                } else if (pc == CTCSS_PEAK + 16) {
                    if (drain != 4 || radix != (linked ? 6 : 0) || reverse != (linked ? 6 : 1)) {
                        throw new IllegalStateException("Bad CTCSS search boundary");
                    }
                    return;
                }
                step(frame, library);
            }
            throw new IllegalStateException("Missing CTCSS search exit");
        }

        void finish(C6000PipelineCompiler.Result run, ByteArrayOutputStream result) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            for (int i = 0; !frame.isFinished() && i < 200000; i++) {
                long pc = run.cycleStarts().getOrDefault(frame.index(), -1L);
                if (pc == CTCSS_PEAK) boundary(CTCSS_PEAK, "B3", "B15", "B27", "B28", "B26", "A8");
                if (pc == C6000PipelineCompiler.POST_RETURN_IDLE_PC) events.write(0);
                step(frame, library);
            }
            if (!frame.isBranch() || ram.inspectInt(getLanguage().getProgramCounter().getAddress()) != RETURN) {
                throw new IllegalStateException("Bad CTCSS return");
            }
            boundary(RETURN, "B3", "B15", "A10", "A11", "B10");
            events.writeTo(result);
            for (var area : CTCSS_WINDOWS) result.writeBytes(ram.inspectConcrete(toAddr(area[0]), area[1]));
        }
    }

    private CtcssBin[] ctcssRatio(float first, float last) {
        return new CtcssBin[]{new CtcssBin(1, 9, 0), new CtcssBin(2, 0, first), new CtcssBin(31, 0, 2),
            new CtcssBin(32, 1, -2), new CtcssBin(33, 2, 0), new CtcssBin(119, last, 0), new CtcssBin(120, 0, 9)};
    }

    private byte[] ctcss() throws Exception {
        var init = compileLeaf(0x1180fc40, DETECT);
        var linked = compileCtcssSearch(DETECT);
        var supplied = compileCtcssSearch(CTCSS_AFTER_FFT);
        var peak = compileLeaf(CTCSS_PEAK, TAP);
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            new CtcssTrial(seed).finish(init, result);
            var trial = new CtcssTrial(seed);
            trial.prepare(3, 1, 0);
            trial.ram.setInt(trial.reg("A4"), FFT_BUFFER + 8192);
            trial.ram.setVar(toAddr(0x1181d090), 4096, false, getBytes(toAddr(0x1181d090), 4096));
            if (seed != 0) {
                for (int i = 0; i < 1024; i++) {
                    float x = (i % 32 < 16 ? 1 : -1) / 1024f;
                    trial.ram.setInt(toAddr(FFT_BUFFER + 8 * i), Float.floatToRawIntBits(x));
                }
            }
            trial.search(linked, true);
            trial.finish(peak, result);
        }
        var ratio = ctcssRatio(0, 1);
        for (var input : List.of(
                new CtcssWindow(3, 1, 0, ratio), new CtcssWindow(3, 1, 4, ratio),
                new CtcssWindow(0x103, 1, 4, ratio), new CtcssWindow(3, 0, 4, ratio),
                new CtcssWindow(3, 0x100, 4, ratio),
                new CtcssWindow(3, 1, 4, ctcssRatio(0, Math.nextUp(1f))),
                new CtcssWindow(3, 1, 4, ctcssRatio(-2, 1)),
                new CtcssWindow(49, 1, 50, new CtcssBin(108, 0.01f, 0)),
                new CtcssWindow(49, 1, 50, new CtcssBin(108, Math.nextDown(0.01f), 0x1p-18f)),
                new CtcssWindow(0, 1, 1, new CtcssBin(29, -3, 4), new CtcssBin(30, 5, 0)),
                new CtcssWindow(3, 1, 4, new CtcssBin(32, 0.1f, 0.2f), new CtcssBin(2, 0.1f, 0)))) {
            var trial = new CtcssTrial(0x5a5a5a5a);
            trial.supply(input);
            trial.search(supplied, false);
            trial.finish(peak, result);
        }
        return result.toByteArray();
    }

    private static final int ZERO_INIT = 0x1180e520, ZERO_RUN = 0x1180e560, ZERO_SEARCH = 0x1180e798;
    private static final int ZERO_STATE = 0x11832eb0, ZERO_BUSY = 0x11835e0a, ZERO_PTR = 0x11835e90;
    private static final int ZERO_INPUT = FFT_BUFFER + 4096, ZERO_POWER = FFT_BUFFER + 6144;
    private static final int ZERO_PITCH = 0x11832090, ZERO_POP = 0x1180eb10;
    private static final int[][] ZERO_WINDOWS = {
        {ZERO_STATE - 8, 104}, {ZERO_BUSY - 8, 18}, {ZERO_PTR - 8, 24}, {0x11832048, 80},
        {FM_WORK - 8, 208}, {FFT_BUFFER - 8, 8208}, {SP - 456, 8}, {SP + 4, 8}
    };

    private C6000PipelineCompiler.Result compileZeroBeat(int start) throws Exception {
        var body = new AddressSet(toAddr(start), toAddr(ZERO_POP - 1));
        if (start == ZERO_RUN) {
            body.add(toAddr(SAVE), toAddr(SAVE + 19));
            body.add(toAddr(SECTION), toAddr(0x11811be3));
            body.add(toAddr(0x11816200), toAddr(0x118162fb));
            body.add(toAddr(0x11816ac0), toAddr(0x11816b7b));
        }
        // Decode the adjacent UART task as lookahead, never issue it.
        return compileToRestore(start, body, Set.of(), new AddressSet(toAddr(ZERO_POP), toAddr(0x1180eebf)));
    }

    private class ZeroBeatTrial extends FrameTrial {
        ZeroBeatTrial(int seed) {
            super(ssbState(seed), 0x32);
            initAudioFloat(ram);
            for (var area : ZERO_WINDOWS) {
                var guard = new byte[area[1]];
                for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | ((area[0] + i) ^ seed));
                ram.setVar(toAddr(area[0]), guard.length, false, guard);
            }
        }

        Address reg(String name) { return currentProgram.getRegister(name).getAddress(); }
        void sample(int at, float x) { ram.setInt(toAddr(at), Float.floatToRawIntBits(x)); }

        void prepare(int pitch, int cache, int target, int cursor, boolean swap) {
            ram.setShort(toAddr(ZERO_PITCH), (short)pitch);
            ram.setShort(toAddr(ZERO_STATE), (short)cache);
            sample(ZERO_STATE + 4, target);
            ram.setShort(toAddr(ZERO_STATE + 16), (short)cursor);
            ram.setInt(toAddr(ZERO_PTR), swap ? ZERO_POWER : ZERO_INPUT);
            ram.setInt(toAddr(ZERO_PTR + 4), swap ? ZERO_INPUT : ZERO_POWER);
        }

        void block(int cursor, boolean silent) throws Exception {
            boolean hit = cursor == 480 || (cursor == 496 && !silent);
            // Swap the two supplied destinations on silence. The FFT pairs stay at the fixed base.
            prepare(silent ? 105 : 50, hit ? 50 : 0, 600, cursor, silent);
            loadCoefficients(ram, 0x11832e38, 72, 0x1181a490);
            loadCoefficients(ram, 0x11832e80, 48, 0x1181a4e0);
            ram.setVar(toAddr(0x1181e090), 2048, false, getBytes(toAddr(0x1181e090), 2048));
            ram.setInt(reg("A4"), FM_WORK);
            for (int i = 0; i < 48; i++) {
                float x = cursor == 480 ? (i - 24) / 64f : (silent || i != 0 ? 0 : 1);
                sample(FM_WORK + 4 * i, x);
            }
            for (int i = 0; i < 12; i++) sample(ZERO_STATE + 40 + 4 * i, cursor == 480 ? (i - 5) / 2048f : 0);
            int input = ram.inspectInt(toAddr(ZERO_PTR));
            for (int i = 0; i < cursor; i++) sample(input + 4 * i, silent ? 0 : (i % 8 < 4 ? 1 : -1) / 128f);
        }

        // Start at the permutation continuation with a synthetic frame, not a call to the FFT.
        void supply(int target, int bin, float real, float imag) {
            prepare(60, 60, target, 0, false);
            ram.setShort(toAddr(ZERO_BUSY), (short)1);
            for (int i = 0; i < DEMOD_SAVED.length; i++) {
                ram.setInt(toAddr(SP - 48 + i * 4), ram.inspectInt(reg(DEMOD_SAVED[i])));
            }
            ram.setInt(reg("A10"), FFT_BUFFER);
            ram.setInt(reg("A11"), ZERO_PITCH);
            ram.setInt(reg("B10"), ZERO_STATE + 16);
            ram.setInt(reg("B12"), ZERO_STATE);
            ram.setInt(reg("B15"), SP - 448);
            ram.setVar(toAddr(FFT_BUFFER), 4096, false, new byte[4096]);
            sample(FFT_BUFFER + 8 * bin, real);
            sample(FFT_BUFFER + 8 * bin + 4, imag);
        }

        void competition(int rivals, float y, float scale) {
            supply(600, 64, 0, -scale);
            for (int i = 512 - rivals; i < 512; i++) {
                sample(FFT_BUFFER + 8 * i, 0.5f * scale);
                sample(FFT_BUFFER + 8 * i + 4, y * scale);
            }
        }

        void execute(C6000PipelineCompiler.Result run, C6000PipelineCompiler.Result restore,
                ByteArrayOutputStream result) throws Exception {
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = begin(Arrays.asList(run.code()), library.getSymbols(getLanguage()));
            int resume = 0, popDelay = 0;
            boolean popped = false;
            for (int i = 0; !frame.isFinished() && i < 20000000; i++) {
                long pc = run.cycleStarts().getOrDefault(frame.index(), -1L);
                if (pc == C6000PipelineCompiler.POST_RETURN_IDLE_PC) events.write(0);
                if (pc == ZERO_POP) popDelay++;
                if (pc > ZERO_POP && pc <= 0x1180eebf) throw new IllegalStateException("Past zero-beat epilogue");
                if (pc == SAVE) boundary(SAVE, "A3", "B15", "B3");
                if (pc == MEMSET || pc == 0x11816200) boundary((int)pc, "B3", "B15", "A4", "B4", "A6");
                if (pc == 0x11816ac0) boundary((int)pc, "B3", "B15", "A4", "B4");
                if (pc == SECTION) {
                    boundary(SECTION, "B3", "B15", "A4", "B4", "A6", "B6", "A8", "B8");
                    resume = ram.inspectInt(reg("B3"));
                } else if (resume != 0 && pc == resume) {
                    boundary(resume, "B15");
                    resume = 0;
                } else if (pc == RESTORE) {
                    // Never issue the graph closer. Run the stock pop on the same state.
                    if (restore == null || popDelay != 5) throw new IllegalStateException("Bad zero-beat pop delay");
                    boundary(RESTORE, "A3", "B15");
                    runRoutine(restore, ram, this, 0);
                    boundary(RETURN, DEMOD_SAVED);
                    popped = true;
                    break;
                }
                step(frame, library);
            }
            if (restore == null) {
                if (!frame.isBranch() || ram.inspectInt(getLanguage().getProgramCounter().getAddress()) != RETURN) {
                    throw new IllegalStateException("Bad CW zero-beat reset return");
                }
                boundary(RETURN, "B3", "B15");
            } else if (!popped) {
                throw new IllegalStateException("Missing CW zero-beat restore");
            }
            events.writeTo(result);
            for (var area : ZERO_WINDOWS) result.writeBytes(ram.inspectConcrete(toAddr(area[0]), area[1]));
        }
    }

    private byte[] cwZeroBeat(C6000PipelineCompiler.Result restore) throws Exception {
        var body = new AddressSet(toAddr(ZERO_INIT), toAddr(ZERO_RUN - 1));
        body.add(toAddr(MEMSET), toAddr(0x1181684f));
        var init = compileLeaf(ZERO_INIT, body);
        // The core startup probe stubs TASK after compileTask. Its bytes are restored,
        // but both zero-beat schedules need the original first packet's decode context.
        C6000PacketContext.prime(currentProgram, new AddressSet(toAddr(TASK), toAddr(TASK + 31)), monitor);
        var run = compileZeroBeat(ZERO_RUN);
        var search = compileZeroBeat(ZERO_SEARCH);
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            new ZeroBeatTrial(seed).execute(init, null, result);
            for (int cursor : new int[]{seed == 0 ? 0 : 480, 496}) {
                var trial = new ZeroBeatTrial(seed);
                trial.block(cursor, seed == 0 && cursor == 496);
                trial.execute(run, restore, result);
            }
        }
        for (int bin : new int[]{76, 77, 78, 511}) {
            var trial = new ZeroBeatTrial(0x5a5a5a5a);
            trial.supply(600, bin, 0.1f, 0.2f);
            trial.execute(search, restore, result);
        }
        var tie = new ZeroBeatTrial(0x5a5a5a5a);
        tie.supply(600, 77, 3, -4);
        tie.sample(FFT_BUFFER + 8 * 78, 5);
        tie.execute(search, restore, result);
        var changed = new ZeroBeatTrial(0x5a5a5a5a);
        changed.supply(500, 78, 0.1f, 0.2f);
        changed.execute(search, restore, result);
        // 0.5^2 plus the rounded square of y is exactly binary32 0.707.
        float y = 0.6760177612304688f;
        for (int count : new int[]{9, 10}) {
            for (float other : new float[]{y, Math.nextUp(y)}) {
                var trial = new ZeroBeatTrial(0x5a5a5a5a);
                trial.competition(count, other, 1);
                trial.execute(search, restore, result);
            }
        }
        var scaled = new ZeroBeatTrial(0x5a5a5a5a);
        scaled.competition(10, Math.nextUp(y), 0.5f);
        scaled.execute(search, restore, result);
        return result.toByteArray();
    }

    private BytesPcodeExecutorState fftState(int seed, int data, int n) {
        // Reuse the SSB paged temporaries for the long transforms. RAM still starts empty.
        var ram = ssbState(seed);
        initAudioFloat(ram);
        var guard = new byte[8 * n + 16];
        for (int i = 0; i < guard.length; i++) guard[i] = (byte)(0x80 | ((data - 8 + i) ^ seed));
        ram.setVar(toAddr(data - 8), guard.length, false, guard);
        ram.setInt(currentProgram.getRegister("A4").getAddress(), data);
        return ram;
    }

    private byte[] fftCall(C6000PipelineCompiler.Result run, BytesPcodeExecutorState ram,
            int data, int n, ByteArrayOutputStream result) throws Exception {
        var cpu = new InputCpu(ram);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var frame = cpu.begin(Arrays.asList(run.code()), library.getSymbols(cpu.getLanguage()));
        var saved = currentProgram.getRegister("A10").getAddress();
        int a10 = ram.inspectInt(saved);
        for (int i = 0; !frame.isFinished() && i < 40000 * n; i++) cpu.step(frame, library);
        // Both transform passes reuse B3. Check the actual branch, not a preserved link.
        if (!frame.isBranch() || ram.inspectInt(cpu.getLanguage().getProgramCounter().getAddress()) != RETURN ||
                ram.inspectInt(currentProgram.getRegister("B15").getAddress()) != SP || ram.inspectInt(saved) != a10) {
            throw new IllegalStateException("Bad FFT return or saved register");
        }
        cpu.events.writeTo(result);
        result.writeBytes(ram.inspectConcrete(toAddr(data - 8), 8 * n + 16));
        return ram.inspectConcrete(toAddr(data), 8 * n);
    }

    private void fftTransform(C6000PipelineCompiler.Result radix, C6000PipelineCompiler.Result reverse,
            int seed, int n, boolean impulse, boolean changed, ByteArrayOutputStream result) throws Exception {
        int data = n <= 8 ? FFT_BUFFER + 0x100 : FFT_BUFFER;
        var ram = fftState(seed, data, n);
        int table = n <= 8 ? FFT_TEST_ROOTS : n == 512 ? 0x1181e090 : 0x1181d090;
        ram.setInt(currentProgram.getRegister("B4").getAddress(), table);
        ram.setInt(currentProgram.getRegister("A6").getAddress(), n);
        if (n <= 8) {
            float r = (float)Math.sqrt(0.5);
            float[] roots = {1, 0, 0, changed ? -0.5f : 1, r, r, -r, r};
            for (int i = 0; i < n; i++) ram.setInt(toAddr(table + 4 * i), Float.floatToRawIntBits(roots[i]));
        } else {
            ram.setVar(toAddr(table), 4 * n, false, getBytes(toAddr(table), 4 * n));
        }
        for (int i = 0; i < 2 * n; i++) {
            float x = ((37 * i + 11) % 211 - 105) / 128f;
            if (impulse) x = i == 2 ? 1 : 0;
            ram.setInt(toAddr(data + 4 * i), Float.floatToRawIntBits(x));
        }
        var bins = fftCall(radix, ram, data, n, result);
        // The harness copies only the buffer into a separate call, not a caller schedule.
        var pass = fftState(seed, data, n);
        pass.setInt(currentProgram.getRegister("B4").getAddress(), n);
        pass.setVar(toAddr(data), bins.length, false, bins);
        fftCall(reverse, pass, data, n, result);
    }

    private byte[] fftKernels() throws Exception {
        var radix = compileLeaf(0x11816200, 0x118162fc);
        var reverse = compileLeaf(0x11816ac0, 0x11816b7c);
        var clear = compileLeaf(0x11817040, 0x11817074);
        var result = new ByteArrayOutputStream();
        for (int seed : new int[]{0, 0x5a5a5a5a}) {
            var ram = fftState(seed, FFT_BUFFER, 1024);
            ram.setInt(currentProgram.getRegister("A4").getAddress(), FFT_BUFFER + 0x100);
            fftCall(clear, ram, FFT_BUFFER, 1024, result);
            for (int n : new int[]{2, 4, 8}) fftTransform(radix, reverse, seed, n, false, false, result);
            fftTransform(radix, reverse, seed, 8, true, false, result);
            fftTransform(radix, reverse, seed, 8, false, true, result);
        }
        // Bit reversal alone must move both words, including non-numeric payloads.
        var tags = fftState(0, FFT_BUFFER, 16);
        tags.setInt(currentProgram.getRegister("B4").getAddress(), 16);
        for (int i = 0; i < 16; i++) {
            tags.setInt(toAddr(FFT_BUFFER + 8 * i), 0x7fc00000 + i);
            tags.setInt(toAddr(FFT_BUFFER + 8 * i + 4), 0x80000000 + i);
        }
        fftCall(reverse, tags, FFT_BUFFER, 16, result);
        fftTransform(radix, reverse, 0, 512, false, false, result);
        fftTransform(radix, reverse, 0x5a5a5a5a, 1024, false, false, result);
        return result.toByteArray();
    }

    private static final int ABORT = 0x118173e0, HALT = 0x118173e4, HALT_IDLE_ANCHOR = 0x118173e8;
    private static final String[] ABORT_HALT_CONTROL = {"AMR", "CSR", "GFPGFR", "ICR", "IER", "IFR", "IRP",
        "ISR", "ISTP", "NRP", "PCE1", "DIER", "DNUM", "ECR", "EFR", "GPLYA", "GPLYB", "IERR", "ILC", "ITSR",
        "NTSR", "REP", "RILC", "SSR", "TSCL", "TSCH", "TSR", "FADCR", "FAUCR", "FMCR"};

    private byte[] abortHalt() throws Exception {
        var abortAt = toAddr(ABORT);
        var haltAt = toAddr(HALT);
        var memory = currentProgram.getMemory();
        var scope = new AddressSet(abortAt, toAddr(HALT_IDLE_ANCHOR - 1));
        C6000PacketContext.prime(currentProgram, scope, monitor);
        // Check the incoming p bit too: abort starts a fetch packet, but an
        // execute packet can cross that boundary (including a compact header).
        int priorTail = memory.getInt(abortAt.subtract(4));
        int priorParallel = priorTail >>> 28 != 14 ? priorTail & 1 :
            ((priorTail >>> 27) & 1) != 0 ? (priorTail >>> 13) & 1 : memory.getInt(abortAt.subtract(8)) & 1;
        var decoder = new ghidra.app.util.PseudoDisassembler(currentProgram);
        var nop = decoder.disassemble(abortAt);
        var branch = decoder.disassemble(haltAt);
        if (memory.getInt(abortAt.add(28)) >>> 28 == 14 || priorParallel != 0 ||
            nop == null || nop.getLength() != 4 || !nop.getMnemonicString().equals("NOP") ||
            nop.getScalar(0) == null || nop.getScalar(0).getUnsignedValue() != 1 || nop.getPcode(false).length != 0 ||
            branch == null || branch.getLength() != 4 || !Set.of("BNOP.S1", "BNOP.S2").contains(branch.getMnemonicString()) ||
            !haltAt.equals(branch.getAddress(0)) || branch.getScalar(1) == null || branch.getScalar(1).getUnsignedValue() != 5 ||
            c6000.C6000ExecutionPackets.parallelWithNext(currentProgram, nop) ||
            c6000.C6000ExecutionPackets.parallelWithNext(currentProgram, branch)) {
            throw new IllegalStateException("Unexpected abort/halt stock packet shape");
        }
        var raw = branch.getPcode(false);
        if (raw.length != 1 || raw[0].getOpcode() != PcodeOp.BRANCH || !haltAt.equals(raw[0].getInput(0).getAddress())) {
            throw new IllegalStateException("Expected a direct halt transfer without other effects");
        }
        var abort = compileRoutine(ABORT, scope);
        var halt = compileRoutine(HALT, HALT_IDLE_ANCHOR, false);
        var out = new ByteArrayOutputStream();
        writeAbortHaltWords(out, 1, (int)nop.getScalar(0).getUnsignedValue(), (int)branch.getAddress(0).getOffset(),
            (int)branch.getScalar(1).getUnsignedValue(), nop.getPcode(false).length);
        int[] seeds = {0x13579bdf, 0x2468ace0, 0x5a5a5a5a, 0xa5a5a5a5};
        for (int trial = 0; trial < seeds.length; trial++) {
            boolean fromAbort = trial < 2;
            executeAbortHalt(fromAbort ? abort : halt, trial, seeds[trial], fromAbort ? 2 : 13, out);
        }
        return out.toByteArray();
    }

    private void executeAbortHalt(C6000PipelineCompiler.Result run, int trial, int seed, int advances,
            ByteArrayOutputStream out) throws Exception {
        var marks = run.cycleStarts().keySet().stream().sorted().toList();
        if (!run.stallTargets().isEmpty() || marks.size() != run.states()) {
            throw new IllegalStateException("Unexpected abort/halt schedule markers");
        }
        var writes = new AddressSet();
        var ram = new BytesPcodeExecutorState(currentProgram.getLanguage(), stateCallbacks(writes, null));
        var snapshot = new ArrayList<Address>();
        for (String bank : List.of("A", "B")) {
            for (int i = 0; i < 32; i++) snapshot.add(currentProgram.getRegister(bank + i).getAddress());
        }
        for (String name : ABORT_HALT_CONTROL) snapshot.add(currentProgram.getRegister(name).getAddress());
        int sp = SP - 0x100 * trial;
        for (int offset = -8; offset < 8; offset += 4) snapshot.add(toAddr(sp + offset));
        for (int i = 0; i < snapshot.size(); i++) ram.setInt(snapshot.get(i), seed ^ ((i + 1) * 0x01010101));
        ram.setInt(currentProgram.getRegister("A3").getAddress(), 0x11800200 + 8 * trial);
        ram.setInt(currentProgram.getRegister("B3").getAddress(), RETURN + 8 * trial);
        ram.setInt(currentProgram.getRegister("B15").getAddress(), sp);
        var csr = currentProgram.getRegister("CSR").getAddress();
        var tsr = currentProgram.getRegister("TSR").getAddress();
        ram.setInt(csr, ram.inspectInt(csr) & ~1); // No global interrupt enable.
        ram.setInt(tsr, ram.inspectInt(tsr) & ~0x4000); // No active software loop.
        writes.clear();
        int[] before = snapshot.stream().mapToInt(ram::inspectInt).toArray();

        var cpu = new PcodeExecutor<byte[]>(ram, Reason.EXECUTE_READ);
        var library = PcodeUseropLibrary.<byte[]>nil();
        var code = run.code();
        var frame = cpu.begin(Arrays.asList(code), library.getSymbols(cpu.getLanguage()));
        // Execute the drained schedule's normal prologue, not a jump to a cycle marker.
        for (String name : List.of("ILC", "RILC")) {
            var op = code[frame.index()];
            if (op.getOpcode() != PcodeOp.COPY || op.getOutput().getSize() != 4 || op.getInput(0).getSize() != 4 ||
                !currentProgram.getRegister("C6000_PIPE_" + name).getAddress().equals(op.getOutput().getAddress()) ||
                !currentProgram.getRegister(name).getAddress().equals(op.getInput(0).getAddress())) {
                throw new IllegalStateException("Unexpected abort/halt prologue");
            }
            cpu.step(frame, library);
        }
        writeAbortHaltWords(out, seed, (int)run.covered().getMinAddress().getOffset(),
            (int)run.covered().getMaxAddress().getOffset() + 1, run.states(), run.packets(), advances);
        writeAbortHaltWords(out, before);
        var ilc = currentProgram.getRegister("C6000_PIPE_ILC").getAddress();
        for (int advance = 0; advance < advances; advance++) {
            int mark = frame.index() + 1;
            int pc = run.cycleStarts().getOrDefault(mark, -1L).intValue();
            var counter = code[frame.index()];
            if (pc < 0 || counter.getOpcode() != PcodeOp.COPY || !counter.getOutput().isUnique() ||
                counter.getOutput().getSize() != 4 || counter.getInput(0).getSize() != 4 ||
                !ilc.equals(counter.getInput(0).getAddress())) {
                throw new IllegalStateException("Expected an abort/halt pipeline advance");
            }
            cpu.step(frame, library);
            if (!abortHaltMarker(code[frame.index()], 0)) throw new IllegalStateException("Missing cycle anchor");
            cpu.step(frame, library);
            int issue = 0;
            // cpkt.3 emits evaluate()'s one-byte true predicate for these
            // unconditional E1 packets, but emits only the zero anchor for idle.
            if (abortHaltMarker(code[frame.index()], 1)) {
                cpu.step(frame, library);
                issue = pc;
            }
            if (issue == HALT) {
                // The raw direct branch ends its local evaluation. The second
                // branch below takes the compiler's real pipeline-state edge.
                var local = code[frame.index()];
                if (local.getOpcode() != PcodeOp.BRANCH || !local.getInput(0).isConstant() ||
                    local.getInput(0).getOffset() != 1) throw new IllegalStateException("Missing halt E1 transfer");
                cpu.step(frame, library);
            }
            var edge = code[frame.index()];
            if (edge.getOpcode() != PcodeOp.BRANCH || !edge.getInput(0).isConstant()) {
                throw new IllegalStateException("Unexpected abort/halt effect or return");
            }
            cpu.step(frame, library);
            if (frame.isFinished() || !run.cycleStarts().containsKey(frame.index() + 1) || !writes.isEmpty() ||
                !Arrays.equals(before, snapshot.stream().mapToInt(ram::inspectInt).toArray())) {
                throw new IllegalStateException("Abort/halt lost its continuation or changed state");
            }
            writeAbortHaltWords(out, marks.indexOf(mark), pc, issue);
        }
        int next = frame.index() + 1;
        writeAbortHaltWords(out, marks.indexOf(next), run.cycleStarts().get(next).intValue());
        writeAbortHaltWords(out, snapshot.stream().mapToInt(ram::inspectInt).toArray());
    }

    private static boolean abortHaltMarker(PcodeOp op, int value) {
        return op.getOpcode() == PcodeOp.COPY && op.getOutput().isUnique() && op.getOutput().getSize() == 1 &&
            op.getInput(0).isConstant() && op.getInput(0).getSize() == 1 && op.getInput(0).getOffset() == value;
    }

    private static void writeAbortHaltWords(ByteArrayOutputStream out, int... words) {
        for (int word : words) for (int i = 0; i < 4; i++) out.write(word >>> (8 * i));
    }

    private static final int STARTUP_REDIRECT_ENTRY = 0x11816f00, STARTUP_REDIRECT_END = STARTUP_REDIRECT_ENTRY + 56;
    private static final int STARTUP_REDIRECT_IMAGE_BYTES = 262144, STARTUP_REDIRECT_COVER_BYTES = 68;
    private static final String STARTUP_REDIRECT_IMAGE_SHA = "158d8fa0f207fd201089e72b8bdfca383b5acc7690d8af38e1007b2b23ec68ba";
    private static final String STARTUP_REDIRECT_COVER_SHA = "386b10155693cff1629f52ffa1ee57ea5b49b959f43fb6c35d75ce4fe36e038a";
    private static final List<String> STARTUP_REDIRECT_STATE = List.of("A4", "B3", "B4", "B14", "B15",
        "FADCR", "FMCR", "FAUCR", "AMR", "ILC", "RILC", "PCE1", "PC");
    private static final List<String> STARTUP_REDIRECT_DESTINATIONS = List.of("B15", "B15", "B15", "B14", "B14", "B4",
        "FADCR", "FMCR", "B4", "B4", "", "A4", "B3", "", "", "A4");
    private static final Map<Integer, String> STARTUP_REDIRECT_OLD_INPUTS = Map.of(
        1, "B15", 2, "B15", 4, "B14", 6, "B4", 7, "B4", 9, "B4", 10, "B4", 15, "A4");
    private static final int STARTUP_REDIRECT_BRANCH = 10, STARTUP_REDIRECT_LINK = 12;
    private static final int STARTUP_COMMIT = 1, STARTUP_MVC_SOURCE = 2, STARTUP_CAPTURE = 3, STARTUP_LINK_BASE = 4,
        STARTUP_LINK_IMMEDIATE = 5, STARTUP_LINK_ADD = 6, STARTUP_CONSUME = 7, STARTUP_PC_WRITE = 8,
        STARTUP_REDIRECT = 9, STARTUP_FRAME_BRANCH = 10, STARTUP_PC_READ = 11;

    private static void requireStartupRedirect(boolean condition, String detail) {
        if (!condition) throw new IllegalStateException("startup-first-redirect: " + detail);
    }

    private record StartupRedirectImage(Path file, Object fileKey, int length, byte[] digest) {}

    private StartupRedirectImage measureStartupRedirectImage(Program program) throws Exception {
        // The stock launcher supplies a private, read-only snapshot and discards the import.
        // Check the actual launch rather than trusting the script's expected SHA argument.
        var command = Arrays.asList(ProcessHandle.current().info().arguments().orElseThrow());
        int importArg = command.indexOf("-import");
        int loaderArg = command.indexOf("-loader");
        int scriptArg = command.indexOf("-postScript");
        requireStartupRedirect(command.contains("-readOnly") && command.contains("-noanalysis") && !isHeadlessAnalysisEnabled() &&
            Collections.frequency(command, "-import") == 1 && importArg + 1 < command.size() &&
            Collections.frequency(command, "-loader") == 1 && loaderArg + 1 < command.size() &&
            command.get(loaderArg + 1).equals("BinaryLoader") && Collections.frequency(command, "-postScript") == 1 &&
            scriptArg + 1 < command.size() && command.get(scriptArg + 1).equals("C674xProbe.java") &&
            !command.contains("-process") && !command.contains("-recursive") && !command.contains("-preScript"),
            "expected the analysis-disabled, read-only raw import launch");
        var file = Path.of(program.getExecutablePath()).toAbsolutePath().normalize();
        requireStartupRedirect(file.equals(Path.of(command.get(importArg + 1)).toAbsolutePath().normalize()) &&
            file.equals(file.toRealPath()) && Files.getPosixFilePermissions(file.getParent()).equals(
                PosixFilePermissions.fromString("rwx------")), "not the private imported snapshot");
        var before = Files.readAttributes(file, PosixFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        requireStartupRedirect(before.isRegularFile() && before.fileKey() != null && before.permissions().equals(
            PosixFilePermissions.fromString("r--------")), "snapshot must be a read-only regular file");
        byte[] bytes;
        try (var input = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
            bytes = input.readNBytes(STARTUP_REDIRECT_IMAGE_BYTES + 1);
        }
        var after = Files.readAttributes(file, PosixFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        var digest = MessageDigest.getInstance("SHA-256").digest(bytes);
        requireStartupRedirect(before.fileKey().equals(after.fileKey()) && before.lastModifiedTime().equals(after.lastModifiedTime()) &&
            before.permissions().equals(after.permissions()) && before.size() == bytes.length && after.size() == bytes.length &&
            bytes.length == STARTUP_REDIRECT_IMAGE_BYTES && STARTUP_REDIRECT_IMAGE_SHA.equals(HexFormat.of().formatHex(digest)),
            "decoded snapshot identity mismatch");
        return new StartupRedirectImage(file, after.fileKey(), bytes.length, digest);
    }

    private void requireStartupRedirectToolchain(Program program) throws Exception {
        requireStartupRedirect("12.2".equals(Application.getApplicationVersion()) &&
            "25.0.5.1+2-LTS".equals(System.getProperty("java.runtime.version")) &&
            "Temurin-25.0.5.1+2".equals(System.getProperty("java.vendor.version")) &&
            program.getLanguage() instanceof SleighLanguage, "unexpected runtime or language");
        var language = (SleighLanguage) program.getLanguage();
        var description = language.getLanguageDescription();
        var sla = description.getLanguageFile().getSlaFile();
        var module = Path.of(C6000PipelineCompiler.class.getProtectionDomain().getCodeSource().getLocation().toURI()).toRealPath();
        var languages = module.getParent().getParent().resolve("data/languages");
        requireStartupRedirect(module.endsWith("http-ft891-ghidra/12.2-c6000.1.3.0-h8.1.1.0-cpkt.10/Ghidra/Extensions/C6000/lib/C6000.jar") &&
            startupRedirectResourceIs(sla, languages.resolve("c6000_le.sla")) &&
            startupRedirectResourceIs(description.getDefsFile(), languages.resolve("c6000.ldefs")) &&
            startupRedirectResourceIs(description.getSpecFile(), languages.resolve("c6000.pspec")) &&
            program.getCompilerSpec().getCompilerSpecDescription() instanceof SleighCompilerSpecDescription spec &&
            startupRedirectResourceIs(spec.getFile(), languages.resolve("c6000.cspec")),
            "compiler, language and compiler spec must come from the same extension");
        try (var input = sla.getInputStream()) {
            var sha = MessageDigest.getInstance("SHA-256").digest(input.readAllBytes());
            requireStartupRedirect("f71aee11a9938610ca23dcd89ad69755a53a4e258e2095f1d38daf673dc5459f".equals(
                HexFormat.of().formatHex(sha)), "unexpected LE SLA");
        }
    }

    private static boolean startupRedirectResourceIs(ResourceFile resource, Path expected) throws Exception {
        var file = resource == null ? null : resource.getFile(false);
        return file != null && file.toPath().toRealPath().equals(expected);
    }

    static C6000PipelineCompiler.PreparedStartupEntry startupRedirectPreparedEntry() {
        return new C6000PipelineCompiler.PreparedStartupEntry(0, 0, 0, 0, 0, Set.of(), false, false,
            Map.ofEntries(Map.entry("A4", 0x648abdab), Map.entry("B3", 0x34000080), Map.entry("B4", 0x45000240),
                Map.entry("B14", 0x82990840), Map.entry("B15", 0xb456b014), Map.entry("PCE1", 0x56000140),
                Map.entry("FADCR", 0), Map.entry("FMCR", 0), Map.entry("FAUCR", 0), Map.entry("AMR", 0),
                Map.entry("ILC", 5), Map.entry("RILC", 7)), 0x78234540);
    }

    private byte[] startupFirstRedirect() throws Exception {
        monitor.checkCancelled();
        var program = currentProgram;
        requireStartupRedirectToolchain(program);
        var image = measureStartupRedirectImage(program);
        var fixture = new StartupRedirectFixture(program);
        var functions = program.getFunctionManager();
        var symbols = program.getSymbolTable();
        var prepared = startupRedirectPreparedEntry();
        requireStartupRedirect(symbols.getPrimarySymbol(fixture.entry) == null, "fixture entry already has a symbol");
        fixture.verify(null);
        byte[] report;
        try (fixture) {
            var owner = functions.createFunction(StartupRedirectFixture.NAME, fixture.entry, fixture.body, SourceType.USER_DEFINED);
            requireStartupRedirect(owner != null, "could not create exact fixture owner");
            fixture.verify(owner);
            var trace = C6000PipelineCompiler.compilePreparedStartupRedirect(program, owner, prepared, monitor);
            fixture.verify(owner);
            var observation = new StartupRedirectTrial(fixture.program, monitor, STARTUP_REDIRECT_ENTRY, fixture.cover, trace)
                .observe(prepared.registers(), prepared.modelPc());
            fixture.verify(owner);
            requireStartupRedirectToolchain(program);
            var rechecked = measureStartupRedirectImage(program);
            requireStartupRedirect(rechecked.file().equals(image.file()) && rechecked.fileKey().equals(image.fileKey()) &&
                rechecked.length() == image.length() && Arrays.equals(rechecked.digest(), image.digest()),
                "decoded snapshot changed during observation");
            report = observation.report(image, fixture);
        }
        monitor.checkCancelled();
        return report;
    }

    private final class StartupRedirectFixture implements AutoCloseable {
        static final String NAME = "probe_startup_first_redirect";
        final Program program;
        final AddressSpace space;
        final Address entry;
        final AddressSet body;
        final int originalFunctions;
        final RegisterValue[] context = new RegisterValue[STARTUP_REDIRECT_COVER_BYTES];
        final byte[] cover;
        final byte[] digest;

        StartupRedirectFixture(Program program) throws Exception {
            this.program = program;
            space = program.getAddressFactory().getDefaultAddressSpace();
            entry = space.getAddress(STARTUP_REDIRECT_ENTRY);
            body = new AddressSet(entry, space.getAddress(STARTUP_REDIRECT_END - 1));
            originalFunctions = program.getFunctionManager().getFunctionCount();
            verifyMapping();
            cover = readCover();
            digest = MessageDigest.getInstance("SHA-256").digest(cover);
            requireStartupRedirect(STARTUP_REDIRECT_COVER_SHA.equals(HexFormat.of().formatHex(digest)), "live cover digest mismatch");
            for (int i = 0; i < context.length; i++) context[i] = contextAt(coverAddress(i));
        }

        private Address coverAddress(int index) { return entry.add(index - 4); }

        private RegisterValue contextAt(Address at) {
            return program.getProgramContext().getRegisterValue(program.getLanguage().getContextBaseRegister(), at);
        }

        private void verifyMapping() {
            var blocks = program.getMemory().getBlocks();
            var start = space.getAddress(0x11800000);
            var end = start.add(STARTUP_REDIRECT_IMAGE_BYTES - 1);
            requireStartupRedirect(currentProgram == program && program.getAddressFactory().getDefaultAddressSpace() == space &&
                "ram".equals(space.getName()) && "C6000:LE:32:default".equals(program.getLanguageID().getIdAsString()) &&
                "default".equals(program.getCompilerSpec().getCompilerSpecID().getIdAsString()) && !program.getLanguage().isBigEndian() &&
                "Raw Binary".equals(program.getExecutableFormat()) && STARTUP_REDIRECT_IMAGE_SHA.equals(program.getExecutableSHA256()) &&
                space.getAddress(0).equals(program.getImageBase()) && start.equals(program.getMinAddress()) && end.equals(program.getMaxAddress()) &&
                blocks.length == 1 && blocks[0].getStart().equals(start) && blocks[0].getEnd().equals(end) &&
                blocks[0].getSize() == STARTUP_REDIRECT_IMAGE_BYTES && blocks[0].isRead() && blocks[0].isInitialized() &&
                blocks[0].isLoaded() && !blocks[0].isOverlay(), "raw Program identity or mapping mismatch");
        }

        private byte[] readCover() throws Exception {
            var bytes = new byte[STARTUP_REDIRECT_COVER_BYTES];
            requireStartupRedirect(program.getMemory().getBytes(coverAddress(0), bytes) == bytes.length, "short live cover read");
            return bytes;
        }

        void verify(Function owner) throws Exception {
            verifyMapping();
            var functions = program.getFunctionManager();
            var listing = program.getListing();
            requireStartupRedirect(functions.getFunctionCount() == originalFunctions + (owner == null ? 0 : 1) &&
                (owner == null || (owner == functions.getFunctionAt(entry) && owner.getProgram() == program &&
                    owner.getEntryPoint().equals(entry) && owner.getBody().hasSameAddresses(body) &&
                    owner.getSymbol().getSource() == SourceType.USER_DEFINED)), "wrong live fixture owner");
            for (int i = 0; i < cover.length; i++) {
                var at = coverAddress(i);
                requireStartupRedirect(Objects.equals(functions.getFunctionContaining(at), body.contains(at) ? owner : null) &&
                    Objects.equals(functions.getFunctionAt(at), entry.equals(at) ? owner : null) &&
                    listing.getInstructionContaining(at) == null && listing.getDefinedDataContaining(at) == null &&
                    Objects.equals(context[i], contextAt(at)), "cover owner, listing or context changed");
            }
            requireStartupRedirect(Arrays.equals(cover, readCover()), "live cover changed");
        }

        @Override public void close() throws Exception {
            // Do not consult the monitor: cancellation must not leave a function or label.
            var functions = program.getFunctionManager();
            var symbols = program.getSymbolTable();
            var live = functions.getFunctionAt(entry);
            if (live != null) requireStartupRedirect(live.getName().equals(NAME) && live.getSymbol().getSource() == SourceType.USER_DEFINED &&
                functions.removeFunction(entry), "could not remove disposable owner");
            var label = symbols.getPrimarySymbol(entry);
            if (label != null) requireStartupRedirect(label.getName().equals(NAME) && label.getSource() == SourceType.USER_DEFINED &&
                label.delete(), "could not remove disposable label");
            verify(null);
            requireStartupRedirect(symbols.getPrimarySymbol(entry) == null, "fixture label remains");
        }
    }

    private record StartupRedirectAdvance(C6000PipelineCompiler.FirstTransferAdvance scheduler, List<int[]> events) {}

    private record StartupRedirectObservation(int[] entry, List<StartupRedirectAdvance> advances, int[] end) {
        byte[] report(StartupRedirectImage image, StartupRedirectFixture fixture) {
            var out = new ByteArrayOutputStream(1104);
            writeAbortHaltWords(out, 2, 0, image.length(), fixture.cover.length);
            out.writeBytes(image.digest());
            out.writeBytes(fixture.digest);
            writeAbortHaltWords(out, entry);
            writeAbortHaltWords(out, advances.size());
            for (var reached : advances) {
                var scheduler = reached.scheduler();
                var writers = scheduler.incomingE1();
                requireStartupRedirect(writers.size() <= 1, "multiple incoming E1 writers");
                writeAbortHaltWords(out, (int) scheduler.nextIssue(), scheduler.idleDebt(), scheduler.delay(),
                    writers.isEmpty() ? -1 : startupRedirectRegisterId(writers.iterator().next()),
                    scheduler.issue().isPresent() ? 1 : 0, reached.events().size());
                for (var event : reached.events()) writeAbortHaltWords(out, event);
            }
            writeAbortHaltWords(out, end);
            requireStartupRedirect(out.size() == 1104, "wrong report size");
            return out.toByteArray();
        }
    }

    private static int startupRedirectRegisterId(String name) {
        if (name.equals("FADCR")) return 64;
        if (name.equals("FMCR")) return 65;
        requireStartupRedirect(name.matches("[AB](?:[0-9]|[12][0-9]|3[01])"), "unknown observed register");
        return (name.charAt(0) == 'B' ? 32 : 0) + Integer.parseInt(name.substring(1));
    }

    private static boolean startupRedirectConstant(Varnode operand, int width, long value) {
        return operand.isConstant() && operand.getSize() == width && operand.getOffset() == value;
    }

    private static int startupRedirectWord(byte[] bytes) {
        requireStartupRedirect(bytes.length == Integer.BYTES, "non-word measurement");
        return ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).getInt();
    }

    private record StartupRedirectRead(Varnode location, byte[] bytes, StartupRedirectStep definition) {}

    private static final class StartupRedirectStep {
        final PcodeOp op;
        final List<StartupRedirectRead> reads = new ArrayList<>();
        byte[] written;
        int uses;

        StartupRedirectStep(PcodeOp op) { this.op = op; }

        StartupRedirectRead operand(int index) {
            var location = op.getInput(index);
            var found = reads.stream().filter(read -> argsMainSame(read.location(), location)).toList();
            requireStartupRedirect(found.size() == 1, "missing or ambiguous reached operand");
            return found.getFirst();
        }
    }

    private static final class StartupRedirectTrial implements PcodeStateCallbacks {
        final AddressSpace space;
        final TaskMonitor monitor;
        final int entry;
        final byte[] cover;
        final C6000PipelineCompiler.FirstTransferTrace trace;
        final Map<String, Varnode> registers = new HashMap<>();
        final Map<Address, String> names = new HashMap<>();
        final List<StartupRedirectAdvance> advances = new ArrayList<>();
        final List<StartupRedirectStep> steps = new ArrayList<>();
        final List<StartupRedirectStep> tracked = new ArrayList<>();
        final Map<Long, Integer> images = new HashMap<>();
        final Map<String, StartupRedirectStep> issueSamples = new HashMap<>();
        final BytesPcodeExecutorState state;
        StartupRedirectStep step, capture;
        List<String> snapshotRegisters = List.of();
        List<Varnode> snapshotOutputs = new ArrayList<>();
        Set<String> previousE1 = Set.of();
        Long issueBase;
        int index, registerReads, issues, commits, advanceCommitCount;
        int pcWrites, redirects;
        Integer consumed;

        StartupRedirectTrial(Program program, TaskMonitor monitor, int entry, byte[] cover,
                C6000PipelineCompiler.FirstTransferTrace trace) {
            space = program.getAddressFactory().getDefaultAddressSpace();
            this.monitor = monitor;
            this.entry = entry;
            this.cover = cover;
            this.trace = trace;
            var language = program.getLanguage();
            var inventory = new ArrayList<>(STARTUP_REDIRECT_STATE);
            inventory.addAll(List.of("C6000_PIPE_ILC", "C6000_PIPE_RILC"));
            for (var name : inventory) {
                var reg = program.getRegister(name);
                requireStartupRedirect(reg != null && reg.getMinimumByteSize() == Integer.BYTES && reg.getAddress().isRegisterAddress() &&
                    (!name.equals("PC") || reg.equals(language.getProgramCounter())), "wrong architectural register width or address");
                var word = new Varnode(reg.getAddress(), reg.getMinimumByteSize());
                requireStartupRedirect(registers.values().stream().noneMatch(other -> argsMainOverlap(other, word)),
                    "architectural register alias");
                registers.put(name, word);
                names.put(word.getAddress(), name);
            }
            state = new BytesPcodeExecutorState(language, this) {
                @Override public byte[] getVar(AddressSpace space, long offset, int size, boolean quantize, Reason reason) {
                    boolean track = reason == Reason.EXECUTE_READ && !space.isConstantSpace();
                    requireStartupRedirect(!track || space.isUniqueSpace() || space.getAddress(offset).isRegisterAddress(), "unexpected data-space read");
                    var bytes = super.getVar(space, offset, size, quantize, reason);
                    if (track) {
                        var node = new Varnode(space.getAddress(offset), size);
                        recordRead(node, bytes);
                    }
                    return bytes;
                }

                @Override public byte[] getVar(AddressSpace space, byte[] offset, int size, boolean quantize, Reason reason) {
                    requireStartupRedirect(reason != Reason.EXECUTE_READ, "unexpected computed read");
                    return super.getVar(space, offset, size, quantize, reason);
                }
            };
        }

        @Override public <A, T> AddressSetView readUninitialized(PcodeExecutorStatePiece<A, T> piece,
                AddressSetView missing, Reason reason) {
            throw new IllegalStateException("startup-first-redirect: uninitialized read");
        }

        @Override public <A, T> void dataWritten(PcodeExecutorStatePiece<A, T> piece, Address at, int width, T value) {
            if (step == null) return; // Seeding only; inspection is not execution.
            var bytes = (byte[]) value;
            var accessed = new Varnode(at, width);
            requireStartupRedirect(bytes.length == width, "write callback width mismatch");
            if (index == trace.transferIndex()) {
                requireStartupRedirect(consumed != null && pcWrites == 0 && redirects == 0 &&
                    argsMainSame(accessed, registers.get("PC")) && startupRedirectWord(bytes) == consumed,
                    "missing normal terminal model-PC write");
                pcWrites++;
                events().add(new int[]{STARTUP_PC_WRITE, width, startupRedirectWord(bytes)});
                return;
            }
            requireStartupRedirect(step.written == null && argsMainSame(step.op.getOutput(), accessed), "unbound or repeated write callback");
            if (!at.isUniqueAddress()) {
                if (index < 2) {
                    requireStartupRedirect(argsMainSame(accessed, registers.get(index == 0 ? "C6000_PIPE_ILC" : "C6000_PIPE_RILC")),
                        "unexpected prologue write");
                } else {
                    String allowed = advances.isEmpty() ? "" : STARTUP_REDIRECT_DESTINATIONS.get(advances.size() - 1);
                    requireStartupRedirect(!allowed.isEmpty() && advanceCommitCount == 0 &&
                        argsMainSame(accessed, registers.get(allowed)), "unexpected addressed commit");
                }
            }
            step.written = bytes.clone();
        }

        private List<int[]> events() { return advances.getLast().events(); }

        private int[] snapshot(List<String> inventory) {
            return inventory.stream().mapToInt(name -> startupRedirectWord(state.getVar(registers.get(name), Reason.INSPECT))).toArray();
        }

        private C6000PipelineCompiler.FirstTransferAdvance nextMarker() {
            return advances.size() < trace.advances().size() ? trace.advances().get(advances.size()) : null;
        }

        private void recordRead(Varnode location, byte[] bytes) {
            requireStartupRedirect(step != null && bytes.length == location.getSize() &&
                Arrays.stream(step.op.getInputs()).anyMatch(in -> argsMainSame(in, location)), "unbound execution read");
            StartupRedirectStep definition = null;
            if (location.isUnique()) {
                for (int i = steps.size() - 1; i >= 0; i--) {
                    var candidate = steps.get(i);
                    if (argsMainOverlap(candidate.op.getOutput(), location)) {
                        requireStartupRedirect(argsMainSame(candidate.op.getOutput(), location), "partial reaching definition");
                        definition = candidate;
                        break;
                    }
                }
                requireStartupRedirect(definition != null && Arrays.equals(definition.written, bytes), "missing reached unique read");
                definition.uses++;
            } else {
                String name;
                var marker = nextMarker();
                if (index < 2) name = index == 0 ? "ILC" : "RILC";
                else if (marker != null && index + 1 == marker.marker()) name = "C6000_PIPE_ILC";
                else {
                    requireStartupRedirect(!snapshotRegisters.isEmpty() && registerReads < 2 * snapshotRegisters.size(),
                        "extra architectural read");
                    name = snapshotRegisters.get(registerReads % snapshotRegisters.size());
                }
                requireStartupRedirect(step.reads.isEmpty() && argsMainSame(location, registers.get(name)) &&
                    step.op.getOpcode() == PcodeOp.COPY && step.op.getNumInputs() == 1 && step.op.getOutput() != null &&
                    step.op.getOutput().getSize() == location.getSize() &&
                    (index < 2 ? argsMainSame(step.op.getOutput(), registers.get("C6000_PIPE_" + name)) : step.op.getOutput().isUnique()),
                    "unapproved architectural read");
            }
            step.reads.add(new StartupRedirectRead(location, bytes.clone(), definition));
        }

        private void recordSnapshotCopy() {
            var source = step.operand(0);
            requireStartupRedirect(Arrays.equals(source.bytes(), step.written), "snapshot COPY result mismatch");
            if (index < 2 || (nextMarker() != null && index + 1 == nextMarker().marker())) return;
            var output = step.op.getOutput();
            if (registerReads < snapshotRegisters.size()) {
                requireStartupRedirect(snapshotOutputs.stream().noneMatch(other -> argsMainOverlap(output, other)),
                    "aliased issue snapshots");
                snapshotOutputs.add(output);
            } else {
                requireStartupRedirect(snapshotOutputs.stream().noneMatch(other -> argsMainOverlap(output, other)),
                    "issue image aliases snapshot storage");
                long base = output.getOffset() - source.location().getOffset();
                Integer existingId = images.get(base);
                requireStartupRedirect(existingId == null || existingId == issues, "register image reused across issues");
                if (issueBase == null) {
                    // Normalize the actually reached image, not the scheduler cursor or the raw unique offset.
                    int id = images.size() + 1;
                    requireStartupRedirect(id == issues, "register image order disagrees with the issue schedule");
                    images.put(base, id);
                    issueBase = base;
                }
                requireStartupRedirect(issueBase == base, "multiple images in one issue");
                requireStartupRedirect(issueSamples.put(names.get(source.location().getAddress()), step) == null,
                    "duplicate register image sample");
            }
            registerReads++;
        }

        private void closeAdvance() {
            if (advances.isEmpty()) return;
            int ordinal = advances.size() - 1;
            var reached = advances.getLast();
            var dest = STARTUP_REDIRECT_DESTINATIONS.get(ordinal);
            var old = STARTUP_REDIRECT_OLD_INPUTS.get(ordinal);
            requireStartupRedirect(registerReads == 2 * snapshotRegisters.size() && advanceCommitCount == (dest.isEmpty() ? 0 : 1) &&
                (old == null || (issueSamples.containsKey(old) && issueSamples.get(old).uses == 1)),
                "unclosed architectural read/write interval");
            requireStartupRedirect((issueBase != null) == reached.scheduler().issue().isPresent(),
                "register image presence disagrees with the reached issue");
            int eventCount = switch (ordinal) {
                case 6, 7 -> 2;
                case STARTUP_REDIRECT_LINK -> 4;
                case 13, 14 -> 0;
                case 15 -> 6;
                default -> 1;
            };
            requireStartupRedirect(reached.events().size() == eventCount, "unclosed observed effect interval");
            previousE1 = advanceCommitCount == 1 && dest.matches("[AB][0-9]+") ? Set.of(dest) : Set.of();
            requireStartupRedirect(reached.scheduler().outgoingE1().equals(previousE1), "outgoing E1 does not match addressed work");
        }

        private void joinMarker(C6000PipelineCompiler.FirstTransferAdvance scheduler) {
            closeAdvance();
            int ordinal = advances.size();
            int age = Math.max(0, ordinal - STARTUP_REDIRECT_BRANCH);
            int debt = age == 3 || age == 4 ? 5 - age : 0;
            long next = entry + (long) Integer.BYTES * issues;
            requireStartupRedirect(ordinal < STARTUP_REDIRECT_DESTINATIONS.size() && scheduler.marker() == index &&
                scheduler.incomingE1().equals(previousE1) && scheduler.nextIssue() == next && scheduler.delay() == age &&
                scheduler.idleDebt() == debt && scheduler.issue().isPresent() == (debt == 0) &&
                step.written != null && Arrays.equals(step.written, new byte[]{0}), "bad reached marker or scheduler binding");
            if (scheduler.issue().isPresent()) {
                var issued = scheduler.issue().orElseThrow();
                requireStartupRedirect(issued.pc() == next && issued.width() == Integer.BYTES && next < entry + 56,
                    "wrong reached compiler packet member");
                issues++;
            }
            var reads = new ArrayList<String>();
            String dest = STARTUP_REDIRECT_DESTINATIONS.get(ordinal);
            if (!dest.isEmpty()) reads.add(dest);
            String old = STARTUP_REDIRECT_OLD_INPUTS.get(ordinal);
            if (old != null && !reads.contains(old)) reads.add(old);
            reads.sort((a, b) -> registers.get(a).getAddress().compareTo(registers.get(b).getAddress()));
            snapshotRegisters = reads;
            snapshotOutputs.clear();
            issueSamples.clear();
            issueBase = null;
            registerReads = advanceCommitCount = 0;
            advances.add(new StartupRedirectAdvance(scheduler, new ArrayList<>()));
        }

        private int imageId(Varnode image, Varnode architectural) {
            long base = image.getOffset() - architectural.getOffset();
            requireStartupRedirect(image.isUnique() && image.getSize() == architectural.getSize() && issueBase != null &&
                base == issueBase, "operand is not from this advance's reached issue image");
            return images.get(base);
        }

        private int track(StartupRedirectStep definition) {
            requireStartupRedirect(definition != null && definition.written != null && !tracked.contains(definition),
                "missing or repeated semantic definition");
            tracked.add(definition);
            return tracked.size();
        }

        private StartupRedirectStep reachedDefinition(StartupRedirectRead read, int opcode, int arity, String detail) {
            var definition = read.definition();
            requireStartupRedirect(definition != null && definition.op.getOpcode() == opcode && definition.op.getNumInputs() == arity &&
                steps.indexOf(definition) > advances.getLast().scheduler().marker(), detail);
            return definition;
        }

        private int sourceWord(C6000PipelineCompiler.FirstTransferAdvance advance) {
            var issued = advance.issue().orElseThrow();
            requireStartupRedirect(issued.pc() >= entry && issued.pc() < entry + 56 &&
                (issued.pc() & 3) == 0 && issued.width() == Integer.BYTES, "source word outside authenticated member");
            return ByteBuffer.wrap(cover).order(ByteOrder.LITTLE_ENDIAN).getInt((int) issued.pc() - entry + 4);
        }

        private int observeMvc(String dest, StartupRedirectRead input, int image) {
            var move = reachedDefinition(input, PcodeOp.COPY, 1, "MVC value missed its own reached B4 image");
            requireStartupRedirect(move.op.getInput(0).isUnique(), "MVC value missed its own reached B4 image");
            var read = move.operand(0);
            var b4 = registers.get("B4");
            requireStartupRedirect(read.definition() != null && read.definition() == issueSamples.get("B4") &&
                argsMainSame(read.definition().operand(0).location(), b4) && imageId(read.location(), b4) == image &&
                Arrays.equals(read.bytes(), move.written), "MVC value missed its own reached B4 image");
            int source = sourceWord(advances.getLast().scheduler());
            int low = (source >>> 23) & 31, high = (source >>> 13) & 31;
            requireStartupRedirect(low == (dest.equals("FADCR") ? 18 : 20) && high == 0, "wrong reached MVC selectors");
            int definition = track(move);
            events().add(new int[]{STARTUP_MVC_SOURCE, startupRedirectRegisterId("B4"), read.location().getSize(),
                startupRedirectWord(read.bytes()), image, definition, low, high});
            return definition;
        }

        private int observeLink(StartupRedirectRead input) {
            var scheduler = advances.getLast().scheduler();
            int raw = sourceWord(scheduler);
            int displacement = (raw >>> 16) & 127;
            int signed = (displacement << 25) >> 25;
            int idle = (raw >>> 13) & 7;
            var add = reachedDefinition(input, PcodeOp.INT_ADD, 2, "commit did not consume typed link add");
            var base = reachedDefinition(add.operand(0), PcodeOp.INT_AND, 2, "missing typed link base");
            var scale = reachedDefinition(add.operand(1), PcodeOp.INT_LEFT, 2, "missing typed link displacement");
            var ownSlot = base.op.getInput(0);
            var shift = scale.op.getInput(1);
            int width = add.op.getOutput().getSize();
            requireStartupRedirect(!argsMainOverlap(base.op.getOutput(), scale.op.getOutput()) &&
                startupRedirectConstant(ownSlot, width, scheduler.issue().orElseThrow().pc()) &&
                startupRedirectConstant(base.op.getInput(1), width, 0xffffffe0L) &&
                startupRedirectConstant(scale.op.getInput(0), width, Integer.toUnsignedLong(signed)) &&
                startupRedirectConstant(shift, width, 2) && idle == 2, "wrong typed ADDKPC operands");
            int masked = startupRedirectWord(base.written), shifted = startupRedirectWord(scale.written);
            int sum = startupRedirectWord(add.written);
            requireStartupRedirect(masked == ((int) ownSlot.getOffset() & ~31) && shifted == signed << 2 &&
                sum == masked + shifted, "wrong reached ADDKPC definitions");
            int baseId = track(base), scaleId = track(scale), addId = track(add);
            events().add(new int[]{STARTUP_LINK_BASE, (int) ownSlot.getOffset(), ownSlot.getSize(), masked, baseId});
            events().add(new int[]{STARTUP_LINK_IMMEDIATE, displacement, (int) shift.getOffset(), scale.op.getOutput().getSize(),
                shifted, scaleId, idle});
            events().add(new int[]{STARTUP_LINK_ADD, baseId, scaleId, width, sum, addId});
            return addId;
        }

        private void verifyFinalMerge(StartupRedirectRead input) {
            var merge = reachedDefinition(input, PcodeOp.INT_OR, 2, "final A4 did not consume its own merge");
            var low = reachedDefinition(merge.operand(0), PcodeOp.INT_AND, 2, "final A4 missing its low half");
            int width = merge.op.getOutput().getSize();
            var old = low.operand(0);
            requireStartupRedirect(old.definition() != null && old.definition() == issueSamples.get("A4") &&
                startupRedirectConstant(low.op.getInput(1), width, 0xffff) &&
                startupRedirectWord(low.written) == (startupRedirectWord(old.bytes()) & 0xffff), "final A4 low half lost prior A4");
            int field = (sourceWord(advances.getLast().scheduler()) >>> 7) & 0xffff;
            var highOperand = merge.op.getInput(1);
            long high = (long) field << 16;
            if (!startupRedirectConstant(highOperand, width, high)) {
                var upper = reachedDefinition(merge.operand(1), PcodeOp.INT_LEFT, 2, "final A4 missing its high half");
                requireStartupRedirect(startupRedirectConstant(upper.op.getInput(0), width, field) &&
                    startupRedirectConstant(upper.op.getInput(1), width, 16) &&
                    startupRedirectWord(upper.written) == (int) high, "wrong final A4 high-half definition");
            }
            requireStartupRedirect(startupRedirectWord(merge.written) == (startupRedirectWord(low.written) | (int) high),
                "wrong final A4 merge result");
        }

        private void recordCommit() {
            var out = step.op.getOutput();
            requireStartupRedirect(step.op.getOpcode() == PcodeOp.COPY && step.op.getNumInputs() == 1,
                "commit did not use the normal COPY");
            String dest = names.get(out.getAddress());
            requireStartupRedirect(step.op.getInput(0).isUnique(), dest.equals("B3") ? "commit did not consume typed link add" :
                "commit lost its exact-width reaching definition");
            var read = step.operand(0);
            requireStartupRedirect(read.definition() != null && steps.indexOf(read.definition()) > advances.getLast().scheduler().marker() &&
                Arrays.equals(read.bytes(), step.written), "commit lost its exact-width reaching definition");
            int image = imageId(read.location(), out);
            if (advances.size() == STARTUP_REDIRECT_DESTINATIONS.size()) verifyFinalMerge(read);
            int definition = switch (dest) {
                case "FADCR", "FMCR" -> observeMvc(dest, read, image);
                case "B3" -> observeLink(read);
                default -> 0;
            };
            events().add(new int[]{STARTUP_COMMIT, startupRedirectRegisterId(dest), step.written.length,
                startupRedirectWord(step.written), definition, image});
            commits++;
            advanceCommitCount++;
        }

        private void recordCapture() {
            var b4 = registers.get("B4");
            requireStartupRedirect(capture == null && advances.size() == STARTUP_REDIRECT_BRANCH + 1 &&
                step.op.getOpcode() == PcodeOp.COPY && step.op.getNumInputs() == 1 &&
                argsMainSame(step.op.getOutput(), trace.capture().value()) &&
                trace.capture().slot() == advances.getLast().scheduler().issue().orElseThrow().pc(), "missing original B4 capture COPY");
            var read = step.operand(0);
            requireStartupRedirect(read.definition() != null && read.definition() == issueSamples.get("B4") &&
                argsMainSame(read.definition().operand(0).location(), b4) && Arrays.equals(read.bytes(), step.written),
                "capture did not use the reached B4 issue image");
            capture = step;
            events().add(new int[]{STARTUP_CAPTURE, startupRedirectRegisterId("B4"), read.location().getSize(),
                startupRedirectWord(read.bytes()), imageId(read.location(), b4), track(capture)});
        }

        private void observeIndirect(PcodeOp op, byte[] operand, PcodeFrame frame) {
            requireStartupRedirect(index == trace.transferIndex() && op == step.op && frame.index() == index + 1 &&
                capture != null && advances.size() == STARTUP_REDIRECT_DESTINATIONS.size() && commits == 13 &&
                events().size() == 1 && events().getFirst()[0] == STARTUP_COMMIT && events().getFirst()[1] == startupRedirectRegisterId("A4") &&
                advances.getLast().scheduler().outgoingE1().equals(Set.of("A4")) && consumed == null,
                "terminal consumption before final A4 commit");
            var read = step.operand(0);
            var source = op.getSeqnum();
            requireStartupRedirect(source.getTarget().getAddressSpace() == space && source.getTarget().getOffset() == trace.capture().slot() &&
                source.getTime() == 1 && op.getNumInputs() == 1 && op.getOutput() == null && argsMainSame(read.location(), trace.capture().value()) &&
                read.definition() == capture && Arrays.equals(operand, read.bytes()) && Arrays.equals(operand, capture.written),
                "terminal operand is not the actual original capture consumption");
            consumed = startupRedirectWord(operand);
            events().add(new int[]{STARTUP_CONSUME, (int) source.getTarget().getOffset(), tracked.indexOf(capture) + 1, operand.length, consumed});
        }

        private void inspectOperation(C6000PipelineCompiler.FirstTransferAdvance marker) {
            var op = step.op;
            var target = trace.capture().value();
            if (op.getOpcode() == PcodeOp.BRANCHIND)
                requireStartupRedirect(index == trace.transferIndex() && capture != null, "unexpected indirect edge");
            if (marker != null && index + 1 == marker.marker())
                requireStartupRedirect(op.getOpcode() == PcodeOp.COPY && op.getNumInputs() == 1 &&
                    argsMainSame(op.getInput(0), registers.get("C6000_PIPE_ILC")), "missing advance counter-shadow COPY");
            requireStartupRedirect(index == trace.capture().index() || !argsMainOverlap(op.getOutput(), target), "capture overwritten");
            if (index != trace.transferIndex()) for (var in : op.getInputs())
                requireStartupRedirect(!argsMainOverlap(in, target), "extra capture consumer");
            if (marker != null && marker.marker() == index) {
                requireStartupRedirect(op.getOpcode() == PcodeOp.COPY && op.getNumInputs() == 1 && op.getOutput() != null &&
                    op.getOutput().isUnique() && op.getOutput().getSize() == 1 && startupRedirectConstant(op.getInput(0), 1, 0),
                    "not an executable advance marker");
            }
            switch (op.getOpcode()) {
                case PcodeOp.BRANCH -> requireStartupRedirect(startupRedirectConstant(op.getInput(0), 4, 1), "nonlocal branch");
                case PcodeOp.CBRANCH -> requireStartupRedirect(op.getInput(0).isConstant() && op.getInput(0).getOffset() > 0 &&
                    op.getInput(0).getOffset() < trace.code().size() - index && op.getInput(1).getSize() == 1 &&
                    (op.getInput(1).isUnique() || op.getInput(1).isConstant()) && state.getVar(op.getInput(1), Reason.INSPECT)[0] == 0,
                    "non-inert conditional skip");
                case PcodeOp.BRANCHIND -> requireStartupRedirect(op.getNumInputs() == 1 && argsMainSame(op.getInput(0), target),
                    "terminal operand is not the actual original capture consumption");
                case PcodeOp.COPY, PcodeOp.INT_EQUAL, PcodeOp.INT_AND, PcodeOp.INT_LEFT, PcodeOp.INT_SRIGHT,
                    PcodeOp.INT_ADD, PcodeOp.INT_OR, PcodeOp.BOOL_NEGATE -> { }
                default -> throw new IllegalStateException("startup-first-redirect: unapproved stepped operation");
            }
        }

        StartupRedirectObservation observe(Map<String, Integer> seeds, int modelPc) throws Exception {
            var code = trace.code();
            requireStartupRedirect(trace.transferIndex() == code.size() - 1 && trace.advances().size() == STARTUP_REDIRECT_DESTINATIONS.size(),
                "compiler did not close the bounded trace");
            seeds.forEach((name, value) -> state.setInt(registers.get(name).getAddress(), value));
            state.setInt(registers.get("PC").getAddress(), modelPc);
            var before = snapshot(STARTUP_REDIRECT_STATE);
            for (int i = 0; i < before.length; i++) {
                String name = STARTUP_REDIRECT_STATE.get(i);
                requireStartupRedirect(before[i] == (name.equals("PC") ? modelPc : seeds.get(name)), "bad entry readback");
            }
            var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ) {
                @Override protected void branchToOffset(PcodeOp op, byte[] operand, PcodeFrame frame) {
                    observeIndirect(op, operand, frame);
                    super.branchToOffset(op, operand, frame);
                }

                @Override protected void branchToAddress(PcodeOp op, Address destination) {
                    requireStartupRedirect(index == trace.transferIndex() && op == step.op && pcWrites == 1 && redirects == 0 &&
                        destination.getAddressSpace() == space && destination.getOffset() == Integer.toUnsignedLong(consumed),
                        "invalid redirect callback or missing model-PC write");
                    redirects++;
                    events().add(new int[]{STARTUP_REDIRECT, 1, (int) destination.getOffset()});
                    super.branchToAddress(op, destination);
                }
            };
            var userops = PcodeUseropLibrary.<byte[]>nil();
            var frame = cpu.begin(code, userops.getSymbols(cpu.getLanguage()));
            for (index = 0; index < code.size(); index++) {
                monitor.checkCancelled();
                var marker = nextMarker();
                requireStartupRedirect(!frame.isFinished() && frame.index() == index && (marker == null || marker.marker() >= index),
                    "skipped, repeated or crossed advance/step");
                step = new StartupRedirectStep(code.get(index));
                inspectOperation(marker);
                cpu.step(frame, userops);
                requireStartupRedirect(step.reads.size() == Arrays.stream(step.op.getInputs()).filter(in -> !in.isConstant()).count() &&
                    (step.op.getOutput() == null ? step.written == null : step.written != null), "missing reached operand or write callback");
                if (marker != null && marker.marker() == index) joinMarker(marker);
                if (step.reads.stream().anyMatch(read -> read.location().getAddress().isRegisterAddress())) recordSnapshotCopy();
                if (index == trace.capture().index()) recordCapture();
                if (index >= 2 && step.op.getOutput() != null && step.op.getOutput().getAddress().isRegisterAddress()) recordCommit();
                steps.add(step);
                step = null;
            }
            requireStartupRedirect(frame.isFinished() && frame.isBranch() && frame.getBranched() == trace.transferIndex() &&
                pcWrites == 1 && redirects == 1 && consumed != null, "frame did not finish as the original branch");
            var branched = steps.get(frame.getBranched()).op;
            events().add(new int[]{STARTUP_FRAME_BRANCH, (int) branched.getSeqnum().getTarget().getOffset()});
            var pc = registers.get("PC");
            var readback = state.getVar(pc, Reason.INSPECT);
            requireStartupRedirect(readback.length == pc.getSize() && startupRedirectWord(readback) == consumed, "model-PC readback mismatch");
            events().add(new int[]{STARTUP_PC_READ, readback.length, startupRedirectWord(readback)});
            closeAdvance();
            requireStartupRedirect(advances.size() == trace.advances().size() && issues == 14 && commits == 13 &&
                previousE1.equals(Set.of("A4")), "incomplete terminal effects");
            requireStartupRedirect(images.size() == issues, "incomplete register image inventory");
            requireStartupRedirect(tracked.size() == 6 && tracked.stream().allMatch(def -> def.uses == 1),
                "incomplete or nonexclusive semantic reaching definitions");
            var after = snapshot(STARTUP_REDIRECT_STATE.subList(0, STARTUP_REDIRECT_STATE.size() - 1));
            monitor.checkCancelled();
            return new StartupRedirectObservation(before, List.copyOf(advances), after);
        }
    }

    // Exercise the report observer, not the stock admission, on the existing FD-98 long smoke fixture.
    // Mutants are local p-code copies and never use any imported firmware bytes.
    static void checkStartupRedirectObserverRefusals(Program program, TaskMonitor monitor,
            C6000PipelineCompiler.FirstTransferTrace trace) throws Exception {
        int entry = 0x7400;
        var space = program.getAddressFactory().getDefaultAddressSpace();
        var cover = new byte[STARTUP_REDIRECT_COVER_BYTES];
        requireStartupRedirect(program.getMemory().getBytes(space.getAddress(entry - 4), cover) == cover.length &&
            "4141499e8a34f856f8963eb1886440875188bf477ebdde4be79b3416c9e76e13".equals(
                HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(cover))), "not the synthetic long smoke cover");
        var seeds = startupRedirectPreparedEntry();
        var trial = new StartupRedirectTrial(program, monitor, entry, cover, trace);
        var report = trial.observe(seeds.registers(), seeds.modelPc());
        var imageIds = report.advances().stream().flatMap(advance -> advance.events().stream()).<Integer>mapMulti((event, ids) -> {
            switch (event[0]) {
                case STARTUP_COMMIT -> ids.accept(event[5]);
                case STARTUP_MVC_SOURCE, STARTUP_CAPTURE -> ids.accept(event[4]);
            }
        }).toList();
        requireStartupRedirect(imageIds.equals(List.of(1, 2, 3, 4, 5, 6, 7, 7, 8, 8, 9, 10, 11, 12, 13, 14)),
            "wrong normalized image IDs in synthetic advance order");
        var code = trace.code();
        var constants = program.getAddressFactory().getConstantSpace();
        for (String control : List.of("FADCR", "FMCR")) {
            int ordinal = STARTUP_REDIRECT_DESTINATIONS.indexOf(control);
            var move = trial.tracked.get(ordinal - STARTUP_REDIRECT_DESTINATIONS.indexOf("FADCR"));
            var op = move.op;
            int index = trial.steps.indexOf(move);
            requireStartupRedirect(startupRedirectWord(move.written) == 0, "MVC refusal is not endpoint-equal");
            refuseStartupRedirectTrial(program, monitor, entry, cover, trace, index,
                new PcodeOp(op.getSeqnum(), PcodeOp.COPY, new Varnode[]{new Varnode(constants.getAddress(0), 4)}, op.getOutput()),
                "MVC value missed its own reached B4 image");
        }
        // The two reached B4 samples are value-equal, but the later issue may not reuse the earlier physical image.
        var firstMvcImage = trial.tracked.get(0).operand(0).location();
        var secondMvcSample = trial.tracked.get(1).operand(0).definition();
        var secondSampleOp = secondMvcSample.op;
        refuseStartupRedirectTrial(program, monitor, entry, cover, trace, trial.steps.indexOf(secondMvcSample),
            new PcodeOp(secondSampleOp.getSeqnum(), PcodeOp.COPY, secondSampleOp.getInputs(), firstMvcImage),
            "register image reused across issues");
        int link = trial.steps.indexOf(trial.steps.stream().filter(step -> argsMainSame(step.op.getOutput(), trial.registers.get("B3")))
            .findFirst().orElseThrow());
        int observedLink = report.advances().get(STARTUP_REDIRECT_LINK).events().getLast()[3];
        var linkOp = code.get(link);
        refuseStartupRedirectTrial(program, monitor, entry, cover, trace, link,
            new PcodeOp(linkOp.getSeqnum(), PcodeOp.COPY,
                new Varnode[]{new Varnode(constants.getAddress(Integer.toUnsignedLong(observedLink)), 4)}, linkOp.getOutput()),
            "commit did not consume typed link add");
        int mvcCommit = trial.steps.indexOf(trial.steps.stream().filter(step -> argsMainSame(step.op.getOutput(), trial.registers.get("FADCR")))
            .findFirst().orElseThrow());
        var mvc = code.get(mvcCommit);
        refuseStartupRedirectTrial(program, monitor, entry, cover, trace, mvcCommit,
            new PcodeOp(mvc.getSeqnum(), PcodeOp.COPY, mvc.getInputs(), mvc.getInput(0)), "unclosed architectural read/write interval");
        int idle = trace.advances().get(13).marker();
        for (int ordinal : List.of(13, 14)) {
            int idleMarker = trace.advances().get(ordinal).marker();
            var marker = code.get(idleMarker);
            refuseStartupRedirectTrial(program, monitor, entry, cover, trace, idleMarker,
                new PcodeOp(marker.getSeqnum(), PcodeOp.BRANCH, new Varnode[]{new Varnode(constants.getAddress(1), 4)}, null),
                "not an executable advance marker");
        }
        var transfer = code.get(trace.transferIndex());
        refuseStartupRedirectTrial(program, monitor, entry, cover, trace, idle + 1, transfer, "unexpected indirect edge");
        // The longer case has no B4 clobber, so this late read is endpoint-equal. The original smoke also has a clobber case.
        refuseStartupRedirectTrial(program, monitor, entry, cover, trace, trace.transferIndex(),
            new PcodeOp(transfer.getSeqnum(), PcodeOp.BRANCHIND, new Varnode[]{trial.registers.get("B4")}, null),
            "terminal operand is not the actual original capture consumption");
    }

    private static void refuseStartupRedirectTrial(Program program, TaskMonitor monitor, int entry, byte[] cover,
            C6000PipelineCompiler.FirstTransferTrace original, int index, PcodeOp replacement, String diagnostic) throws Exception {
        var code = new ArrayList<>(original.code());
        code.set(index, replacement);
        var trace = new C6000PipelineCompiler.FirstTransferTrace(List.copyOf(code), original.advances(), original.capture(), original.transferIndex());
        var seeds = startupRedirectPreparedEntry();
        try {
            new StartupRedirectTrial(program, monitor, entry, cover, trace).observe(seeds.registers(), seeds.modelPc());
        } catch (RuntimeException failure) {
            for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
                if (cause.getMessage() != null && cause.getMessage().equals("startup-first-redirect: " + diagnostic)) return;
            }
            throw new IllegalStateException("startup-first-redirect: wrong refusal for " + diagnostic, failure);
        }
        throw new IllegalStateException("startup-first-redirect: accepted control for " + diagnostic);
    }

    private static final int ARGS_MAIN_ENTRY = 0x11817100, ARGS_MAIN_END = ARGS_MAIN_ENTRY + 0x34;
    private static final int ARGS_MAIN_BRANCH = ARGS_MAIN_ENTRY + 0x16, ARGS_MAIN_LOAD = ARGS_MAIN_ENTRY + 0x18;
    private static final String ARGS_MAIN_COVER = "77e6c11625779dab48b7d642378fd70dd673230fb12f3afe800115eb60bc7651";
    private static final int[][] ARGS_MAIN_PACKETS = {{0}, {4, 8}, {0xc, 0x10}, {0x12, 0x14, 0x16},
        {0x18, 0x20}, {0x24}, {0x28}, {0x2c}, {0x30}};

    private static void requireArgsMain(boolean ok, String reason) {
        if (!ok) throw new IllegalStateException("args-main: " + reason);
    }

    private byte[] argsMain() throws Exception {
        var entry = toAddr(ARGS_MAIN_ENTRY);
        var base = toAddr(0x11800000);
        var memory = currentProgram.getMemory();
        var blocks = memory.getBlocks();
        var language = (SleighLanguage)currentProgram.getLanguage();
        requireArgsMain(!language.isBigEndian() && blocks.length == 1 && blocks[0].isInitialized() &&
            blocks[0].getStart().equals(base) && blocks[0].getSize() == 262144 &&
            "158d8fa0f207fd201089e72b8bdfca383b5acc7690d8af38e1007b2b23ec68ba".equals(
                currentProgram.getExecutableSHA256()), "expected the DSP 02-05 flat import");
        var sha = MessageDigest.getInstance("SHA-256");
        try (var sla = language.getLanguageDescription().getLanguageFile().getSlaFile().getInputStream()) {
            requireArgsMain(HexFormat.of().formatHex(sha.digest(sla.readAllBytes())).equals(
                "f71aee11a9938610ca23dcd89ad69755a53a4e258e2095f1d38daf673dc5459f"), "unexpected LE SLA");
        }
        var cover = new byte[0x44];
        requireArgsMain(memory.getBytes(entry.subtract(4), cover) == cover.length &&
            HexFormat.of().formatHex(sha.digest(cover)).equals(ARGS_MAIN_COVER), "fetch cover mismatch");
        var words = ByteBuffer.wrap(cover).order(ByteOrder.LITTLE_ENDIAN);
        int prior = words.getInt(0), header = words.getInt(0x20);
        requireArgsMain(prior >>> 28 != 14 && (prior & 1) == 0 && header >>> 28 == 14 &&
            (header >>> 14 & 0x3fff) == (0x30 << 7) && words.getInt(0x40) >>> 28 != 14,
            "unexpected predecessor or fetch layout");
        var functions = currentProgram.getFunctionManager();
        var symbols = currentProgram.getSymbolTable();
        var listing = currentProgram.getListing();
        requireArgsMain(symbols.getPrimarySymbol(entry) == null, "fixture entry already has a symbol");
        for (var at = entry; at.getOffset() < ARGS_MAIN_END; at = at.add(1)) {
            requireArgsMain(functions.getFunctionContaining(at) == null && listing.getInstructionContaining(at) == null &&
                listing.getDefinedDataContaining(at) == null, "fixture overlaps an existing owner or listing");
        }
        var body = new AddressSet(entry, entry.add(0x1b));
        body.addRange(entry.add(0x20), toAddr(ARGS_MAIN_END - 1));
        var rawLoad = argsMainRawLoad(cover, language);
        var plan = new C6000PipelineCompiler.TerminalBnopPlan(currentProgram.getLanguageID().toString(),
            ARGS_MAIN_ENTRY, ARGS_MAIN_END, ARGS_MAIN_BRANCH, ARGS_MAIN_COVER,
            new C6000PipelineCompiler.TraceEntry(true, Set.of()), "DSP 02-05 isolated drained args-main");
        String name = "probe_args_main";
        var owner = functions.createFunction(name, entry, body, SourceType.USER_DEFINED);
        requireArgsMain(owner != null, "cannot create exact fixture owner");
        C6000PipelineCompiler.TerminalBnopTrace trace;
        try {
            requireArgsMain(owner.getBody().hasSameAddresses(body), "fixture body was widened");
            // Unlike compileRoutine, this API decodes in a private context and requires no listing.
            trace = C6000PipelineCompiler.compileTerminalBnopTrace(currentProgram, owner, plan, monitor);
            requireArgsMain(trace.plan().equals(plan) && owner.getBody().hasSameAddresses(body), "changed source scope");
        } finally {
            requireArgsMain(functions.removeFunction(entry), "cannot remove fixture owner");
            // Ghidra restores a label on removal of a USER_DEFINED function.
            var label = symbols.getPrimarySymbol(entry);
            requireArgsMain(label != null && label.getName().equals(name) && label.getSource() == SourceType.USER_DEFINED &&
                label.delete(), "cannot remove fixture label");
        }
        var registers = new ArrayList<Register>();
        for (String bank : List.of("A", "B")) {
            for (int i = 0; i < 32; i++) registers.add(currentProgram.getRegister(bank + i));
        }
        for (String control : ABORT_HALT_CONTROL) registers.add(currentProgram.getRegister(control));
        requireArgsMain(language.getProgramCounter().equals(currentProgram.getRegister("PC")), "expected separate model PC");
        registers.add(language.getProgramCounter());
        requireArgsMain(registers.size() == 95, "unexpected snapshot inventory");
        for (int i = 0; i < registers.size(); i++) {
            var reg = registers.get(i);
            requireArgsMain(reg != null && reg.getMinimumByteSize() == 4 && reg.getAddress().isRegisterAddress() &&
                registers.subList(0, i).stream().noneMatch(r -> argsMainOverlap(argsMainWord(r), argsMainWord(reg))),
                "snapshot register alias or width");
        }
        var proof = new ArgsMainFrame(trace, rawLoad);
        int[] seeds = {0x1c2d3e4f, 0xb0c1d2e3};
        var out = new ByteArrayOutputStream();
        writeAbortHaltWords(out, 1, 0, seeds.length);
        for (int i = 0; i < seeds.length; i++) new ArgsMainTrial(proof, registers).observe(i, seeds[i], out);
        requireArgsMain(out.size() == 2332, "unexpected report size");
        return out.toByteArray();
    }

    private PcodeOp[] argsMainRawLoad(byte[] cover, SleighLanguage language) throws Exception {
        // Decode only the isolated full-width load, not the header, successor or destination.
        int offset = ARGS_MAIN_LOAD - ARGS_MAIN_ENTRY + 4;
        int word = ByteBuffer.wrap(cover).order(ByteOrder.LITTLE_ENDIAN).getInt(offset);
        requireArgsMain((word & 0x1ff) == 0x65 && (word >>> 9 & 15) <= 1 && (word >>> 13 & 31) == 0 &&
            (word >>> 18 & 31) == 3 && (word >>> 23 & 31) == 4 && word >>> 28 == 3,
            "expected unprotected !B0 .D1/T1 word load from A3 with zero immediate and no update");
        var context = new ProcessorContextImpl(language);
        for (String field : List.of("c_is16", "c_isheader", "c_rs", "c_dsz", "c_prot", "c_br", "c_sat",
                "c_pfollow", "c_flow_delay", "c_schedule_entry", "c_hdrpkt", "c_branch_terminal")) {
            context.setRegisterValue(new RegisterValue(currentProgram.getRegister(field),
                Set.of("c_hdrpkt", "c_branch_terminal").contains(field) ? BigInteger.ONE : BigInteger.ZERO));
        }
        var at = toAddr(ARGS_MAIN_LOAD);
        var bytes = new ByteMemBufferImpl(at, Arrays.copyOfRange(cover, offset, offset + 4), false);
        var proto = language.parse(bytes, context, false);
        requireArgsMain(proto.getLength() == 4 && proto.getDelaySlotByteCount() == 0 &&
            !proto.hasNext2Dependency() && !proto.isInDelaySlot(), "load isolation failed");
        return new PseudoInstruction(currentProgram.getAddressFactory(), at, proto, bytes, context).getPcode(false);
    }

    private static Varnode argsMainWord(Register reg) {
        return new Varnode(reg.getAddress(), 4);
    }

    private Varnode argsMainWord(String name) {
        return argsMainWord(currentProgram.getRegister(name));
    }

    private static boolean argsMainSame(Varnode a, Varnode b) {
        return a != null && b != null && a.getAddress().equals(b.getAddress()) && a.getSize() == b.getSize();
    }

    private static boolean argsMainOverlap(Varnode a, Varnode b) {
        return a != null && b != null && a.getSpace() == b.getSpace() &&
            a.getOffset() < b.getOffset() + b.getSize() && b.getOffset() < a.getOffset() + a.getSize();
    }

    private static boolean argsMainConstant(Varnode value, long n) {
        return value.isConstant() && value.getOffset() == n;
    }

    private static int argsMainDefinition(List<PcodeOp> code, int before, Varnode value) {
        requireArgsMain(value.isUnique(), "expected a local value");
        for (int i = before - 1; i >= 0; i--) {
            var out = code.get(i).getOutput();
            if (!argsMainOverlap(out, value)) continue;
            requireArgsMain(argsMainSame(out, value), "overlapping local definition");
            return i;
        }
        throw new IllegalStateException("args-main: missing local definition");
    }

    private static Varnode argsMainCopy(PcodeOp op) {
        requireArgsMain(op.getOpcode() == PcodeOp.COPY && op.getNumInputs() == 1 &&
            op.getOutput().getSize() == op.getInput(0).getSize(), "expected exact COPY");
        return op.getInput(0);
    }

    private record ArgsMainSample(int kind, int slot, Varnode value) {}

    // Check the fixed emission before allowing either seed to reach it. Issue and sample
    // metadata are locators, not wire observations until the corresponding ops are stepped.
    private final class ArgsMainFrame {
        final List<PcodeOp> code;
        final List<C6000PipelineCompiler.TerminalIssue> issues;
        final int transfer;
        final Map<Integer, ArgsMainSample> samples;
        final List<List<Integer>> writes = new ArrayList<>();

        ArgsMainFrame(C6000PipelineCompiler.TerminalBnopTrace trace, PcodeOp[] rawLoad) {
            code = trace.code();
            issues = trace.issues();
            var branch = trace.branch();
            var target = branch.target();
            transfer = branch.transferIndex();
            requireArgsMain(transfer == code.size() - 1 && issues.size() == ARGS_MAIN_PACKETS.length &&
                trace.outgoingE1Writes().equals(Set.of("B4")), "frame does not end at the fifth delay with E1 {B4}");
            for (int i = 0; i < issues.size(); i++) {
                int[] packet = ARGS_MAIN_PACKETS[i];
                var expected = Arrays.stream(packet).mapToObj(off -> new C6000PipelineCompiler.TerminalSlot(
                    ARGS_MAIN_ENTRY + off, off >= 0x10 && off <= 0x16 ? 2 : 4)).toList();
                requireArgsMain(issues.get(i).slots().equals(expected) && start(i) >= 2 && start(i) < end(i) &&
                    end(i) <= transfer && abortHaltMarker(code.get(start(i)), 0), "unexpected physical issue ledger");
                writes.add(new ArrayList<>());
            }
            for (int i = 0; i < 2; i++) {
                String reg = i == 0 ? "ILC" : "RILC";
                requireArgsMain(argsMainSame(code.get(i).getOutput(), argsMainWord("C6000_PIPE_" + reg)) &&
                    argsMainSame(argsMainCopy(code.get(i)), argsMainWord(reg)), "unexpected drained prologue");
            }
            requireArgsMain(start(0) == 3 && code.get(2).getOutput().isUnique() &&
                argsMainSame(argsMainCopy(code.get(2)), argsMainWord("C6000_PIPE_ILC")), "unexpected pre-issue activity");
            int e3Load = -1, targetUses = 0;
            var ramSpace = currentProgram.getAddressFactory().getDefaultAddressSpace();
            for (int i = 2, advance = -1; i <= transfer; i++) {
                if (advance + 1 < issues.size() && i == start(advance + 1)) advance++;
                var op = code.get(i);
                int opcode = op.getOpcode();
                var output = op.getOutput();
                for (var in : op.getInputs()) {
                    requireArgsMain(in.isRegister() || in.isUnique() || in.isConstant(), "direct data or other state input");
                    if (argsMainOverlap(in, target.value())) targetUses++;
                }
                requireArgsMain(i == target.index() || !argsMainOverlap(output, target.value()), "target redefinition");
                if (output != null && !output.isUnique()) {
                    requireArgsMain(advance >= 0 && output.isRegister() && output.getSize() == 4,
                        "unexpected addressed output");
                    writes.get(advance).add(i);
                }
                if (opcode == PcodeOp.BRANCH || opcode == PcodeOp.CBRANCH) {
                    requireArgsMain(advance >= 0 && edge(i) <= end(advance), "edge crosses the next issue");
                } else if (opcode == PcodeOp.LOAD) {
                    requireArgsMain(e3Load < 0 && advance == 6 && op.getNumInputs() == 2 && output.getSize() == 4 &&
                        argsMainConstant(op.getInput(0), ramSpace.getSpaceID()), "expected just one potential E3 word load");
                    e3Load = i;
                } else if (i != transfer) {
                    requireArgsMain(!Set.of(PcodeOp.BRANCHIND, PcodeOp.RETURN, PcodeOp.CALL, PcodeOp.CALLIND,
                        PcodeOp.CALLOTHER, PcodeOp.STORE, PcodeOp.UNIMPLEMENTED).contains(opcode), "unexpected effect or flow");
                }
            }
            var potential = List.of(List.of("A5"), List.of("A5", "B5"), List.of("B5", "B4"), List.of("B0", "A3"),
                List.of("A4"), List.of("A3"), List.of("A3"), List.<String>of(), List.of("A4", "B4"));
            for (int i = 0; i < issues.size(); i++) {
                requireArgsMain(writes.get(i).size() == potential.get(i).size(), "wrong potential write count");
                for (int j = 0; j < writes.get(i).size(); j++) {
                    requireArgsMain(argsMainSame(code.get(writes.get(i).get(j)).getOutput(), argsMainWord(potential.get(i).get(j))),
                        "wrong potential write destination");
                }
            }
            var jump = code.get(transfer);
            requireArgsMain(branch.slot() == ARGS_MAIN_BRANCH && target.slot() == branch.slot() &&
                branch.register().equals("B5") && jump.getOpcode() == PcodeOp.BRANCHIND && jump.getOutput() == null &&
                jump.getNumInputs() == 1 && jump.getSeqnum().getTime() == 1 &&
                jump.getSeqnum().getTarget().equals(toAddr(branch.slot())) && targetUses == 1 &&
                target.index() > start(3) && target.index() < writes.get(3).getFirst() &&
                argsMainSame(code.get(target.index()).getOutput(), target.value()) && argsMainSame(jump.getInput(0), target.value()) &&
                target.value().isUnique() && target.value().getSize() == 4, "lost original packet-old B5 transfer");
            var oldImage = argsMainCopy(code.get(target.index()));
            int b5 = argsMainDefinition(code, target.index(), oldImage);
            requireArgsMain(b5 > start(3) && argsMainSame(argsMainCopy(code.get(b5)), argsMainWord("B5")),
                "target COPY did not read the packet-old B5 image");

            var loadPredicate = trace.loadPredicate().orElseThrow();
            requireArgsMain(e3Load >= 0 && loadPredicate.slot() == ARGS_MAIN_LOAD && loadPredicate.index() > start(4) &&
                loadPredicate.index() < writes.get(4).getFirst() && argsMainSame(code.get(loadPredicate.index()).getOutput(),
                    loadPredicate.value()), "missing E1 load predicate");
            checkNotB0(loadPredicate.index(), argsMainWord("B0"));
            int base = checkLoad(rawLoad, e3Load, loadPredicate);
            int vectorWrite = writes.get(6).getFirst();
            int vectorGuard = onlySkip(start(6), vectorWrite);
            var vectorEnable = enableAt(vectorGuard, vectorWrite + 1);
            int vector = argsMainDefinition(code, vectorGuard, vectorEnable);
            requireArgsMain(vector > start(6) && vector < e3Load, "expected distinct arithmetic E1 predicate");
            checkNotB0(vector, argsMainWord("B0"));
            int b4Write = writes.getLast().getLast();
            int b4Guard = onlySkip(writes.getLast().getFirst() + 1, b4Write);
            int b4Enable = argsMainDefinition(code, b4Guard, enableAt(b4Guard, b4Write + 1));
            requireArgsMain(b4Enable > start(8) && argsMainConstant(argsMainCopy(code.get(b4Enable)), 1),
                "final B4 writer is not unconditional");
            samples = Map.of(target.index(), new ArgsMainSample(2, (int)target.slot(), target.value()),
                base, new ArgsMainSample(3, (int)loadPredicate.slot(), code.get(base).getOutput()),
                loadPredicate.index(), new ArgsMainSample(4, (int)loadPredicate.slot(), loadPredicate.value()),
                vector, new ArgsMainSample(4, ARGS_MAIN_ENTRY + 0x28, vectorEnable));
        }

        int start(int advance) { return issues.get(advance).index(); }
        int end(int advance) { return advance + 1 == issues.size() ? transfer : start(advance + 1); }

        private int edge(int i) {
            var target = code.get(i).getInput(0);
            requireArgsMain(target.isConstant() && target.getOffset() > 0 && target.getOffset() <= transfer - i,
                "nonlocal or backward frame edge");
            return i + (int)target.getOffset();
        }

        private List<Integer> skips(int from, int effect) {
            var guards = new ArrayList<Integer>();
            for (int i = from; i < effect; i++) {
                int op = code.get(i).getOpcode();
                if ((op == PcodeOp.CBRANCH || op == PcodeOp.BRANCH) && edge(i) > effect) {
                    requireArgsMain(op == PcodeOp.CBRANCH, "unconditional edge bypasses a proved effect");
                    guards.add(i);
                }
            }
            return guards;
        }

        private int onlySkip(int from, int effect) {
            var guards = skips(from, effect);
            requireArgsMain(guards.size() == 1, "expected one conditional skip over effect");
            return guards.getFirst();
        }

        private Varnode enableAt(int i, int end) {
            var skip = code.get(i);
            requireArgsMain(edge(i) == end, "wrong commit skip edge");
            int def = argsMainDefinition(code, i, skip.getInput(1));
            var not = code.get(def);
            requireArgsMain(def == i - 1 && not.getOpcode() == PcodeOp.BOOL_NEGATE && not.getInput(0).getSize() == 1,
                "commit skip does not negate enable");
            return not.getInput(0);
        }

        private Varnode comparedToZero(PcodeOp op) {
            if (op.getNumInputs() != 2) return null;
            if (argsMainConstant(op.getInput(1), 0)) return op.getInput(0);
            return argsMainConstant(op.getInput(0), 0) ? op.getInput(1) : null;
        }

        private void checkNotB0(int index, Varnode b0) {
            var op = code.get(index);
            requireArgsMain(op.getOpcode() == PcodeOp.INT_EQUAL && op.getOutput().isUnique() && op.getOutput().getSize() == 1 &&
                argsMainSame(comparedToZero(op), b0), "expected a !B0 predicate definition");
        }

        private record CopySource(int before, Varnode value) {}

        private CopySource phaseCopy(int before, Varnode value, int advance) {
            int def = argsMainDefinition(code, before, value);
            requireArgsMain(def > start(advance) && def < end(advance), "aged COPY in wrong advance");
            return new CopySource(def, argsMainCopy(code.get(def)));
        }

        private CopySource agedMove(CopySource use, int advance, int size) {
            // The compiler snapshots the source and then fills the destination in the same post-commit advance.
            var destination = phaseCopy(use.before(), use.value(), advance);
            var snapshot = phaseCopy(destination.before(), destination.value(), advance);
            var commits = writes.get(advance);
            int after = commits.isEmpty() ? start(advance) : commits.getLast();
            requireArgsMain(snapshot.before() > after && snapshot.value().isUnique() && snapshot.value().getSize() == size &&
                !argsMainOverlap(destination.value(), use.value()) && !argsMainOverlap(snapshot.value(), use.value()) &&
                !argsMainOverlap(snapshot.value(), destination.value()), "invalid aged move snapshot or destination");
            return snapshot;
        }

        private int e1Input(int before, Varnode image, int replayStart, int predicate, String name) {
            var replay = phaseCopy(before, image, 6);
            var delay1 = agedMove(agedMove(replay, 5, 4), 4, 4);
            var capture = phaseCopy(delay1.before(), delay1.value(), 4);
            requireArgsMain(replay.before() < replayStart && capture.before() < predicate &&
                argsMainSame(capture.value(), argsMainWord(name)), "missing packet-old aged input " + name);
            return capture.before();
        }

        // Match the live isolated address expression against its relocated E3 definitions,
        // then walk its A3 leaf back through both age moves to the executed E1 capture.
        private void matchLoadAddress(List<PcodeOp> original, int replayStart, int rawBefore, int before,
                Varnode raw, Varnode replay, int predicate, Set<Integer> bases) {
            requireArgsMain(raw.getSize() == replay.getSize(), "replayed address operand width");
            if (raw.isConstant()) {
                requireArgsMain(argsMainSame(raw, replay), "changed address constant");
            } else if (argsMainSame(raw, argsMainWord("A3"))) {
                bases.add(e1Input(before, replay, replayStart, predicate, "A3"));
            } else {
                int nativeDef = argsMainDefinition(original, rawBefore, raw);
                int emittedDef = argsMainDefinition(code, before, replay);
                var a = original.get(nativeDef);
                var b = code.get(emittedDef);
                requireArgsMain(emittedDef == replayStart + nativeDef && b.getOpcode() == a.getOpcode() &&
                    b.getNumInputs() == a.getNumInputs(), "changed address definition in E3 replay");
                for (int i = 0; i < a.getNumInputs(); i++) {
                    matchLoadAddress(original, replayStart, nativeDef, emittedDef, a.getInput(i), b.getInput(i), predicate, bases);
                }
            }
        }

        private int checkLoad(PcodeOp[] raw, int load, C6000PipelineCompiler.TerminalSample predicate) {
            var memOp = code.get(load);
            int rawIndex = -1;
            for (int i = 0; i < raw.length; i++) {
                if (raw[i].getOpcode() == PcodeOp.LOAD) {
                    requireArgsMain(rawIndex < 0, "multiple isolated loads");
                    rawIndex = i;
                }
            }
            int guard = onlySkip(start(6), load);
            requireArgsMain(rawIndex >= 0 && argsMainSame(raw[rawIndex].getInput(0), memOp.getInput(0)),
                "no guarded replay of original RAM load");
            int b0Test = argsMainDefinition(code, guard, code.get(guard).getInput(1));
            var skip = code.get(b0Test);
            if (skip.getOpcode() != PcodeOp.INT_NOTEQUAL) {
                var on = skip.getOpcode() == PcodeOp.BOOL_NEGATE ? skip.getInput(0) : comparedToZero(skip);
                requireArgsMain(on != null && on.getSize() == 1 &&
                    (skip.getOpcode() == PcodeOp.BOOL_NEGATE || skip.getOpcode() == PcodeOp.INT_EQUAL), "wrong E3 skip test");
                b0Test = argsMainDefinition(code, b0Test, on);
                requireArgsMain(code.get(b0Test).getOpcode() == PcodeOp.INT_EQUAL, "wrong original enable test");
            }
            int replayStart = load - rawIndex;
            requireArgsMain(replayStart > start(6), "isolated LOAD prefix is not within E3");
            var agedB0 = comparedToZero(code.get(b0Test));
            requireArgsMain(agedB0 != null && agedB0.getSize() == 4, "missing E3 B0 image");
            e1Input(b0Test, agedB0, replayStart, predicate.index(), "B0");
            int aligned = argsMainDefinition(code, load, memOp.getInput(1));
            var alignment = code.get(aligned);
            requireArgsMain(aligned > guard && alignment.getOpcode() == PcodeOp.INT_AND && alignment.getOutput().getSize() == 4 &&
                Arrays.stream(alignment.getInputs()).anyMatch(in -> argsMainConstant(in, 0xfffffffcL)), "missing word alignment");
            var bases = new java.util.HashSet<Integer>();
            matchLoadAddress(List.of(raw), replayStart, rawIndex, load, raw[rawIndex].getInput(1),
                memOp.getInput(1), predicate.index(), bases);
            requireArgsMain(bases.size() == 1, "missing or ambiguous live A3 ancestry");

            int write = writes.getLast().getFirst();
            // In E5, the two gates are the E1 sample and the E3 raw-written flag.
            var gates = skips(start(8), write);
            requireArgsMain(gates.size() == 2, "expected E5 predicate and raw-written guards");
            int predicateGate = gates.getFirst();
            var pred = new CopySource(predicateGate, enableAt(predicateGate, write + 1));
            for (int advance = 7; advance >= 4; advance--) pred = agedMove(pred, advance, 1);
            requireArgsMain(argsMainSame(pred.value(), predicate.value()) &&
                argsMainDefinition(code, pred.before(), pred.value()) == predicate.index(), "E5 does not use the issued load predicate");
            int flagGate = gates.getLast();
            var flag = e3Result(flagGate, enableAt(flagGate, write + 1), 1);
            int set = argsMainDefinition(code, flag.before(), flag.value());
            int clear = argsMainDefinition(code, set, flag.value());
            requireArgsMain(set > load && set < edge(guard) && clear > start(6) && clear < guard &&
                argsMainConstant(argsMainCopy(code.get(set)), 1) && argsMainConstant(argsMainCopy(code.get(clear)), 0),
                "E5 raw-written flag is not gated by the E3 load arm");
            var data = e3Result(write, argsMainCopy(code.get(write)), 4);
            int capture = argsMainDefinition(code, data.before(), data.value());
            // The isolated LDW writes A4 directly; the compiler then captures the data and sets the flag.
            requireArgsMain(argsMainSame(raw[rawIndex].getOutput(), argsMainWord("A4")) && capture == load + 1 &&
                set == capture + 1 && argsMainDefinition(code, capture, argsMainCopy(code.get(capture))) == load,
                "E5 data is not from the guarded E3 LOAD capture");
            return bases.iterator().next();
        }

        private CopySource e3Result(int before, Varnode value, int size) {
            return agedMove(agedMove(new CopySource(before, value), 7, size), 6, size);
        }
    }

    private record ArgsMainEvent(int kind, int subject, int value) {}
    private record ArgsMainAdvance(List<C6000PipelineCompiler.TerminalSlot> slots, List<ArgsMainEvent> events) {}

    private final class ArgsMainTrial implements PcodeStateCallbacks {
        final ArgsMainFrame proof;
        final List<Register> registers;
        final Map<Address, Integer> ids = new HashMap<>();
        final List<ArgsMainAdvance> advances = new ArrayList<>();
        final BytesPcodeExecutorState state;
        final int pc;
        int reads, stores, prologue, consumed, redirects;
        int step = -1;
        boolean running;

        ArgsMainTrial(ArgsMainFrame proof, List<Register> registers) {
            this.proof = proof;
            this.registers = registers;
            for (int i = 0; i < registers.size(); i++) ids.put(registers.get(i).getAddress(), i);
            pc = registers.size() - 1;
            state = new BytesPcodeExecutorState(currentProgram.getLanguage(), this);
        }

        @Override
        public <A, T> AddressSetView readUninitialized(PcodeExecutorStatePiece<A, T> piece, AddressSetView missing,
                Reason reason) {
            throw new IllegalStateException("args-main: uninitialized state read");
        }

        @Override
        public <A, T> void dataWritten(PcodeExecutorStatePiece<A, T> piece, Address at, int size, T value) {
            if (!running || at.isUniqueAddress()) return;
            var output = proof.code.get(step).getOutput();
            if (step < 2) {
                requireArgsMain(step == prologue && size == 4 && output.getAddress().equals(at) && advances.isEmpty(),
                    "unexpected prologue write");
                prologue++;
                return;
            }
            var id = ids.get(at);
            requireArgsMain(id != null && size == 4 && ((byte[])value).length == size && !advances.isEmpty() &&
                (step == proof.transfer ? id == pc && consumed == 1 && redirects == 0 :
                    id != pc && argsMainSame(output, argsMainWord(registers.get(id)))), "unexpected addressed state write");
            events().add(new ArgsMainEvent(1, id, argsMainValue((byte[])value, Purpose.INSPECT)));
        }

        private List<ArgsMainEvent> events() { return advances.getLast().events(); }

        private int[] snapshot() {
            return registers.stream().mapToInt(r -> state.inspectInt(r.getAddress())).toArray();
        }

        void observe(int trial, int seed, ByteArrayOutputStream out) {
            int[] initial = new int[registers.size()];
            for (int i = 0; i < initial.length; i++) initial[i] = seed ^ ((i + 1) * 0x01010101);
            initial[32] = trial == 0 ? 0 : 7;
            initial[35] = trial == 0 ? 0x11816f4c : 0x76543210;
            initial[37] = trial == 0 ? 0x12345010 : 0x56782030;
            initial[46] = 0x21001800 + 0x100 * trial;
            initial[47] = 0x22003e00 - 0x100 * trial;
            initial[65] &= ~1;
            initial[82] = initial[86] = 0;
            initial[90] &= ~0x4000;
            initial[pc] = ARGS_MAIN_ENTRY - 0x100 - 0x20 * trial;
            for (int i = 0; i < initial.length; i++) state.setInt(registers.get(i).getAddress(), initial[i]);
            int[] before = snapshot();
            requireArgsMain(Arrays.equals(before, initial) && before[4] != 0 && before[36] != 0, "bad drained seed readback");
            var transfer = proof.code.get(proof.transfer);
            var cpu = new PcodeExecutor<byte[]>(state, Reason.EXECUTE_READ) {
                @Override
                protected void beforeLoad(PcodeOp op, AddressSpace space, byte[] off, int size) {
                    reads++;
                    throw new IllegalStateException("args-main: unexpected executed data load");
                }

                @Override
                protected void beforeStore(PcodeOp op, AddressSpace space, byte[] off, int size, byte[] value) {
                    stores++;
                    throw new IllegalStateException("args-main: unexpected executed data store");
                }

                @Override
                protected void branchToOffset(PcodeOp op, byte[] off, PcodeFrame frame) {
                    requireArgsMain(op == transfer && step == proof.transfer && off.length == 4 &&
                        advances.size() == proof.issues.size() && consumed == 0 && redirects == 0 &&
                        !events().isEmpty() && events().getLast().kind() == 1 && events().getLast().subject() == 36,
                        "terminal operand not consumed after the final B4 write");
                    consumed++;
                    events().add(new ArgsMainEvent(5, argsMainSourceSlot(op), argsMainValue(off, Purpose.BRANCH)));
                    super.branchToOffset(op, off, frame);
                }

                @Override
                protected void branchToAddress(PcodeOp op, Address where) {
                    requireArgsMain(op == transfer && step == proof.transfer && consumed == 1 && redirects == 0 &&
                        where.getAddressSpace().equals(op.getSeqnum().getTarget().getAddressSpace()) &&
                        events().getLast().kind() == 1 && events().getLast().subject() == ArgsMainTrial.this.pc &&
                        events().get(events().size() - 2).kind() == 5, "redirect did not follow an actual model PC write");
                    redirects++;
                    events().add(new ArgsMainEvent(6, argsMainSourceSlot(op), (int)where.getOffset()));
                    super.branchToAddress(op, where);
                }
            };
            var library = PcodeUseropLibrary.<byte[]>nil();
            var frame = cpu.begin(proof.code, library.getSymbols(cpu.getLanguage()));
            int sampled = 0;
            running = true;
            while (!frame.isFinished()) {
                step = frame.index();
                int advance = advances.size();
                var issue = advance == proof.issues.size() ? null : proof.issues.get(advance);
                requireArgsMain(issue == null || step <= issue.index(), "skipped issue marker");
                cpu.step(frame, library);
                if (issue != null && step == issue.index()) advances.add(new ArgsMainAdvance(issue.slots(), new ArrayList<>()));
                var sample = proof.samples.get(step);
                if (sample != null) {
                    var value = sample.value();
                    int actual = value.getSize() == 4 ? state.inspectInt(value.getAddress()) :
                        Byte.toUnsignedInt(state.inspectByte(value.getAddress()));
                    requireArgsMain(sample.kind() != 4 || actual <= 1, "nonboolean enable sample");
                    events().add(new ArgsMainEvent(sample.kind(), sample.slot(), actual));
                    sampled++;
                }
                if (step == proof.transfer) break;
                requireArgsMain(!frame.isFinished() && frame.index() > step, "unexpected frame path");
            }
            running = false;
            requireArgsMain(prologue == 2 && advances.size() == proof.issues.size() && sampled == proof.samples.size() &&
                step == proof.transfer && frame.isBranch() && frame.getBranched() == step && consumed == 1 && redirects == 1 &&
                reads == 0 && stores == 0, "incomplete observed terminal frame");
            int[] after = snapshot();
            var landing = events();
            int last = landing.size() - 1;
            requireArgsMain(after[pc] == landing.get(last).value() && after[pc] == landing.get(last - 1).value() &&
                after[pc] == landing.get(last - 2).value(), "inconsistent consumed offset, PC callback, redirect or PC snapshot");
            writeAbortHaltWords(out, before);
            writeAbortHaltWords(out, advances.size());
            for (var advance : advances) {
                writeAbortHaltWords(out, advance.slots().size());
                for (var slot : advance.slots()) writeAbortHaltWords(out, (int)slot.pc(), slot.width());
                writeAbortHaltWords(out, advance.events().size());
                for (var event : advance.events()) writeAbortHaltWords(out, event.kind(), event.subject(), event.value());
            }
            writeAbortHaltWords(out, reads, stores);
            writeAbortHaltWords(out, after);
        }
    }

    private static int argsMainSourceSlot(PcodeOp op) { return (int)op.getSeqnum().getTarget().getOffset(); }

    private static int argsMainValue(byte[] bytes, Purpose purpose) {
        return (int)BytesPcodeArithmetic.LITTLE_ENDIAN.toLong(bytes, purpose);
    }

    private BytesPcodeExecutorState initialState(int seed, AddressSet writes) {
        return initialState(seed, writes, null);
    }

    private BytesPcodeExecutorState initialState(int seed, AddressSet writes, ByteArrayOutputStream ports) {
        // No RAM is imported into executor state, not even zero-filled L2 gaps.
        return initializeRegisters(seed, new BytesPcodeExecutorState(currentProgram.getLanguage(),
            stateCallbacks(writes, ports)));
    }

    private PcodeStateCallbacks stateCallbacks(AddressSet writes, ByteArrayOutputStream ports) {
        return new PcodeStateCallbacks() {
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
        };
    }

    private BytesPcodeExecutorState initializeRegisters(int seed, BytesPcodeExecutorState state) {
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
        if (state.inspectShort(toAddr(SLOT52)) != 0x0032) {
            throw new IllegalStateException("Unexpected startup value for DSP slot 0x52");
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
