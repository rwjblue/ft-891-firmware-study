"""Command-line interface for the study; all inputs are opened read-only."""

import argparse
import shutil
import subprocess
import sys
from pathlib import Path
from zipfile import BadZipFile

from . import (
    cat,
    cw,
    dsp_cinit,
    dsp_image,
    dsp_models,
    firmware_map,
    framverify,
    panel_ui,
    progress,
    stock,
)


def parser():
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest="command", required=True)
    fram = commands.add_parser(
        "fram-verify", help="check one or compare two private 32 KiB FRAM dumps offline"
    )
    fram.add_argument("first", type=Path)
    fram.add_argument("second", type=Path, nargs="?")
    fram_diff = commands.add_parser(
        "fram-diff",
        help="compare a live 32 KiB FRAM dump against a backup by region offline",
    )
    fram_diff.add_argument("live", type=Path)
    fram_diff.add_argument("backup", type=Path)
    inventory = commands.add_parser(
        "inventory", help="check the stock update ZIP and its three images"
    )
    inventory.add_argument("zip", type=Path)
    for key, label in (
        ("menus", "numbered menu"),
        ("functions", "front-panel function"),
    ):
        sub = commands.add_parser(key, help=f"list stock MAIN's {label} records")
        sub.add_argument("main", type=Path, help="decoded stock MAIN 01-10 binary")
        sub.add_argument(
            "--id",
            type=int if key == "functions" else str,
            help="one record; e.g. 18-03 for menus, 10 for functions",
        )
        if key == "menus":
            sub.add_argument(
                "--manual-text",
                type=Path,
                help="check all menu IDs against a page-preserving text export of the Operating Manual",
            )
    cat_cmd = commands.add_parser(
        "cat", help="list stock MAIN's CAT commands and handler addresses"
    )
    cat_cmd.add_argument("main", type=Path, help="decoded stock MAIN 01-10 binary")
    cat_cmd.add_argument(
        "--code",
        type=str,
        help="one two-character CAT opcode; e.g. FA",
    )
    dsp_cmd = commands.add_parser(
        "dsp",
        help="inspect or decode the stock DSP 02-05 TI C674x boot table (.dat)",
    )
    dsp_cmd.add_argument("dat", type=Path, help="stock AH065_V0205.dat file")
    dsp_action = dsp_cmd.add_mutually_exclusive_group()
    dsp_action.add_argument(
        "--audit-cinit",
        action="store_true",
        help="verify .cinit against mapped RAM extents and report counts and L2 hashes only",
    )
    dsp_action.add_argument(
        "--check-models",
        type=Path,
        metavar="MAIN",
        help="compare generated gains and decoded MAIN widths with initialized DSP tables",
    )
    dsp_action.add_argument(
        "--decode",
        type=Path,
        help="write the decoded 256 KiB flat L2 RAM image to a new path outside any checkout",
    )
    widths = commands.add_parser(
        "cw-width", help="cross-check the two CW width lookups"
    )
    widths.add_argument("main", type=Path, help="decoded stock MAIN 01-10 binary")
    widths.add_argument(
        "--assembly",
        action="store_true",
        help="also show the selector and index helper using h8300-elf-objdump",
    )
    address_map = commands.add_parser(
        "map", help="list the checked-in firmware addresses or report coverage"
    )
    address_map.add_argument(
        "--board", choices=firmware_map.BOARDS, help="show one board"
    )
    view = address_map.add_mutually_exclusive_group()
    view.add_argument(
        "--evidence", choices=firmware_map.EVIDENCE, help="show rows with this evidence"
    )
    view.add_argument(
        "--coverage",
        action="store_true",
        help="summarize evidence counts and non-erased flash coverage",
    )
    prog = commands.add_parser(
        "progress",
        help="summarize map coverage and static decompilation milestones across all boards",
    )
    prog.add_argument(
        "--board",
        choices=("MAIN", "DSP", "PANEL"),
        help="show or update one board",
    )
    prog.add_argument(
        "--update-from",
        type=Path,
        help="refresh data/progress/*.toml from a private decomp-export directory",
    )
    return cli


def print_map(args):
    tables = [
        table
        for table in firmware_map.load_all()
        if args.board is None or table.board == args.board
    ]
    if args.coverage:
        for table in tables:
            counts, mapped, available = firmware_map.coverage(table)
            percent = f" ({mapped / available:.2%})" if available else ""
            print(
                f"{table.board} {table.version}: {mapped}/{available} flash bytes mapped{percent}"
            )
            print("  " + "  ".join(f"{evidence}={n}" for evidence, n in counts.items()))
    else:
        print("\t".join(("board", "version", *firmware_map.COLUMNS)))
        for table in tables:
            for row in table.rows:
                if args.evidence is None or row.evidence == args.evidence:
                    print("\t".join((table.board, table.version, *row.fields())))
    return 0


