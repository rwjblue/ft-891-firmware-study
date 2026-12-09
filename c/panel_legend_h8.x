/* Only the second logo caller's name/voltage preparation. The original
 * terminal font call and display lifetime selection begin at the bound. */
SECTIONS {
    .legend 0x21c4 : { legend.o(.legend) }
    ASSERT(. <= 0x2292, "legend exceeds its text preparation boundary")
    _panel_geometry = 0xff28ba;
    _panel_frame = 0xff24f6;
    _panel_name = 0xff28eb;
    _panel_font = 0x5828;
    _panel_legend_finish = 0x2292;
}
