/* Only the identified logo and black clear entries and the shared fill loop
 * have C definitions. The alternate fill entry between the latter two stays
 * stock. No boot vector, callers, extra executable space, or device services. */
SECTIONS {
    .panel_logo  0x219c : { boot.o(.panel_logo) }
    .panel_black 0x5b88 : { boot.o(.panel_black) }
    .panel_fill  0x5ba6 : { boot.o(.panel_fill) }
    ASSERT(SIZEOF(.panel_logo) == 40, "unexpected logo extent")
    ASSERT(SIZEOF(.panel_black) == 16, "unexpected black entry extent")
    ASSERT(SIZEOF(.panel_fill) == 20, "unexpected shared fill extent")

    _panel_columns = 0x9ae8;
    _panel_frame = 0xff24f6;
    _panel_state = 0xff2d59;
    _panel_splash_watchdog = 0x83c6;
}
