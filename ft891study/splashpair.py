"""Two fresh fixed display builds, installed execution, receipt, then local delivery."""

import json
import os
import subprocess
import tomllib
from itertools import batched
from pathlib import Path, PurePosixPath

from . import splashbaseline as baseline
from . import splashdelivery as delivery
from . import splashinstalled as installed
from . import splashlegend as legend
from . import splashproof as proof
from . import splashrequest as request
from . import splashsim as sim
from . import stock
from .h8cc import FLAGS, ROOT, binutils
from .voltmeter import PIN, pinned_file

BASE = "8869cd0e1a87b7feae0f274afb23ba271cf6a32d"
SOURCE_GLOBS = (
    "c/*",
    "ft891study/*.py",
    "tests/h8/splash/*",
    "mise*.toml",
    "mise*.lock",
    "mise/tasks/panel-splash",
    "data/reconstruction.toml",
    "data/stock-2022-12.toml",
    "data/voltmeter-source.sha256",
)


def original_sources():
    paths = {p for pattern in SOURCE_GLOBS for p in ROOT.glob(pattern) if p.is_file()}
    return {
        p.relative_to(ROOT).as_posix(): proof.digest(p.read_bytes())
        for p in sorted(paths)
    }


def audit_commit(revision, author, subject, numstat):
    """Make a receipt entry, validating only changes to fingerprinted inputs."""
    inputs = []
    for add, remove, name in numstat:
        path = PurePosixPath(name)
        if any(path.full_match(pattern) for pattern in SOURCE_GLOBS):
            inputs.append((add, remove))
    if inputs:
        if author != "Robert Jackson":
            raise ValueError("unexpected author in splash input history")
        if any(not (add.isdecimal() and remove.isdecimal()) for add, remove in inputs):
            raise ValueError("unexpected non-text change in splash input history")
    return {
        "id": revision,
        "author": author,
        "subject": subject,
        "changed_paths": len(numstat),
        "audited": bool(inputs),
    }


def command(args):
    return subprocess.check_output(args, cwd=ROOT, text=True).strip()


def commit_numstat(revision):
    # Use literal paths and represent renames as two changes so neither path is lost.
    raw = subprocess.check_output(
        [
            "git",
            "diff-tree",
            "--no-commit-id",
            "--root",
            "--diff-merges=first-parent",
            "--numstat",
            "--no-renames",
            "-r",
            "-z",
            revision,
        ],
        cwd=ROOT,
    )
    return [os.fsdecode(row).split("\t", 2) for row in raw.split(b"\0") if row]


def history(*, shipping):
    # Read local history only. No fetch, tag, push, or write to a bookmark.
    parent = command(["jj", "log", "-r", "@-", "--no-graph", "-T", "commit_id"])
    subprocess.run(
        ["git", "merge-base", "--is-ancestor", BASE, parent], cwd=ROOT, check=True
    )
    dirty = bool(command(["jj", "diff", "--name-only"]))
    if shipping and dirty:
        raise ValueError("commit the reviewed source before delivering the pair")
    fields = command(
        [
            "jj",
            "log",
            "--no-graph",
            "-r",
            f"{BASE}..@-",
            "-T",
            r'commit_id ++ "\0" ++ author.name() ++ "\0" ++ description.first_line() ++ "\0"',
        ]
    ).split("\0")
    commits = [
        audit_commit(revision, author, subject, commit_numstat(revision))
        for revision, author, subject in batched(fields[:-1], 3, strict=True)
    ]
    return {"base": BASE, "working_copy_dirty": dirty, "local_commits": commits}


def public_gates(tools, image):
    compiler = ["--gcc-image", image] if image else []
    results = {}
    for name, cmd in (
        ("vendor_free_check", ["mise", "run", "check"]),
        ("mise_task_validation", ["mise", "tasks", "validate"]),
        (
            "source_only_voltmeter",
            ["mise", "run", "reproduce-voltmeter", tools, "--source-only", *compiler],
        ),
        ("pinned_h8_controls", ["mise", "-E", "sim", "run", "test-h8", *compiler]),
    ):
        proc = subprocess.run(
            cmd, cwd=ROOT, capture_output=True, check=False, timeout=180
        )
        if proc.returncode != 0:
            raise ValueError(f"{name} failed with status {proc.returncode}; no output")
        results[name] = {"passed": True, "command": [str(v) for v in cmd]}
    return results


def tool_manifest(tools, image):
    b = binutils()
    go = Path(command(["mise", "where", "go@1.21.13"])) / "bin/go"
    simulator = (
        Path(command(["mise", "where", "http:ft891-h8-sim@17.2-cw1"]))
        / "bin/h8300-elf-run"
    )
    bins = [b / f"h8300-elf-{n}" for n in ("as", "ld", "objdump", "nm")] + [
        go,
        simulator,
    ]
    versions = {
        k: command([b / f"h8300-elf-{k}", "--version"]).splitlines()[0]
        for k in ("as", "ld", "objdump", "nm")
    }
    go_version = command([go, "version"])
    if not go_version.startswith("go version go1.21.13 "):
        raise ValueError("PANEL packager requires Go 1.21.13")
    if not all(v.endswith(" 2.47.20260726") for v in versions.values()):
        raise ValueError("PANEL link requires pinned binutils 2.47")
    return {
        "binutils": versions,
        "h8_gcc": "16.2.1",
        "h8_simulator": "17.2-cw1",
        "go": go_version,
        "executable_sha256": {p.name: proof.digest(p.read_bytes()) for p in bins},
        "gcc_image_id": image,
        "compiler_flags": FLAGS,
        "packager_revision": PIN,
        "packager_source_sha256": proof.digest(
            pinned_file(tools, "cmd/ft891patch/main.go")
        ),
    }


