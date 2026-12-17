"""Survey and qualify stock menu CAT commands in RadioSim, not on hardware."""

import argparse
import json
import re
import subprocess
from collections import defaultdict
from pathlib import Path

from ft891study.panel_ui import menus
from ft891study.radiosim import RadioSim, SimFaultError
from ft891study.stock import read_decoded

EXCLUDED = {"05-06", "05-07", "05-08", "05-17", "17-01", "18-01", "18-02", "18-03"}
POWER_ROWS = {"16-01", "16-02", "16-03", "16-04", "16-05", "16-06"}


def read_command(menu_id):
    return f"EX{menu_id.replace('-', '')};"


def value_frame(command, frame):
    return re.fullmatch(re.escape(command[:-1]) + r"([+-]?)([0-9]{1,4});", frame)


def boot_idle_rx(sim):
    # Match the idle RX precondition of verify_ssb_bfo_cat.
    sim.boot_to_operating()
    sim.step_ms(500)
    for command, expected in (("AI;", "AI0;"), ("TX;", "TX0;")):
        if sim.cat(command) != expected:
            raise AssertionError(
                f"expected idle receive with auto-information off: {command}"
            )


def read_power_variant(sim):
    # One literal read for power variant evidence. Never write the jumper config.
    match = re.fullmatch(r"JP0891([0-9A-F]{4})([0-9A-F]{4});", sim.cat("JP0891;"))
    if not match or (int(match[1], 16) ^ int(match[2], 16)) != 0xFFFF:
        raise AssertionError("JP0891 read lacked the expected hex word and complement")
    # The stock limits table selects its column from bits 4..3 of the low byte.
    return {0x18: "100 W", 0x00: "50 W", 0x08: "low power", 0x10: "low power"}[
        int(match[1], 16) & 0x18
    ]


def parse_shard(spec):
    match = re.fullmatch(r"([1-9][0-9]*)/([1-9][0-9]*)", spec)
    if not match:
        raise argparse.ArgumentTypeError("expected K/N with 1 <= K <= N")
    index, total = int(match[1]), int(match[2])
    if index > total:
        raise argparse.ArgumentTypeError("expected K/N with 1 <= K <= N")
    return index, total


def select_shard(menu_ids, shard):
    if shard is None:
        return list(menu_ids)
    index, total = shard
    return list(menu_ids[index - 1 :: total])


def survey_reads(sim, menu_ids):
    shapes = defaultdict(list)
    failures = []
    for menu_id in menu_ids:
        command = read_command(menu_id)
        reply = sim.cat(command)
        match = value_frame(command, reply)
        if match:
            sign, digits = match.groups()
            shapes[(bool(sign), len(digits))].append(menu_id)
        else:
            reason = {"?;": "rejected", "": "no reply"}.get(reply, "unexpected framing")
            failures.append(f"{menu_id}: {reason}")
    try:
        variant = read_power_variant(sim)
        print(f"JP0891 read: valid hex and complement, factory variant: {variant}")
    except AssertionError as error:
        failures.append(f"power variant: {error}")
        variant = None
    for (signed, width), ids in sorted(shapes.items()):
        print(
            f"{'signed' if signed else 'unsigned'} {width} digit(s), {len(ids)} rows: "
            f"{', '.join(ids)}"
        )
    for failure in failures:
        print(failure)
    print(f"Survey: {sum(map(len, shapes.values()))}/{len(menu_ids)} framed EX replies")
    return not failures, variant


