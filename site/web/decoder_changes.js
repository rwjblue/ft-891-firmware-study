import { GRID_PROVIDERS, PATCH_CATALOG, RECOMMENDED_PATCH_IDS, RETIRED_BUILD_MODS, canonicalModId, isPlumbingPatch } from "./catalog.js";

const PROVIDER_DISPLAY_NAMES = {
  "function-pages": "MODS Grid",
  "lifecycle-bus": "Lifecycle Bus",
};

export function providerDisplayName(id) {
  if (PROVIDER_DISPLAY_NAMES[id]) return PROVIDER_DISPLAY_NAMES[id];
  const meta = GRID_PROVIDERS.find(p => p.id === id);
  return meta?.shortName || id;
}

// Compare the decoded set, not the historical preset used to encode it.
export function compareRecommended(decoded) {
  if (!decoded || decoded.unknownBits.length) return null;
  const mods = [...PATCH_CATALOG, ...RETIRED_BUILD_MODS];
  const choices = mods.filter(mod => !isPlumbingPatch(mod)).map(mod => mod.id);
  // For v2 the snapshot says which IDs were independent, even if they no longer exist here.
  const recipe = new Set(decoded.version === 2
    ? decoded.choiceIds.map(canonicalModId)
    : choices.filter(id => decoded.modIds.includes(id)));
  const recommended = new Set(choices.filter(id => RECOMMENDED_PATCH_IDS.includes(id)));
  const ordered = [...new Set([...choices, ...recipe])];
  const onlyIn = (a, b) => ordered.filter(id => a.has(id) && !b.has(id))
    .map(id => mods.find(mod => mod.id === id)?.shortName ?? id);
  return { added: onlyIn(recipe, recommended), omitted: onlyIn(recommended, recipe) };
}

// computeWhatsNew has already selected these entries for one date or revision range.
// Seed single-mod groups in recipe order, then append shared groups. The
// audience determines the heading, never whether to drop a second note.
export function groupUpdates(installedMods, entries, providerConsumers) {
  const groups = new Map(installedMods.map(mod => [mod.id, { title: mod.shortName, entries: [] }]));
  const general = [];
  for (const entry of entries) {
    if (entry.mods.includes("*")) {
      general.push(entry);
      continue;
    }
    const audience = entry.mods.map(canonicalModId);
    const matches = installedMods.filter(mod =>
      audience.includes(canonicalModId(mod.id)) || entry.mods.some(tag => providerConsumers?.get(tag)?.has(mod.id)));
    const key = matches.map(mod => mod.id).join(",");
    if (!groups.has(key)) {
      groups.set(key, { title: matches.map(mod => mod.shortName).join(" + "), entries: [] });
    }
    groups.get(key).entries.push(entry);
  }
  return { groups: [...groups.values()].filter(group => group.entries.length), general };
}

/**
 * Group updates for the My Firmware decoder view:
 * - Direct catalog mod notes stay grouped by catalog mod (with versionChange pills when known)
 * - Provider-only notes (e.g. function-pages / display-bus) render under the provider's name
 *   with a "Shared by ..." subtitle instead of concatenating every consumer into one heading
 * - Installed catalog mods whose version changed with no separate operator note appear as
 *   concise version-bump entries
 * - Shared providers whose version changed with no operator note return in `sharedUpdates`
 *   so the UI can keep internal plumbing neatly collapsed
 */
