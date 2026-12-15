import { createHash } from "node:crypto";

type CinitReportSpec = {
  name: string;
  tableBytes: number;
  reportBytes: number;
  stockSha256: string;
  syntheticTable: Buffer;
};

export function bindCinitReport(bytes: Uint8Array, spec: CinitReportSpec): {
  table: Uint8Array; report: Uint8Array; synthetic: boolean;
} {
  const size = spec.tableBytes + spec.reportBytes;
  if (bytes.byteLength !== size) throw new Error(`unexpected ${spec.name} table-prefixed report size (expected ${size} bytes)`);
  const table = bytes.subarray(0, spec.tableBytes);
  const synthetic = spec.syntheticTable.equals(table);
  if (!synthetic && createHash("sha256").update(table).digest("hex") !== spec.stockSha256) {
    throw new Error(`unexpected ${spec.name} .cinit table`);
  }
  return { table, report: bytes.subarray(spec.tableBytes), synthetic };
}
