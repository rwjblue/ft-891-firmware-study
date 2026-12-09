/* The existing second-presentation indicator. Both phase callers remain
 * stock. Reuse their paint and flush sequences without adding a service. */
typedef unsigned char Byte;
extern volatile Byte phase_flags, phase_count;
extern const Byte on_descriptor[], off_descriptor[], off_resource_end[];

static void paint(Byte ticks, const Byte *record)
    __attribute__((section(".phase_render"), OS_Task, noinline));
static void paint(Byte ticks, const Byte *record)
{
    phase_count = ticks;
    register const Byte *descriptor __asm__("r5") = record;
    __asm__ volatile("jsr @_load_sprite\n\tjmp @_phase_sprite" : "+r"(descriptor)
                     : : "r0", "r1", "r2", "r3", "r4", "r6", "cc", "memory");
}

static void flush(void) __attribute__((section(".phase_flush"), OS_Task, used));
static void flush(void)
{
    /* Keep the original flush call depth and return to the phase caller. */
    __asm__ volatile("jsr @_lcd_flush\n\trts" : : : "memory");
}

void phase_show(void) __attribute__((section(".show"), OS_Task));
void phase_hide(void) __attribute__((section(".hide"), OS_Task));

void phase_show(void)
{
    phase_flags |= 0x20;
    paint(70, on_descriptor);
    __asm__ volatile("jmp @_flush" : : : "memory");
}

void phase_hide(void)
{
    phase_flags &= (Byte)~0x20u;
    paint(30, off_descriptor);
    /* Native painting returns the consumed source in ER1 and Z from its
     * final loop decrement. A plain pointer assignment changes Z. */
    register const Byte *end __asm__("r1") = off_resource_end;
    __asm__ volatile("orc #4,ccr\n\tjmp @_flush" : : "r"(end) : "cc", "memory");
}
