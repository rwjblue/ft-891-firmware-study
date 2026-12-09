/* Both private decoded-image fixtures. No reset vectors or extra renderer object. */
SECTIONS {
    .startup 0x11be : { *(.startup) }
    .render 0x1a00 : { *(.render) }
    .lcd 0x5a72 : { *(.lcd) }
    .render_tables 0x5b88 : { *(.render_tables) }
    .main_loop 0x7c72 : { *(.main_loop) }
    .copy_helper 0x7e22 : { *(.copy_helper) }
    .tick 0x7e46 : { *(.tick) }
    .watchdog 0x83c6 : { *(.watchdog) }
    .transport 0x8e22 : { *(.transport) }
    .other_caller 0x8f92 : { *(.other_caller) }
    .operating 0x90da : { *(.operating) }
    .keys 0x932e : { *(.keys) }
    .service 0x95e8 : { *(.service) }
    .art_tables 0x96a0 : { *(.art_tables) }
    .fixture 0x70000 : { *(.fixture) }
    .message_tag 0xff2345 : { *(.message_tag) }
    .seed 0xff24f5 : { *(.seed) }
    .state 0xff2d59 : { *(.state) }
}
