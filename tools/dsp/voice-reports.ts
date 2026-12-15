// Each probe seed emits the same trial sequence, restarted for lazy comparison.
export function checkVoiceReport(bytes: Uint8Array, name: string, trials: () => Iterable<Buffer>): { records: number } {
  let offset = 0, records = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    let record = 0;
    for (const expected of trials()) {
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        throw new Error(`unexpected ${name} record ${record} (seed=0x${seed.toString(16)})`);
      }
      offset = end;
      record++;
    }
    records += record;
  }
  if (offset !== bytes.length) throw new Error(`extra ${name} records`);
  return { records };
}
