// Run after test-site. The full root glob also covers the public file guard and study commands.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { init, parse } from "es-module-lexer";
import "./toml.test.ts";
import "./changelog.test.ts";
import "./changelog-workflow.test.ts";
import "./build-changelog-index.test.ts";
import "./public-changelog.test.ts";
import "./build-code-v2.test.ts";
import "./build-mod-guides.test.ts";
import "./fetch-web-flasher.test.ts";
import "./build-web-guides.test.ts";
import "./sync-web-modules.test.ts";
import "./site-input-reference.test.ts";
import "./preview-site.test.ts";
import "./og-cards.test.ts";
import "./site-contract.test.ts";
import "./manual.test.ts";
import "./menu-bus-items.test.ts";
import "./selection-links.test.ts";
import "./fram-restore.test.ts";
import "./flash-serial-ux.test.ts";
import "./preset-backup.test.ts";
import "./preset-file.test.ts";
import "./preset-menu-registry.test.ts";
import "./preset-menu-values.test.ts";
import "./preset-model.test.ts";
import "./preset-radio.test.ts";
import "./preset-schema.test.ts";
import "./preset-search.test.ts";
import "./upgrade-rules.test.ts";
import "./dsp-dat-l2-patcher.test.ts";
import "./wasm-web.test.ts";
import "./test-node.test.ts";
import "./site-tasks.test.ts";
import "./pages.test.ts";
import { testPublishedSite } from "./website-output.test.ts";

