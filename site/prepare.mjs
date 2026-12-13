// Run once with Bun. Astro reads data, never the browser controllers or Bun APIs.
import { buildGuides } from "../tools/build_web_guides.mjs";
import { moduleGraph, pages } from "../tools/sync_web_modules.mjs";

const scripts = Object.fromEntries(Object.entries(pages).map(([page, entry]) =>
  [page, moduleGraph("sim/web", entry)]
));
await Bun.write("site/.stage/scripts.json", JSON.stringify(scripts));
await Bun.write("site/.stage/guides.json", JSON.stringify(await buildGuides()));