def samples(spec, ceiling):
    """Test all discrete options; sample bounds, step and signed zero for integer ranges."""
    if spec["type"] == "enum" and ceiling is None:
        return spec["options"], (None, "__invalid_option__", 0)
    if spec["type"] != "integer":
        raise AssertionError(f"unsupported value definition: {spec['type']}")
    lo, hi, step = (spec[key] for key in ("min", "max", "step"))
    if not all(type(n) is int for n in (lo, hi, step)) or not 0 < step <= hi - lo:
        raise AssertionError("expected an integral range with positive step")
    invalid = [None, str(lo), lo - 1, hi + 1, lo + 0.5]
    if "allowed" in spec:
        allowed = spec["allowed"]
        if (
            len(allowed) < 2
            or allowed[0] != lo
            or allowed[-1] != hi
            or not all(type(value) is int for value in allowed)
            or sorted(set(allowed)) != allowed
            or ceiling is not None
        ):
            raise AssertionError(
                "expected ordered explicit values with matching bounds"
            )
        valid = [lo, allowed[1], hi]
        spacing = step
        for left, right in zip(allowed, allowed[1:]):
            if right - left != spacing:
                valid.extend((left, right))
                spacing = right - left
                if spacing > 1:
                    invalid.append(left + 1)
        if allowed[1] > lo + 1:
            invalid.append(lo + 1)
        return list(dict.fromkeys(valid)), list(dict.fromkeys(invalid))
    if step > 1:
        invalid.append(lo + 1)
    upper = min(hi, ceiling) if ceiling is not None else hi
    if not (lo < upper and (upper - lo) % step == 0):
        raise AssertionError("test ceiling is not an attainable menu value")
    valid = [lo, lo + step, upper]
    if lo < 0 < upper and -lo % step == 0:
        valid.append(0)
    return list(dict.fromkeys(valid)), invalid


def exact_value(actual, expected):
    return type(actual) is type(expected) and actual == expected


def set_frame(codec, menu_id, command, value):
    frame = codec("encode", menu_id, value)
    if not isinstance(frame, str) or not value_frame(command, frame):
        raise AssertionError(
            f"codec did not emit one valid-looking EX Set for {value!r}"
        )
    return frame


def set_and_read(sim, codec, menu_id, command, frame, expected):
    # Sets can be silent on success. Only a separate Read can verify the result.
    set_reply = sim.cat(frame, wait_ms=500)
    read_reply = sim.cat(command)
    errors = []
    if set_reply:
        errors.append(
            "Set rejected (?;)" if set_reply == "?;" else "unexpected Set response"
        )
    if not value_frame(command, read_reply):
        errors.append("fresh Read lacked one matching EX value frame")
    else:
        actual = codec("decode", menu_id, read_reply)
        if not exact_value(actual, expected):
            errors.append(f"fresh Read decoded {actual!r}, expected {expected!r}")
    if sim.cat("TX;") != "TX0;":
        errors.append("radio did not remain in receive")
    return read_reply, errors


def qualify_row(sim, codec, menu_id, row, ceiling):
    command = read_command(menu_id)
    if row["read"]["command"] != command:
        raise AssertionError("registry Read command does not match the stock key")
    candidates, invalid = samples(row["value"], ceiling)
    # Invalid inputs are tested at the codec boundary, never sent to RadioSim.
    errors = [
        f"codec accepted invalid input {value!r}"
        for value in invalid
        if codec("encode", menu_id, value) is not None
    ]
    original_reply = sim.cat(command)
    if not value_frame(command, original_reply):
        return [*errors, "original Read lacked one matching EX value frame"], 0
    original = codec("decode", menu_id, original_reply)
    if type(original) not in (str, int):
        return [*errors, "original Read did not decode to a preset value"], 0
    if ceiling is not None and not (type(original) is int and original <= ceiling):
        return [*errors, "original Read is outside the test variant's power limit"], 0
    restore = set_frame(codec, menu_id, command, original)
    changed = 0
    for value in candidates:
        if exact_value(value, original):
            continue
        try:
            frame = set_frame(codec, menu_id, command, value)
        except AssertionError as error:
            errors.append(str(error))
            continue
        if frame == restore:
            errors.append(f"codec encoded {value!r} as the original value")
            continue
        read_reply, change_errors = set_and_read(
            sim, codec, menu_id, command, frame, value
        )
        if read_reply == original_reply:
            change_errors.append("fresh Read is byte-for-byte the original value")
        restored_reply, restore_errors = set_and_read(
            sim, codec, menu_id, command, restore, original
        )
        if restored_reply != original_reply:
            restore_errors.append("fresh Read does not match the original frame")
        errors.extend(f"change to {value!r}: {error}" for error in change_errors)
        errors.extend(f"restore after {value!r}: {error}" for error in restore_errors)
        if restore_errors:
            break  # Do not start another case from an unverified initial state.
        if not change_errors:
            changed += 1
    if not changed:
        errors.append("no different value completed a verified round trip")
    return errors, changed


