"""Export Ghidra C for a verified stock board into a separate directory."""

import argparse
import csv
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
from collections import Counter, defaultdict
from pathlib import Path

from . import firmware_map, ghidraproject, stock
from .localfiles import rename_directory

ROOT = ghidraproject.ROOT
TIMEOUT_SECONDS = 60
COLUMNS = ("address", "size", "name", "name_source", "callers", "status", "file")
TRUNCATION_COLUMNS = ("function", "site", "kind")
NORETURN_COLUMNS = ("address", "name", "name_source", "reason")
UNDEFINED_COLUMNS = ("address", "end", "size")
CALL_COLUMNS = (
    "caller",
    "site",
    "callee",
    "caller_name",
    "callee_name",
    "callee_source",
)
DATA_REF_COLUMNS = (
    "function",
    "site",
    "address",
    "access",
    "region",
    "name",
    "name_source",
)
STRING_COLUMNS = ("address", "size", "refs", "name", "name_source", "value")
PRIORITY_COLUMNS = ("kind", "address", "name", "priority", "references", "functions")
BYTE_KEYS = frozenset(
    {"defined_data", "free", "functions", "other_code", "total", "undefined", "used"}
)
STUDY_REMOTE = re.compile(
    r"github\.com[:/]rwjblue/ft-891-firmware-study(?:\.git)?/?$", re.I
)
WARNING_COMMENT = re.compile(r"/\*\s*WARNING:\s*(.+?)\s*\*/")
WARNING_PATTERNS = (
    (re.compile(r"^Subroutine does not return$"), "subroutine_does_not_return"),
    (re.compile(r"^Removing unreachable block\b"), "removing_unreachable_block"),
    (
        re.compile(r"^Function:\s*.+?\s+replaced with injection:"),
        "call_fixup_injection",
    ),
    (
        re.compile(r"^Globals starting with '_' overlap smaller symbols"),
        "overlapping_globals",
    ),
    (
        re.compile(r"^Restarted to delay deadcode elimination\b"),
        "restarted_deadcode_elimination",
    ),
    (
        re.compile(r"^This function may have set the stack pointer$"),
        "stack_pointer_modified",
    ),
    (re.compile(r"^Switch is manually overridden$"), "switch_manually_overridden"),
    (
        re.compile(r"^Switch with 1 destination removed\b"),
        "switch_single_destination_removed",
    ),
    (re.compile(r"^Could not recover jumptable\b"), "jumptable_not_recovered"),
    (
        re.compile(r"^Could not find normalized switch variable\b"),
        "jumptable_switch_variable_missing",
    ),
    (re.compile(r"^Treating indirect jump as call$"), "indirect_jump_as_call"),
    (
        re.compile(r"^Type propagation algorithm not settling$"),
        "type_propagation_not_settling",
    ),
    (re.compile(r"^Heritage AFTER dead removal\b"), "heritage_after_dead_removal"),
    (re.compile(r"^This is an inlined function$"), "inlined_function"),
    (
        re.compile(r"^Control flow encountered bad instruction data$"),
        "bad_instruction_data",
    ),
    (
        re.compile(r"^Bad instruction - Truncating control flow here$"),
        "bad_instruction_truncated",
    ),
    (
        re.compile(r"^Do nothing block with infinite loop$"),
        "infinite_loop_empty_block",
    ),
)


def repo_command(root, *args, check=True):
    return subprocess.run(
        args,
        cwd=root,
        env={k: v for k, v in os.environ.items() if not k.startswith("GIT_")},
        capture_output=True,
        check=check,
    )


def study_commit(root):
    checkout = repo_command(root, "git", "rev-parse", "--show-toplevel").stdout
    if not Path(os.fsdecode(checkout.removesuffix(b"\n"))).samefile(root):
        raise ValueError("run from a Git checkout of the study repo")
    if repo_command(
        root, "git", "status", "--porcelain=v1", "-z", "--untracked-files=all"
    ).stdout:
        raise ValueError("the study checkout has uncommitted changes")
    return (
        repo_command(root, "git", "rev-parse", "--verify", "HEAD")
        .stdout.decode("ascii")
        .strip()
    )


