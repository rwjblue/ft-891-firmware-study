import { createHash } from "node:crypto";

export const UART_WRITE_MASK_BYTES = 128;

// Public tools.check_dsp_execution.model_mask at 503378e0, not a stock capture.
const MODEL_SHA256 = "0b6eb8b3ca04a2830966486931ac4d2325d382d3bdcb329bfd36d64f6f5f5708";
// Alternating 0/1 control in tests/test_dsp_uart.py.
const SYNTHETIC_SHA256 = "7a0c83a70e1611abd0c5b17500659e853639c868b3a58af139d88e65fef5202e";

export function checkUartWriteMaskPrefix(bytes: Uint8Array) {
  const mask = Buffer.from(bytes.subarray(0, UART_WRITE_MASK_BYTES));
  if (mask.length !== UART_WRITE_MASK_BYTES || mask.some(value => value > 1)) {
    throw new Error(`expected ${UART_WRITE_MASK_BYTES} binary write enables`);
  }
  const digest = createHash("sha256").update(mask).digest("hex");
  const synthetic = digest === SYNTHETIC_SHA256;
  if (!synthetic && digest !== MODEL_SHA256) throw new Error("unexpected UART0 write-enable mask");
  const enabled = mask.reduce((sum, value) => sum + value, 0);
  return { mask, counts: { syntheticEnabled: synthetic ? enabled : 0, stockEnabled: synthetic ? 0 : enabled } };
}
