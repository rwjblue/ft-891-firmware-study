/* Simulator fixture, not a radio linker script. Only .display is compared
   to the published PANEL region. The harness stands in for the watchdog call
   and the jump back to LCD flush. No stock code, watchdog or LCD is emulated here. */
SECTIONS {
    .harness 0x1000 : { *start.o(.text) *display-test.o(.text .text.* .rodata .rodata.*) }
    .data : { *(.data .data.*) }
    .bss : { *(.bss .bss.*) *(COMMON) }
    .resume 0x5a76 : { *(.fixture_resume) }
    .watchdog 0x83c6 : { *(.fixture_watchdog) }
    .display 0xc640 : { *(.text.hook) *(.text .text.*) *(.rodata .rodata.*) }
}
