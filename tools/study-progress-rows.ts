import type { ProgressSnapshot } from "./study-progress-snapshot.ts";

interface FunctionRow {
  size: bigint;
  callers: bigint;
  nameSource: string;
}

interface ReferenceRow {
  region: string;
  address: string;
  nameSource: string;
}

interface ProgressRowCounts {
  counts: Pick<ProgressSnapshot["counts"], "top_called_min_callers" | "top_called_named" | "top_called_total">;
  bytes: Pick<ProgressSnapshot["bytes"], "map_named_functions">;
  references: Pick<ProgressSnapshot["references"], `${"io" | "ram" | "flash"}_${"named" | "total"}`>;
}

function addressSets() {
  return { all: new Set<string>(), named: new Set<string>() };
}

export function progressRowCounts(
  functions: Iterable<FunctionRow>, references: Iterable<ReferenceRow>, minCallers = 10n,
): ProgressRowCounts {
  let mapNamedBytes = 0n;
  let topNamed = 0n;
  let topTotal = 0n;
  for (const { size, callers, nameSource } of functions) {
    const named = nameSource === "map";
    if (named) mapNamedBytes += size;
    if (callers >= minCallers) {
      topTotal++;
      if (named) topNamed++;
    }
  }

  const regions = { io: addressSets(), ram: addressSets(), flash: addressSets() };
  for (const { region, address, nameSource } of references) {
    if (region !== "io" && region !== "ram" && region !== "flash") continue;
    const { all, named } = regions[region];
    all.add(address);
    if (nameSource === "map") named.add(address);
  }

  return {
    counts: { top_called_min_callers: minCallers, top_called_named: topNamed, top_called_total: topTotal },
    bytes: { map_named_functions: mapNamedBytes },
    references: {
      io_named: BigInt(regions.io.named.size), io_total: BigInt(regions.io.all.size),
      ram_named: BigInt(regions.ram.named.size), ram_total: BigInt(regions.ram.all.size),
      flash_named: BigInt(regions.flash.named.size), flash_total: BigInt(regions.flash.all.size),
    },
  };
}
