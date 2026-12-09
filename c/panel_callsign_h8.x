/* PANEL 01-01 only. The entry of each stock routine and the lifetime
 * selection at 0x22a2 are fixed. Each group occupies live display code or
 * identified read-only display data; no gaps or new executable allocation. */
SECTIONS {
    .blank_view 0x1fdc : { tiles.o(.blank_view) }
    ASSERT(SIZEOF(.blank_view) == 4, "wrong off-descriptor pointer")

    .panel_logo 0x219c : { boot.o(.panel_logo) }
    ASSERT(. <= 0x21c4, "logo exceeds its entry")
    .legend 0x21c4 : { legend.o(.legend) }
    .volts : { legend.o(.volts) }
    .caption : { title.o(.caption) }
    ASSERT(. <= 0x22a2, "title and text exceed the stock presentation")

    .show 0x22dc : { indicator.o(.show) }
    .phase_render : { indicator.o(.phase_render) }
    ASSERT(. <= 0x2300, "visible phase exceeds its entry")
    .hide 0x2300 : { indicator.o(.hide) }
    .phase_flush : { indicator.o(.phase_flush) }
    ASSERT(. <= 0x2324, "blank phase exceeds its entry")

    .panel_black 0x5b88 : { boot.o(.panel_black) }
    .panel_fill 0x5ba6 : { boot.o(.panel_fill) }
    ASSERT(SIZEOF(.panel_black) == 16 && SIZEOF(.panel_fill) == 20, "wrong shared fill")

    .voltage 0x9f70 : { tiles.o(.voltage) }
    .ink 0x9f7c : { tiles.o(.ink) }
    ASSERT(SIZEOF(.voltage) == 11 && SIZEOF(.ink) == 25 && . <= 0x9f99,
           "data exceeds the 41-column indicator resource")

    _panel_columns = 0x9ae8;
    _panel_frame = 0xff24f6;
    _panel_state = 0xff2d59;
    _panel_splash_watchdog = 0x83c6;
    _panel_tag = 0xff28c1;
    _panel_geometry = 0xff28ba;
    _panel_name = 0xff28eb;
    _panel_font = 0x5828;
    _panel_legend_finish = 0x22a2;
    _load_text = 0x5062;

    _phase_flags = 0xff2d5a;
    _phase_count = 0xff28e8;
    _on_descriptor = 0x1fca;
    _off_descriptor = 0x1fd6;
    _off_resource_end = 0x9f99;
    _load_sprite = 0x5084;
    _phase_sprite = 0x58ea;
    _lcd_flush = 0x5a72;
    _wide_glyph_bank = 0x6262;
}
