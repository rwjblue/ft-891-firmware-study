// Run after test-site. The root test:tools glob also runs the mandatory
// Python comparisons and study CLI tests, which this selection excludes.
import { parseArgs } from "node:util";
import "./toml.test.ts";
import "./changelog.test.ts";
import "./build-changelog-index.test.ts";
import "./fetch-web-flasher.test.ts";
import "./build-web-guides.test.ts";
import "./sync-web-modules.test.ts";
import "./site-input-reference.test.ts";
import "./preview-site.test.ts";
import "./site-contract.test.ts";
import "./wasm-web.test.ts";
import "./test-node.test.ts";
import "./site-tasks.test.ts";
import "./pages.test.ts";
import { testPublishedSite } from "./website-output.test.ts";

const { values } = parseArgs({ options: { "published-patches": { type: "string" } } });
const notes = values["published-patches"];
if (notes !== undefined) testPublishedSite(notes);
