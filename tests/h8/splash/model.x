/* Synthetic addresses for the linked target C. Not a firmware linker script. */
SECTIONS {
    .fixture 0x70000 : { *(.fixture) }
    .model_text : { display.o(.text) }
    .model_glyphs : { display.o(.rodata) }
    .driver : { model.o(.text .text.* .rodata .rodata.*) }
    .input 0x90000 : { *(.test_asset) }
    .seed 0xff24f5 : { *(.seed) }
    .state 0xff2d59 : { *(.state) }
    _framebuffer = ADDR(.seed) + 1;
    _display_state = ADDR(.state);
    _test_asset = ADDR(.input);
    _with_callsign = ADDR(.input) + 184;
    _panel_splash_watchdog = _observe_watch;
}