// Keep selection explicit. Compare imports to the root test glob so a new
// suite or a lost import cannot quietly disappear from the website job.
const rootOnly = [
  "dsp/rx-contour.test.ts", "dsp/rx-contour-coeff.test.ts", "dsp/rx-af-manual-notch.test.ts", "dsp/spi.test.ts",
  "dsp/rx-dnr-spectral.test.ts", "dsp/audio-pipeline-init.test.ts",
  "dsp/tx-am.test.ts", "dsp/tx-compression.test.ts", "dsp/tx-cw.test.ts", "dsp/tx-fm-subtone.test.ts", "dsp/tx-fm.test.ts",
  "dsp/tx-eq.test.ts", "dsp/tx-processor.test.ts", "dsp/tx-ssb.test.ts", "dsp/tx-voice.test.ts",
  "dsp/cw-wave.test.ts", "dsp/voice-erase.test.ts", "dsp/voice-playback.test.ts", "dsp/voice-recording.test.ts",
  "dsp/passband.test.ts", "dsp/rx-ssb-frames.test.ts", "dsp/rx-ssb.test.ts", "dsp/timer.test.ts", "dsp/voice.test.ts",
  "dsp/af-cut-init.test.ts", "dsp/apf.test.ts", "dsp/apf-linked.test.ts", "dsp/apf-sample.test.ts",
  "dsp/baseband.test.ts", "dsp/c674x-routines.test.ts", "dsp/cascades.test.ts", "dsp/checker-batch.test.ts", "dsp/ctcss.test.ts",
  "dsp/cw-zerobeat.test.ts", "dsp/notches.test.ts", "dsp/rx-am-envelope.test.ts",
  "h8sx1653-registers.test.ts", "hardware-outputs.test.ts",
  "dsp/memory-helpers.test.ts", "dsp/meters.test.ts",
  "check-public-files.test.ts", "ci-sim-acceptance.test.ts", "ci-sim-scope.test.ts", "firmware-distribution.test.ts", "publication-status.test.ts", "build-code-v2-codec.test.ts",
  "study-dispatch.test.ts", "study-fram-verify.test.ts", "study-fram-diff.test.ts",
  "study-inventory.test.ts", "study-map.test.ts", "study-panel-ui.test.ts", "study-cat.test.ts", "study-cw-width.test.ts",
  "study-dsp-image.test.ts", "study-dsp-cinit.test.ts", "study-dsp.test.ts",
  "study-progress.test.ts", "dsp/fft.test.ts", "dsp/fir-steps.test.ts", "dsp/fm-af.test.ts", "dsp/fm-phase.test.ts", "dsp/gain-math.test.ts",
  "dsp/istp-vectors.test.ts", "dsp/nb-controls.test.ts", "dsp/nb-samples.test.ts", "dsp/nco-math.test.ts", "dsp/rts-rounding.test.ts",
  "dsp/rts-cosine.test.ts", "dsp/rts-cosine-folds.test.ts", "dsp/rts-divu.test.ts",
  "dsp/rts-ldexp-d.test.ts", "dsp/rts-modf-d.test.ts", "dsp/rts-isnan-d.test.ts", "dsp/rts-mulhi.test.ts",
  "dsp/expf.test.ts", "dsp/pow10f.test.ts",
  "dsp/abort-halt.test.ts", "dsp/args-main.test.ts",
  "dsp/rx-if-width.test.ts", "dsp/rx-if-stages.test.ts",
  "dsp/rx-if-cw-data.test.ts", "dsp/rx-if-cascade.test.ts", "dsp/rx-if-apply.test.ts", "dsp/rx-if-am-fm-apply.test.ts",
  "dsp/rx-if-dispatch.test.ts",
  "dsp/rx-auto-notch-update.test.ts", "dsp/rx-manual-notch.test.ts",
  "dsp/rx-auto-notch-adapt.test.ts",
  "dsp/rx-auto-notch-filter.test.ts",
  "dsp/rx-auto-notch-run.test.ts",
  "dsp/rx-scope-gain.test.ts",
  "docs-commands.test.ts",
  "docs-links.test.ts",
  "dsp/codec.test.ts",
  "dsp/dma.test.ts",
  "dsp/stream.test.ts",
  "dsp/startup-first-redirect.test.ts", "dsp/startup-interrupts.test.ts",
  "study-linkers.test.ts",
  "dsp/epwm-output.test.ts",
  "dsp/epwm-timebase.test.ts",
  "dsp/agc.test.ts",
  "dsp/rx-reset.test.ts", "dsp/rx-dnr-init.test.ts", "dsp/rx-high-cut.test.ts", "dsp/rx-low-cut.test.ts",
  "dsp/rx-dnr-update.test.ts",
  "dsp/audio-input.test.ts",
  "dsp/tx-input.test.ts",
  "dsp/audio-output.test.ts",
  "dsp/audio-switch.test.ts",
  "dsp/mod-reset.test.ts",
  "dsp/mod-dispatch.test.ts",
  "dsp/soft-division.test.ts",
  "dsp/rx-frame.test.ts",
  "dsp/rx-demod.test.ts",
  "dsp/mcasp.test.ts",
  "dsp/core-result.test.ts", "dsp/uart-commands.test.ts", "dsp/uart-interrupts.test.ts", "dsp/uart-startup.test.ts",
  "dsp/epwm-compare.test.ts",
  "dsp/rts-tangent.test.ts",
  "publication-copy.test.ts", "publication-prepare.test.ts", "publication-integration.test.ts", "publication-prepare-app.test.ts",
  "publication-routine.test.ts", "publication-routine-workflow.test.ts",
  "publication-merge.test.ts", "publication-collapse.test.ts", "publication-writer.test.ts",
  "publication-lock.test.ts", "sync-web-patches.test.ts",
  "elfsim.test.ts", "elf-observer.test.ts", "patchbuild.test.ts",
  "fram-io-sim.test.ts", "key-dispatch-sim.test.ts", "key-softkey-sim.test.ts",
  "menu-items-sim.test.ts", "multi-knob-sim.test.ts", "panel-frame20-sim.test.ts",
  "toast-menu-sim.test.ts", "tx-meters-sim.test.ts", "vfo-band-copy-sim.test.ts", "vfo-swap-sim.test.ts",
  "localfiles.test.ts", "ghidra-project.test.ts", "decomp-export.test.ts", "install-ghidra.test.ts",
  "patch-sim.test.ts", "radiosim-observer.test.ts", "radiosim.test.ts", "scriptsim.test.ts", "sim-tui.test.ts",
  "verify-preset-menu-cat.test.ts",
  "main-sum.test.ts", "configuration.test.ts", "voltmeter.test.ts",
  "splash-baseline.test.ts", "splash-callsign.test.ts", "splash-delivery.test.ts",
  "splash-legend.test.ts", "splash-pair.test.ts", "splash-proof.test.ts",
  "splash-request.test.ts", "splash-sim.test.ts", "dsp-sys-emu.test.ts",
  "dsp-transport.test.ts", "dsp-report-catalog.test.ts", "dsp-authoring.test.ts", "dsp-command-table.test.ts",
];
await init();
const [imports] = parse(readFileSync(import.meta.filename, "utf8"));
const selected = imports.flatMap(edge => edge.type === "static" && !edge.typeOnly && edge.specifier?.endsWith(".test.ts")
  ? [edge.specifier.slice(2)] : []);
assert.deepEqual([...selected, ...rootOnly].sort(), globSync("**/*.test.ts", { cwd: import.meta.dirname }).sort());

const { values } = parseArgs({ options: { "published-patches": { type: "string" } } });
const notes = values["published-patches"];
if (notes !== undefined) testPublishedSite(notes);
