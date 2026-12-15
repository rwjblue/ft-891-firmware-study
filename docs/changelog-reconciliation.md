# Changelog reconciliation

The [old log](https://github.com/rwjblue/ft-891-firmware-study/blob/a00264ce8a0697d7d1491414cd38ae0c4c97fb20/CHANGELOG.md?plain=1) had 170 top-level bullets. Another 269 notes lived in [dated files](https://github.com/rwjblue/ft-891-firmware-study/tree/a00264ce8a0697d7d1491414cd38ae0c4c97fb20/changelog). This table accounts for all 439 entries immediately before [the split](https://github.com/rwjblue/ft-891-firmware-study/pull/480). It is a historical record, not a list to update for new changes.

Each source appears once under its original date. L numbers refer to the first line of a bullet in the old log, including any sub-bullets. Names in the last column are original TOML filenames without the extension. Follow the first column to the note that summarizes the outcome, including its audience and references. The originals retain intermediate steps and superseded instructions.

The study records the browser, simulator and research changes. Bundle notes link to the patch history rather than repeating instructions for the radio. Simulator demos now follow their specific mods. Website-only changes do not need a decoder entry.

## 2026-12-08

| Note | Audience | Old log | Original files |
| --- | --- | --- | --- |
| [cw-width](../changelog/2026-12-08/cw-width.toml) | developer | L227, L229 | — |
| [stock-identification](../changelog/2026-12-08/stock-identification.toml) | developer | L228 | — |

## 2026-12-09

| Note | Audience | Old log | Original files |
| --- | --- | --- | --- |
| [board-maps](../changelog/2026-12-09/board-maps.toml) | developer | L202, L211, L216 | — |
| [decomp-progress](../changelog/2026-12-09/decomp-progress.toml) | developer | L200 | — |
| [ghidra-export](../changelog/2026-12-09/ghidra-export.toml) | developer | L203, L204, L205, L208, L209, L220 | — |
| [main-controls](../changelog/2026-12-09/main-controls.toml) | developer | L197, L198, L199 | — |
| [panel-protocol](../changelog/2026-12-09/panel-protocol.toml) | developer | L201 | — |
| [patch-builds](../changelog/2026-12-09/patch-builds.toml) | developer | L206, L207, L210, L221 | — |
| [study-guides](../changelog/2026-12-09/study-guides.toml) | developer | L215 | — |

## 2026-12-10

| Note | Audience | Old log | Original files |
| --- | --- | --- | --- |
| [dated-history](../changelog/2026-12-10/dated-history.toml) | developer | L180 | — |
| [dsp-flow](../changelog/2026-12-10/dsp-flow.toml) | developer | L169 | — |
| [dsp-map](../changelog/2026-12-10/dsp-map.toml) | developer | L155, L156, L167, L168, L170, L171 | — |
| [h8-controls](../changelog/2026-12-10/h8-controls.toml) | developer | L141, L144, L145, L147, L148, L149 | — |
| [h8-display](../changelog/2026-12-10/h8-display.toml) | developer | L140, L143 | — |
| [h8-memory](../changelog/2026-12-10/h8-memory.toml) | developer | L139, L142, L146 | — |
| [main-data](../changelog/2026-12-10/main-data.toml) | developer | L151, L152, L153, L154, L157, L158 | — |
| [main-dsp-commands](../changelog/2026-12-10/main-dsp-commands.toml) | developer | L173 | — |
| [main-map](../changelog/2026-12-10/main-map.toml) | developer | L159, L160, L161, L163, L164, L165, L166 | — |
| [main-sequencer](../changelog/2026-12-10/main-sequencer.toml) | developer | L172 | — |
| [map-coverage](../changelog/2026-12-10/map-coverage.toml) | developer | L178, L181, L182, L184, L185, L186 | — |
| [map-evidence](../changelog/2026-12-10/map-evidence.toml) | developer | L179, L190, L191 | — |
| [panel-layout](../changelog/2026-12-10/panel-layout.toml) | developer | L150 | — |
| [patch-workflow](../changelog/2026-12-10/patch-workflow.toml) | developer | L162, L183 | — |
| [vfo-storage](../changelog/2026-12-10/vfo-storage.toml) | developer | L174 | — |

## 2026-12-11

| Note | Audience | Old log | [Original files](https://github.com/rwjblue/ft-891-firmware-study/tree/a00264ce8a0697d7d1491414cd38ae0c4c97fb20/changelog/2026-12-11) |
| --- | --- | --- | --- |
| [backup-transport](../changelog/2026-12-11/backup-transport.toml) | developer | — | `two-pass-backup` |
| [bench-playbook](../changelog/2026-12-11/bench-playbook.toml) | operator | — | `bench-playbook`, `staged-bench-checks` |
| [board-plan](../changelog/2026-12-11/board-plan.toml) | operator | L96 | — |
| [build-codes](../changelog/2026-12-11/build-codes.toml) | developer | L97 | `build-code-tools` |
| [bundle-tools](../changelog/2026-12-11/bundle-tools.toml) | developer | — | `bundle-atas-settling`, `bundle-atas`, `bundle-data-width`, `bundle-profiles`, `bundle-quick-tune`, `simulator-allocation-sync`, `web-simulator-catalog` |
| [download-bundle](../changelog/2026-12-11/download-bundle.toml) | operator | — | `download-bundle`, `dsp-file-support` |
| [export-milestone](../changelog/2026-12-11/export-milestone.toml) | developer | L89, L133 | — |
| [fram-backup](../changelog/2026-12-11/fram-backup.toml) | operator | L98 | `firmware-recovery`, `backup-integrity` |
| [legacy-selection-links](../changelog/2026-12-11/legacy-selection-links.toml) | operator | — | `legacy-selection-links` |
| [mod-selection](../changelog/2026-12-11/mod-selection.toml) | operator | L116, L117, L118, L120 | `three-tab-history`, `web-flasher-launch` |
| [patch-format](../changelog/2026-12-11/patch-format.toml) | developer | L125 | `patch-allocation-export` |
| [public-site](../changelog/2026-12-11/public-site.toml) | developer | L103, L121, L129, L130, L131, L132 | `collaboration-credits` |
| [simulator-acceptance](../changelog/2026-12-11/simulator-acceptance.toml) | developer | L107, L127 | — |
| [simulator-cache](../changelog/2026-12-11/simulator-cache.toml) | operator | L109 | — |
| [simulator-core](../changelog/2026-12-11/simulator-core.toml) | developer | L90 | `h8sx-long-operations` |
| [simulator-demos](../changelog/2026-12-11/simulator-demos.toml) | operator | — | `atas-simulator-mission`, `profiles-demo`, `quick-tune-simulator-mission`, `wait-defer-demo` |
| [simulator-interfaces](../changelog/2026-12-11/simulator-interfaces.toml) | developer | L108, L110 | `terminal-simulator` |
| [simulator-peripherals](../changelog/2026-12-11/simulator-peripherals.toml) | developer | L99, L104 | `virtual-fc-fifty`, `virtual-scope-input`, `virtual-sidetone` |
| [simulator-timing](../changelog/2026-12-11/simulator-timing.toml) | developer | L92 | — |
| [simulator-tour](../changelog/2026-12-11/simulator-tour.toml) | operator | L88, L119, L122, L123, L124 | `control-inspector`, `web-simulator-slots` |
| [stack-simulator](../changelog/2026-12-11/stack-simulator.toml) | developer | — | `stack-simulator-coexistence`, `stack-simulator` |
| [uncertain-write-warning](../changelog/2026-12-11/uncertain-write-warning.toml) | operator | — | `uncertain-write-warning` |
| [uploaded-patch-validation](../changelog/2026-12-11/uploaded-patch-validation.toml) | operator | L105 | `uploaded-patch-validation` |
| [virtual-calibration](../changelog/2026-12-11/virtual-calibration.toml) | developer | — | `virtual-alignment-seed`, `virtual-board-tx`, `virtual-meter-seed` |
| [virtual-radio](../changelog/2026-12-11/virtual-radio.toml) | developer | L106, L111, L112, L126 | `silent-panel-tests` |
| [wait-defer-eligibility](../changelog/2026-12-11/wait-defer-eligibility.toml) | operator | — | `wait-defer-eligibility` |
| [webserial](../changelog/2026-12-11/webserial.toml) | developer | — | `bundle-format`, `dsp-file-tools`, `fork-validation-pin`, `webserial-review` |
| [website-build](../changelog/2026-12-11/website-build.toml) | developer | L91, L128 | — |

## 2026-12-12

| Note | Audience | Old log | [Original files](https://github.com/rwjblue/ft-891-firmware-study/tree/a00264ce8a0697d7d1491414cd38ae0c4c97fb20/changelog/2026-12-12) |
| --- | --- | --- | --- |
| [astro-build](../changelog/2026-12-12/astro-build.toml) | developer | — | `astro-pages`, `astro-simulator`, `astro-web-flasher`, `compare-site-builds`, `site-decoder`, `site-mods-route`, `site-overview-guides` |
| [backup-integrity](../changelog/2026-12-12/backup-integrity.toml) | operator | L78 | — |
| [band-hold-and-preset](../changelog/2026-12-12/band-hold-and-preset.toml) | operator | — | `band-hold-and-preset` |
| [board-verification](../changelog/2026-12-12/board-verification.toml) | operator | L13, L14 | `hosted-panel-checksum`, `main-updater-total` |
| [board-versions](../changelog/2026-12-12/board-versions.toml) | operator | L33 | — |
| [bundle-versions](../changelog/2026-12-12/bundle-versions.toml) | developer | — | `bundle-hf-favorites`, `bundle-idle-multi`, `bundle-soft-keys-assignments`, `bundle-soft-keys-indicator` |
| [cw-guides](../changelog/2026-12-12/cw-guides.toml) | operator | L53, L56 | — |
| [cw-keying](../changelog/2026-12-12/cw-keying.toml) | developer | L39, L40, L41, L42, L63, L64, L67 | — |
| [decoder-notes](../changelog/2026-12-12/decoder-notes.toml) | developer | — | `decoder-history-audiences`, `independent-changelog-notes`, `node-changelog`, `publish-patch-notes` |
| [download-only](../changelog/2026-12-12/download-only.toml) | operator | L19 | — |
| [dry-run](../changelog/2026-12-12/dry-run.toml) | operator | L16, L17, L77 | `dry-run-links` |
| [dsp-audio](../changelog/2026-12-12/dsp-audio.toml) | developer | L43, L44, L45, L46 | `dsp-int5-output`, `dsp-int5-tx-input` |
| [dsp-cache](../changelog/2026-12-12/dsp-cache.toml) | operator | L79 | — |
| [dsp-decompilation](../changelog/2026-12-12/dsp-decompilation.toml) | developer | L60, L82 | — |
| [dsp-initializers](../changelog/2026-12-12/dsp-initializers.toml) | developer | L57 | — |
| [dsp-meters](../changelog/2026-12-12/dsp-meters.toml) | developer | L47, L48 | `dsp-epwm-compare` |
| [dsp-queue](../changelog/2026-12-12/dsp-queue.toml) | developer | L71 | — |
| [dsp-receive-filters](../changelog/2026-12-12/dsp-receive-filters.toml) | developer | — | `dsp-notch-initialization`, `dsp-rx-filter-scope-resets` |
| [dsp-tx-modulation](../changelog/2026-12-12/dsp-tx-modulation.toml) | developer | — | `dsp-tx-baseband-decimation`, `dsp-tx-modulator-dispatch`, `dsp-tx-oscillator-reset` |
| [dsp-tx-passband](../changelog/2026-12-12/dsp-tx-passband.toml) | developer | L34, L35, L36, L37, L38 | — |
| [dsp-uart](../changelog/2026-12-12/dsp-uart.toml) | developer | L49, L50, L65, L69, L70, L72, L73, L80 | — |
| [dsp-voice-memory](../changelog/2026-12-12/dsp-voice-memory.toml) | developer | — | `dsp-dvs-erase-completion`, `dsp-voice-memory-commands`, `dsp-voice-playback`, `dsp-voice-recording`, `main-dvs-link-setup`, `main-dvs-receive` |
| [evidence-badges](../changelog/2026-12-12/evidence-badges.toml) | operator | — | `main-evidence-badges`, `main-evidence-record`, `show-radio-reports` |
| [favorites-preview](../changelog/2026-12-12/favorites-preview.toml) | operator | — | `preview-am-and-50-mhz-power`, `preview-live-keyer-and-bfo` |
| [main-build-identity](../changelog/2026-12-12/main-build-identity.toml) | operator | L11 | `main-build-identity` |
| [main-mode-selection](../changelog/2026-12-12/main-mode-selection.toml) | developer | — | `main-am-fm-select`, `main-dsp-mode-queue`, `main-fm-deviation` |
| [main-verification](../changelog/2026-12-12/main-verification.toml) | developer | — | `main-updater-evidence` |
| [map-cli](../changelog/2026-12-12/map-cli.toml) | developer | — | `study-map-node` |
| [mod-comparison](../changelog/2026-12-12/mod-comparison.toml) | operator | L21, L22, L23, L55 | — |
| [panel-map-diagnostic](../changelog/2026-12-12/panel-map-diagnostic.toml) | operator | — | `panel-map-diagnostic` |
| [panel-verification](../changelog/2026-12-12/panel-verification.toml) | developer | — | `panel-map-reference`, `panel-relay-observations`, `panel-verification-staging` |
| [progress](../changelog/2026-12-12/progress.toml) | developer | L25, L26, L27, L28, L29 | `int5-main-gpio-snapshots`, `tx-study-snapshots`, `voice-notch-snapshots` |
| [quick-tune-warning](../changelog/2026-12-12/quick-tune-warning.toml) | operator | — | `download-quick-tune-warning` |
| [recommend-live-power-multi](../changelog/2026-12-12/recommend-live-power-multi.toml) | operator | — | `describe-programmable-multi`, `recommend-live-power-multi` |
| [setup-guide](../changelog/2026-12-12/setup-guide.toml) | operator | L51, L54 | `download-backup-labels` |
| [share-version-decoder](../changelog/2026-12-12/share-version-decoder.toml) | operator | — | `decoder-updates-by-mod`, `share-version-decoder` |
| [stock-radio-scenarios](../changelog/2026-12-12/stock-radio-scenarios.toml) | developer | L59, L81 | — |
| [superseded-filter-memory](../changelog/2026-12-12/superseded-filter-memory.toml) | operator | — | `superseded-filter-memory` |
| [theme](../changelog/2026-12-12/theme.toml) | operator | L15, L52 | — |
| [verify-cat](../changelog/2026-12-12/verify-cat.toml) | operator | L12, L18 | `verify-backup-connection` |
| [web-build](../changelog/2026-12-12/web-build.toml) | developer | — | `node-guide-rendering`, `node-site-contract`, `node-web-flasher-fetch`, `node-web-module-keys`, `offline-node-checks`, `pages-flasher-checksums`, `site-contract-checks` |
| [web-patch-cache](../changelog/2026-12-12/web-patch-cache.toml) | operator | — | `web-patch-cache` |
| [website-layout](../changelog/2026-12-12/website-layout.toml) | operator | — | `clarify-site-attribution`, `combined-workbench-history`, `simulator-meter-layout` |
| [width-commands](../changelog/2026-12-12/width-commands.toml) | developer | L58, L61, L62, L66, L68 | — |

## 2026-12-13

| Note | Audience | Old log | [Original files](https://github.com/rwjblue/ft-891-firmware-study/tree/a00264ce8a0697d7d1491414cd38ae0c4c97fb20/changelog/2026-12-13) |
| --- | --- | --- | --- |
| [dsp-divider](../changelog/2026-12-13/dsp-divider.toml) | developer | — | `dsp-software-division` |
| [dsp-interrupts](../changelog/2026-12-13/dsp-interrupts.toml) | developer | — | `dsp-istp-model`, `dsp-istp-vectors` |
| [dsp-math](../changelog/2026-12-13/dsp-math.toml) | developer | — | `dsp-gain-math`, `dsp-gain-model`, `dsp-gain-root-vectors`, `dsp-nco-math` |
| [dsp-rx-demodulation](../changelog/2026-12-13/dsp-rx-demodulation.toml) | developer | — | `dsp-rx-am-envelope`, `dsp-rx-demod-setup`, `dsp-rx-fm-phase`, `dsp-rx-frame-handoff`, `dsp-rx-ssb-quadrature`, `fm-af-ctcss-tap` |
| [dsp-rx-filters](../changelog/2026-12-13/dsp-rx-filters.toml) | developer | — | `dsp-agc-state`, `dsp-cw-apf`, `dsp-nb-setup` |
| [dsp-startup](../changelog/2026-12-13/dsp-startup.toml) | developer | — | `dsp-epwm-output`, `dsp-epwm-timebase`, `dsp-startup-interrupts`, `dsp-uart-startup` |
| [dsp-tx-audio](../changelog/2026-12-13/dsp-tx-audio.toml) | developer | — | `dsp-tx-compression`, `dsp-tx-eq-snapshot`, `dsp-tx-eq`, `dsp-tx-processor` |
| [dsp-voice-memory](../changelog/2026-12-13/dsp-voice-memory.toml) | developer | — | `dsp-dvs-tx-dispatch` |
| [feedback](../changelog/2026-12-13/feedback.toml) | developer | — | `analytics-and-feedback-ctas` |
| [flasher-checklists](../changelog/2026-12-13/flasher-checklists.toml) | operator | — | `flasher-walkthrough-and-og-cards` |
| [guide-data](../changelog/2026-12-13/guide-data.toml) | developer | — | `mod-guides-toml`, `node-guide-checks` |
| [node-tooling](../changelog/2026-12-13/node-tooling.toml) | developer | — | `check-public-files-with-node`, `docs-commands`, `docs-link-authorities`, `docs-local-links`, `docs-unicode-parity`, `linker-map-agreement`, `linker-parsing-parity`, `node-public-file-check`, `public-file-guard-paths`, `retire-docs-checks`, `retire-linker-agreement-tests`, `retire-python-docs-links`, `retire-python-file-guard`, `root-node-workspace`, `standalone-public-file-guard-tests`, `typescript-tool-paths` |
| [operator-manual](../changelog/2026-12-13/operator-manual.toml) | operator | — | `manual-build-date-notice`, `operator-manual-deep-links`, `operator-manual-pdf-and-badges`, `raw-pdf-manual-view` |
| [recommended-by-default](../changelog/2026-12-13/recommended-by-default.toml) | operator | — | `site-visual-polish` |
| [sim-acceptance](../changelog/2026-12-13/sim-acceptance.toml) | developer | — | `parallel-dsp-execution-probe`, `parallel-sim-acceptance-ci`, `stock-simulator-timeout` |
| [site-publication](../changelog/2026-12-13/site-publication.toml) | developer | — | `generated-web-checks`, `independent-website-checks`, `independent-website-tests`, `node-site-build`, `node-site-preview`, `retire-duplicate-node-wrappers`, `retire-legacy-pages`, `sim-web-node-server`, `website-checks-without-python`, `website-publication-tests`, `website-test-readers` |
| [study-cli](../changelog/2026-12-13/study-cli.toml) | developer | — | `live-evidence-table`, `progress-read-contracts`, `progress-row-counts`, `progress-snapshot-fields`, `register-arguments`, `register-cli`, `register-table-checks`, `register-text-extraction`, `retire-duplicate-cli-tests`, `retire-progress-cli-test`, `study-map-cli-checks`, `study-node-dispatch`, `study-progress-node` |
| [test-badges](../changelog/2026-12-13/test-badges.toml) | operator | — | `semver-and-quick-tune-radio-tested` |
| [wasm-checks](../changelog/2026-12-13/wasm-checks.toml) | developer | — | `retire-python-wasm-guard`, `retire-source-wasm-checks`, `source-wasm-check-parity`, `source-wasm-checks`, `wasm-output-guard-check` |

## 2026-12-14

| Note | Audience | Old log | [Original files](https://github.com/rwjblue/ft-891-firmware-study/tree/a00264ce8a0697d7d1491414cd38ae0c4c97fb20/changelog/2026-12-14) |
| --- | --- | --- | --- |
| [dsp-apf-linked-tangent](../changelog/2026-12-14/dsp-apf-linked-tangent.toml) | developer | — | `dsp-apf-linked-tangent`, `dsp-apf-sample` |
| [dsp-audio-input](../changelog/2026-12-14/dsp-audio-input.toml) | developer | — | `dsp-audio-input`, `dsp-audio-output`, `dsp-audio-switch`, `dsp-tx-input` |
| [dsp-authoring](../changelog/2026-12-14/dsp-authoring.toml) | developer | — | `dsp-authoring`, `dsp-checker-test-coverage`, `typescript-dsp-authoring` |
| [dsp-ctcss-detection](../changelog/2026-12-14/dsp-ctcss-detection.toml) | developer | — | `dsp-ctcss-detection` |
| [dsp-cw-zerobeat](../changelog/2026-12-14/dsp-cw-zerobeat.toml) | developer | — | `dsp-cw-zerobeat` |
| [dsp-dma-model](../changelog/2026-12-14/dsp-dma-model.toml) | developer | — | `dsp-dma-model`, `dsp-epwm-compare`, `dsp-epwm-output`, `dsp-epwm-timebase`, `dsp-mcasp-model`, `dsp-spi-model`, `dsp-startup-interrupts-model`, `dsp-stream-model`, `dsp-uart-startup-model` |
| [dsp-fft](../changelog/2026-12-14/dsp-fft.toml) | developer | — | `dsp-fft-helpers`, `dsp-fft-model` |
| [dsp-filters](../changelog/2026-12-14/dsp-filters.toml) | developer | — | `dsp-af-cut-init`, `dsp-fir-steps-model`, `dsp-fir-steps`, `dsp-nb-samples`, `dsp-nb-setup-model`, `dsp-rx-reset` |
| [dsp-memory-helpers](../changelog/2026-12-14/dsp-memory-helpers.toml) | developer | — | `dsp-memory-helpers` |
| [dsp-mod-dispatch](../changelog/2026-12-14/dsp-mod-dispatch.toml) | developer | — | `dsp-mod-dispatch`, `dsp-mod-reset`, `dsp-rx-demod-setup-node`, `dsp-rx-frame` |
| [dsp-models](../changelog/2026-12-14/dsp-models.toml) | developer | — | `dsp-agc-model`, `dsp-codec-model`, `dsp-fm-af-model`, `dsp-fm-phase-model`, `dsp-meters-model`, `dsp-nco-model`, `dsp-record-helpers`, `dsp-share-biquad`, `dsp-soft-division`, `dsp-tx-compression` |
| [dsp-report-catalog](../changelog/2026-12-14/dsp-report-catalog.toml) | developer | — | `dsp-checker-entrypoint`, `dsp-checker-groups`, `dsp-checker-transport`, `dsp-istp-typescript-validation`, `dsp-multi-checker`, `dsp-named-dispatch`, `dsp-register-compression`, `dsp-register-nco`, `dsp-report-catalog`, `dsp-rx-fm-phase-typescript-validation`, `dsp-tx-am-typescript-validation`, `dsp-tx-cw-typescript-validation` |
| [dsp-rounding](../changelog/2026-12-14/dsp-rounding.toml) | developer | — | `dsp-rts-rounding` |
| [dsp-rts-cosine](../changelog/2026-12-14/dsp-rts-cosine.toml) | developer | — | `dsp-rts-cosine-folds`, `dsp-rts-cosine`, `dsp-rts-tangent` |
| [dsp-rx-contour](../changelog/2026-12-14/dsp-rx-contour.toml) | developer | — | `dsp-rx-contour`, `dsp-rx-high-cut`, `dsp-rx-low-cut` |
| [dsp-rx-if-cascade](../changelog/2026-12-14/dsp-rx-if-cascade.toml) | developer | — | `dsp-rx-if-cascade` |
| [dsp-rx-if-width](../changelog/2026-12-14/dsp-rx-if-width.toml) | developer | — | `dsp-rx-if-cw-data`, `dsp-rx-if-stages`, `dsp-rx-if-width` |
| [dsp-tx-carriers](../changelog/2026-12-14/dsp-tx-carriers.toml) | developer | — | `dsp-tx-am`, `dsp-tx-cw-carrier` |
| [dsp-tx-fm](../changelog/2026-12-14/dsp-tx-fm.toml) | developer | — | `dsp-tx-fm-subtone`, `dsp-tx-fm`, `dsp-tx-ssb` |
| [help-footer](../changelog/2026-12-14/help-footer.toml) | operator | — | `website-help-footer` |