def study_worktrees(root):
    yield root
    listed = repo_command(root, "git", "worktree", "list", "--porcelain", "-z").stdout
    for field in listed.split(b"\0"):
        if field.startswith(b"worktree "):
            yield Path(os.fsdecode(field.removeprefix(b"worktree ")))
    if (root / ".jj").is_dir():
        # Git sees the colocated worktrees; jj also knows about workspaces
        # created without --colocate. Do not snapshot any of them.
        names = repo_command(
            root,
            "jj",
            "--ignore-working-copy",
            "workspace",
            "list",
            "-T",
            r'name ++ "\n"',
        ).stdout
        for name in names.splitlines():
            value = repo_command(
                root,
                "jj",
                "--ignore-working-copy",
                "workspace",
                "root",
                "--name",
                os.fsdecode(name),
            ).stdout
            yield Path(os.fsdecode(value.removesuffix(b"\n")))


def destination(output, key, root):
    output = output.resolve()
    parents = (output, *output.parents)
    existing = [p for p in parents if p.exists()]
    for worktree in study_worktrees(root):
        worktree = worktree.resolve()
        if output.is_relative_to(worktree) or (
            worktree.exists() and any(parent.samefile(worktree) for parent in existing)
        ):
            raise ValueError(
                "export output must be outside the study repo and its workspaces"
            )
    # Also refuse another clone with the public study remote, even though
    # it has a separate Git database and isn't listed as a linked worktree.
    for folder in existing:
        if not (folder / ".git").exists():
            continue
        remotes = repo_command(
            folder,
            "git",
            "config",
            "--local",
            "--get-regexp",
            r"^remote\..*\.url$",
            check=False,
        )
        if any(
            STUDY_REMOTE.search(os.fsdecode(line))
            for line in remotes.stdout.splitlines()
        ):
            raise ValueError(
                "export output must be outside the study repo and its workspaces"
            )
    board = output / "decomp" / key
    for part in (output, board.parent, board):
        if part.is_symlink():
            raise ValueError(f"refusing symlink at export destination: {part}")
        if part.exists() and not part.is_dir():
            raise ValueError(f"export destination is not a directory: {part}")
    return board


stage_map = firmware_map.stage_map


def classify_warning(message):
    text = message.strip()
    for pattern, kind in WARNING_PATTERNS:
        if pattern.search(text):
            return kind
    cleaned = re.sub(r"\([^)]*0x[0-9a-fA-F]+[^)]*\)", "", text)
    cleaned = re.sub(r"\bat\s+0x[0-9a-fA-F]+\b", "", cleaned)
    cleaned = re.sub(r"0x[0-9a-fA-F]+", "", cleaned)
    cleaned = re.sub(r"\b\d+\b", "", cleaned)
    slug = re.sub(r"[^a-z0-9]+", "_", cleaned.lower()).strip("_")
    return slug or "other"


def _read_tsv(path, expected_columns):
    with path.open(encoding="utf-8", newline="") as file:
        rows = csv.reader(file, delimiter="\t", quoting=csv.QUOTE_NONE)
        if tuple(next(rows, ())) != expected_columns:
            raise ValueError(f"invalid {path.name} header")
        for row in rows:
            if len(row) != len(expected_columns):
                raise ValueError(f"invalid {path.name} column count")
            yield row


