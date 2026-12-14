import assert from "node:assert/strict";
import { mkdirSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";

const script = new URL("../sim/tests/verify_stock_wasm.mjs", import.meta.url);
assert(statSync(script).isFile());
const { assertSafeOutDir, writeDecodedBinarySafe } = await import(script.href);

const dir = process.argv[2];
const checkout = join(dir, "checkout");
const out = join(dir, "out");
mkdirSync(join(checkout, "sim"), { recursive: true });
mkdirSync(out);
symlinkSync(checkout, join(dir, "repo-link"));
symlinkSync(join(checkout, "missing"), join(dir, "dangling"));
symlinkSync(join(checkout, "sim"), join(out, "bridge"));

for (const path of [checkout, join(checkout, "..decoded"), join(dir, "repo-link/sub"), join(dir, "dangling/leaf")]) {
  assert.throws(() => assertSafeOutDir(path, checkout), /Refusing/, path);
}
for (const name of ["AH065_M_V0110.bin", "result.bin"]) {
  // Preserve the literal .. so the filesystem follows bridge before climbing out of sim.
  symlinkSync(`${out}/bridge/../leaked.bin`, join(out, name));
  assert.throws(() => writeDecodedBinarySafe(out, name, Uint8Array.of(1), checkout), /Refusing/, name);
}
const safe = join(dir, "decoded");
assert.equal(assertSafeOutDir(safe, checkout), safe);
console.log("out-dir guard ok");
