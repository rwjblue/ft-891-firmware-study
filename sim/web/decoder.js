import { computeWhatsNew } from "./build_id.js";
import { WebSerialCatTransport, queryRadioVersionsOverCat } from "./fram_backup.js";
import { patchEvidence } from "./patch_evidence.js";
import { withRadioLock } from "./radio_lock.js";
import {
  catReport, decoderHref, manifestReport, parseVersionInput, parseVersionQuery, recipeLinks, versionCode,
} from "./version_report.js";

const $ = id => document.getElementById(id);
const input = $("decode-input");
const catButton = $("btn-decode-cat");
const baud = $("decode-baud");
const changelog = fetch("./changelog_index.json", { cache: "no-cache" })
  .then(response => response.ok ? response.json() : null).catch(() => null);

function element(tag, text, className = "") {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

// Invalidate file reads, port prompts and changelog work on every transition,
// including browser history traversal. Never put local input in history.state.
let revision = 0;
let draft = false;
function reset({ editing = false, restore = false } = {}) {
  revision++;
  if (!editing) input.value = "";
  $("decode-status").textContent = "";
  $("decode-error").textContent = "";
  $("decode-error").classList.add("hidden");
  $("decode-result").classList.add("hidden");
  for (const id of ["decode-summary", "decode-actions", "decode-whats-new"]) $(id).replaceChildren();
  for (const id of ["decode-lcd-code", "decode-lcd-dsp", "decode-lcd-panel"]) $(id).textContent = "—";
  if (restore) draft = false;
  if (!restore && location.search) {
    history.pushState(null, "", decoderHref());
    draft = true;
  }
  return revision;
}

function showError(error) {
  reset({ editing: true });
  $("decode-error").textContent = error.message;
  $("decode-error").classList.remove("hidden");
}

function group(title, entries, empty) {
  const box = element("section", "", "flash-wn-group");
  box.append(element("h3", title, "flash-sub-tight"));
  if (entries.length) {
    const list = element("ul", "", "flash-wn-list");
    for (const text of entries) list.append(element("li", text));
    box.append(list);
  } else {
    box.append(element("div", empty, "small muted"));
  }
  return box;
}

function showChanges(recipe, manifestMods = []) {
  const root = $("decode-whats-new");
  const observations = [];
  for (const { id, patchSha256 } of manifestMods) {
    const result = patchEvidence(id, patchSha256);
    const note = result.radioNote || result.hardwareWarning;
    if (note) observations.push(`${id} · ${result.statusLabel}: ${note}`);
  }
  if (observations.length) root.append(group("Matching patch files only, not a stack test", observations));
  if (!recipe.date) return;
  root.append(element("h2", "What’s new for me?", "flash-sub-tight"));
  const groups = element("div", "", "flash-whats-new");
  root.append(groups);
  // This container belongs only to this result. A stale fetch can't touch
  // the next report. The catalog comparison works without a generated index.
  function compare(index) {
    const { updatesAfterDate, sameDayUpdates, newMods } = computeWhatsNew({ decoded: recipe, changelogIndex: index });
    groups.replaceChildren(group("Updates to these mods",
      updatesAfterDate.map(e => `${e.date} · ${e.section}: ${e.summary}`),
      index ? "No newer changelog entries for these mods." : "Changelog unavailable."));
    if (sameDayUpdates.length) {
      groups.append(group(`Also on ${recipe.date}`, sameDayUpdates.map(e => `${e.section}: ${e.summary}`)));
    }
    groups.append(group("New catalog mods", newMods.map(m => `${m.shortName} (${m.addedDate})` +
      (m.conflictsWith.length ? ` — conflicts with ${m.conflictsWith.join(", ")}` : "")),
      "No other mods added since this build."));
  }
  compare(null);
  changelog.then(compare);
}

function showReport(report, source, restoring = false) {
  const { decoded, versions = {}, selection, manifestMods } = report;
  const code = versionCode(decoded);
  const href = decoderHref(report);
  const shareable = href !== decoderHref();
  if (restoring || draft) history.replaceState(null, "", href);
  else if (shareable) history.pushState(null, "", href);
  draft = false;
  input.value = code || (versions.main ? `V${versions.main}` : "");
  $("decode-status").textContent = shareable ? `${source} · Copy the address bar to share this version.`
    : manifestMods ? "Local manifest · Not included in the address bar." : "Selection only · This link has no build code or date.";
  $("decode-lcd-code").textContent = decoded?.canonicalCode || input.value || "—";
  if (versions.panel) $("decode-lcd-panel").textContent = `V${versions.panel}`;
  if (versions.dsp) $("decode-lcd-dsp").textContent = `V${versions.dsp}`;
  $("decode-result").classList.remove("hidden");
  const summary = $("decode-summary");
  if (Object.keys(versions).length) {
    summary.append(element("strong", Object.entries(versions).map(([board, label]) =>
      `${board.toUpperCase()} V${label}`).join(" · ")));
  }
  if (!decoded && !selection) {
    summary.append(element("p", "Base versions only. No usable build code. Older patched builds can show the same labels as stock."));
    return;
  }

  const recipe = decoded || { modIds: selection, date: report.date, custom: report.custom };
  const { installedMods } = computeWhatsNew({ decoded: recipe });
  const count = installedMods.length;
  const heading = element("div", "", "flash-section-head");
  heading.append(element("h2", `${count} catalog mod${count === 1 ? "" : "s"}`));
  if (recipe.date) {
    const commit = decoded?.commitSuffix ? ` · Commit +${decoded.commitSuffix}` : "";
    heading.append(element("span", `Built ${recipe.date}${commit}`, "small muted"));
  }
  summary.append(heading);
  const chips = element("div", "", "flash-decode-chips");
  for (const mod of installedMods) chips.append(element("span", mod.shortName || mod.id, "fw-pill"));
  summary.append(chips, element("p", "A recipe doesn’t verify firmware bytes or hardware results. Compare your manifest hashes before rebuilding.", "small muted"));
  if (recipe.custom) summary.append(element("p", "Includes custom patches. Links don’t include those files; supply them separately in Web Flasher."));
  if (recipe.unknownBits?.length) summary.append(element("p", `Unrecognized catalog bits: ${recipe.unknownBits.join(", ")}. This list is incomplete.`));
  const links = recipeLinks(report);
  const actions = $("decode-actions");
  if (links.flash) {
    const flash = element("a", "Review in Web Flasher →", "btn btn-secondary btn-sm");
    flash.href = links.flash;
    actions.append(flash);
    if (links.simulator) {
      const sim = element("a", links.partial ? "Simulate supported mods only →" : "Try in simulator →", "btn btn-ghost btn-sm");
      sim.href = links.simulator;
      actions.append(sim);
    } else {
      actions.append(element("span", "No simulatable mods in this recipe.", "small muted"));
    }
  } else {
    actions.append(element("span", "Can’t transfer this recipe completely. Review the original files.", "small muted"));
  }
  showChanges(recipe, manifestMods);
}

function restore() {
  reset({ restore: true });
  try {
    const report = parseVersionQuery(location.search);
    if (report) showReport(report, "Shared report · No radio connected", true);
    else history.replaceState(null, "", decoderHref());
  } catch (error) {
    history.replaceState(null, "", decoderHref());
    showError(error);
  }
}

input.addEventListener("input", () => reset({ editing: true }));
$("decode-clear").addEventListener("click", () => { reset(); input.focus(); });
$("decode-form").addEventListener("submit", event => {
  event.preventDefault();
  reset({ editing: true });
  try {
    showReport(parseVersionInput(input.value), "Manual entry");
  } catch (error) {
    showError(error);
  }
});

$("btn-decode-manifest").addEventListener("click", () => $("decode-manifest-input").click());
$("decode-manifest-input").addEventListener("change", async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  event.target.value = "";
  const current = reset();
  try {
    const contents = await file.text();
    if (revision === current) showReport(manifestReport(JSON.parse(contents)));
  } catch (error) {
    if (revision === current) showError(error);
  }
});

