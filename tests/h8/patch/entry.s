    .h8300sx
    .text
    .global _fixture_asm
_fixture_asm:
    jsr @_fictional_service:24
    jmp @_fixture_c:24