def one(t, args, image, first):
    art = sim.private_panel(t, args.tools, args.stock_zip, args.reference_decoder)
    runner = sim.Fixture(t, image, True)
    ancillary = {}
    if first:
        ancillary["model_sections"] = sim.check_models(runner, art, private=True)
        stage, _ = legend.build(t, runner.b, image)
        ancillary["original_text_stage_cases"] = legend.compare(
            runner, stage, sim.expected(art, False), sim.events, sim.MARKER
        )
        ancillary["stock_request_cases"] = request.check(runner)
        sim.check_native_sprite(runner, art)
        ancillary["native_sprite_wrong_row_pixels"] = 82
    variants = {}
    files = {}
    for variant in delivery.HASHES:
        audit, entry = baseline.prepare(
            t, runner.b, image, runner.stock_image, callsign=variant == "callsign"
        )
        path = audit.parent / baseline.FILENAME
        if args.reference_decoder:
            sim.corroborate_panel(
                audit,
                args.reference_decoder,
                (audit / "panel.bin").read_bytes(),
                packed=path,
            )
        runner.attach(variant, audit)
        entry["installed_event_records"] = sim.check_installed(runner, art, variant)
        sim.require(
            entry["installed_event_records"] == 364, "missing installed service records"
        )
        variants[variant] = entry
        files[variant] = path
        print(
            f"{variant}: {entry['installed_event_records']} full installed service records; SFL {entry['sfl_sha256']}",
            flush=True,
        )
    images = installed.image_inputs(runner)
    startup = installed.preboot(runner, art, sim.expected, images)
    secondary = installed.messages(
        runner, art, sim.expected, sim.events, sim.MARKER, images, count_pcs=first
    )
    print(
        f"Initialized startup, one-pixel fault, {secondary['full_message_comparisons_both_variants']} full messages and {secondary['200_poll_comparisons_both_variants']} indicator sequences passed.",
        flush=True,
    )
    return {
        "variants": variants,
        "preboot": startup,
        "messages": secondary,
        "setup_controls": ancillary,
        "corroborated_all_three_decodes": bool(args.reference_decoder),
    }, files


def verify(args):
    out = delivery.destination(args.out) if args.out else None
    args.stock_zip = args.stock_zip.resolve(strict=True)
    delivery.private_parent(args.stock_zip.parent)
    if not all(ok for ok, _ in stock.inventory(args.stock_zip, stock.profile())):
        raise ValueError(
            "expected the exact stock December 2022 archive and all members"
        )
    args.tools = args.tools.resolve(strict=True)
    image = (
        command(["docker", "image", "inspect", "--format", "{{.Id}}", args.gcc_image])
        if args.gcc_image
        else None
    )
    if image and not (image.startswith("sha256:") and len(image) == 71):
        raise ValueError("unrecognized local GCC image ID")
    sources = original_sources()
    commits = history(shipping=out is not None)
    with (ROOT / "data/reconstruction.toml").open("rb") as f:
        ledger = tomllib.load(f)["subsystem"][0]
    if out and not ledger.get("final_chain_review"):
        raise ValueError("final independent chain review is not recorded")
    gates = public_gates(args.tools, image)
    pins = tool_manifest(args.tools, image)
    with sim.safe_temp() as scratch:
        t = Path(scratch)
        builds = []
        for i in range(2):
            run = t / f"fresh-{i + 1}"
            run.mkdir(mode=0o700)
            print(f"Fresh build {i + 1}/2:", flush=True)
            result, files = one(run, args, image, i == 0)
            builds.append(result)
        # Bind both full wrappers, decodes, all source and object fingerprints,
        # relocated regions, maps and event counts across independent builds.
        sim.require(
            builds[0]["variants"] == builds[1]["variants"]
            and builds[0]["preboot"] == builds[1]["preboot"],
            "two fresh fixed builds disagree",
        )
        sim.require(
            original_sources() == sources
            and history(shipping=out is not None) == commits,
            "source or local history changed during verification",
        )
        profile = stock.profile()
        receipt = {
            "scope": "Offline PANEL 01-01 display only; no updater or hardware test.",
            "two_fresh_builds": True,
            "builds": builds,
            "public_gates": gates,
            "source_sha256": sources,
            "tools": pins,
            "inputs": {
                "archive": profile["archive"],
                "components": profile["component"],
                "reference_decoder_sha256": sim.REFERENCE_DECODER_SHA256
                if args.reference_decoder
                else None,
            },
            "history": commits,
            "review": {
                "source": ledger.get("source_review"),
                "final_chain": ledger.get("final_chain_review"),
            },
            "files": {v: f"{v}/{baseline.FILENAME}" for v in delivery.HASHES},
            "output_directory": str(out) if out else None,
            "limits": [
                "Display I/O, hardware watchdog, timer progression, ADC completion, MAIN transport and key input are modeled or stubbed as documented for each fixture.",
                "No evidence of updater acceptance, physical boot/timing, recovery, RF behavior or radio usability. MAIN and DSP remain factory inputs only.",
            ],
        }
        if out:
            digest = delivery.deliver(out, files, receipt)
            print(
                f"Private pair: {out}\nReceipt: {out / 'receipt.json'}  SHA-256 {digest}"
            )
        else:
            print(
                "Both finished PANEL updates passed twice. Temporary files discarded; no delivery."
            )
        print(
            "Stock executed bytes by routine:",
            json.dumps(
                builds[0]["messages"]["stock_executed_bytes_by_routine"], sort_keys=True
            ),
        )
        for v, e in builds[0]["variants"].items():
            print(v, "source bytes:", e["source_bytes"])
