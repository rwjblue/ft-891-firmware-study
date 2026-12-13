// Test records, not download pins. Changing a catalog source must not carry
// over a result, even when the ID, version and build-code bit stay the same.
// docs/bench-2026-12-12.md: observation = exact file in the MAIN trial.
// report = behavior in the later paired trial, *not* a file-level result.
// Only display a report alongside a reviewed catalog entry. Never copy its
// status to the manifest or infer a file match from a recipe code.
const TESTED = [
  {
    id: "key-bus",
    sha256: "fd7bb1a4a6a37c45da12d8768e08f1c485ecd70d87763c18ca46b0c248414d71",
    status: "cpu",
    report: "All three Shift shortcuts worked. Key timing wasn’t measured.",
  },
  {
    id: "menu-favorites",
    sha256: "bd16bef6ac0d34edc7811b52244eceb018cb5a0b49e2e72b3953a9365f523a98",
    status: "cpu",
    report: "Direct HF power and SSB BFO edits worked. The four power settings added in 0.5 weren’t tested.",
  },
  {
    id: "dual-tx-meter",
    sha256: "c26f9c1bef8e71dfff993b7b6d104a7c0a1a85fc8db01cc75b0f4dcce976ded7",
    status: "cpu",
    report: "Both meters worked on transmit. Accuracy and RF output weren’t measured.",
  },
  {
    id: "band-filters",
    sha256: "057fd662e90eb6326e093ca67d54d000216fa7c391e80791fb093dd540141da2",
    status: "cpu",
    report: "CW showed 300 Hz again after switching to SSB and back. Audio wasn’t checked.",
  },
  {
    id: "softkey-pages",
    sha256: "9c0e1260a1ae398b61eec5c75829831c9c96ef7e04d62c257ccb18cca5eeacb5",
    status: "cpu",
    report: "A plain P1 key took a menu assignment. P2 A and Shift A both worked. P2 survived restart.",
  },
  {
    id: "bandupdown",
    sha256: "6bb37a85a868e4bf6236e324de492b3e61719b1eb5426984f628e36ba7198aec",
    status: "cpu",
    report: "Quick band changes worked and holding BAND opened MODE SELECT again.",
  },
  {
    id: "voltmeter",
    sha256: "a00d6ea01db681387289392b431cc6f679bbafa2241b7311e92fbb76ce388929",
    status: "bench",
    observation: "Only MAIN installed in this trial; no meter test.",
    report: "The display agreed with the supply meter by eye. Not a calibration.",
  },
  {
    id: "quickdial_fine",
    sha256: "e29da754790473c44126552c91286f0bf3e726559fe42365145a6ba690ed565a",
    report: "Menu 14-01 offered 1, 5, 10, 50, 100 and 500 kHz. Tuning increments weren’t checked.",
    status: "cpu",
  },
  {
    id: "bandupdown",
    sha256: "885aa0c5d85bdda130f842b534086fd4beeba5ac8dc196208de72bd54629a8f5",
    status: "issue",
    label: "Known issue",
    observation: "Quick stepping worked, but a two-second BAND hold stepped up on release instead of opening MODE SELECT (#73).",
  },
  {
    id: "ifshift_preserve",
    sha256: "5e6d9d05387e912052522401e7650a08fc1a7ab97d21f1b409bc7a21c2739038",
    status: "bench",
  },
  {
    id: "waitdefer",
    sha256: "1835c905c03ccffafa8534213609c6b4baba6cf53feeae549c3e2e9adbce0777",
    status: "cpu",
  },
  {
    id: "modekeys",
    sha256: "9022dd356db94a89a3f5262aec332da8c115b346105c98ff1df569bb739f426a",
    status: "bench",
  },
  {
    id: "key-bus",
    sha256: "a2835f34e5a8e35e44fe95a21e16d8955b5ce9955da316858a47cead4e3602f6",
    status: "partial",
    observation: "Holding F showed Shift preview and shortcuts worked. Timing and full key matrix not checked.",
  },
  {
    id: "menu-favorites",
    sha256: "81b768a37b8ce272df4831260f8e1cfc7ecd9527a3a1a5034451400c577acdb8",
    status: "cpu",
  },
  {
    id: "menu-favorites",
    sha256: "0ea07b82dd8f23f90e369557e2adea2c699315eaa2c3660cb5965861b005c977",
    status: "cpu",
  },
  {
    id: "menu-favorites",
    sha256: "150d3851c9e6c37866bc3a84c4565203e133d218eefe8db622f2822a375127e8",
    status: "cpu",
  },
  {
    id: "menu-favorites",
    sha256: "8b090ed69976956dc634068aa0728ff8d0b15e383176c5849ce05b22822d6dff",
    status: "partial",
    observation: "One numbered favorite assigned and recalled to the highlighted row. Push MULTI to edit. Other slots and persistence not checked.",
  },
  {
    id: "idle-multi",
    sha256: "223b4bd434d7225c84cd39fc4f16ac1a6037e77f16b9b918a03b7f2dc2a4ebe1",
    status: "cpu",
  },
  {
    id: "idle-multi",
    sha256: "5e7769b3221f543052f593abd91840af188fb36dd477c065def1c2004c151632",
    status: "issue",
    label: "Suspected issue",
    observation: "F + turn beeped and dismissed the preview. Plain MULTI had no visible effect after an attempted WDH binding. Focus, WIDTH enable and value changes unknown (#70).",
  },
  {
    id: "dual-tx-meter",
    sha256: "b2491b803a1636cd72db757fc6860ee97c1d9fe76c15c78e83680c6afdbe7164",
    status: "cpu",
    observation: "MAIN only; no PANEL or transmit test.",
  },
  {
    id: "band-filters",
    sha256: "ba90458a75b6f377815e90c12e6038431c5a243ab106663884dc663ca963e53f",
    status: "partial",
    observation: "CW on 20 m and 40 m recalled separate DNR and WIDTH settings across band changes and restart. No audio or mode-change test.",
  },
  {
    id: "softkey-pages",
    sha256: "78b516080d174223b41e12356a82d6f18308064cff4fff243967acae028db68d",
    status: "cpu",
  },
  {
    id: "softkey-pages",
    sha256: "c760dbd955f89ff3973770a1cd909192dd0c899225fa399b28570f92bb023765",
    status: "cpu",
  },
  {
    id: "softkey-pages",
    sha256: "7e9b167fc18bc4ff858590c82f69c3685487a8de03173767ca1a723af88d3f10",
    status: "partial",
    observation: "F + CLAR changed pages and A/B/C labels despite a confusing double beep. No rebind or persistence test.",
  },
  {
    id: "profiles",
    sha256: "209abd84665ba8c71029cb2de1fefc58c69e191aeeac36eb431dc383605e787f",
    status: "cpu",
  },
  {
    id: "data-wide-default",
    sha256: "cc31a1bc1333764c45a2356549e58912b9266f42e7fec732473e905b5bef639d",
    status: "cpu",
    observation: "Installed but DATA width not exercised.",
  },
  {
    id: "quick-tune",
    sha256: "f751de0d594212f2d48d57eb24db52f2bb9650a31dc404dc5d5ff025818f369b",
    status: "cpu",
  },
  {
    id: "atas-tune",
    sha256: "8e761983271f700e3b5455f5d60265830415984c66e5806da60ab964f7cb6721",
    status: "cpu",
  },
];

