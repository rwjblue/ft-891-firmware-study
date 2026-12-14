"""Keep new DSP reports on the cataloged TypeScript path in offline CI."""

import ast
import fnmatch
import tempfile
import unittest
from collections.abc import Iterable, Iterator
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
RUNNER = "tools/check_dsp_execution.py"
MODEL_MODULE = "dsp_*_model"

# These are ceilings, not required inventories: a legacy entry can be removed.
LEGACY_MODELS = {
    f"tools/dsp_{name}_model.py"
    for name in """
        af_cut_init agc apf apf_sample audio baseband cascade codec ctcss
        cw_zerobeat dma epwm fft filter fir gain_math istp mcasp memory_helpers
        meter mod nb nb_samples nco notch output rts_cosine rts_rounding
        rts_tangent rx_am rx_contour rx_demod rx_fm rx_fm_af rx_frame rx_if_cw_data
        rx_if_stages rx_if_width rx_low_cut rx_reset rx_ssb soft_division spi
        startup_interrupts stream tx_am tx_compression tx_cw tx_eq tx_fm tx_fm_subtone
        tx_input tx_processor tx_ssb uart_startup voice wave
    """.split()
}
LEGACY_REPORTS = set(
    """
    result commands interrupts uart-startup startup-interrupts istp-vectors
    rts-rounding rts-cosine timers meters spi ramps fft memory-helpers
    rx-frames rx-demod-setup rx-am-envelope rx-ssb-quadrature rx-fm-phase rx-fm-af
    rx-low-cut ctcss cw-zerobeat rx-if-width rx-if-stages rx-if-cw-data rx-resets
    notches nb-setup nb-samples agc apf apf-linked apf-sample rx-contour soft-division
    rts-tangent codec mcasp dma startup blocks switches filters af-cut-init fir-steps
    runs cascades live mod-resets mod-dispatch baseband tx-input audio-out voice erases
    recordings playback epwm epwm-output epwm-timebase tx-voice tx-processor tx-eq
    nco-math tx-cw tx-am tx-fm-subtone tx-fm tx-ssb gain-math tx-compression
    """.split()
)
# Only exact model paths / report names. Values explain why and when to remove it.
TRANSITIONAL_MODELS: dict[str, str] = {}
TRANSITIONAL_REPORTS: dict[str, str] = {}


def runner_model_imports(tree: ast.Module) -> Iterator[str]:
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            if node.module in (None, "tools"):
                modules = [alias.name for alias in node.names]
            elif node.module == "tools.dsp":
                modules = [f"tools.dsp.{alias.name}" for alias in node.names]
            else:
                modules = [node.module]
        else:
            continue
        for module in modules:
            name = module.removeprefix("tools.")
            if fnmatch.fnmatchcase(name, MODEL_MODULE):
                yield f"tools/{name}.py"
            elif module.startswith("tools.dsp."):
                yield f"{module.replace('.', '/')}.py"


def literal_report_paths(tree: ast.Module) -> Iterator[str]:
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == "check":
            # Generic catalog lookups (work / source) are not per-report wiring.
            for expr in ast.walk(node):
                match expr:
                    case ast.BinOp(
                        ast.Name(id="work"), ast.Div(), ast.Constant(value=str(name))
                    ):
                        yield name


def report_wiring_violations(names: Iterable[str]) -> list[str]:
    allowed = LEGACY_REPORTS | {
        name for name, reason in TRANSITIONAL_REPORTS.items() if reason.strip()
    }
    return [
        f"{RUNNER}: new per-report wiring: {name}"
        for name in sorted(set(names) - allowed)
    ]


def authoring_violations(root: Path) -> list[str]:
    tools = root / "tools"
    models = {
        path.relative_to(root).as_posix()
        for path in (*tools.glob(f"{MODEL_MODULE}.py"), *(tools / "dsp").rglob("*.py"))
    }
    tree = ast.parse((root / RUNNER).read_text(encoding="utf-8"), filename=RUNNER)
    allowed_models = LEGACY_MODELS | {
        name for name, reason in TRANSITIONAL_MODELS.items() if reason.strip()
    }
    return [
        *(f"New Python DSP model: {name}" for name in sorted(models - allowed_models)),
        *(
            f"{RUNNER}: new Python model import: {name}"
            for name in sorted(set(runner_model_imports(tree)) - allowed_models)
        ),
        *report_wiring_violations(literal_report_paths(tree)),
    ]


