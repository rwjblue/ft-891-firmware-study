import { checkAbortHalt } from "./abort-halt.ts";
import { checkAfCutInit } from "./af-cut-init.ts";
import { checkAgc } from "./agc.ts";
import { checkApf } from "./apf.ts";
import { checkApfSample } from "./apf-sample.ts";
import { checkArgsMain } from "./args-main.ts";
import { checkInput } from "./audio-input.ts";
import { checkAudioOut } from "./audio-output.ts";
import { checkAudioPipelineInit } from "./audio-pipeline-init.ts";
import { checkSwitch } from "./audio-switch.ts";
import { checkBaseband } from "./baseband.ts";
import type { CheckerRegistrations } from "./checker-batch.ts";
import { checkCodec } from "./codec.ts";
import { checkCoreResultReport } from "./core-result.ts";
import { checkCwWavesReport } from "./cw-wave.ts";
import { checkDma } from "./dma.ts";
import { checkEpwmCompare } from "./epwm-compare.ts";
import { checkEpwmOutput } from "./epwm-output.ts";
import { checkEpwmTimebase } from "./epwm-timebase.ts";
import { checkExpf } from "./expf.ts";
import { checkRxFm } from "./fm-phase.ts";
import { checkGainMath } from "./gain-math.ts";
import { checkIstpVectors } from "./istp-vectors.ts";
import { checkMcasp } from "./mcasp.ts";
import { checkMemoryHelpers } from "./memory-helpers.ts";
import { checkMeters } from "./meters.ts";
import { checkDispatch } from "./mod-dispatch.ts";
import { checkModResets } from "./mod-reset.ts";
import { checkNbSamples } from "./nb-samples.ts";
import { checkNcoMath } from "./nco-math.ts";
import { checkNotches } from "./notches.ts";
import { checkFilters, checkRuns } from "./passband.ts";
import { checkPow10f } from "./pow10f.ts";
import { checkRtsCosine, checkRtsCosineFolds } from "./rts-cosine.ts";
import { checkRtsDivu } from "./rts-divu.ts";
import { checkRtsIsnanD } from "./rts-isnan-d.ts";
import { checkRtsLdexpD } from "./rts-ldexp-d.ts";
import { checkRtsModfD } from "./rts-modf-d.ts";
import { checkRtsMulhi } from "./rts-mulhi.ts";
import { checkRtsRounding } from "./rts-rounding.ts";
import { checkRxAfManualNotch } from "./rx-af-manual-notch.ts";
import { checkRxAmEnvelope } from "./rx-am-envelope.ts";
import { checkRxAutoNotchUpdate } from "./rx-auto-notch-update.ts";
import { checkRxAutoNotchAdapt } from "./rx-auto-notch-adapt.ts";
import { checkRxAutoNotchFilter } from "./rx-auto-notch-filter.ts";
import { checkRxAutoNotchRun } from "./rx-auto-notch-run.ts";
import { checkRxContour } from "./rx-contour.ts";
import { checkRxContourCoeff } from "./rx-contour-coeff.ts";
import { checkRxDemodSetup } from "./rx-demod.ts";
import { checkRxDnrInit } from "./rx-dnr-init.ts";
import { checkRxDnrUpdate } from "./rx-dnr-update.ts";
import { checkRxDnrSpectral } from "./rx-dnr-spectral.ts";
import { checkRxFrames } from "./rx-frame.ts";
import { checkRxHighCut } from "./rx-high-cut.ts";
import { checkRxIfAmFmApply } from "./rx-if-am-fm-apply.ts";
import { checkRxIfApply } from "./rx-if-apply.ts";
import { checkRxIfCascade } from "./rx-if-cascade.ts";
import { checkRxIfDispatch } from "./rx-if-dispatch.ts";
import { checkRxLowCut } from "./rx-low-cut.ts";
import { checkRxManualNotch } from "./rx-manual-notch.ts";
import { checkRxResets } from "./rx-reset.ts";
import { checkRxScopeGain } from "./rx-scope-gain.ts";
import { rxSsbFrameRegistrations } from "./rx-ssb-frames.ts";
import { checkSpi } from "./spi.ts";
import { checkStartupFirstRedirect } from "./startup-first-redirect.ts";
import { checkStartupInterrupts } from "./startup-interrupts.ts";
import { checkStream } from "./stream.ts";
import { checkTimers } from "./timer.ts";
import { checkTxAm } from "./tx-am.ts";
import { checkTxCompression } from "./tx-compression.ts";
import { checkTxCw } from "./tx-cw.ts";
import { checkTxEqReport } from "./tx-eq.ts";
import { checkTxFmSubtone } from "./tx-fm-subtone.ts";
import { checkTxFm } from "./tx-fm.ts";
import { checkTxInputsReport } from "./tx-input.ts";
import { checkTxProcessorReport } from "./tx-processor.ts";
import { checkTxSsb } from "./tx-ssb.ts";
import { checkTxVoice } from "./tx-voice.ts";
import { checkUartCommandsReport } from "./uart-commands.ts";
import { checkUartInterrupts } from "./uart-interrupts.ts";
import { checkUartStartup } from "./uart-startup.ts";
import { checkErase } from "./voice-erase.ts";
import { checkPlayback } from "./voice-playback.ts";
import { checkRecordings } from "./voice-recording.ts";
import { checkVoice } from "./voice.ts";

