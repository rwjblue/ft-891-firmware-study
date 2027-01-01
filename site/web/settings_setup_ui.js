// Shared Quick Setup UI renderer and pre-flash settings peek helpers.
// Used by both flash.html (Pre-Flash Peek + Unified Step 4) and presets.html (Top Quick Setup Card).
// Pure DOM construction — zero innerHTML.
import { MENU_BUS_ITEMS } from "./menu_bus_data.js";
import { formatMenuValue, menuBusDefaultValue, menuBusItem } from "./preset_menu_values.js";
import { RECOMMENDED_SETTINGS_PROFILE, resolveSettingsProfile } from "./preset_profiles.js";
import { applyFkBundle } from "./upgrade_rules.js";

export { applyFkBundle };

/**
 * Pure helper summarizing firmware defaults vs. post-flash 1-click CAT setup
 * items for a mod selection + settingsProfile (used for flash.html pre-flash peek).
 * @param {Iterable<string>} selectedIds
 * @param {unknown} [settingsProfile]
 */
export function summarizePresetSettingsPeek(selectedIds, settingsProfile = RECOMMENDED_SETTINGS_PROFILE) {
  const mods = new Set(selectedIds || []);
  const profile = resolveSettingsProfile(settingsProfile);

  const recommended = [];
  const optional = [];
  const ruleMenus = new Set();

  if (profile) {
    for (const rule of profile.menuRules) {
      if (!mods.has(rule.modId)) continue;
      if (rule.whenMigratingFromMod) continue; // Only applies to migrations from a prior mod
      if (ruleMenus.has(rule.menu)) continue;
      ruleMenus.add(rule.menu);
      const bus = menuBusItem(rule.menu);
      const shortName = bus ? `${rule.menu} ${bus.title}` : rule.menu === "14-01"
        ? "14-01 QUICK DIAL"
        : rule.menu === "11-07"
          ? "11-07 SSB BFO"
          : rule.menu === "14-02"
            ? "14-02 SSB DIAL"
            : rule.menu === "14-05"
              ? "14-05 CW/DATA DIAL"
              : `Menu ${rule.menu}`;
      const entry = Object.freeze({
        id: rule.id,
        menu: rule.menu,
        label: shortName,
        targetValue: formatMenuValue(rule.menu, rule.targetValue, mods),
        detail: rule.detail,
      });
      if (rule.kind === "migration") recommended.push(entry);
      else optional.push(entry);
    }
  }

  const firmwareDefaults = [];
  for (const item of MENU_BUS_ITEMS) {
    if (item.readOnly || item.kind === "callback") continue;
    if (!mods.has(item.modId) || ruleMenus.has(item.menu)) continue;
    const defVal = menuBusDefaultValue(item.menu);
    if (defVal === undefined || defVal === "OFF" || defVal === "FIXED") continue;
    firmwareDefaults.push(Object.freeze({
      menu: item.menu,
      label: `${item.menu} ${item.title}`,
      value: formatMenuValue(item.menu, defVal, mods),
    }));
  }
  if (mods.has("softkey-pages")) {
    firmwareDefaults.push(Object.freeze({
      menu: "",
      label: "Hybrid Soft Keys",
      value: "Tap A/B/C · Per-mode Page 1 + Page 2 (F+CLAR)",
    }));
  }
  if (mods.has("menu-favorites")) {
    firmwareDefaults.push(Object.freeze({
      menu: "",
      label: "Hold [F] Favorites",
      value: "Hold F + A/B/C · DNR / IPO / WDH",
    }));
  }

  return Object.freeze({
    firmwareDefaults: Object.freeze(firmwareDefaults),
    recommended: Object.freeze(recommended),
    optional: Object.freeze(optional),
    totalSetupCount: recommended.length + optional.length,
  });
}

/**
 * Render the read-only pre-flash settings peek inside `<details id="preset-settings-peek">`.
 * @param {HTMLElement | null} summaryEl
 * @param {HTMLElement | null} bodyEl
 * @param {ReturnType<typeof summarizePresetSettingsPeek>} summary
 */
