import { serveChecker, validateCheckerSlots } from "./checker-batch.ts";
import { registrations } from "./registry.ts";

serveChecker(import.meta.dirname, () => {
  const slots = Object.entries(registrations);
  validateCheckerSlots(slots);
  return { slots, responseHeader: { version: 1 } };
});
