/** Build H8 objects from an explicit list of public C sources, without host mounts. */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, parse, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..");
export const FLAGS = [
  "-msx",
  "-std=c99",
  "-Os",
  "-ffreestanding",
  "-fomit-frame-pointer",
  "-fno-jump-tables",
] as const;

export interface CompileCOptions {
  root?: string;
  headers?: readonly string[];
  defines?: readonly string[];
}

export interface DisplayObjectInfo {
  source: string;
  source_sha256: string;
  study_text_bytes: number;
  upstream_font_bytes: number;
}

export class SubprocessError extends Error {
  readonly cmd: readonly string[];
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;

  constructor(cmd: readonly string[], status: number | null, signal: NodeJS.Signals | null, stderr: string) {
    const detail = signal ? `terminated by signal ${signal}` : `exited with status ${status}`;
    const suffix = stderr.trim() ? `\n${stderr.trimEnd()}` : "";
    super(`Command '${cmd.join(" ")}' ${detail}${suffix}`);
    this.name = "SubprocessError";
    this.cmd = cmd;
    this.status = status;
    this.signal = signal;
    this.stderr = stderr;
  }
}

export function runChecked(
  cmd: readonly string[],
  options: { cwd?: string; input?: Buffer; env?: NodeJS.ProcessEnv } = {},
): Buffer {
  const [exe, ...args] = cmd;
  const proc = spawnSync(exe, args, {
    cwd: options.cwd,
    input: options.input,
    env: options.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (proc.error) throw proc.error;
  if (proc.status !== 0) {
    throw new SubprocessError(cmd, proc.status, proc.signal, proc.stderr.toString("utf8"));
  }
  return proc.stdout;
}

/** Build an uncompressed POSIX ustar tar buffer from explicit `(arcname, data)` entries. */
export function buildTar(entries: ReadonlyArray<{ name: string; data: Buffer; mode?: number }>): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const posixName = entry.name.replaceAll("\\", "/");
    let nameField = posixName;
    let prefixField = "";
    if (Buffer.byteLength(posixName, "utf8") > 100) {
      const splitAt = posixName.lastIndexOf("/");
      if (splitAt <= 0) {
        throw new Error(`tar entry name exceeds 100 bytes: ${posixName}`);
      }
      prefixField = posixName.slice(0, splitAt);
      nameField = posixName.slice(splitAt + 1);
      if (Buffer.byteLength(nameField, "utf8") > 100 || Buffer.byteLength(prefixField, "utf8") > 155) {
        throw new Error(`tar entry path exceeds ustar limits: ${posixName}`);
      }
    }
    const header = Buffer.alloc(512, 0);
    header.write(nameField, 0, 100, "utf8");
    const mode = (entry.mode ?? 0o644) & 0o7777;
    header.write(`${mode.toString(8).padStart(7, "0")}\0`, 100, 8, "ascii");
    header.write("0000000\0", 108, 8, "ascii");
    header.write("0000000\0", 116, 8, "ascii");
    header.write(`${entry.data.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
    header.write("00000000000\0", 136, 12, "ascii");
    header.fill(0x20, 148, 156);
    header[156] = 0x30; // '0' regular file
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    if (prefixField) {
      header.write(prefixField, 345, 155, "utf8");
    }
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += header[i];
    header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
    blocks.push(header);
    if (entry.data.length > 0) {
      blocks.push(entry.data);
      const rem = entry.data.length % 512;
      if (rem !== 0) {
        blocks.push(Buffer.alloc(512 - rem, 0));
      }
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
}

export function compileC(
  source: string,
  obj: string,
  bindir: string,
  dockerImage: string | null | undefined,
  options: CompileCOptions = {},
): void {
  const { root = ROOT, headers = [], defines = [] } = options;
  const parsed = parse(obj);
  const assembler = join(parsed.dir, `${parsed.name}.s`);

  let command: string[] = [
    "h8300-linux-gnu-gcc",
    ...FLAGS,
    ...defines.map(d => `-D${d}`),
    "-Ic",
    "-S",
    source,
    "-o",
    "-",
  ];
  let inputs: Buffer | undefined;
  if (dockerImage) {
    // Whitelist files: a compiler container never receives the stock image,
    // the fixture slice, local traces, or the checkout as a mounted volume.
    const entries = [source, ...headers].map(relPath => {
      const fullPath = join(root, relPath);
      const st = statSync(fullPath);
      return { name: relPath, data: readFileSync(fullPath), mode: st.mode & 0o777 };
    });
    inputs = buildTar(entries);
    command = [
      "docker",
      "run",
      "--pull=never",
      "--rm",
      "-i",
      "--network",
      "none",
      "--read-only",
      "--tmpfs",
      "/tmp",
      dockerImage,
      "sh",
      "-ec",
      'cd /tmp; tar xf -; exec "$@"',
      "sh",
      ...command,
    ];
  }
  const asmOut = runChecked(command, { cwd: root, input: inputs });
  writeFileSync(assembler, asmOut);
  runChecked([join(bindir, "h8300-elf-as"), "-o", obj, assembler]);
}

export function binutils(): string {
  const out = runChecked(["mise", "where", "http:h8300-elf@2.47"]).toString("utf8").trim();
  return join(out, "bin");
}

/** Build both renderers. Only font data crosses from the reference into ours. */
export function displayObjects(
  tmp: string,
  upstreamSrc: string,
  bindir: string,
  docker: string | null | undefined,
): { reference: string; study: string; info: DisplayObjectInfo } {
  const reference = join(tmp, "reference.o");
  compileC("panel_volt.c", reference, bindir, docker, { root: upstreamSrc });
  const source = "c/voltmeter_display.c";
  // Compile and fingerprint the same private snapshot, including for a
  // native compiler if the working copy changes while the build runs.
  const body = readFileSync(join(ROOT, source));
  const snapshot = join(tmp, "study-src");
  mkdirSync(snapshot);
  const filename = basename(source);
  writeFileSync(join(snapshot, filename), body);
  const code = join(tmp, "display-code.o");
  compileC(filename, code, bindir, docker, { root: snapshot });

  const oc = join(bindir, "h8300-elf-objcopy");
  const font = join(tmp, "font.o");
  runChecked([oc, "-j", ".rodata", "--globalize-symbol=_font", reference, font]);
  const study = join(tmp, "study-display.o");
  runChecked([join(bindir, "h8300-elf-ld"), "-m", "h8300sxelf", "-r", "-o", study, code, font]);

  function sectionSize(obj: string, section: string): number {
    const raw = join(tmp, "section.bin");
    runChecked([oc, "-j", section, "-O", "binary", obj, raw]);
    return statSync(raw).size;
  }

  const info: DisplayObjectInfo = {
    source,
    source_sha256: createHash("sha256").update(body).digest("hex"),
    study_text_bytes: sectionSize(code, ".text"),
    upstream_font_bytes: sectionSize(font, ".rodata"),
  };
  if (info.study_text_bytes !== 206 || info.upstream_font_bytes !== 36) {
    throw new Error("unexpected renderer code or font size for the fixed voltmeter release");
  }
  return { reference, study, info };
}
