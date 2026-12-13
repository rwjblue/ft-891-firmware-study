import { isUtf8 } from "node:buffer";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { posix } from "node:path";

const privateRoots = new Set(["private", "work", "build"]);
const privateExtensions = new Set([
  ".zip", ".sfl", ".dat", ".bin", ".exe", ".pdf", ".lst", ".elf", ".o", ".gpr", ".gzf", ".srec",
]);

function privatePath(name: string): boolean {
  const parts = name.toLowerCase().split("/").filter(part => part && part !== ".");
  // PurePosixPath ignores all leading dots when looking for a suffix.
  const file = parts.at(-1)!.replace(/^\.+/, "");
  return privateRoots.has(parts[0]) || parts.slice(0, -1).includes("decomp") ||
    parts.some(part => part.endsWith(".rep")) || privateExtensions.has(posix.extname(file));
}

// Match os.fsdecode followed by Python's stderr backslash replacement. Git
// paths need not be UTF-8; don't conflate bad bytes with an actual U+FFFD.
function displayName(raw: Buffer): string {
  if (isUtf8(raw)) return raw.toString();
  let name = "";
  for (let i = 0; i < raw.length;) {
    const byte = raw[i];
    const width = byte < 0x80 ? 1 : byte < 0xe0 ? 2 : byte < 0xf0 ? 3 : 4;
    const char = raw.subarray(i, i + width);
    if (isUtf8(char)) {
      name += char.toString();
      i += width;
    } else {
      name += `\\udc${byte.toString(16)}`;
      i++;
    }
  }
  return name;
}

async function main(): Promise<number> {
  const git = spawn("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  // Split on NUL before decoding, even if a chunk ends inside a code point.
  // Keep only findings until Git confirms the inventory completed successfully.
  const bad: string[] = [];
  function check(raw: Buffer) {
    if (raw.length && privatePath(raw.toString())) bad.push(displayName(raw));
  }
  let pending = Buffer.alloc(0);
  git.stdout.on("data", (chunk: Buffer) => {
    const data = Buffer.concat([pending, chunk]);
    let start = 0;
    for (let end = data.indexOf(0); end !== -1; end = data.indexOf(0, start)) {
      check(data.subarray(start, end));
      start = end + 1;
    }
    pending = data.subarray(start);
  });
  const [status, signal] = await once(git, "close");
  if (signal) throw new Error(`git ls-files died with signal ${signal}`);
  if (status !== 0) throw new Error(`git ls-files returned non-zero exit status ${status}.`);
  check(pending);
  for (const name of bad) console.error(`Private research input in public file inventory: ${name}`);
  return bad.length ? 1 : 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
