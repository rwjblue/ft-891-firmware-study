import { checkGainMath } from "./gain-math.ts";
import { checkIstpVectors } from "./istp-vectors.ts";
import { checkNbSamples } from "./nb-samples.ts";
import { checkNcoMath } from "./nco-math.ts";
import { checkRtsRounding } from "./rts-rounding.ts";
import { checkTxAm } from "./tx-am.ts";
import { checkTxCompression } from "./tx-compression.ts";
import { checkTxCw } from "./tx-cw.ts";

type Checker = (bytes: Buffer) => void | Record<string, number>;

// Insertion order defines both the input frame slots and the response order.
export const registrations: Readonly<Record<string, Checker>> = {
  "gain-math": checkGainMath,
  "istp-vectors": checkIstpVectors,
  "nco-math": checkNcoMath,
  "rts-rounding": checkRtsRounding,
  "tx-cw": checkTxCw,
  "tx-compression": checkTxCompression,
  "tx-am": checkTxAm,
  "nb-samples": checkNbSamples,
};
