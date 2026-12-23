import { appendSupersession } from "./supersession.js";
import { PATCH_BY_ID, canonicalModId, retiredBuildMods } from "./catalog.js";
import { compareRecommended, groupDecoderUpdates, noteText } from "./decoder_changes.js";
import {
  WebSerialCatTransport, findNewerFactoryBoards, formatNewerFactoryWarning,
  queryRadioVersionsOverCat, rememberNewerRadioVersions,
} from "./fram_backup.js";
import { patchEvidence } from "./patch_evidence.js";
import { withRadioLock } from "./radio_lock.js";
import {
  catReport, compareRecipeChangelog, decoderHref, manifestReport, parseVersionInput, parseVersionQuery, recipeLinks, recipeTransferError, versionCode,
} from "./version_report.js";

const $ = id => document.getElementById(id);
const input = $("decode-input");
const catButton = $("btn-decode-cat");
const baud = $("decode-baud");
const changelog = fetch("./changelog_index.json", { cache: "no-cache" })
  .then(response => response.ok ? response.json() : null)
  .then(index => {
    if (index && typeof CustomEvent === "function") {
      globalThis.dispatchEvent?.(new CustomEvent("ft891:changelog-index", { detail: index }));
    }
    return Array.isArray(index?.entries) && index.entries.every(entry =>
      Array.isArray(entry?.mods) && typeof entry.date === "string" && typeof entry.summary === "string" &&
      typeof entry.source === "string") ? index : null;
  })
  .catch(() => null);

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
  $("decode-downgrade-warning").replaceChildren();
  $("decode-downgrade-warning").classList.add("hidden");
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

function noteList(entries, sameDay, byRevision) {
  const list = element("ul", "", "decoder-notes");
  for (const entry of entries) {
    const { summary, source } = noteText(entry);
    const item = element("li", summary);
    const when = byRevision ? `Distribution ${entry.distributionRevision}` : entry.date;
    item.append(" ", element("span", sameDay ? source : `${when} · ${source}`, "small muted"));
    list.append(item);
  }
  return list;
}

function period(title, sameDay) {
  const section = element("section", "", "decoder-period");
  section.append(element("h3", title));
  if (sameDay) {
    section.append(element("p", "Your code doesn’t tell us which changes from that day are included.", "muted"));
  }
  return section;
}

const LAST_FLASHED_STORAGE_KEY = "ft891-last-flashed";