export function renderPresetSettingsPeek(summaryEl, bodyEl, summary) {
  if (!summaryEl || !bodyEl) return;
  const parts = [];
  if (summary.recommended.length) parts.push(`${summary.recommended.length} recommended`);
  if (summary.optional.length) parts.push(`${summary.optional.length} optional`);
  summaryEl.textContent = parts.length
    ? `Preview included settings (${parts.join(" · ")})`
    : `Preview included firmware defaults (${summary.firmwareDefaults.length})`;

  bodyEl.replaceChildren();

  if (summary.firmwareDefaults.length) {
    const fwHead = document.createElement("div");
    fwHead.className = "flash-peek-heading";
    fwHead.textContent = "Applied automatically by firmware defaults:";
    const fwList = document.createElement("ul");
    fwList.className = "flash-peek-list small";
    const li = document.createElement("li");
    li.textContent = summary.firmwareDefaults
      .map(d => `${d.label}: ${d.value}`)
      .join(" · ");
    fwList.appendChild(li);
    bodyEl.append(fwHead, fwList);
  }

  if (summary.recommended.length || summary.optional.length) {
    const catHead = document.createElement("div");
    catHead.className = "flash-peek-heading";
    catHead.textContent = "Offered in 1-click setup after flashing (Step 4 over USB CAT):";
    const catList = document.createElement("ul");
    catList.className = "flash-peek-list small";
    if (summary.recommended.length) {
      const li = document.createElement("li");
      const strong = document.createElement("strong");
      strong.textContent = "Recommended: ";
      li.append(
        strong,
        summary.recommended.map(r => `${r.label} → ${r.targetValue}`).join(" · "),
      );
      catList.appendChild(li);
    }
    if (summary.optional.length) {
      const li = document.createElement("li");
      const strong = document.createElement("strong");
      strong.textContent = "Optional: ";
      li.append(
        strong,
        summary.optional.map(o => `${o.label} (${o.targetValue})`).join(" · "),
      );
      catList.appendChild(li);
    }
    bodyEl.append(catHead, catList);
  }

  const note = document.createElement("p");
  note.className = "small muted flash-peek-note";
  note.textContent =
    "You’ll review and pick exact checkboxes after flashing — nothing changes unless you click Apply, and your customized radio settings are never overwritten.";
  bodyEl.appendChild(note);
}

/**
 * Compute adaptive heading text for Step 4 (flash.html) or Quick Setup (presets.html).
 * @param {"fresh" | "upgrade" | "unknown"} mode
 * @param {string} [presetName]
 * @param {"flash" | "presets"} [context]
 */
export function describeQuickSetupHeading(mode, presetName = "Recommended", context = "flash") {
  const label = presetName || "Recommended";
  if (context === "presets") {
    return `Preset Quick Setup · ${label}`;
  }
  if (mode === "fresh") {
    return `Step 4 · Finish Setup: ${label} Quick Setup`;
  }
  if (mode === "upgrade") {
    return "Step 4 · Verify Upgrade & Review What’s New";
  }
  return `Step 4 · Verify Build & ${label} Quick Setup`;
}