export const registrations: CheckerRegistrations = [
  ["abort-halt", checkAbortHalt],
  ["af-cut-init", checkAfCutInit],
  ["agc", checkAgc],
  ["apf", checkApf],
  ["apf-sample", checkApfSample],
  ["args-main", checkArgsMain],
  ["audio-out", checkAudioOut],
  ["audio-pipeline-init", checkAudioPipelineInit],
  ["baseband", checkBaseband],
  ["blocks", checkInput],
  ["codec", checkCodec],
  ["commands", checkUartCommandsReport],
  ["dma", checkDma],
  ["erases", checkErase],
  ["expf", checkExpf],
  ["filters", checkFilters],
  ["gain-math", checkGainMath],
  ["interrupts", checkUartInterrupts],
  ["istp-vectors", checkIstpVectors],
  ["mcasp", checkMcasp],
  ["memory-helpers", checkMemoryHelpers],
  ["meters", checkMeters],
  ["mod-dispatch", checkDispatch],
  ["mod-resets", checkModResets],
  ["nb-samples", checkNbSamples],
  ["nco-math", checkNcoMath],
  ["notches", checkNotches],
  ["playback", checkPlayback],
  ["pow10f", checkPow10f],
  ["ramps", checkCwWavesReport],
  ["recordings", checkRecordings],
  ["result", checkCoreResultReport],
  ["rts-cosine", checkRtsCosine],
  ["rts-cosine-folds", checkRtsCosineFolds],
  ["rts-divu", checkRtsDivu],
  ["rts-isnan-d", checkRtsIsnanD],
  ["rts-ldexp-d", checkRtsLdexpD],
  ["rts-modf-d", checkRtsModfD],
  ["rts-mulhi", checkRtsMulhi],
  ["rts-rounding", checkRtsRounding],
  ["runs", checkRuns],
  ["rx-af-manual-notch", checkRxAfManualNotch],
  ["rx-am-envelope", checkRxAmEnvelope],
  ["rx-auto-notch-update", checkRxAutoNotchUpdate],
  ["rx-auto-notch-adapt", checkRxAutoNotchAdapt],
  ["rx-auto-notch-filter", checkRxAutoNotchFilter],
  ["rx-auto-notch-run", checkRxAutoNotchRun],
  ["rx-contour", checkRxContour],
  ["rx-contour-coeff", checkRxContourCoeff],
  ["rx-demod-setup", checkRxDemodSetup],
  ["rx-dnr-init", checkRxDnrInit],
  ["rx-dnr-update", checkRxDnrUpdate],
  ["rx-dnr-spectral", checkRxDnrSpectral],
  ["rx-fm-phase", checkRxFm],
  ["rx-frames", checkRxFrames],
  ["rx-high-cut", checkRxHighCut],
  ["rx-if-cascade", checkRxIfCascade],
  ["rx-if-apply", checkRxIfApply],
  ["rx-if-am-fm-apply", checkRxIfAmFmApply],
  ["rx-if-dispatch", checkRxIfDispatch],
  ["rx-low-cut", checkRxLowCut],
  ["rx-manual-notch", checkRxManualNotch],
  ["rx-resets", checkRxResets],
  ...rxSsbFrameRegistrations,
  ["spi", checkSpi],
  ["startup", checkStream],
  ["rx-scope-gain", checkRxScopeGain],
  ["startup-first-redirect", checkStartupFirstRedirect],
  ["startup-interrupts", checkStartupInterrupts],
  ["switches", checkSwitch],
  ["epwm", checkEpwmCompare],
  ["epwm-output", checkEpwmOutput],
  ["epwm-timebase", checkEpwmTimebase],
  ["timers", checkTimers],
  ["tx-am", checkTxAm],
  ["tx-compression", checkTxCompression],
  ["tx-cw", checkTxCw],
  ["tx-eq", checkTxEqReport],
  ["tx-fm", checkTxFm],
  ["tx-fm-subtone", checkTxFmSubtone],
  ["tx-input", checkTxInputsReport],
  ["tx-processor", checkTxProcessorReport],
  ["tx-ssb", checkTxSsb],
  ["tx-voice", checkTxVoice],
  ["uart-startup", checkUartStartup],
  ["voice", checkVoice],
];
