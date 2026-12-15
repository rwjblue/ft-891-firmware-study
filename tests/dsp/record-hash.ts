import { createHash } from "node:crypto";

export function framedRecordSha256(records: readonly Uint8Array[]): string {
  const hash = createHash("sha256");
  const size = Buffer.alloc(4);
  for (const record of records) {
    size.writeUInt32LE(record.length);
    hash.update(size).update(record);
  }
  return hash.digest("hex");
}
