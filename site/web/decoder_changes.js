import { PATCH_CATALOG, RECOMMENDED_PATCH_IDS, RETIRED_BUILD_MODS, isPlumbingPatch } from "./catalog.js";

// Compare the decoded set, not the historical preset used to encode it.
export function compareRecommended(decoded) {
  if (!decoded || decoded.unknownBits.length) return null;
  const recipe = new Set(decoded.modIds);
  const recommended = new Set(RECOMMENDED_PATCH_IDS);
  const mods = [...PATCH_CATALOG, ...RETIRED_BUILD_MODS].filter(mod => !isPlumbingPatch(mod));
  const onlyIn = (a, b) => mods.filter(mod => a.has(mod.id) && !b.has(mod.id)).map(mod => mod.shortName);
  return { added: onlyIn(recipe, recommended), omitted: onlyIn(recommended, recipe) };
}

// computeWhatsNew has already selected these entries for one date range.
// Seed single-mod groups in recipe order, then append shared groups. The
// audience determines the heading, never whether to drop a second note.
export function groupUpdates(installedMods, entries) {
  const groups = new Map(installedMods.map(mod => [mod.id, { title: mod.shortName, entries: [] }]));
  const general = [];
  for (const entry of entries) {
    if (entry.mods.includes("*")) {
      general.push(entry);
      continue;
    }
    const matches = installedMods.filter(mod => entry.mods.includes(mod.id));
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
