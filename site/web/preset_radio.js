import { PresetCat } from "./preset_cat.js";
import { registry } from "./preset_data.js";
import { menuSettings, readPreset } from "./preset_file.js";
import { menuRegistry } from "./preset_menu_registry.js";
import { actions, assigned, buttonConfiguration, describe, destinations, layoutConflict } from "./preset_model.js";

function wire({ type, id }) {
  if (type === "menu") return `MENU:${id.replace("-", "")}`;
  if (type === "function") return `FUNC:${String(registry.stock.functions[id]).padStart(2, "0")}`;
  return `${type.toUpperCase()}:${id}`;
}

const known = new Map(actions.map(action => [wire(action), action]));
const byId = new Map(destinations.map(key => [key.id, key]));
export const labelFor = id => byId.get(id).label;
export function bindingFor(id, value) {
  const action = known.get(value);
  if (!action || (byId.get(id).bank === "favorites" && action.excluded)) return;
  return { type: action.type, id: action.id };
}

// Don't turn an unrepresentable assignment into an omission in a backup.
export function copyConfiguration(current) {
  const configuration = {};
  for (const [id, value] of Object.entries(current)) {
    const binding = bindingFor(id, value);
    if (!binding) throw new Error(`Can’t copy ${labelFor(id)}: ${value}.`);
    const { bank, slot } = byId.get(id);
    (configuration[bank] ??= {})[slot] = binding;
  }
  return configuration;
}

const unsupported = "No compatible button layout. Button assignments require modified firmware with FK v1.";
const invalid = () => new Error("Unexpected or malformed FK reply.");
class Rejected extends Error {}

async function fk(cat, command) {
  const frame = await cat.request(`FK01${command};`);
  if (frame === "?;") {
    if (command === "C,00") return null; // Stock CAT has no FK extension.
    throw new Error("CAT rejected the request (?;).");
  }
  if (!frame.startsWith("FK01")) throw invalid();
  if (frame === "FK01E,SAVE;") throw new Error("Radio could not confirm the save.");
  if (/^FK01E,(VERSION|FORMAT|RESOURCE|SLOT|CURSOR|VALUE|BUSY);$/.test(frame)) {
    throw new Rejected(`Radio rejected the request: ${frame.slice(6, -1)}. Check idle receive and firmware support.`);
  }
  return frame.slice(4, -1);
}

async function discover(cat) {
  const masks = new Map();
  for (let index = 0; index <= 99; index++) {
    const cursor = String(index).padStart(2, "0");
    const reply = await fk(cat, `C,${cursor}`);
    if (reply === null) return [];
    if (reply === `C,${cursor},END`) {
      const available = destinations.filter(({ resource, bit }) => masks.get(resource) & (1 << bit));
      const conflict = layoutConflict(available);
      if (conflict) throw new Error(`Conflicting layout reported by radio. ${conflict} Check the installed firmware.`);
      return available;
    }
    const row = /^C,(\d{2}),([A-Z][A-Z0-9]{0,7}),([0-9A-F]{3}),(\d{2})$/.exec(reply);
    if (!row || row[1] !== cursor || Number(row[4]) !== index + 1 || masks.has(row[2]) || row[3] === "000") throw invalid();
    masks.set(row[2], parseInt(row[3], 16));
  }
  throw invalid();
}

async function listActions(cat, id) {
  const rows = new Map();
  for (let index = 0; index <= 999; index++) {
    const query = `A,${id},${String(index).padStart(3, "0")}`;
    const reply = await fk(cat, query);
    if (reply === `${query},END`) return Object.freeze([...rows.values()]);
    if (!reply.startsWith(`${query},`)) throw invalid();
    const row = /^((?:PAGE|TOOL):[A-Z][A-Z0-9]{0,17}),([YN]),(\d{3})$/.exec(reply.slice(query.length + 1));
    if (!row || Number(row[3]) !== index + 1 || rows.has(row[1])) throw invalid();
    const [, value, flag] = row;
    rows.set(value, Object.freeze({ value, action: known.get(value), assignable: flag === "Y" }));
  }
  throw invalid();
}