def qualify_registry(sim, baseline, all_menu_ids, target_ids, variant, codec):
    registry = codec("list")
    run_ok = True
    for menu_id in sorted(set(registry) - set(all_menu_ids)):
        print(f"{menu_id}: unexpected registry row (not sent)")
        run_ok = False
    for menu_id in sorted(EXCLUDED | {"00-00", "bogus"}):
        if any(codec("encode", menu_id, value) is not None for value in (0, "OFF")):
            print(f"{menu_id}: codec accepted excluded or unknown key (not sent)")
            run_ok = False
    passed = total_changes = 0
    for menu_id in target_ids:
        if menu_id not in registry:
            print(f"{menu_id}: missing from production menuValues")
            continue
        ceiling = None
        if menu_id in POWER_ROWS:
            if variant != "50 W":
                print(
                    f"{menu_id}: power samples need the verified 50 W factory variant"
                )
                continue
            # See the stock limits table in docs/studies/menu-items.md.
            ceiling = 40 if menu_id in {"16-02", "16-05"} else 50
        try:
            # Restore the clean post-boot dual-MCU and virtual factory FRAM
            # snapshot before every row so no prior row's side effects leak.
            sim.restore(baseline)
            errors, changes = qualify_row(
                sim, codec, menu_id, registry[menu_id], ceiling
            )
        except (AssertionError, KeyError, SimFaultError) as error:
            print(f"{menu_id}: {error}")
            continue
        for error in errors:
            print(f"{menu_id}: {error}")
        passed += not errors
        total_changes += changes
    print(
        f"Round trips: {passed}/{len(target_ids)} rows passed, "
        f"{total_changes} changed/restored values verified"
    )
    return run_ok and passed == len(target_ids)


def run_registry(sim, baseline, all_menu_ids, target_ids, variant):
    bridge = Path(__file__).with_name("preset_menu_codec.mjs")
    with subprocess.Popen(
        ["node", str(bridge)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    ) as node:

        def codec(operation, *args):
            node.stdin.write(json.dumps([operation, *args]) + "\n")
            node.stdin.flush()
            line = node.stdout.readline()
            if not line:
                raise RuntimeError("Node preset menu codec closed without a reply")
            return json.loads(line)

        try:
            passed = qualify_registry(
                sim, baseline, all_menu_ids, target_ids, variant, codec
            )
        finally:
            node.stdin.close()
        if node.wait():
            raise RuntimeError("Node preset menu codec failed")
        return passed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("decoded", type=Path)
    parser.add_argument("--survey", action="store_true", help="only survey stock reads")
    parser.add_argument(
        "--shard",
        type=parse_shard,
        help="run round-robin shard K/N (1 <= K <= N) of the 151 eligible menu rows",
    )
    args = parser.parse_args()
    main_image = read_decoded(args.decoded / "AH065_M_V0110.bin", "MAIN")
    panel_image = read_decoded(args.decoded / "AH065_P_V0101.bin", "PANEL")
    stock_ids = {row.number for row in menus(main_image)}
    if not EXCLUDED <= stock_ids or len(stock_ids - EXCLUDED) != 151:
        raise AssertionError(
            "expected 151 eligible stock menu rows and eight exclusions"
        )
    menu_ids = sorted(stock_ids - EXCLUDED)
    target_ids = select_shard(menu_ids, args.shard)
    with RadioSim(main_image, panel_image) as sim:
        boot_idle_rx(sim)
        baseline = sim.snapshot()
        if args.survey:
            reads_ok, _variant = survey_reads(sim, target_ids)
            return 0 if reads_ok else 1
        if args.shard is None or args.shard[0] == 1:
            reads_ok, variant = survey_reads(sim, menu_ids)
        else:
            try:
                variant = read_power_variant(sim)
                reads_ok = True
            except AssertionError as error:
                print(f"power variant: {error}")
                reads_ok, variant = False, None
        writes_ok = run_registry(sim, baseline, menu_ids, target_ids, variant)
    return 0 if reads_ok and writes_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
