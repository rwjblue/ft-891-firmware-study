// @ts-check

/**
 * @typedef {object} RecipeInputs
 * @property {readonly string[]} choices
 * @property {readonly {id: string, internal?: boolean, requires: readonly string[], conflicts: readonly string[]}[]} catalog
 * @property {Readonly<Record<string, readonly string[]>>} presets
 * @property {readonly string[]} providers
 * @property {readonly string[]} automaticMain
 * @property {Readonly<Record<string, {targets: readonly string[], requires: readonly string[], conflicts: readonly string[]}>>} patches
 */

const boards = /** @type {const} */ (["main", "panel", "dsp"]);

/**
 * Attribute shared patches to each installed catalog mod that needs them.
 * Walk only manifest dependencies of the installed recipe, including provider chains.
 * @param {Iterable<string>} modIds
 * @param {Pick<RecipeInputs, "providers" | "patches">} firmware
 * @param {readonly {id: string, patchRequires: readonly string[]}[]} retiredMods
 */
export function sharedProviderConsumers(modIds, { providers, patches }, retiredMods = []) {
  const installed = new Set(modIds);
  const shared = new Set(providers);
  const retiredRequires = new Map(retiredMods.map(mod => [mod.id, mod.patchRequires]));
  /** @type {Map<string, Set<string>>} */
  const consumers = new Map();
  for (const modId of installed) {
    const visited = new Set([modId]);
    /** @param {string} id */
    function visit(id) {
      for (const req of patches[id]?.requires ?? retiredRequires.get(id) ?? []) {
        if (visited.has(req) || (!shared.has(req) && !installed.has(req))) continue;
        visited.add(req);
        if (shared.has(req)) {
          let mods = consumers.get(req);
          if (!mods) consumers.set(req, mods = new Set());
          mods.add(modId);
        }
        visit(req);
      }
    }
    visit(modId);
  }
  return consumers;
}

/**
 * Recover the exact catalog recipe from the frozen schema without loading patches.
 * @param {RecipeInputs} firmware
 * @param {Iterable<string>} selection
 */
export function recoverDistributionRecipe(firmware, selection) {
  const requested = new Set(selection);
  const choiceIds = firmware.choices.filter(id => requested.has(id));
  if (choiceIds.length !== requested.size) throw new Error("Not an independent choice in this distribution");
  const byId = new Map(firmware.catalog.map(mod => [mod.id, mod]));
  /** @param {string} id */
  function catalogMember(id) {
    const member = byId.get(id);
    if (!member) throw new Error(`Missing catalog member: ${id}`);
    return member;
  }
  /** @param {Set<string>} selected */
  function checkCatalogConflicts(selected) {
    for (const id of selected) {
      const conflict = catalogMember(id).conflicts.find(other => selected.has(other));
      if (conflict) throw new Error(`${id} conflicts with ${conflict}`);
    }
  }
  checkCatalogConflicts(requested);
  const installed = new Set(requested);
  /** @param {string} id */
  function expand(id) {
    for (const req of catalogMember(id).requires) {
      if (installed.has(req)) continue;
      if (!byId.get(req)?.internal) throw new Error(`${id} requires the independent choice ${req}`);
      installed.add(req);
      expand(req);
    }
  }
  choiceIds.forEach(expand);
  checkCatalogConflicts(installed);
  const catalogIds = firmware.catalog.filter(mod => installed.has(mod.id)).map(mod => mod.id);
  /** @type {Set<string>} */
  const providers = new Set();
  const visiting = new Set();
  /** @param {string} id */
  function visitProviders(id) {
    for (const req of firmware.patches[id].requires) {
      if (!firmware.providers.includes(req) || providers.has(req)) continue;
      if (visiting.has(req)) throw new Error(`Cyclic shared provider: ${req}`);
      visiting.add(req);
      visitProviders(req);
      visiting.delete(req);
      providers.add(req);
    }
  }
  catalogIds.forEach(visitProviders);
  const patchIds = [...providers, ...catalogIds];
  if (patchIds.some(id => firmware.patches[id].targets.includes("main"))) patchIds.push(...firmware.automaticMain);
  /** @param {string} id */
  const patchKey = (id) => id.trim().replaceAll("_", "-");
  const stack = new Set(patchIds.map(patchKey));
  for (const id of patchIds) {
    const { requires, conflicts } = firmware.patches[id];
    const missing = requires.find(req => !stack.has(patchKey(req)));
    if (missing) throw new Error(`${id} requires missing patch ${missing}`);
    const conflict = conflicts.find(other => stack.has(patchKey(other)));
    if (conflict) throw new Error(`${id} conflicts with ${conflict}`);
  }
  return { choiceIds, catalogIds, patchIds, targets: boards.filter(board =>
    patchIds.some(id => firmware.patches[id].targets.includes(board))) };
}