// A complete walk that omits a value (even END at 000) cannot agree with Q/Y.
function checkListing(rows, value, allowed) {
  if (rows.some(row => row.value === value && row.assignable) !== allowed) {
    throw new Error("MODS list and shortcut check disagree. Reconnect to rediscover the layout.");
  }
}

async function readSlot(cat, id) {
  const reply = await fk(cat, `R,${id}`);
  const prefix = `V,${id},`;
  const value = reply.slice(prefix.length);
  if (!reply.startsWith(prefix) || !/^(MENU:\d{4}|FUNC:\d{2}|(?:PAGE|TOOL):[A-Z][A-Z0-9]{0,17})$/.test(value)) throw invalid();
  return value;
}

function report(results) {
  return ["Verified", "Rejected", "Unconfirmed", "Untouched"].map(state => {
    const keys = Object.keys(results).filter(id => results[id] === state).map(labelFor);
    return `${state}: ${keys.join(", ") || "none"}.`;
  }).join(" ");
}

export const menuLabel = id => `${id} · ${menuRegistry[id].label}`;
export const menuValueText = (id, value) => {
  const unit = menuRegistry[id].value.unit;
  return unit ? `${value} ${unit}` : String(value);
};

function menuResult(results, buttons) {
  const status = ["Verified", "Uncertain", "Untouched"].map(state => {
    const labels = Object.keys(results).filter(id => results[id] === state).map(menuLabel);
    return `${state}: ${labels.join("; ") || "none"}.`;
  }).join(" ");
  return status + (buttons.length ? ` Button assignments left untouched: ${buttons.join(", ")}.` : "");
}

export class PresetRadio {
  #listings = new Map();
  #probes = new Map();
  #menuPlan;
  #menuOnly = false;

  constructor(onFailure, timeoutMs, setQuietMs) {
    this.cat = new PresetCat(onFailure, timeoutMs, setQuietMs);
    this.revision = 0;
  }

  invalidate() {
    this.plan = this.#menuPlan = null;
    this.revision++;
  }

  get canReviewMenu() {
    return this.#menuOnly && !this.disconnected;
  }

  get disconnected() {
    return Boolean(this.cat.stopped);
  }

  get versions() {
    return this.cat.versions || null;
  }

  get vsReply() {
    return this.cat.vsReply || "";
  }

  get buildInfo() {
    return this.cat.buildInfo || null;
  }

  get installedModIds() {
    return this.cat.installedModIds;
  }

  get hybrid() {
    return Boolean(
      this.available?.some(key => key.bank === "modes") &&
      this.available?.some(key => key.bank === "pages")
    );
  }

  run(action) {
    return this.cat.run(() => {
      this.plan = this.#menuPlan = null;
      return action();
    });
  }

  close() {
    this.invalidate();
    this.#listings.clear();
    this.#probes.clear();
    return this.cat.close();
  }

