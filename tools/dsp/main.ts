import { serveChecker } from "./checker-batch.ts";
import { registrations } from "./registry.ts";

serveChecker(import.meta.dirname, registrations);