class DspAuthoringTests(unittest.TestCase):
    def assert_no_violations(self, violations: list[str]):
        self.assertFalse(
            violations,
            "\n".join(
                [
                    *violations,
                    "Use the cataloged TypeScript workflow in CONTRIBUTING.md.",
                ]
            ),
        )

    def test_repository_keeps_new_dsp_checkers_in_typescript(self):
        self.assert_no_violations(authoring_violations(ROOT))
        from tools.check_dsp_execution import GROUP_OUTPUTS

        self.assert_no_violations(
            report_wiring_violations(
                name for names in GROUP_OUTPUTS.values() for name in names
            )
        )


class DspAuthoringGuardTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.write(RUNNER, "")

    def write(self, name, content=""):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")

    def test_rejects_new_python_model_files(self):
        for name in ("tools/dsp_fake_model.py", "tools/dsp/fake.py"):
            self.write(name)
        self.assertEqual(
            authoring_violations(self.root),
            [
                "New Python DSP model: tools/dsp/fake.py",
                "New Python DSP model: tools/dsp_fake_model.py",
            ],
        )

    def test_rejects_runner_model_imports_without_a_new_file(self):
        for source in (
            "from tools.dsp_fake_model import (\n    check_fake as validate,\n)\n",
            "from tools import dsp_fake_model as fake\n",
            "import tools.dsp_fake_model as fake\n",
        ):
            with self.subTest(source=source):
                self.write(RUNNER, source)
                self.assertEqual(
                    authoring_violations(self.root),
                    [
                        f"{RUNNER}: new Python model import: tools/dsp_fake_model.py",
                    ],
                )

    def test_rejects_runner_inventory_and_direct_report_path_independently(self):
        expected = [f"{RUNNER}: new per-report wiring: fake-report"]
        self.assertEqual(report_wiring_violations(["result", "fake-report"]), expected)
        self.write(RUNNER, 'def check(image):\n    fake = work / "fake-report"\n')
        self.assertEqual(authoring_violations(self.root), expected)

    def test_allows_cataloged_ts_additions_legacy_maintenance_and_deletion(self):
        self.write(
            "tools/dsp/fake.ts",
            "export function checkFake() { return { trial: 1 }; }\n",
        )
        self.write(
            "tools/dsp/registry.ts", 'registrations.push(["fake", checkFake]);\n'
        )
        self.write(
            "data/dsp-reports.toml",
            '[fake]\ngroup = "core"\nroute = "check"\nbytes = 1\ncounts = { trial = 1 }\n',
        )
        self.write("tools/dsp_transport.py", "# Generic transport change\n")
        self.write("tools/dsp_gain_math_model.py", "# Maintenance edit\n")
        self.write(
            RUNNER,
            """\
from tools.dsp_gain_math_model import check_gain_math as validate_gain
from tools.dsp_transport import check_reports
def check(image):
    validate_gain((work / "gain-math").read_bytes())
    check_reports(expected, {source: (work / source).read_bytes()})
""",
        )
        self.assertEqual(authoring_violations(self.root), [])
        (self.root / "tools/dsp_gain_math_model.py").unlink()
        self.write(RUNNER, "from tools.dsp_transport import check_reports\n")
        self.assertEqual(authoring_violations(self.root), [])

    def test_transition_exceptions_require_reasons_and_match_only_exact_entries(self):
        self.write("tools/dsp_fake_model.py")
        self.write("tools/dsp_other_model.py")
        self.write(
            RUNNER,
            'from tools.dsp_fake_model import check_fake\ndef check(image):\n    return work / "fake-report", work / "other-report"\n',
        )
        reason = "Temporary bridge until the cataloged checker replaces it."
        with (
            patch.dict(
                TRANSITIONAL_MODELS,
                {"tools/dsp_fake_model.py": reason, "tools/dsp_other_model.py": " "},
            ),
            patch.dict(
                TRANSITIONAL_REPORTS, {"fake-report": reason, "other-*": reason}
            ),
        ):
            self.assertEqual(
                authoring_violations(self.root),
                [
                    "New Python DSP model: tools/dsp_other_model.py",
                    f"{RUNNER}: new per-report wiring: other-report",
                ],
            )
