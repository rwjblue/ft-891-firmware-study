# Development changelog

Generated from [dated notes](changelog/). [How to contribute](CONTRIBUTING.md#changelog).

## 2026-12-14

### Added

- Correct the CW APF sample and sine labels. Trace how command changes refresh coefficients with the stock tangent and division routines.
- Check DSP audio input, switching and output in Node, including key transitions, muting, DMA slots, gain fades and DVS notifications.
- Trace CTCSS reset and FFT peak detection. The silent input case also clears eight bytes before the FFT buffer.
- CW zero-beat reports a signed tuning offset. Zero can also mean too many FFT bins exceeded the power threshold.
- Model EDMA, McASP, ePWM, UART and interrupt startup in TypeScript, including buffer selection, duty changes and heartbeat timing.
- The DSP FFT leaves bins in bit-reversed order. Check the separate reorder pass and the bounds of the 8 KiB buffer clear.
- Distinguish boot and mode-switch audio resets, check symmetric FIR steps and trace when the noise blanker scales delayed samples or replays older ones.
- Check how alignment and delayed returns affect DSP memory helpers. A 19-byte request copies 16 bytes in the float-block test.
- Check receive and transmit setup and dispatch in Node, including mode changes, dirty flags and oscillator resets.
- Generate and check synthetic DSP vectors with Node for gain, division, oscillators, AGC, audio filters, metering and codec setup. Biquad models share rounding and memory access order across block sizes.
- Register DSP reports by name and run bounded batches of TypeScript checkers. ISTP, RX FM phase, TX AM and TX CW carrier reports now use TypeScript instead of Python.
- Check how three runtime helpers split, round and truncate finite floats around signed zero and half ties.
- Correct the DSP cosine and tangent labels. Check range reduction, multi-turn folds and zero crossings against stock execution.
- Trace the Contour, High-Cut and Low-Cut filters. Bypassing the output can still update filter history.
- The DSP study shows how two RX IF filter banks share sample buffers between three cosine mixes and carry history into the next block. [#479](https://github.com/rwjblue/ft-891-firmware-study/pull/479)
- Check RX IF width selection across modes, including when the two filter banks rebuild coefficients or switch between 24 and 12 sections.
- Follow AM transmit filtering and CW carrier phase across 32-sample blocks.
- Trace FM deviation and CTCSS mixing across transmit blocks, and follow SSB quadrature mixing through the nine filter sections.

### Changed

- The Version Decoder now reads only operator TOML notes. The nightly workflow merges the two generated Markdown logs after CI passes.

## 2026-12-13

### Added

- Check gain rounding and oscillator phase updates. The oscillators sample the updated phase and retain an exact full turn. [#341](https://github.com/rwjblue/ft-891-firmware-study/pull/341)
- Follow the RX frame handoff into AM envelope detection, FM phase recovery and SSB quadrature mixing. The CTCSS tap precedes FM audio filtering. [#357](https://github.com/rwjblue/ft-891-firmware-study/pull/357) [#355](https://github.com/rwjblue/ft-891-firmware-study/pull/355) [#367](https://github.com/rwjblue/ft-891-firmware-study/pull/367) [#353](https://github.com/rwjblue/ft-891-firmware-study/pull/353) [#360](https://github.com/rwjblue/ft-891-firmware-study/pull/360)
- Check AGC cache behavior, noise blanker resets and the CW Audio Peak Filter setup, including the software divider’s NaN check. [#331](https://github.com/rwjblue/ft-891-firmware-study/pull/331) [#345](https://github.com/rwjblue/ft-891-firmware-study/pull/345) [#349](https://github.com/rwjblue/ft-891-firmware-study/pull/349)
- Distinguish UART interrupt routing from global enable and correct the ePWM clock, period and compare-output descriptions. [#327](https://github.com/rwjblue/ft-891-firmware-study/pull/327) [#329](https://github.com/rwjblue/ft-891-firmware-study/pull/329) [#351](https://github.com/rwjblue/ft-891-firmware-study/pull/351) [#350](https://github.com/rwjblue/ft-891-firmware-study/pull/350)
- Trace processor bypass, compression delay and equalizer state across four-sample blocks. Disabling an EQ band preserves its history. [#344](https://github.com/rwjblue/ft-891-firmware-study/pull/344) [#339](https://github.com/rwjblue/ft-891-firmware-study/pull/339) [#336](https://github.com/rwjblue/ft-891-firmware-study/pull/336)
- Trace conversion of four-sample blocks into voice recordings, including when recording flushes, requests erasure or skips a block. [#334](https://github.com/rwjblue/ft-891-firmware-study/pull/334)
- Use the root npm workspace for site builds, offline tests and previews. Node now checks documentation links, public files, linker maps and generated WebAssembly.
- Run independent DSP probes and native simulator acceptance lanes in parallel. Documentation-only changes skip stock acceptance.
- Run map, progress and H8SX register commands with Node, including checks against local reference tables.

## 2026-12-12

### Added

- Check all four CW envelope shapes and distinguish the key-driven 480-sample mute from transmit and receive reset paths. [#214](https://github.com/rwjblue/ft-891-firmware-study/pull/214) [#224](https://github.com/rwjblue/ft-891-firmware-study/pull/224) [#227](https://github.com/rwjblue/ft-891-firmware-study/pull/227) [#233](https://github.com/rwjblue/ft-891-firmware-study/pull/233)
- Identify the CS4270 codec, trace the two McASP audio slots through DMA and distinguish receive and transmit buffers from block selection. [#205](https://github.com/rwjblue/ft-891-firmware-study/pull/205) [#206](https://github.com/rwjblue/ft-891-firmware-study/pull/206) [#211](https://github.com/rwjblue/ft-891-firmware-study/pull/211) [#213](https://github.com/rwjblue/ft-891-firmware-study/pull/213) [#292](https://github.com/rwjblue/ft-891-firmware-study/pull/292) [#290](https://github.com/rwjblue/ft-891-firmware-study/pull/290)
- Check IF, scope and notch resets and distinguish cached width and shift values from actual filter updates. [#319](https://github.com/rwjblue/ft-891-firmware-study/pull/319) [#302](https://github.com/rwjblue/ft-891-firmware-study/pull/302)
- Trace the 32-to-4 sample reduction, mode-dependent modulator setup and oscillator reset behavior. [#284](https://github.com/rwjblue/ft-891-firmware-study/pull/284) [#273](https://github.com/rwjblue/ft-891-firmware-study/pull/273) [#271](https://github.com/rwjblue/ft-891-firmware-study/pull/271)
- Follow menu 11-09 through MAIN and the DSP filter cascade. Shorter filters retain unused history, and two selectors use identical coefficients. [#237](https://github.com/rwjblue/ft-891-firmware-study/pull/237) [#242](https://github.com/rwjblue/ft-891-firmware-study/pull/242) [#256](https://github.com/rwjblue/ft-891-firmware-study/pull/256) [#261](https://github.com/rwjblue/ft-891-firmware-study/pull/261) [#269](https://github.com/rwjblue/ft-891-firmware-study/pull/269)
- Trace UART startup, both rings, interrupt handling and all 128 command slots. An ACK can accompany an ignored write; the simulator now distinguishes attempted and applied writes. [#179](https://github.com/rwjblue/ft-891-firmware-study/pull/179) [#181](https://github.com/rwjblue/ft-891-firmware-study/pull/181) [#185](https://github.com/rwjblue/ft-891-firmware-study/pull/185) [#192](https://github.com/rwjblue/ft-891-firmware-study/pull/192) [#198](https://github.com/rwjblue/ft-891-firmware-study/pull/198) [#202](https://github.com/rwjblue/ft-891-firmware-study/pull/202)
- Trace recording, playback and erase requests through the DSP and back to MAIN. Correct the role of the recording finalizer and distinguish channel erasure from the all-channel selector. [#305](https://github.com/rwjblue/ft-891-firmware-study/pull/305) [#301](https://github.com/rwjblue/ft-891-firmware-study/pull/301) [#316](https://github.com/rwjblue/ft-891-firmware-study/pull/316) [#309](https://github.com/rwjblue/ft-891-firmware-study/pull/309) [#307](https://github.com/rwjblue/ft-891-firmware-study/pull/307) [#304](https://github.com/rwjblue/ft-891-firmware-study/pull/304)
- AM and FM share a DSP mode code but use different MAIN outputs. Trace FM deviation from the transmit VFO and correct the audio DAC address width. [#296](https://github.com/rwjblue/ft-891-firmware-study/pull/296) [#286](https://github.com/rwjblue/ft-891-firmware-study/pull/286) [#294](https://github.com/rwjblue/ft-891-firmware-study/pull/294)
- Compare the updater checksum against independent MAIN readback. A failed checksum exchange alone cannot establish what was written. [#190](https://github.com/rwjblue/ft-891-firmware-study/issues/190)
- Separate the read-only erase-map probe from normal PANEL verification. A partial reply does not establish relay identity or full readback support. [#245](https://github.com/rwjblue/ft-891-firmware-study/issues/245) [#215](https://github.com/rwjblue/ft-891-firmware-study/issues/215)
- Build the site and check the pinned WebSerial writer, catalog and guide outputs with Node. The decoder consumes dated notes from both repositories.

### Fixed

- Correct compact packet decoding for DSP 02-05. All 277 discovered functions now export without truncation markers.
- Correct the DSP part to TMS320C6746 and trace the SPI sample path, meter readiness and AGC compare outputs. [#203](https://github.com/rwjblue/ft-891-firmware-study/pull/203) [#204](https://github.com/rwjblue/ft-891-firmware-study/pull/204) [#326](https://github.com/rwjblue/ft-891-firmware-study/pull/326)

## 2026-12-11

### Added

- The browser reads FRAM twice over read-only CAT, checks repeatability and signatures, and validates cached captures.
- The browser encodes a dated mod selection using stable catalog bit positions. The download manifest records exact patch and board hashes.
- The study builder understands shared pointer slots, allocations, dependencies and conflicts, and supports stackable patch output.
- Drive the virtual radio from the terminal, WebAssembly or scripted multi-tick tests. Snapshots restore both processors and their peripherals. [#85](https://github.com/rwjblue/ft-891-firmware-study/pull/85) [#84](https://github.com/rwjblue/ft-891-firmware-study/pull/84) [#86](https://github.com/rwjblue/ft-891-firmware-study/pull/86)
- Model the ATAS-120A motor and FC-50 load and relay delays, with adjustable signal levels, CW sidetone and synthetic receive signals.
- Exercise combined patch images in the simulator. Check shared hook placement, allocation conflicts and coexistence before a hardware trial. [#79](https://github.com/rwjblue/ft-891-firmware-study/pull/79)
- Run MAIN and PANEL together on the MIT H8SX core with a shared serial bus, FRAM, a DSP responder and watchdog telemetry. [#103](https://github.com/rwjblue/ft-891-firmware-study/issues/103) [#83](https://github.com/rwjblue/ft-891-firmware-study/pull/83) [#82](https://github.com/rwjblue/ft-891-firmware-study/pull/82)

### Fixed

- Pending timer and serial interrupts now resume after short critical sections instead of stalling PANEL at a slice boundary.

## 2026-12-10

### Added

- Decode DSP boot tables and trace the audio pipeline across all 277 discovered functions. The map distinguishes real RAM references from constant-pairing artifacts. [#55](https://github.com/rwjblue/ft-891-firmware-study/pull/55) [#53](https://github.com/rwjblue/ft-891-firmware-study/pull/53) [#39](https://github.com/rwjblue/ft-891-firmware-study/pull/39) [#38](https://github.com/rwjblue/ft-891-firmware-study/pull/38) [#37](https://github.com/rwjblue/ft-891-firmware-study/pull/37) [#34](https://github.com/rwjblue/ft-891-firmware-study/issues/34)
- Compare reconstructed key dispatch, soft keys, MULTI, menu editing and toast behavior against native H8SX execution. [#76](https://github.com/rwjblue/ft-891-firmware-study/pull/76) [#73](https://github.com/rwjblue/ft-891-firmware-study/pull/73) [#72](https://github.com/rwjblue/ft-891-firmware-study/pull/72) [#70](https://github.com/rwjblue/ft-891-firmware-study/pull/70) [#69](https://github.com/rwjblue/ft-891-firmware-study/pull/69) [#68](https://github.com/rwjblue/ft-891-firmware-study/pull/68)
- Compare the MAIN operating frame and transmit meters with PANEL rendering in the H8SX simulator. [#77](https://github.com/rwjblue/ft-891-firmware-study/pull/77) [#74](https://github.com/rwjblue/ft-891-firmware-study/pull/74)
- Check reconstructed FRAM access, VFO swaps and band copies against stock execution. [#78](https://github.com/rwjblue/ft-891-firmware-study/pull/78) [#75](https://github.com/rwjblue/ft-891-firmware-study/pull/75) [#71](https://github.com/rwjblue/ft-891-firmware-study/pull/71)
- Mapped all 930 referenced MAIN RAM locations and catalogued the UI, DSP, RF, calibration and default-setting tables in ROM. [#50](https://github.com/rwjblue/ft-891-firmware-study/pull/50) [#51](https://github.com/rwjblue/ft-891-firmware-study/pull/51) [#57](https://github.com/rwjblue/ft-891-firmware-study/pull/57) [#58](https://github.com/rwjblue/ft-891-firmware-study/pull/58) [#59](https://github.com/rwjblue/ft-891-firmware-study/pull/59) [#63](https://github.com/rwjblue/ft-891-firmware-study/pull/63)
- All 1,352 discovered MAIN functions now have names. The map covers key handling, tuning, RF control, metering, the tuner and DSP communication. [#48](https://github.com/rwjblue/ft-891-firmware-study/pull/48) [#47](https://github.com/rwjblue/ft-891-firmware-study/pull/47) [#46](https://github.com/rwjblue/ft-891-firmware-study/pull/46) [#44](https://github.com/rwjblue/ft-891-firmware-study/pull/44) [#43](https://github.com/rwjblue/ft-891-firmware-study/pull/43) [#42](https://github.com/rwjblue/ft-891-firmware-study/pull/42) [#41](https://github.com/rwjblue/ft-891-firmware-study/pull/41)
- Mapped 77 PANEL ROM tables for LCD layouts, fonts, bitmaps and control labels. [#64](https://github.com/rwjblue/ft-891-firmware-study/pull/64)
- Follow the patch workflow from an address-map finding to a candidate for offline verification. [#45](https://github.com/rwjblue/ft-891-firmware-study/pull/45)

## 2026-12-09

### Added

- Browse MAIN and PANEL maps by topic, including typed H8SX registers, interrupt vectors and flash coverage. [#19](https://github.com/rwjblue/ft-891-firmware-study/pull/19) [#9](https://github.com/rwjblue/ft-891-firmware-study/pull/9)
- Measure decompilation progress offline using per-function indexes and public aggregate snapshots. [#21](https://github.com/rwjblue/ft-891-firmware-study/pull/21) [#14](https://github.com/rwjblue/ft-891-firmware-study/issues/14)
- Export private MAIN and PANEL decompilations with inline jump tables resolved and non-returning functions restricted to configured addresses. [#12](https://github.com/rwjblue/ft-891-firmware-study/pull/12) [#11](https://github.com/rwjblue/ft-891-firmware-study/pull/11) [#1](https://github.com/rwjblue/ft-891-firmware-study/pull/1) [#4](https://github.com/rwjblue/ft-891-firmware-study/issues/4) [#14](https://github.com/rwjblue/ft-891-firmware-study/issues/14)
- Trace the MAIN scheduler, front-panel dispatch, VFO buffers and meter scaling. The CAT inventory covers 121 commands. [#26](https://github.com/rwjblue/ft-891-firmware-study/issues/26) [#23](https://github.com/rwjblue/ft-891-firmware-study/issues/23) [#17](https://github.com/rwjblue/ft-891-firmware-study/issues/17)
- Follow PANEL startup, keyboard scanning, display updates and serial traffic with MAIN. [#16](https://github.com/rwjblue/ft-891-firmware-study/issues/16)
- Build MAIN and PANEL patches from TOML and verify private display candidates against stock firmware without committing image bytes. [#10](https://github.com/rwjblue/ft-891-firmware-study/pull/10) [#2](https://github.com/rwjblue/ft-891-firmware-study/pull/2) [#1](https://github.com/rwjblue/ft-891-firmware-study/pull/1) [#7](https://github.com/rwjblue/ft-891-firmware-study/pull/7)

## 2026-12-08

### Added

- Compare the CW width selector and DSP request decision against stock MAIN with the H8 simulator.
- Identify the December 2022 stock images and cross-check the numbered menus and function labels against MAIN.
