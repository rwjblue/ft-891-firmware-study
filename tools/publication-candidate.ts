import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadChangelogTagIds } from "./changelog.ts";
import { serializeDistribution } from "./firmware-distribution.ts";
import { prepareWebPatchCandidate } from "./update-web-patches.ts";

export type PublicationCandidate = Awaited<ReturnType<typeof prepareWebPatchCandidate>>;

// This subprocess receives only disposable checkouts and a credential-free environment.
if (import.meta.main) {
  const { candidate, source, base, selected, predecessor, day } = JSON.parse(readFileSync(0, "utf8")) as {
    candidate: string; source: string; base: string; selected: string; predecessor: string; day: string;
  };
  const result = await prepareWebPatchCandidate({ candidate, source, base, selected, log: console.error,
    // The caller checks GitHub after reconstructing the verified stack, before any remote write.
    checkOpenPullRequests() {},
    addDistributionNote(previous, next) {
      const tags = loadChangelogTagIds(join(candidate, "site/web/catalog.js"));
      const before = previous.firmware.patches;
      const after = next.firmware.patches;
      const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().filter(id =>
        serializeDistribution(before[id] ?? null) !== serializeDistribution(after[id] ?? null));
      const mods = changed.length && changed.every(id => tags.has(id)) ? changed : ["*"];
      const path = `changelog/${day}/firmware-distribution-${next.revision}.toml`;
      const fullPath = join(candidate, path);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, [
        'audience = "operator"', 'section = "Changed"',
        `summary = "Bundle the frozen upstream patch updates in firmware distribution ${next.revision}."`,
        `mods = ${JSON.stringify(mods)}`,
        `links = ["https://github.com/rwjblue/ft-891-patches/compare/${predecessor}...${selected}"]`,
        `distributionRevision = ${next.revision}`, "",
      ].join("\n"), { flag: "wx" });
      return path;
    },
  });
  console.log(JSON.stringify(result));
}