if (!navigator.serial || !navigator.locks) {
  baud.disabled = true;
  $("cat-instructions").textContent = "Reading a radio requires Web Serial and Web Locks over HTTPS or localhost. Manual entry, links and local manifests work without them.";
} else {
  catButton.disabled = false;
  catButton.addEventListener("click", async () => {
    const current = reset();
    catButton.disabled = baud.disabled = true;
    $("decode-status").textContent = "Waiting for a CAT version reply…";
    try {
      const report = await withRadioLock(async () => {
        if (revision !== current) return;
        const port = await navigator.serial.requestPort();
        if (revision !== current) return;
        const transport = new WebSerialCatTransport(port);
        await transport.open(Number(baud.value));
        try {
          if (revision === current) return catReport(await queryRadioVersionsOverCat(transport, { timeoutMs: 1200 }));
        } finally {
          await transport.close();
        }
      });
      if (revision === current) {
        showReport(report, "Read via CAT · Port closed");
        $("decode-summary").focus();
      }
    } catch (error) {
      if (revision === current) {
        showError(error);
        input.focus();
      }
    } finally {
      catButton.disabled = baud.disabled = false;
    }
  });
}
window.addEventListener("popstate", restore);
window.addEventListener("pagehide", () => { revision++; });
window.addEventListener("pageshow", event => { if (event.persisted) restore(); });
restore();