def run(args):
    if args.command == "map":
        return print_map(args)

    if args.command == "progress":
        if args.update_from is not None:
            boards = {args.board} if args.board else None
            written = progress.update_from_export(args.update_from, boards=boards)
            for path in written:
                print(f"Updated {path.relative_to(progress.ROOT)}")
            return 0
        print(progress.format_report(board=args.board))
        return 0

    if args.command == "fram-verify":
        print(framverify.verify(args.first, args.second))
        return 0

    if args.command == "fram-diff":
        print(framverify.diff(args.live, args.backup))
        return 0

    if args.command == "inventory":
        results = list(stock.inventory(args.zip, stock.profile()))
        for _, report in results:
            print(report)
        return 0 if all(match for match, _ in results) else 1

    if args.command == "dsp":
        if args.audit_cinit or args.check_models is not None:
            runtime = dsp_cinit.read_stock_runtime(args.dat)
            print(dsp_cinit.format_summary(runtime))
            if args.check_models is not None:
                print(
                    dsp_models.check_models(runtime, stock.read_main(args.check_models))
                )
            return 0
        raw = dsp_image.read_stock_dat(args.dat)
        if args.decode is not None:
            table, l2_image, target = dsp_image.write_decoded_l2(raw, args.decode)
            print(dsp_image.format_summary(table, l2_image))
            print(f"Wrote {len(l2_image):,} B decoded L2 RAM image to {target}")
        else:
            table, l2_image = dsp_image.decode_l2_image(raw)
            print(dsp_image.format_summary(table, l2_image))
        return 0

    image = stock.read_main(args.main)
    if args.command == "cw-width":
        bias, widths, normal, narrow = cw.width_readings(image)
        print(f"{len(widths)} CW widths agree; display index = CW code + {bias}")
        print("Code  Width (Hz)  WDH-off fallback")
        for i, hz in enumerate(widths):
            role = {normal: "normal", narrow: "narrow"}.get(i, "")
            print(f"{i:4}  {hz:10}  {role}".rstrip())
        if args.assembly:
            tool = shutil.which("h8300-elf-objdump")
            if not tool:
                raise ValueError(
                    "install the optional toolchain with 'mise -E h8 install'"
                )
            sys.stdout.flush()
            for start, end in cw.CODE_RANGES:
                subprocess.run(
                    [
                        tool,
                        "-D",
                        "-b",
                        "binary",
                        "-m",
                        "h8300sx",
                        "--no-show-raw-insn",
                        f"--start-address={start}",
                        f"--stop-address={end}",
                        str(args.main.resolve()),
                    ],
                    check=True,
                )
        return 0

    if args.command == "cat":
        rows = cat.commands(image)
        want = args.code.upper() if args.code is not None else None
        lines = [
            f"{r.index:3}  {r.code}  MAIN {r.handler:#08x}"
            + ("  stub" if r.stub else "")
            for r in rows
            if want is None or r.code == want
        ]
        if not lines:
            raise ValueError(f"no cat command {args.code!r}")
        print("\n".join(lines))
        return 0

    if args.command == "menus":
        rows = panel_ui.menus(image)
        if args.manual_text is not None:
            panel_ui.check_manual(rows, args.manual_text.read_text(encoding="utf-8"))
            print(f"{len(rows)} menu IDs match OM pp. 51–55", file=sys.stderr)
        lines = [
            f"{r.number}  {r.group:10}  {r.label:20}  MAIN {r.offset:#07x}  OM p. {r.manual_page}"
            for r in rows
            if args.id is None or args.id == r.number
        ]
    else:
        rows = panel_ui.functions(image)
        lines = [
            f"{r.index:2}  {r.label:12}  MAIN {r.offset:#07x}"
            for r in rows
            if args.id is None or args.id == r.index
        ]
    if not lines:
        raise ValueError(f"no {args.command} record with ID {args.id!r}")
    print("\n".join(lines))
    return 0


def main():
    args = parser().parse_args()
    try:
        return run(args)
    except (
        ValueError,
        OSError,
        BadZipFile,
        RuntimeError,
        subprocess.CalledProcessError,
    ) as error:
        print(f"study: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