def read_functions(stage):
    counts = dict.fromkeys(
        ("functions", "map_named", "ok", "truncated", "timeout", "failed"), 0
    )
    functions = []
    warnings = Counter()
    last = -1
    for address, size, name, source, callers, status, filename in _read_tsv(
        stage / "functions.tsv", COLUMNS
    ):
        offset = int(address, 16)
        size_val = int(size)
        callers_val = int(callers)
        expected_addr = f"0x{offset:08x}" if offset > 0xFFFFFF else f"0x{offset:06x}"
        expected_file = f"0x{offset >> 16:02x}/{expected_addr}.c"
        if (
            offset <= last
            or size_val <= 0
            or callers_val < 0
            or not name
            or source not in {"map", "ghidra"}
            or status not in {"ok", "truncated", "timeout", "failed"}
            or address != expected_addr
            or filename != expected_file
        ):
            raise ValueError(f"invalid functions.tsv row at {address}")
        source_file = stage / filename
        if not source_file.is_file():
            raise ValueError(f"missing function file at {address}")
        for idx, line in enumerate(
            source_file.read_text(encoding="utf-8").splitlines()
        ):
            if idx == 0 and line.startswith("/* Map note:"):
                continue
            for match in WARNING_COMMENT.findall(line):
                warnings[classify_warning(match)] += 1
        counts["functions"] += 1
        counts["map_named"] += source == "map"
        counts[status] += 1
        functions.append(
            {
                "address": address,
                "offset": offset,
                "size": size_val,
                "name": name,
                "name_source": source,
                "callers": callers_val,
                "status": status,
                "file": filename,
            }
        )
        last = offset
    return counts, functions, dict(sorted(warnings.items()))


def read_truncations(stage, functions):
    # A truncated function can have several halt sites or no usable locations.
    truncated = {f["address"] for f in functions if f["status"] == "truncated"}
    rows = []
    last = None
    for entry, site, kind in _read_tsv(stage / "truncations.tsv", TRUNCATION_COLUMNS):
        if (
            entry not in truncated
            or not re.fullmatch(r"0x(?:[0-9a-f]{6}|[1-9a-f][0-9a-f]{7})", site)
            or kind not in {"halt_baddata", "halt_unimplemented"}
        ):
            raise ValueError(f"invalid truncations.tsv row at {entry} {site}")
        key = (int(entry, 16), int(site, 16))
        if last is not None and key <= last:
            raise ValueError(
                f"duplicate or unsorted truncations.tsv row at {entry} {site}"
            )
        rows.append((entry, site, kind))
        last = key
    return rows


def read_noreturn(stage, allowed_addresses):
    allowed = set(allowed_addresses)
    rows = []
    last = -1
    for address, name, source, reason in _read_tsv(
        stage / "noreturn.tsv", NORETURN_COLUMNS
    ):
        offset = int(address, 16)
        if reason.startswith("thunk:"):
            target = int(reason.removeprefix("thunk:"), 16)
            valid_target = target in allowed
        else:
            valid_target = reason in {"inline_dispatcher", "settings"} and (
                offset in allowed
            )
        if (
            offset <= last
            or not valid_target
            or not name
            or source not in {"map", "ghidra"}
        ):
            raise ValueError(f"invalid noreturn.tsv row at {address}")
        rows.append(
            {
                "address": address,
                "offset": offset,
                "name": name,
                "name_source": source,
                "reason": reason,
            }
        )
        last = offset
    return rows


def read_undefined(stage):
    rows = []
    last_end = -1
    total = 0
    for address, end, size in _read_tsv(stage / "undefined.tsv", UNDEFINED_COLUMNS):
        start_val = int(address, 16)
        end_val = int(end, 16)
        size_val = int(size)
        if start_val < last_end or size_val <= 0 or end_val != start_val + size_val:
            raise ValueError(f"invalid undefined.tsv row at {address}")
        rows.append((start_val, end_val, size_val))
        total += size_val
        last_end = end_val
    return rows, total