function readLastFlashedReport() {
  try {
    const raw = globalThis.localStorage?.getItem?.(LAST_FLASHED_STORAGE_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    const code = String(saved?.code || "").trim();
    if (code) return parseVersionInput(code);
    if (saved?.versions && typeof saved.versions === "object") {
      const href = decoderHref({ versions: saved.versions });
      const search = href.includes("?") ? href.slice(href.indexOf("?")) : "";
      return search ? parseVersionQuery(search) : null;
    }
    return null;
  } catch {
    return null;
  }
}

function formatVersionDiff({ before, after }) {
  return before === after ? `${after} (rebuilt)` : `${before} → ${after}`;
}

function renderGroupHeading(group) {
  const head = element("div", "", "decoder-group-head");
  head.append(element("h4", group.title));
  if (group.versionChange) {
    head.append(element("span", formatVersionDiff(group.versionChange), "decoder-ver-diff"));
  } else if (group.versionChanges?.length) {
    for (const item of group.versionChanges) {
      head.append(element("span", `${item.shortName} ${formatVersionDiff(item)}`, "decoder-ver-diff"));
    }
  }
  return head;
}

function renderSharedUpdates(sharedUpdates) {
  const details = element("details", "", "decoder-general decoder-shared");
  details.append(element("summary", `Shared framework updates (${sharedUpdates.length})`));
  const list = element("ul", "", "decoder-notes");
  for (const item of sharedUpdates) {
    const li = element("li");
    li.append(element("strong", item.shortName), " ", element("span", formatVersionDiff(item), "decoder-ver-diff"));
    if (item.consumers?.length) {
      li.append(element("p", `Used by ${item.consumers.join(", ")}`, "decoder-group-sub"));
    }
    list.append(li);
  }
  details.append(list);
  return details;
}

function showUpdates(root, status, recipe, index) {
  if (!index) {
    status.textContent = "Changelog unavailable. Reload to try again.";
    return;
  }
  const {
    installedMods, providerConsumers, latestRevision, modVersionChanges, providerVersionChanges,
    updatesAfterDate, sameDayUpdates, updatesAfterRevision,
  } = compareRecipeChangelog({ decoded: recipe, changelogIndex: index });
  const byRevision = recipe.version === 2;
  const laterUpdates = byRevision ? updatesAfterRevision : updatesAfterDate;
  const later = laterUpdates.length;
  const same = sameDayUpdates.length;
  const modDiffCount = Object.keys(modVersionChanges || {}).length;
  const sharedDiffCount = (providerVersionChanges || []).length;

  if (byRevision && !later && !modDiffCount && !sharedDiffCount) {
    const onLatest = Boolean(latestRevision && recipe.revision >= latestRevision);
    status.textContent = onLatest ? "All up to date" : "Installed mods up to date";
    const card = element("div", "", "decoder-uptodate");
    const title = element("h3", onLatest ? "🎉 You’re all up to date!" : "Your installed mods are up to date");
    const body = element(
      "p",
      onLatest
        ? `Your FT-891 build (Distribution ${recipe.revision}) already includes the latest published versions of these mods. As new improvements and fixes ship in future distributions, they’ll appear here — bookmark this URL or check Menu 18-01 anytime before your next flash.`
        : `None of your installed mods from Distribution ${recipe.revision} have changed in Distribution ${latestRevision}.`,
      "small",
    );
    card.append(title, body);
    root.append(card);
    return;
  }
  if (!byRevision && !later && !same) {
    status.textContent = "All up to date";
    const card = element("div", "", "decoder-uptodate");
    const title = element("h3", "🎉 You’re all up to date!");
    const body = element(
      "p",
      `Your FT-891 build (${recipe.date}) already includes the latest changes for these features. As new improvements and fixes land, they’ll appear here compared against your build date — bookmark this URL or check Menu 18-01 anytime before your next flash.`,
      "small",
    );
    card.append(title, body);
    root.append(card);
    return;
  }

  const general = element("details", "", "decoder-general");
  let generalCount = 0;
  let sharedUpdates = [];
  let modGroupCount = 0;

  const periods = byRevision
    ? [[laterUpdates, false]]
    : [[laterUpdates, false], [sameDayUpdates, true]];

  for (const [entries, sameDay] of periods) {
    const title = byRevision ? `After distribution ${recipe.revision}` : sameDay ? `On the build date · ${recipe.date}` : `After ${recipe.date}`;
    const grouped = groupDecoderUpdates(installedMods, entries, {
      providerConsumers,
      modVersionChanges: byRevision && !sameDay ? modVersionChanges : {},
      providerVersionChanges: byRevision && !sameDay ? providerVersionChanges : [],
    });
    if (byRevision && !sameDay) sharedUpdates = grouped.sharedUpdates;
    if (grouped.groups.length) {
      modGroupCount += grouped.groups.length;
      const section = period(title, sameDay);
      for (const group of grouped.groups) {
        section.append(renderGroupHeading(group));
        if (group.consumers.length) {
          section.append(element("p", `Shared by ${group.consumers.join(", ")}`, "decoder-group-sub"));
        }
        if (group.entries.length) {
          section.append(noteList(group.entries, sameDay, byRevision));
        } else if (group.versionChange) {
          const list = element("ul", "", "decoder-notes");
          list.append(element("li", `Updated from ${group.versionChange.before} to ${group.versionChange.after} (maintenance update).`));
          section.append(list);
        }
      }
      root.append(section);
    }
    if (grouped.general.length) {
      const section = period(title, sameDay);
      section.append(noteList(grouped.general, sameDay, byRevision));
      general.append(section);
      generalCount += grouped.general.length;
    }
  }
  if (sharedUpdates.length) {
    root.append(renderSharedUpdates(sharedUpdates));
  }
  if (generalCount) {
    general.prepend(element("summary", `General updates (${generalCount})`));
    root.append(general);
  }

  if (byRevision) {
    const parts = [];
    if (latestRevision && recipe.revision < latestRevision) {
      parts.push(`Distribution ${recipe.revision} → ${latestRevision}`);
    }
    if (modGroupCount) parts.push(`${modGroupCount} mod update${modGroupCount === 1 ? "" : "s"}`);
    if (sharedUpdates.length) parts.push(`${sharedUpdates.length} shared update${sharedUpdates.length === 1 ? "" : "s"}`);
    if (generalCount) parts.push(`${generalCount} general update${generalCount === 1 ? "" : "s"}`);
    status.textContent = parts.join(" · ") || `${later} later update${later === 1 ? "" : "s"}`;
  } else {
    status.textContent = later
      ? `${later} later update${later === 1 ? "" : "s"}` + (same ? ` · ${same} on the build date` : "")
      : `${same} update${same === 1 ? "" : "s"} on the build date. None later.`;
  }
}

function showRecommended(summary, decoded) {
  const diff = compareRecommended(decoded);
  if (!diff) return;
  const box = element("div", "", "flash-wn-group");
  box.id = "decode-recommended";
  if (!diff.added.length && !diff.omitted.length) {
    box.append(element("strong", "Same operator-facing catalog mods as today’s Recommended."));
  } else {
    box.append(element("strong", "This recipe vs. today’s Recommended"));
    for (const [label, names] of [["Adds", diff.added], ["Omits", diff.omitted]]) {
      if (!names.length) continue;
      const line = element("p", "", "flash-sub-tight");
      line.append(element("strong", `${label}: `), names.join(", "));
      box.append(line);
    }
    box.append(element("p", "Operator-facing catalog mods only.", "small muted flash-sub-tight"));
  }
  if (decoded.custom) box.append(element("p", "Custom patches aren’t compared.", "small muted flash-sub-tight"));
  summary.append(box);
}

function showChanges(recipe, { installedMods, newMods }, manifestMods = []) {
  const root = $("decode-whats-new");
  const observations = [];
  for (const { id, version } of manifestMods) {
    const result = patchEvidence(id, version);
    const note = result.radioNote || result.hardwareWarning;
    if (note) observations.push(`${id} · ${result.statusLabel}: ${note}`);
  }
  if (observations.length) {
    const box = element("section", "", "flash-wn-group");
    const list = element("ul", "", "flash-wn-list");
    for (const text of observations) list.append(element("li", text));
    box.append(element("h3", "Patch test notes", "flash-sub-tight"), list);
    root.append(box);
  }
  if (!recipe.date && recipe.version !== 2) return;
  const heading = element("div", "", "flash-section-head decoder-heading");
  const status = element("span", "Loading updates…", "small muted");
  status.setAttribute("role", "status");
  heading.append(element("h2", "What’s new for me?"), status);
  const updates = element("div", "", "decoder-updates");
  root.append(heading, updates);
  // Each result owns its status and list. A late fetch can only update the
  // detached nodes, never the next report or its local manifest evidence.
  changelog.then(index => showUpdates(updates, status, recipe, index));

  // Catalog discovery works even while the index is loading or unavailable.
  if (newMods.length) {
    const section = element("section", "", "decoder-period");
    const list = element("ul", "", "decoder-notes decoder-new-mods");
    section.append(
      element("h3", recipe.version === 2 ? `New mods since distribution ${recipe.revision}` : "Other catalog additions"),
      list,
    );
    for (const mod of newMods) {
      const item = element("li");
      const head = element("div", "", "decoder-new-mod-head");
      const link = element("a", mod.shortName || mod.id, "decoder-mod-link");
      link.href = `./features.html?mod=${encodeURIComponent(mod.id)}`;
      head.append(link);
      if (mod.inRecommended) head.append(element("span", "Recommended", "decoder-rec-pill"));
      if (recipe.version !== 2 && mod.addedDate) {
        const sameDay = mod.addedDate === recipe.date ? " (build date)" : "";
        head.append(element("span", `Added ${mod.addedDate}${sameDay}`, "small muted"));
      }
      item.append(head);
      if (mod.summary) item.append(element("p", mod.summary, "decoder-new-mod-summary"));
      const conflicts = installedMods.filter(m => mod.conflictsWith.includes(canonicalModId(m.id)));
      if (conflicts.length) {
        item.append(element("p", `Conflicts with ${conflicts.map(m => m.shortName).join(", ")}`, "small muted"));
      }
      list.append(item);
    }
    root.append(section);
  }
}

// Keep the footer deep link when normalizing an incoming URL, not on new reports.
function restoreUrl(href) {
  history.replaceState(null, "", href + (location.hash === "#help" ? "#help" : ""));
}

function showReport(report, source, restoring = false, { liveCat = false } = {}) {
  const { decoded, versions = {}, selection, manifestMods } = report;
  const code = versionCode(decoded);
  const href = decoderHref(report);
  const shareable = href !== decoderHref();
  if (restoring) restoreUrl(href);
  else if (draft) history.replaceState(null, "", href);
  else if (shareable) history.pushState(null, "", href);
  draft = false;
  input.value = code || (versions.main ? `V${versions.main}` : "");
  $("decode-status").textContent = shareable ? `${source} · Copy the address bar to share this version.`
    : manifestMods ? "Local manifest · Not included in the address bar." : "Selection only · This link has no build code or date.";
  $("decode-lcd-code").textContent = decoded?.canonicalCode || input.value || "—";
  if (versions.panel) $("decode-lcd-panel").textContent = `V${versions.panel}`;
  if (versions.dsp) $("decode-lcd-dsp").textContent = `V${versions.dsp}`;
  const downgradeWarning = $("decode-downgrade-warning");
  const newerBoards = findNewerFactoryBoards(versions);
  downgradeWarning.replaceChildren();
  if (newerBoards.length) {
    downgradeWarning.append(formatNewerFactoryWarning(newerBoards), " ");
    const link = element("a", "Why board downgrades are blocked ↗");
    link.href = "./recovery.html#do-not-downgrade-newer-factory-dsp-firmware";
    link.target = "_blank";
    link.rel = "noopener";
    downgradeWarning.append(link);
    downgradeWarning.classList.remove("hidden");
    if (liveCat) rememberNewerRadioVersions(versions);
  } else {
    downgradeWarning.classList.add("hidden");
  }
  $("decode-result").classList.remove("hidden");
  const summary = $("decode-summary");
  if (Object.keys(versions).length) {
    summary.append(element("strong", Object.entries(versions).map(([board, label]) =>
      `${board.toUpperCase()} V${label}`).join(" · ")));
  }
  if (!decoded && !selection) {
    summary.append(element("p", "Base versions only. No usable build code. Older patched builds can show the same labels as stock."));
    if (report.vsError) summary.append(element("p", report.vsError));
    return;
  }

  const recipe = decoded || { modIds: selection, date: report.date, custom: report.custom };
  const comparison = compareRecipeChangelog({ decoded: recipe });
  const { installedMods } = comparison;
  const count = installedMods.length;
  const heading = element("div", "", "flash-section-head");
  heading.append(element("h2", `${count} catalog mod${count === 1 ? "" : "s"}`));
  const date = recipe.date || report.date;
  const identity = [recipe.version === 2 ? `Distribution ${recipe.revision}` : "",
    date ? `Built ${date}` : "", decoded?.commitSuffix ? `Commit +${decoded.commitSuffix}` : ""].filter(Boolean);
  if (identity.length) heading.append(element("span", identity.join(" · "), "small muted"));
  summary.append(heading);
  const chips = element("div", "", "flash-decode-chips");
  for (const mod of installedMods) chips.append(element("span", mod.shortName || mod.id, "fw-pill"));
  summary.append(chips, element("p", "A recipe doesn’t verify firmware bytes or hardware results. Compare your manifest hashes before rebuilding.", "small muted"));
  if (recipe.custom) summary.append(element("p", "Includes custom patches. Links don’t include those files; supply them separately in Web Flasher."));
  if (recipe.unknownBits?.length) summary.append(element("p", `Unrecognized catalog bits: ${recipe.unknownBits.join(", ")}. This list is incomplete. Comparison with today’s Recommended is unavailable.`));
  showRecommended(summary, decoded);
  const links = recipeLinks(report);
  for (const mod of installedMods) {
    appendSupersession(summary, mod, links.flash && !recipe.custom ? recipe.modIds : null);
  }
  const actions = $("decode-actions");
  if (links.flash) {
    const flash = element("a", "Review in Web Flasher →", "btn btn-secondary btn-sm");
    flash.href = links.flash;
    actions.append(flash);
    if (links.simulator) {
      const omittedNames = [
        ...(links.omitted || []).map(id => PATCH_BY_ID[id]?.shortName || id),
        ...(recipe.custom ? ["custom patches"] : []),
      ];
      const simLabel = links.partial
        ? `Simulate supported mods only${omittedNames.length ? ` (without ${omittedNames.join(", ")})` : ""} →`
        : "Try in simulator →";
      const sim = element("a", simLabel, "btn btn-ghost btn-sm");
      sim.href = links.simulator;
      actions.append(sim);
    } else {
      actions.append(element("span", "No simulatable mods in this recipe.", "small muted"));
    }
    if (links.manual) {
      const manual = element("a", "Operator Manual →", "btn btn-ghost btn-sm");
      manual.href = links.manual;
      actions.append(manual);
    }
    if (links.manualPdf) {
      const pdf = element("a", "Manual PDF ↗", "btn btn-ghost btn-sm");
      pdf.href = links.manualPdf;
      pdf.target = "_blank";
      pdf.rel = "noopener";
      actions.append(pdf);
    }
  } else {
    const retired = retiredBuildMods(recipe.modIds);
    const transferError = decoded?.version === 2
      ? recipeTransferError(decoded)
      : retired.length
        ? `No longer available: ${retired.map(mod => mod.shortName).join(", ")}. Can’t rebuild this recipe from the current catalog. Review the original files.`
        : "";
    actions.append(element("span", transferError || "Can’t rebuild this recipe from the current catalog. Review the original files.", "small muted"));
  }
  showChanges(recipe, comparison, manifestMods);
}

function restore() {
  reset({ restore: true });
  try {
    const report = parseVersionQuery(location.search);
    if (report) {
      showReport(report, "Shared report · No radio connected", true);
    } else {
      const recent = readLastFlashedReport();
      if (recent) {
        showReport(recent, "Loaded from your last flash in this browser", true);
      } else {
        restoreUrl(decoderHref());
      }
    }
  } catch (error) {
    restoreUrl(decoderHref());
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
        showReport(report, "Read via CAT · Port closed", false, { liveCat: true });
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