const LABELS = {
  bench: "Radio tested upstream",
  partial: "Partial radio test",
  cpu: "Simulator tested",
  untested: "Untested",
};

export function patchEvidence(id, sha256) {
  return fileEvidence(record(id, sha256));
}

function record(id, sha256) {
  return TESTED.find((entry) => entry.id === id && entry.sha256 === sha256);
}

// Catalog and operator guides can describe a related radio test. Keep the
// independently verified upstream voltmeter result and all safety warnings.
export function operatorEvidence(id, sha256) {
  const result = record(id, sha256);
  const evidence = fileEvidence(result);
  if (!result?.report) return evidence;
  if (evidence.status === "cpu") {
    evidence.status = "reported";
    evidence.statusLabel = "Radio report";
  }
  evidence.radioNote = `0CC-000QC7 (files unconfirmed): ${result.report}`;
  return evidence;
}

function fileEvidence(result) {
  if (!result) {
    return { status: "untested", statusLabel: LABELS.untested };
  }
  const { status, observation } = result;
  const evidence = { status, statusLabel: result.label || LABELS[status] };
  if (observation) {
    const text = `MAIN 0CC-000QW3 · ${result.sha256.slice(0, 8)}…: ${observation}`;
    if (status === "issue") evidence.hardwareWarning = text;
    else evidence.radioNote = text;
  }
  return evidence;
}
