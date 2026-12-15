import type { CheckerRegistrations } from "./checker-batch.ts";
import { checkCodec } from "./codec.ts";
import { checkEpwmCompare } from "./epwm-compare.ts";
import { checkEpwmOutput } from "./epwm-output.ts";
import { checkEpwmTimebase } from "./epwm-timebase.ts";
import { checkRxFm } from "./fm-phase.ts";
import { checkGainMath } from "./gain-math.ts";
import { checkIstpVectors } from "./istp-vectors.ts";
import { checkMcasp } from "./mcasp.ts";
import { checkMemoryHelpers } from "./memory-helpers.ts";
import { checkNbSamples } from "./nb-samples.ts";
import { checkNcoMath } from "./nco-math.ts";
import { checkFilters, checkRuns } from "./passband.ts";
import { checkRtsCosineFolds } from "./rts-cosine.ts";
import { checkRtsRounding } from "./rts-rounding.ts";
import { checkRxAfManualNotch } from "./rx-af-manual-notch.ts";
import { checkRxAutoNotchUpdate } from "./rx-auto-notch-update.ts";
import { checkRxAutoNotchAdapt } from "./rx-auto-notch-adapt.ts";
import { checkRxAutoNotchFilter } from "./rx-auto-notch-filter.ts";
import { checkRxAutoNotchRun } from "./rx-auto-notch-run.ts";
import { checkRxDnrInit } from "./rx-dnr-init.ts";
import { checkRxDnrUpdate } from "./rx-dnr-update.ts";
import { checkRxDnrSpectral } from "./rx-dnr-spectral.ts";
import { checkRxFrames } from "./rx-frame.ts";
import { checkRxHighCut } from "./rx-high-cut.ts";
import { checkRxIfAmFmApply } from "./rx-if-am-fm-apply.ts";
import { checkRxIfApply } from "./rx-if-apply.ts";
import { checkRxIfCascade } from "./rx-if-cascade.ts";
import { checkRxIfDispatch } from "./rx-if-dispatch.ts";
import { checkRxManualNotch } from "./rx-manual-notch.ts";
import { checkRxScopeGain } from "./rx-scope-gain.ts";
import { checkStartupInterrupts } from "./startup-interrupts.ts";
import { checkStream } from "./stream.ts";
import { checkTimers } from "./timer.ts";
import { checkTxAm } from "./tx-am.ts";
import { checkTxCompression } from "./tx-compression.ts";
import { checkTxCw } from "./tx-cw.ts";
import { checkTxFmSubtone } from "./tx-fm-subtone.ts";
import { checkTxFm } from "./tx-fm.ts";
import { checkTxSsb } from "./tx-ssb.ts";
import { checkUartStartup } from "./uart-startup.ts";
import { checkErase } from "./voice-erase.ts";
import { checkVoice } from "./voice.ts";

export const registrations: CheckerRegistrations = [
  ["codec", checkCodec],
  ["erases", checkErase],
  ["filters", checkFilters],
  ["gain-math", checkGainMath],
  ["istp-vectors", checkIstpVectors],
  ["mcasp", checkMcasp],
  ["memory-helpers", checkMemoryHelpers],
  ["nb-samples", checkNbSamples],
  ["nco-math", checkNcoMath],
  ["rts-cosine-folds", checkRtsCosineFolds],
  ["rts-rounding", checkRtsRounding],
  ["runs", checkRuns],
  ["rx-af-manual-notch", checkRxAfManualNotch],
  ["rx-auto-notch-update", checkRxAutoNotchUpdate],
  ["rx-auto-notch-adapt", checkRxAutoNotchAdapt],
  ["rx-auto-notch-filter", checkRxAutoNotchFilter],
  ["rx-auto-notch-run", checkRxAutoNotchRun],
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
  ["rx-manual-notch", checkRxManualNotch],
  ["startup", checkStream],
  ["rx-scope-gain", checkRxScopeGain],
  ["startup-interrupts", checkStartupInterrupts],
  ["epwm", checkEpwmCompare],
  ["epwm-output", checkEpwmOutput],
  ["epwm-timebase", checkEpwmTimebase],
  ["timers", checkTimers],
  ["tx-am", checkTxAm],
  ["tx-compression", checkTxCompression],
  ["tx-cw", checkTxCw],
  ["tx-fm", checkTxFm],
  ["tx-fm-subtone", checkTxFmSubtone],
  ["tx-ssb", checkTxSsb],
  ["uart-startup", checkUartStartup],
  ["voice", checkVoice],
];
