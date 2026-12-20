import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
    addDistributionNote(_previous, next) {
      const path = `changelog/${day}/firmware-distribution-${next.revision}.toml`;
      const fullPath = join(candidate, path);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, [
        'audience = "operator"', 'section = "Changed"',
        `summary = "Bundle the frozen upstream patch updates in firmware distribution ${next.revision}."`,
        "mods = []",
        `links = ["https://github.com/rwjblue/ft-891-patches/compare/${predecessor}...${selected}"]`,
        "",
      ].join("\n"), { flag: "wx" });
      return path;
    },
  });
  console.log(JSON.stringify(result));
}
