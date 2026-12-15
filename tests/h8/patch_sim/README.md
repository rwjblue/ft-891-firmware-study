# Patched-image H8SX stack tests

Use [`test-patch-sim`](../../../docs/studies/patch-sim.md) to check whether a
stack composes and executes at its linked addresses. This harness starts at
selected entry points, not at power-on. It does **not** decide whether the
user interface for an individual patch works.

## Run from the study root

Install [full H8 binutils](../../../docs/h8-toolchain.md) first. The built-in
`h8sx_elf_run` runner uses your host C compiler.

```sh
# Three specs and one JSON overlay on a synthetic image. No vendor inputs.
mise run test-patch-sim --synthetic

# With private decoded files, exercise both boards. Repeat --patch to stack.
mise run test-patch-sim --main "$MAIN" --panel "$PANEL" \
  --patch site/web/patches/dual-tx-meter.patch.json
```

The [engine](../../../ft891study/patchsim.py) accepts patch directories and
JSON files. It checks dependencies, conflicts, declared RAM/FRAM allocations,
flash overlaps, erased slots and supplied byte preconditions. A boundary stub
cannot overwrite a patched byte. The synthetic run exercises pass-through,
shared pointer dispatch, separate hooks and register preservation.

## What a passing stock-image run means

[MAIN](main_runner.s) exercises the patched key and frame paths with a virtual
FRAM buffer and stubbed external calls. The harness checks unhooked key
pass-through and the operating-frame callback. With PANEL, it copies selected
MAIN payload fields into [PANEL](panel_runner.s), then checks drawing and
stack invariants. This bypasses real serial timing. A recorded field, such as
a shortcut assignment, isn't by itself an assertion that the gesture worked.

For boot, keys, persistence and visible results, use the [scripted simulator](../../../sim/README.md),
[stack smoke test](../../../sim/script/examples/bundled_stack_smoke.sim.toml)
and [per-patch acceptance suites](https://github.com/rwjblue/ft-891-patches/blob/main/CONTRIBUTING.md).
Neither kind of simulation establishes hardware behavior.
