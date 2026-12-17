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

/** @param {string} id */
const normalizePatchKey = (id) => id.trim().replaceAll("_", "-");

/**
 * @typedef {object} FirmwareIndex
 * @property {Map<string, RecipeInputs["catalog"][number]>} byId
 * @property {Set<string>} providerSet
 * @property {Map<string, {key: string, requires: readonly string[], conflicts: readonly string[], hasMain: boolean, targetMask: number}>} patchMeta
 */

// Cache derived lookup tables per immutable firmware snapshot.
/** @type {WeakMap<RecipeInputs, FirmwareIndex>} */
const firmwareIndices = new WeakMap();

/** @param {RecipeInputs} firmware */
function indexFirmware(firmware) {
  const cached = firmwareIndices.get(firmware);
  if (cached) return cached;
  const byId = new Map(firmware.catalog.map(mod => [mod.id, mod]));
  const providerSet = new Set(firmware.providers);
  /** @type {FirmwareIndex["patchMeta"]} */
  const patchMeta = new Map();
  for (const [id, patch] of Object.entries(firmware.patches)) {
    let targetMask = 0;
    for (let i = 0; i < boards.length; i++) {
      if (patch.targets.includes(boards[i])) targetMask |= 1 << i;
    }
    patchMeta.set(id, {
      key: normalizePatchKey(id),
      requires: patch.requires.map(normalizePatchKey),
      conflicts: patch.conflicts.map(normalizePatchKey),
      hasMain: (targetMask & 1) !== 0,
      targetMask,
    });
  }
  const index = { byId, providerSet, patchMeta };
  firmwareIndices.set(firmware, index);
  return index;
}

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
  const { byId, providerSet, patchMeta } = indexFirmware(firmware);
  /** @param {string} id */
  function catalogMember(id) {
    const member = byId.get(id);
    if (!member) throw new Error(`Missing catalog member: ${id}`);
    return member;
  }
  /** @param {Set<string>} selected */
  function checkCatalogConflicts(selected) {
    for (const id of selected) {
      const conflicts = catalogMember(id).conflicts;
      for (let i = 0; i < conflicts.length; i++) {
        if (selected.has(conflicts[i])) throw new Error(`${id} conflicts with ${conflicts[i]}`);
      }
    }
  }
  checkCatalogConflicts(requested);
  const installed = new Set(requested);
  /** @param {string} id */
  function expand(id) {
    const requires = catalogMember(id).requires;
    for (let i = 0; i < requires.length; i++) {
      const req = requires[i];
      if (installed.has(req)) continue;
      if (!byId.get(req)?.internal) throw new Error(`${id} requires the independent choice ${req}`);
      installed.add(req);
      expand(req);
    }
  }
  for (let i = 0; i < choiceIds.length; i++) expand(choiceIds[i]);
  checkCatalogConflicts(installed);
  /** @type {string[]} */
  const catalogIds = [];
  for (let i = 0; i < firmware.catalog.length; i++) {
    const id = firmware.catalog[i].id;
    if (installed.has(id)) catalogIds.push(id);
  }
  /** @type {Set<string>} */
  const providers = new Set();
  const visiting = new Set();
  /** @param {string} id */
  function visitProviders(id) {
    const requires = firmware.patches[id].requires;
    for (let i = 0; i < requires.length; i++) {
      const req = requires[i];
      if (!providerSet.has(req) || providers.has(req)) continue;
      if (visiting.has(req)) throw new Error(`Cyclic shared provider: ${req}`);
      visiting.add(req);
      visitProviders(req);
      visiting.delete(req);
      providers.add(req);
    }
  }
  for (let i = 0; i < catalogIds.length; i++) visitProviders(catalogIds[i]);
  const patchIds = [...providers, ...catalogIds];
  let hasMain = false;
  for (let i = 0; i < patchIds.length; i++) {
    if (patchMeta.get(patchIds[i])?.hasMain) {
      hasMain = true;
      break;
    }
  }
  if (hasMain) patchIds.push(...firmware.automaticMain);
  /** @type {Set<string>} */
  const stack = new Set();
  let targetMask = 0;
  for (let i = 0; i < patchIds.length; i++) {
    const meta = patchMeta.get(patchIds[i]);
    if (meta) {
      stack.add(meta.key);
      targetMask |= meta.targetMask;
    } else {
      stack.add(normalizePatchKey(patchIds[i]));
    }
  }
  for (let i = 0; i < patchIds.length; i++) {
    const id = patchIds[i];
    const meta = patchMeta.get(id);
    const patch = firmware.patches[id];
    const requires = meta ? meta.requires : patch.requires.map(normalizePatchKey);
    for (let j = 0; j < requires.length; j++) {
      if (!stack.has(requires[j])) throw new Error(`${id} requires missing patch ${patch.requires[j]}`);
    }
    const conflicts = meta ? meta.conflicts : patch.conflicts.map(normalizePatchKey);
    for (let j = 0; j < conflicts.length; j++) {
      if (stack.has(conflicts[j])) throw new Error(`${id} conflicts with ${patch.conflicts[j]}`);
    }
  }
  /** @type {Array<"main" | "panel" | "dsp">} */
  const targets = [];
  for (let i = 0; i < boards.length; i++) {
    if ((targetMask & (1 << i)) !== 0) targets.push(boards[i]);
  }
  return { choiceIds, catalogIds, patchIds, targets };
}