  async #snapshot() {
    const current = {};
    for (const { id } of this.available) current[id] = await readSlot(this.cat, id);
    return current;
  }

  async connect(baudRate, keys = destinations) {
    await this.cat.connect(baudRate);
    if (!keys.length) {
      this.#menuOnly = true; // Portable session, independent of FK support.
      return null;
    }
    return this.run(async () => {
      this.available = (await discover(this.cat)).filter(key => keys.includes(key));
      return this.available.length ? this.#snapshot() : null;
    });
  }

  async reviewMenus(preset) {
    this.invalidate();
    const revision = this.revision;
    if (!this.canReviewMenu) throw new Error("Connect with the portable v2 preset open before reviewing Menu settings.");
    const source = JSON.stringify(preset);
    const validated = readPreset(new TextEncoder().encode(source), [2]);
    const desired = menuSettings(validated);
    if (!Object.keys(desired).length) throw new Error("Include at least one Menu setting before reviewing.");
    const buttons = assigned(buttonConfiguration(validated)).map(({ label }) => label);
    const current = await this.cat.reviewMenus(desired);
    if (revision !== this.revision || this.disconnected) throw new Error("Preset changed or disconnected. Review again.");
    const changed = Object.keys(current).filter(id => current[id] !== desired[id]);
    this.#menuPlan = Object.freeze({ source, current: Object.freeze(current), desired: Object.freeze(desired),
      changed: Object.freeze(changed), buttons: Object.freeze(buttons) });
    return this.#menuPlan;
  }

  async applyMenus(plan, getPreset, confirmChanges) {
    if (!this.canReviewMenu || !plan || plan !== this.#menuPlan) throw new Error("Review Menu settings again. No writes sent.");
    this.invalidate(); // A confirmation authorizes at most one attempt.
    const revision = this.revision;
    const results = Object.fromEntries(Object.keys(plan.current).map(id => [id, "Untouched"]));
    const checkSelection = () => {
      if (revision !== this.revision || !this.canReviewMenu || JSON.stringify(getPreset()) !== plan.source) {
        throw new Error("Preset changed or disconnected since review.");
      }
    };
    try {
      checkSelection();
      if (!plan.changed.length) return `Already matches. No writes sent. ${menuResult(results, plan.buttons)}`;
      const summary = plan.changed.map(id => `${menuLabel(id)}: ${menuValueText(id, plan.current[id])} → ${menuValueText(id, plan.desired[id])}`).join("\n");
      if (confirmChanges(`Write only these Menu settings to the radio?\n${summary}\n` +
          `${plan.buttons.length ? "Button assignments will be left untouched.\n" : ""}There is no automatic retry or rollback.`) !== true) {
        return `Cancelled. No writes sent. ${menuResult(results, plan.buttons)}`;
      }
      checkSelection();
      await this.cat.applyMenus(plan.current, plan.desired, checkSelection, (id, state) => { results[id] = state; });
      return `${menuResult(results, plan.buttons)} Read-back verifies stored values now, not persistence.`;
    } catch (error) {
      const attempted = Object.values(results).some(state => state !== "Untouched");
      throw new Error(`${error.message} ${menuResult(results, plan.buttons)} ` +
        (attempted ? "No retry or rollback. Read the actual settings before doing anything else." : "No writes sent."));
    }
  }

  async read() {
    if (!this.available?.length) throw new Error(unsupported);
    return this.run(async () => {
      await this.cat.requireIdleReceive();
      return this.#snapshot();
    });
  }

  choicesFor(destination) {
    if (!this.disconnected) return this.#listings.get(destination);
  }

  async browse(destination) {
    if (!this.available?.includes(destination)) throw new Error("Unavailable destination.");
    await this.run(async () => {
      await this.cat.requireIdleReceive();
      const rows = await listActions(this.cat, destination.id);
      for (const [value, allowed] of this.#probes.get(destination) ?? []) checkListing(rows, value, allowed);
      this.#listings.set(destination, rows);
    });
  }

  // A baseline is the last reviewed wire snapshot, not a preset. In this
  // mode configuration contains only the operator's intended assignments.
  async preview(preset, baseline) {
    this.invalidate();
    const revision = this.revision;
    if (!this.available?.length) throw new Error(unsupported);
    const { configuration } = readPreset(new TextEncoder().encode(JSON.stringify(preset)), [1]);
    const requested = assigned(configuration);
    const missing = requested.filter(key => !this.available.includes(key));
    if (missing.length) {
      throw new Error(`Not available on this radio: ${missing.map(key => key.label).join(", ")}. ` +
        "Choose Leave alone for those keys or use a different preset. No writes sent.");
    }
    const desired = Object.fromEntries(requested.map(({ id, bank, slot }) => [id, wire(configuration[bank][slot])]));
    const before = baseline === undefined ? undefined : { ...baseline };
    const result = await this.run(async () => {
      await this.cat.requireIdleReceive();
      let current;
      let targets = requested;
      if (before) {
        current = await this.#snapshot();
        targets = requested.filter(({ id }) => desired[id] !== current[id]);
        const conflicts = targets.filter(({ id }) => before[id] !== current[id]);
        if (conflicts.length) {
          const details = conflicts.map(({ id, label }) => `${label} (${before[id] ?? "not read"} → ${current[id]})`);
          return { denial: `Radio conflict: ${details.join(", ")} changed since the last read. Read again and review your edits. No writes sent.` };
        }
        const unfamiliar = targets.filter(({ id }) => !bindingFor(id, current[id]));
        if (unfamiliar.length) {
          const details = unfamiliar.map(({ id, label }) => `${label} (${current[id]})`);
          return { denial: `Can’t replace unfamiliar shortcuts: ${details.join(", ")}. Choose Leave alone for those keys. No writes sent.` };
        }
      }
      for (const destination of targets) {
        const { id, label } = destination;
        const query = `Q,${id},${desired[id]}`;
        const reply = await fk(this.cat, query);
        const allowed = reply === `${query},Y`;
        if (!allowed && reply !== `${query},N`) throw invalid();
        if (known.get(desired[id]).buildSpecific) {
          const rows = this.choicesFor(destination);
          if (rows) checkListing(rows, desired[id], allowed);
          // Imported presets may have been probed before the operator browses.
          if (!this.#probes.has(destination)) this.#probes.set(destination, new Map());
          this.#probes.get(destination).set(desired[id], allowed);
        }
        // A matching denial invalidates the preview, not the serial session.
        if (!allowed) return { denial: `${label} can’t accept ${desired[id]}. No writes sent.` };
      }
      current ??= await this.#snapshot();
      const changed = Object.keys(desired).filter(id => desired[id] !== current[id]).sort();
      return { current, desired, changed };
    });
    if (result.denial) throw new Error(result.denial);
    if (revision !== this.revision) throw new Error("Draft changed. Preview again.");
    this.plan = Object.freeze({
      current: Object.freeze(result.current), desired: Object.freeze(result.desired), changed: Object.freeze(result.changed),
    });
    return this.plan;
  }

  async apply(plan) {
    if (!plan || plan !== this.plan) throw new Error("Preview the preset again before applying.");
    const revision = this.revision;
    const results = Object.fromEntries(this.available.map(({ id }) => [id, "Untouched"]));
    const current = { ...plan.current };
    try {
      await this.run(async () => {
        await this.cat.requireIdleReceive();
        // Check every requested key before the first write. Check its target
        // last, then recheck each subsequent target immediately before saving.
        const check = async id => {
          if (await readSlot(this.cat, id) !== current[id]) throw new Error(`${labelFor(id)} changed since preview.`);
        };
        for (const id of Object.keys(plan.desired)) if (id !== plan.changed[0]) await check(id);
        for (const id of plan.changed) {
          await check(id);
          if (revision !== this.revision) throw new Error("Draft changed since preview.");
          const target = `${id},${plan.desired[id]}`;
          results[id] = "Unconfirmed";
          try {
            if (await fk(this.cat, `W,${target}`) !== `V,${target}`) throw invalid();
          } catch (error) {
            if (error instanceof Rejected) results[id] = "Rejected";
            throw error;
          }
          current[id] = await readSlot(this.cat, id);
          if (current[id] !== plan.desired[id]) throw new Error(`Verification failed for ${labelFor(id)}.`);
          results[id] = "Verified";
        }
      });
    } catch (error) {
      throw new Error(`${error.message} ${report(results)} No retry or rollback. Reconnect and preview again.`);
    }
    return { current, message: report(results) };
  }
}