function makeEl(tag, className = "", text = "") {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

/**
 * Shared interactive Quick Setup checklist renderer used by both `flash.html`
 * Step 4 (`#result-upgrade-plan`) and `presets.html` (`#upgrade-handoff-banner`).
 * @param {HTMLElement} container
 * @param {{
 *   plan: ReturnType<import("./upgrade_rules.js").planSettingsUpgrade>,
 *   selectedMenus: Set<string>,
 *   selectedBundles?: Set<string>,
 *   selectedOverrides?: Set<string>,
 *   menuStatuses?: Record<string, string>,
 *   bundleStatuses?: Record<string, string>,
 *   disabled?: boolean,
 *   context?: "flash" | "presets",
 *   presetId?: string,
 *   canStageInEditor?: boolean,
 *   onToggleMenu: (menuId: string, checked: boolean) => void,
 *   onToggleBundle?: (bundleKey: string, checked: boolean) => void,
 *   onToggleOverride?: (menuId: string, checked: boolean) => void,
 *   onNavigatePresets?: () => void,
 *   onStageBundleInEditor?: (bundleKey: string) => void,
 * }} options
 */
export function renderSettingsSetupPlan(
  container,
  {
    plan,
    selectedMenus,
    selectedBundles = new Set(),
    selectedOverrides = new Set(),
    menuStatuses = {},
    bundleStatuses = {},
    disabled = false,
    context = "flash",
    presetId = "recommended",
    canStageInEditor = false,
    onToggleMenu,
    onToggleBundle,
    onToggleOverride,
    onNavigatePresets,
    onStageBundleInEditor,
  },
) {
  container.replaceChildren();
  if (!plan) return;

  const isUpgrade = plan.mode === "upgrade";
  const keptAsIs = plan.keptAsIs || plan.preserved || [];
  const recommended = plan.recommended || [];
  const optional = plan.optional || [];
  const buttonBundles = plan.buttonBundles || [];
  const alreadyActive = plan.alreadyActive || [];
  const inlineKeys = new Set(buttonBundles.map(b => b.handoffKey));
  const fallbackHandoffs = (plan.presetHandoffs || []).filter(h => !inlineKeys.has(h.handoffKey));

  const renderKeptGroup = () => {
    if (!keptAsIs.length) return null;
    const group = makeEl("div", "flash-upgrade-group setup-group-kept");
    group.dataset.setupGroup = "kept";
    group.appendChild(
      makeEl(
        "h5",
        "",
        isUpgrade || keptAsIs.some(k => k.kind === "menu")
          ? "Kept as-is (customized on your radio)"
          : "Preserved automatically",
      ),
    );
    const list = makeEl("ul", "flash-upgrade-list");
    const hasMenuBusKept = keptAsIs.some(item => item.kind === "menu" && item.menu?.startsWith("19-"));
    const overridable = keptAsIs.filter(
      item => item.kind === "menu" && (item.canResetAcceptDefault || (item.overrideTarget !== undefined && item.overrideTarget !== item.currentValue)),
    );

    for (const item of keptAsIs) {
      const li = makeEl("li");
      const status = item.menu ? (menuStatuses[item.menu] || "") : "";
      const strong = makeEl(
        "strong",
        "",
        item.kind === "menu" && item.formattedCurrent
          ? `✓ ${item.title.replace(/ preserved$/, "")}: ${item.formattedCurrent}`
          : `✓ ${item.title}`,
      );
      if (status === "Verified") {
        const pill = makeEl("span", "fw-pill ok setup-inline-pill", "Reset to default ✓");
        strong.append(" ", pill);
      }
      const detail = makeEl("div", "small muted", item.detail);
      li.append(strong, detail);
      list.appendChild(li);
    }
    group.appendChild(list);

    if (hasMenuBusKept) {
      const tip = makeEl(
        "p",
        "small muted setup-clar-tip",
        "Tip: Press [CLAR] on any Menu 19-xx row on the radio anytime to follow firmware defaults again.",
      );
      group.appendChild(tip);
    }

    if (overridable.length && onToggleOverride) {
      const details = makeEl("details", "setup-override-disclosure");
      const summary = makeEl(
        "summary",
        "small",
        "Override and reset a customized setting to default… (opt-in)",
      );
      const overrideList = makeEl("ul", "flash-upgrade-list setup-override-list");
      for (const item of overridable) {
        const li = makeEl("li", "flash-upgrade-item");
        const status = menuStatuses[item.menu] || "";
        const label = makeEl("label", "flash-upgrade-check");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.autocomplete = "off";
        box.dataset.setupOverride = item.menu;
        box.checked = selectedOverrides.has(item.menu);
        box.disabled = disabled || status === "Verified";
        box.addEventListener("change", () => onToggleOverride(item.menu, box.checked));
        const copy = makeEl("div");
        const title = makeEl("strong", "", `Reset ${item.title.replace(/ preserved$/, "")} to default`);
        const detailText = item.canResetAcceptDefault
          ? `Restores ${item.formattedOverrideTarget || item.formattedDefault} and re-enables Following default (EX1900R).`
          : `Restores ${item.formattedOverrideTarget || item.formattedDefault}.`;
        copy.append(title, makeEl("div", "small muted", detailText));
        label.append(box, copy);

        const right = makeEl(
          "div",
          "flash-upgrade-delta mono",
          status === "Verified"
            ? `✓ ${item.formattedOverrideTarget || item.formattedDefault}`
            : `${item.formattedCurrent} → ${item.formattedOverrideTarget || item.formattedDefault}`,
        );
        li.append(label, right);
        overrideList.appendChild(li);
      }
      details.append(summary, overrideList);
      group.appendChild(details);
    }

    return group;
  };

  const renderMenuItem = (item) => {
    const li = makeEl("li", "flash-upgrade-item");
    const status = menuStatuses[item.menu] || "";
    const label = makeEl("label", "flash-upgrade-check");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.autocomplete = "off";
    box.dataset.setupMenu = item.menu;
    box.checked = selectedMenus.has(item.menu);
    box.disabled = disabled || status === "Verified";
    box.addEventListener("change", () => onToggleMenu(item.menu, box.checked));
    const copy = makeEl("div");
    copy.append(makeEl("strong", "", item.title), makeEl("div", "small muted", item.detail));
    label.append(box, copy);

    const right = makeEl(
      "div",
      "flash-upgrade-delta mono",
      status === "Verified"
        ? `✓ ${item.targetValue}`
        : `${item.currentValue} → ${item.targetValue}`,
    );
    if (status && status !== "Verified") {
      right.append(makeEl("span", "fw-pill", status));
    }
    li.append(label, right);
    return li;
  };

  const renderBundleItem = (bundle) => {
    const li = makeEl("li", "flash-upgrade-item setup-bundle-item");
    const status = bundleStatuses[bundle.id] || "";
    const body = makeEl("div", "setup-bundle-main");

    const topRow = makeEl("div", "setup-bundle-row");
    const label = makeEl("label", "flash-upgrade-check");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.autocomplete = "off";
    box.dataset.setupBundle = bundle.id;
    box.checked = selectedBundles.has(bundle.id);
    box.disabled = disabled || status === "Verified" || !onToggleBundle;
    box.addEventListener("change", () => onToggleBundle?.(bundle.id, box.checked));

    const copy = makeEl("div");
    copy.append(
      makeEl("strong", "", bundle.title),
      makeEl("div", "small muted", bundle.summary || bundle.detail),
    );
    label.append(box, copy);

    const right = makeEl(
      "div",
      "flash-upgrade-delta mono",
      status === "Verified"
        ? `✓ ${bundle.changes.length} slots verified`
        : `${bundle.changes.length} ${bundle.changes.length === 1 ? "slot" : "slots"}`,
    );
    if (status && status !== "Verified") {
      right.append(makeEl("span", "fw-pill", status));
    }
    topRow.append(label, right);
    body.appendChild(topRow);

    const metaRow = makeEl("div", "setup-bundle-meta small");
    const preview = makeEl("details", "setup-bundle-preview");
    preview.appendChild(
      makeEl(
        "summary",
        "small",
        `Preview ${bundle.changes.length} slot ${bundle.changes.length === 1 ? "change" : "changes"}`,
      ),
    );
    const diffList = makeEl("ul", "setup-slot-diff-list mono small");
    for (const ch of bundle.changes) {
      diffList.appendChild(
        makeEl("li", "", `${ch.label}: ${ch.currentLabel} → ${ch.targetLabel}`),
      );
    }
    preview.appendChild(diffList);
    metaRow.appendChild(preview);

    if (context === "flash") {
      const link = makeEl("a", "small setup-bundle-link", "Or customize in Presets →");
      link.href = bundle.href;
      link.addEventListener("click", () => onNavigatePresets?.());
      metaRow.appendChild(link);
    } else if (canStageInEditor && onStageBundleInEditor) {
      const stageBtn = makeEl("button", "btn btn-ghost btn-sm", "Customize in button editor");
      stageBtn.type = "button";
      stageBtn.disabled = disabled;
      stageBtn.addEventListener("click", () => onStageBundleInEditor(bundle.handoffKey));
      metaRow.appendChild(stageBtn);
    }

    body.appendChild(metaRow);
    li.appendChild(body);
    return li;
  };

  const renderRecommendedGroup = () => {
    if (!recommended.length) return null;
    const group = makeEl("div", "flash-upgrade-group setup-group-recommended");
    group.dataset.setupGroup = "recommended";
    group.appendChild(
      makeEl(
        "h5",
        "",
        isUpgrade
          ? "Migrations & new defaults (pre-checked)"
          : "Recommended defaults (pre-checked)",
      ),
    );
    const list = makeEl("ul", "flash-upgrade-list");
    for (const item of recommended) list.appendChild(renderMenuItem(item));
    group.appendChild(list);
    return group;
  };

  const renderOptionalGroup = () => {
    if (!optional.length && !buttonBundles.length) return null;
    const group = makeEl("div", "flash-upgrade-group setup-group-optional");
    group.dataset.setupGroup = "optional";
    group.appendChild(
      makeEl(
        "h5",
        "",
        isUpgrade
          ? "New optional features & layouts (unchecked)"
          : "Optional preferences to turn on (unchecked — pick any you want)",
      ),
    );
    const list = makeEl("ul", "flash-upgrade-list");
    for (const bundle of buttonBundles) list.appendChild(renderBundleItem(bundle));
    for (const item of optional) list.appendChild(renderMenuItem(item));
    group.appendChild(list);
    return group;
  };

  const renderFallbackHandoffs = () => {
    if (!fallbackHandoffs.length) return null;
    const group = makeEl("div", "flash-upgrade-group setup-group-handoffs");
    group.dataset.setupGroup = "handoffs";
    group.appendChild(makeEl("h5", "", "Customize button layout"));
    const list = makeEl("ul", "flash-upgrade-list");
    for (const item of fallbackHandoffs) {
      const li = makeEl("li", "flash-upgrade-handoff-card");
      const copy = makeEl("div", "flash-upgrade-handoff-copy");
      copy.append(makeEl("strong", "", item.title), makeEl("div", "small muted", item.detail));
      if (context === "flash") {
        const link = makeEl("a", "btn btn-secondary btn-sm", item.ctaLabel);
        link.href = item.href;
        link.addEventListener("click", () => onNavigatePresets?.());
        li.append(copy, link);
      } else if (canStageInEditor && onStageBundleInEditor) {
        const btn = makeEl("button", "btn btn-secondary btn-sm", `Preview ${item.title}`);
        btn.type = "button";
        btn.disabled = disabled;
        btn.addEventListener("click", () => onStageBundleInEditor(item.handoffKey));
        li.append(copy, btn);
      } else {
        li.append(copy);
      }
      list.appendChild(li);
    }
    group.appendChild(list);
    return group;
  };

  const renderAlreadyActive = () => {
    if (!alreadyActive.length) return null;
    const details = makeEl("details", "setup-already-active");
    const previewNames = alreadyActive
      .slice(0, 3)
      .map(item => `${item.label.replace(/^19-\d+\s+/, "")} ${item.value}`)
      .join(", ");
    const ellipsis = alreadyActive.length > 3 ? ", …" : "";
    details.appendChild(
      makeEl(
        "summary",
        "small muted",
        `✓ ${alreadyActive.length} firmware ${alreadyActive.length === 1 ? "default" : "defaults"} already active on your radio (${previewNames}${ellipsis})`,
      ),
    );
    const list = makeEl("ul", "setup-already-active-list small muted");
    for (const item of alreadyActive) {
      list.appendChild(makeEl("li", "", `${item.label}: ${item.value}`));
    }
    details.appendChild(list);
    return details;
  };

  // Section order adapts cleanly: Upgrades (or unknown with customized items) lead with Kept as-is;
  // Fresh installs lead with Recommended defaults -> Optional.
  const leadWithKept = isUpgrade || (plan.mode === "unknown" && keptAsIs.some(k => k.kind === "menu"));
  const sections = leadWithKept
    ? [renderKeptGroup(), renderRecommendedGroup(), renderOptionalGroup(), renderFallbackHandoffs(), renderAlreadyActive()]
    : [renderRecommendedGroup(), renderOptionalGroup(), renderFallbackHandoffs(), renderKeptGroup(), renderAlreadyActive()];

  for (const section of sections) {
    if (section) container.appendChild(section);
  }

  if (context === "flash") {
    const footer = makeEl("p", "small muted setup-presets-footer");
    footer.append("Want custom plain tap [A]/[B]/[C] (Page 1 / Page 2) or Shift Hold [F]+A/B/C favorites? ");
    const link = makeEl("a", "", "Open Shortcuts & Settings (Presets) →");
    link.href = presetId && presetId !== "custom"
      ? `./presets.html?preset=${encodeURIComponent(presetId)}`
      : "./presets.html";
    link.addEventListener("click", () => onNavigatePresets?.());
    footer.appendChild(link);
    container.appendChild(footer);
  }
}