export function groupDecoderUpdates(
  installedMods,
  entries,
  { providerConsumers, modVersionChanges = {}, providerVersionChanges = [] } = {},
) {
  const groups = new Map(installedMods.map(mod => [mod.id, {
    id: mod.id,
    title: mod.shortName || mod.id,
    memberIds: [mod.id],
    versionChange: modVersionChanges[mod.id] || null,
    versionChanges: [],
    consumers: [],
    entries: [],
  }]));
  const providerGroups = new Map();
  const general = [];
  const coveredModIds = new Set();
  const coveredProviderIds = new Set();
  const modNameById = new Map(installedMods.map(mod => [mod.id, mod.shortName || mod.id]));
  const providerVersionById = new Map(providerVersionChanges.map(pv => [pv.id, pv]));

  for (const entry of entries) {
    if (entry.mods.includes("*")) {
      general.push(entry);
      continue;
    }
    const audience = entry.mods.map(canonicalModId);
    const directMatches = installedMods.filter(mod => audience.includes(canonicalModId(mod.id)));
    if (directMatches.length) {
      for (const mod of directMatches) coveredModIds.add(mod.id);
      const key = directMatches.map(mod => mod.id).join(",");
      if (!groups.has(key)) {
        groups.set(key, {
          id: key,
          title: directMatches.map(mod => mod.shortName || mod.id).join(" + "),
          memberIds: directMatches.map(mod => mod.id),
          versionChange: null,
          versionChanges: [],
          consumers: [],
          entries: [],
        });
      }
      groups.get(key).entries.push(entry);
      continue;
    }
    const matchedProviders = entry.mods.filter(tag => providerConsumers?.has(tag));
    if (matchedProviders.length) {
      for (const pid of matchedProviders) coveredProviderIds.add(pid);
      const key = `provider:${matchedProviders.join(",")}`;
      if (!providerGroups.has(key)) {
        const consumerIds = new Set();
        for (const pid of matchedProviders) {
          for (const cid of providerConsumers.get(pid) || []) consumerIds.add(cid);
        }
        const single = matchedProviders.length === 1 ? providerVersionById.get(matchedProviders[0]) : null;
        providerGroups.set(key, {
          id: key,
          title: matchedProviders.map(providerDisplayName).join(" + "),
          memberIds: [...matchedProviders],
          versionChange: single ? { before: single.before, after: single.after } : null,
          versionChanges: [],
          consumers: [...consumerIds].map(cid => modNameById.get(cid) || cid),
          entries: [],
        });
      }
      providerGroups.get(key).entries.push(entry);
    }
  }

  const shownVersionIds = new Set();
  const modGroups = [];
  for (const group of groups.values()) {
    if (group.entries.length) {
      if (group.versionChange && group.memberIds.length === 1) {
        shownVersionIds.add(group.memberIds[0]);
      }
      modGroups.push(group);
    } else if (group.versionChange && !coveredModIds.has(group.id)) {
      shownVersionIds.add(group.id);
      modGroups.push(group);
    }
  }
  for (const group of modGroups) {
    if (group.memberIds.length <= 1) continue;
    for (const id of group.memberIds) {
      if (shownVersionIds.has(id) || !modVersionChanges[id]) continue;
      shownVersionIds.add(id);
      group.versionChanges.push({
        id,
        shortName: modNameById.get(id) || id,
        ...modVersionChanges[id],
      });
    }
  }
  const activeProviderGroups = [...providerGroups.values()].filter(group => group.entries.length);
  const shownProviderVersionIds = new Set();
  for (const group of activeProviderGroups) {
    if (group.versionChange && group.memberIds.length === 1) {
      shownProviderVersionIds.add(group.memberIds[0]);
    }
  }
  for (const group of activeProviderGroups) {
    if (group.memberIds.length <= 1) continue;
    for (const pid of group.memberIds) {
      const pv = providerVersionById.get(pid);
      if (shownProviderVersionIds.has(pid) || !pv) continue;
      shownProviderVersionIds.add(pid);
      group.versionChanges.push({
        id: pid,
        shortName: providerDisplayName(pid),
        before: pv.before,
        after: pv.after,
      });
    }
  }
  const sharedUpdates = providerVersionChanges
    .filter(pv => !coveredProviderIds.has(pv.id))
    .map(pv => ({ ...pv, shortName: providerDisplayName(pv.id) }));

  return {
    groups: [...modGroups, ...activeProviderGroups],
    sharedUpdates,
    general,
  };
}

export function noteText(entry) {
  // Some history still has inline Markdown. Keep the words, not the markup;
  // render as text, not HTML, and don't infer links from issue numbers.
  const summary = entry.summary.replace(/`([^`]+)`|\*\*([^*]+)\*\*/g, "$1$2");
  const source = entry.source === "ft-891-firmware-study" ? "Study"
    : entry.source === "ft-891-patches" ? "Patches" : entry.source;
  return { summary, source };
}
