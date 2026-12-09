# PANEL startup display: stock contract

Target: stock **PANEL 01-01**, identified by the [December 2022 profile](../data/stock-2022-12.toml), not just by filename. Addresses here are offsets in that specific decoded image. There is no hardware observation.

The [891flash logo tool](https://github.com/fventuri/891flash/tree/80c6c2838abe86ac4e0b9ad85d46b2265f705943/cmd/ft891customlogo) locates a 92×16 asset. Replacing the asset isn't rebuilding the drawing code. The behavior under study is:

- The startup caller draws and then flushes the screen. The same stock drawing entry has **another caller**, outside this initial startup sequence. A change to the shared entry would not automatically be splash-only.
- Drawing first invokes the black/zero clear path. Stock-code inspection identifies one call to the watchdog service, a bit-0 clear (not a byte assignment) on a display state byte, and a clear of the entire 960-byte framebuffer. An alternate fill entry shares the tail of the loop. Do not treat the entire contiguous interval as one exclusive routine.
- The original bitmap is placed at columns 34–125, rows 16–31 of a 160×48 display. The first byte per source column goes to the lower page, the second to the upper page. No art is distributed here.
- A local stock CPU probe ran the two startup calls at their normal addresses with the watchdog and hardware flush replaced **only in the simulator**. From clean and dirty buffers it observed one watchdog visit and one flush, all 960 bytes matching the independently described layout, and both guards intact. The two input display-state bytes 0x00 / 0xb3 finished at 0x00 / 0xb2. With (0,0) at top left, the proposed 29×7 callsign occupies x=65–93 and y=34–40, inclusive. All pixels outside the logo rectangle, including that area, were clear in both sampled frames. It doesn't prove the splash lifetime, the next ordinary screen, or a hardware update.
- Progress is counted in [the reconstruction inventory](../data/reconstruction.toml) by **unique stock instructions on the path**, not by the size of compiler output or by counting the bitmap. The watchdog, flush and alternate fill entry are not reconstructed.

The [original C renderer](../c/panel_splash.c) has a separate host pixel oracle: `mise run test-panel-splash`. It checks 768 complete frames (baseline → callsign → baseline, all 256 starting state bytes), guard bytes and watchdog-call order with synthetic artwork. It does not install or execute these C routines in stock firmware.

Private stock files, execution captures and candidate updates stay outside Git. Do not connect a radio to run a software check.