def read_calls(stage):
    rows = []
    last = None
    for caller, site, callee, caller_name, callee_name, callee_source in _read_tsv(
        stage / "calls.tsv", CALL_COLUMNS
    ):
        key = (int(caller, 16), int(site, 16), int(callee, 16))
        if (
            (last is not None and key <= last)
            or not caller_name
            or not callee_name
            or callee_source not in {"map", "ghidra"}
        ):
            raise ValueError(f"invalid calls.tsv row at {caller} {site}")
        rows.append(
            {
                "caller": caller,
                "caller_offset": key[0],
                "site": site,
                "callee": callee,
                "callee_offset": key[2],
                "caller_name": caller_name,
                "callee_name": callee_name,
                "callee_source": callee_source,
            }
        )
        last = key
    return rows


def read_data_refs(stage):
    rows = []
    last = None
    for func, site, address, access, region, name, source in _read_tsv(
        stage / "data-refs.tsv", DATA_REF_COLUMNS
    ):
        key = (int(func, 16), int(site, 16), int(address, 16))
        if (
            (last is not None and key <= last)
            or access not in {"read", "write", "read_write"}
            or region not in {"ram", "io", "flash"}
            or source not in {"map", "unnamed"}
            or (source == "map" and not name)
        ):
            raise ValueError(f"invalid data-refs.tsv row at {func} {site}")
        rows.append(
            {
                "function": func,
                "function_offset": key[0],
                "site": site,
                "address": address,
                "address_offset": key[2],
                "access": access,
                "region": region,
                "name": name,
                "name_source": source,
            }
        )
        last = key
    return rows


def read_strings(stage):
    rows = []
    last = -1
    for address, size, refs, name, source, value in _read_tsv(
        stage / "strings.tsv", STRING_COLUMNS
    ):
        offset = int(address, 16)
        size_val = int(size)
        refs_val = int(refs)
        if (
            offset <= last
            or size_val <= 0
            or refs_val < 0
            or source not in {"map", "unnamed"}
            or (source == "map" and not name)
        ):
            raise ValueError(f"invalid strings.tsv row at {address}")
        rows.append(
            {
                "address": address,
                "offset": offset,
                "size": size_val,
                "refs": refs_val,
                "name": name,
                "name_source": source,
                "value": value,
            }
        )
        last = offset
    return rows


def read_bytes_report(path, expected_total, expected_used, undefined_total):
    with path.open("rb") as file:
        counts = tomllib.load(file)
    if (
        set(counts) != BYTE_KEYS
        or any(type(n) is not int or n < 0 for n in counts.values())
        or counts["total"] != expected_total
        or counts["used"] != expected_used
        or counts["used"] + counts["free"] != counts["total"]
        or (
            counts["functions"]
            + counts["other_code"]
            + counts["defined_data"]
            + counts["undefined"]
            != counts["used"]
        )
        or counts["undefined"] != undefined_total
    ):
        raise ValueError("inconsistent byte accounting report")
    return counts


def reference_shares(calls, data_refs):
    fn_total = len(calls)
    fn_named = sum(1 for row in calls if row["callee_source"] == "map")
    data_total = len(data_refs)
    data_named = sum(1 for row in data_refs if row["name_source"] == "map")
    return {
        "data_named": data_named,
        "data_named_share": round(data_named / data_total, 4) if data_total else 0.0,
        "data_total": data_total,
        "function_named": fn_named,
        "function_named_share": round(fn_named / fn_total, 4) if fn_total else 0.0,
        "function_total": fn_total,
    }


