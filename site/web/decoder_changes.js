import { PATCH_CATALOG, RECOMMENDED_PATCH_IDS, RETIRED_BUILD_MODS, canonicalModId, isPlumbingPatch } from "./catalog.js";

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

export function noteText(entry) {
  // Some history still has inline Markdown. Keep the words, not the markup;
  // render as text, not HTML, and don't infer links from issue numbers.
  const summary = entry.summary.replace(/`([^`]+)`|\*\*([^*]+)\*\*/g, "$1$2");
  const source = entry.source === "ft-891-firmware-study" ? "Study"
    : entry.source === "ft-891-patches" ? "Patches" : entry.source;
  return { summary, source };
}
