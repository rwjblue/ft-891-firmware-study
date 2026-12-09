#include "fixture.h"

/* Keep the fixture independent of GCC's user-label prefix default. */
const unsigned short fixture_words[] __asm__("_fixture_words") = {
    0x1234, 0x5678, 0x9abc, 0xdef0
};

unsigned short fixture_c(unsigned short index) __asm__("_fixture_c");

unsigned short fixture_c(unsigned short index)
{
    return fixture_words[index & FIXTURE_INDEX_MASK];
}
