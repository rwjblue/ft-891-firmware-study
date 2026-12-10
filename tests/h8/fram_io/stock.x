/* Differential H8SX simulation layout for MAIN 01-10 SPI FRAM I/O (0x003762-0x003987). */
ENTRY(_start)
SECTIONS {
    .fram_io 0x003762 : { *(.fram_io) }
    .stub_delay 0x02a862 : { *(.stub_delay) }
    .stub_watchdog 0x02c888 : { *(.stub_watchdog) }
    .fixture 0x070000 : { *(.fixture) *(.fixture.data) }
    .input 0x090000 : { *(.input) }
    _io_ier_lo = 0xffff35;
    _io_portf  = 0xffff4e;
    _io_pfdr   = 0xffff5e;
}
