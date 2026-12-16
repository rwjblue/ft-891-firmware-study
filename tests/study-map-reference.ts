import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { globSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const mapHeader = "address\tsize\tkind\tname\tevidence\tsource\tnote";
export const evidenceTags = ["manual", "stock-binary", "cpu", "bench", "upstream"];

// The three address spaces in docs/firmware-map.md, not a snapshot of their changing rows.
const images = [
  { board: "DSP", version: "02-05", base: 0x11800000, bytes: 262144 },
  { board: "MAIN", version: "01-10", base: 0, bytes: 393216 },
  { board: "PANEL", version: "01-01", base: 0, bytes: 393216 },
];

export function publicMaps(root: string) {
  const directory = join(root, "data/map");
  return images.map(({ board, version, base, bytes }) => {
    const stem = `${board}-${version}`;
    const files = globSync([`${stem}.tsv`, `${stem}/*.tsv`], { cwd: directory })
      .filter(file => statSync(join(directory, file), { throwIfNoEntry: false })?.isFile());
    assert(files.includes(`${stem}.tsv`));
    const tables = files.map(file => ({ name: Buffer.from(file), raw: readFileSync(join(directory, file)) }));
    // docs/firmware-map.md#export-digest-map_sha256 specifies a length-prefixed byte stream.
    const fields = tables.toSorted((a, b) => Buffer.compare(a.name, b.name)).flatMap(({ name, raw }) => [name, raw]);
    const stream = Buffer.concat(fields.flatMap(field => {
      const length = Buffer.alloc(8);
      length.writeBigUInt64BE(BigInt(field.length));
      return [length, field];
    }));
    const digest = createHash("sha256").update(stream).digest("hex");
    const rows = tables.flatMap(({ name, raw }) => {
      const [title, ...lines] = raw.toString("utf8").split(/\r\n?|\n/);
      assert.equal(title, mapHeader, name.toString());
      if (lines.at(-1) === "") lines.pop();
      return lines.map(line => {
        const [address, size, ...fields] = line.split("\t");
        const text = [board, version, address.replace(/^0x0+(?=.)/, "0x"), size.replace(/^0+/, ""), ...fields].join("\t");
        return { board, text, address: BigInt(address), size: BigInt(size), kind: fields[0], tag: fields[2] };
      });
    });
    // Count byte membership instead of traversing nested spans: free wins over code/data.
    const mask = new Uint8Array(bytes);
    for (const { address, size, kind } of rows) {
      if (kind !== "code" && kind !== "data" && kind !== "free") continue;
      const start = Number(address) - base;
      const end = start + Number(size);
      for (let i = start; i < end; i++) mask[i] |= kind === "free" ? 2 : 1;
    }
    return {
      board, version, digest, rows,
      mapped: mask.filter(b => b === 1).length,
      available: mask.filter(b => b < 2).length,
      counts: evidenceTags.map(tag => rows.filter(r => r.tag === tag).length),
    };
  });
}

export function evidenceSummary(counts: number[]): string {
  return evidenceTags.map((tag, i) => `${tag}=${counts[i]}`).join("  ");
}

export function coveragePercent(part: number | bigint, whole: number | bigint, digits: 1 | 2 = 2): string {
  // Supply enough decimal digits to preserve which side of a half-tie the binary value lies on.
  const scaled = (whole ? Number(part) / Number(whole) * 100 : 0).toFixed(64) as `${number}`;
  const format = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits, maximumFractionDigits: digits, roundingMode: "halfEven",
  });
  return `${format.format(scaled)}%`;
}