def write_priority(stage, functions, calls, data_refs):
    call_sites = Counter(row["callee_offset"] for row in calls)
    fn_rows = []
    for fn in functions:
        if fn["name_source"] == "map":
            continue
        callers = fn["callers"]
        refs = call_sites[fn["offset"]]
        if callers == 0 and refs == 0:
            continue
        fn_rows.append(
            (
                -callers,
                -refs,
                fn["offset"],
                (
                    "function",
                    fn["address"],
                    fn["name"],
                    str(callers),
                    str(refs),
                    str(callers),
                ),
            )
        )
    fn_rows.sort()

    region_rows = {}
    for region in ("ram", "io"):
        ref_counts = Counter()
        ref_funcs = defaultdict(set)
        addr_text = {}
        for row in data_refs:
            if row["region"] != region or row["name_source"] == "map":
                continue
            off = row["address_offset"]
            ref_counts[off] += 1
            ref_funcs[off].add(row["function_offset"])
            addr_text[off] = row["address"]
        ranked = [
            (
                -count,
                -len(ref_funcs[off]),
                off,
                (
                    region,
                    addr_text[off],
                    "",
                    str(count),
                    str(count),
                    str(len(ref_funcs[off])),
                ),
            )
            for off, count in ref_counts.items()
        ]
        ranked.sort()
        region_rows[region] = ranked

    out = stage / "priority.tsv"
    with out.open("w", encoding="utf-8", newline="\n") as file:
        file.write("\t".join(PRIORITY_COLUMNS) + "\n")
        for _, _, _, fields in fn_rows:
            file.write("\t".join(fields) + "\n")
        for region in ("ram", "io"):
            for _, _, _, fields in region_rows[region]:
                file.write("\t".join(fields) + "\n")
    return len(fn_rows) + len(region_rows["ram"]) + len(region_rows["io"])


read_inline_report = ghidraproject.read_inline_report


def manifest(
    settings,
    commit,
    image_digest,
    map_digest,
    version,
    ghidra_build,
    module_version,
    counts,
    byte_counts,
    references,
    warnings,
):
    inline = settings.inline_dispatcher
    dispatch = (
        (
            ("inline_dispatcher", inline.address),
            *(
                (("inline_word_dispatcher", inline.word_address),)
                if inline.word_address is not None
                else ()
            ),
            ("inline_out_of_range", inline.out_of_range),
        )
        if inline
        else ()
    )
    return "\n".join(
        f"{name} = {json.dumps(value)}" if name else value
        for name, value in (
            ("format_version", 2),
            ("board", settings.board),
            ("version", settings.version),
            ("image_sha256", image_digest),
            ("study_commit", commit),
            ("map_sha256", map_digest),
            ("ghidra_version", version),
            ("ghidra_build", ghidra_build),
            ("processor_module", settings.module),
            ("processor_module_version", module_version),
            (None, "\n[settings]"),
            ("language", settings.language),
            ("image_base", settings.image_base),
            ("setup_script", settings.setup_script),
            ("calling_convention", settings.calling_convention),
            ("decompile_timeout_seconds", TIMEOUT_SECONDS),
            ("non_returning", list(settings.non_returning)),
            *dispatch,
            (None, "\n[counts]"),
            *sorted(counts.items()),
            (None, "\n[bytes]"),
            *sorted(byte_counts.items()),
            (None, "\n[references]"),
            *sorted(references.items()),
            (None, "\n[warnings]"),
            *sorted(warnings.items()),
            (None, ""),
        )
    )


def replace_board(stage, board):
    board.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".ft891-export-", dir=board.parent) as tmp:
        ready = Path(tmp) / "board"
        shutil.copytree(stage, ready)
        fd = os.open(board.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            # Exchange two whole directories on the same filesystem. The
            # previous board then lives in tmp and is removed with it.
            rename_directory(
                fd, ready.relative_to(board.parent), board.name, exchange=board.exists()
            )
        finally:
            os.close(fd)


def export(board, image, output):
    commit = study_commit(ROOT)
    settings = ghidraproject.settings_for(board)
    target = destination(output, settings.key, ROOT)
    data = stock.read_decoded(image, board)
    path = ROOT / "data" / "map" / f"{settings.key}.tsv"
    table = firmware_map.load(path, root=ROOT)
    map_digest = table.map_sha256
    # The study rebuilds the C6000 decoder without changing its upstream tag.
    ghidra_build = subprocess.check_output(
        ["mise", "current", "http:ft891-ghidra"], cwd=ROOT, text=True
    ).strip()
    module_version = subprocess.check_output(
        ["mise", "current", settings.module], cwd=ROOT, text=True
    ).strip()
    with tempfile.TemporaryDirectory(prefix="ft891-decomp-") as tmp:
        work = Path(tmp).resolve()
        stage = work / "export"
        stage.mkdir(mode=0o700)
        _, _, expected_used = firmware_map.coverage(table)
        map_file = work / "map.tsv"
        stage_map(table.rows, map_file)
        version_file = work / "export.result"
        bytes_report = work / "bytes-result.toml"
        inline = settings.inline_dispatcher
        report = work / "inline-result.toml"
        extra = (*inline.args()[:2], report) if inline else ()
        post = [
            "ExportDecomp.java",
            map_file,
            stage,
            TIMEOUT_SECONDS,
            version_file,
            *extra,
            f"--bytes-report={bytes_report}",
        ]
        if (nr_arg := settings.non_returning_arg()) is not None:
            post.append(nr_arg)
        ghidraproject.run_headless(
            settings,
            work / "project",
            work,
            data,
            map_file=map_file,
            post=tuple(post),
            delete_project=True,
        )
        if not version_file.is_file():
            raise RuntimeError("Ghidra export did not complete")
        version = version_file.read_text().strip()
        counts, functions, warnings = read_functions(stage)
        read_truncations(stage, functions)
        noreturn_rows = read_noreturn(stage, settings.allowed_non_returning())
        undefined_rows, undefined_total = read_undefined(stage)
        byte_counts = read_bytes_report(
            bytes_report, table.decoded_bytes, expected_used, undefined_total
        )
        calls = read_calls(stage)
        data_refs = read_data_refs(stage)
        strings = read_strings(stage)
        write_priority(stage, functions, calls, data_refs)
        references = reference_shares(calls, data_refs)
        counts.update(
            {
                "calls": len(calls),
                "data_refs": len(data_refs),
                "noreturn": len(noreturn_rows),
                "strings": len(strings),
                "undefined_ranges": len(undefined_rows),
                "warnings": sum(warnings.values()),
            }
        )
        if inline:
            counts.update(read_inline_report(report, inline.call_sites))
        (stage / "MANIFEST.toml").write_text(
            manifest(
                settings,
                commit,
                table.decoded_sha256,
                map_digest,
                version,
                ghidra_build,
                module_version,
                counts,
                byte_counts,
                references,
                warnings,
            ),
            encoding="utf-8",
        )
        if (
            study_commit(ROOT) != commit
            or firmware_map.table_digest(firmware_map.read_tables(path)) != map_digest
        ):
            raise ValueError("the study checkout changed during export")
        replace_board(stage, destination(target.parent.parent, settings.key, ROOT))
    return target, counts


def main(argv=None):
    cli = argparse.ArgumentParser(prog="mise run decomp-export", description=__doc__)
    cli.add_argument("board", choices=stock.DECODED_BOARDS)
    cli.add_argument(
        "decoded_image", type=Path, help="decoded stock image for the board"
    )
    cli.add_argument("output_dir", type=Path, help="directory outside the study repo")
    args = cli.parse_args(argv)
    try:
        target, counts = export(args.board, args.decoded_image, args.output_dir)
    except (ValueError, OSError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f"decomp-export: {error}", file=sys.stderr)
        return 1
    print(
        f"{target}: {counts['functions']} functions, {counts['map_named']} map names, "
        f"{counts['truncated']} truncated, {counts['failed']} failed, {counts['timeout']} timed out, "
        f"{counts['warnings']} warnings"
    )
    if "inline_call_sites" in counts:
        print(
            f"{counts['inline_call_sites']} inline calls resolved, "
            f"{counts['inline_handler_entries']} handler entries, "
            f"{counts['inline_switch_sites']} switches recognized"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
