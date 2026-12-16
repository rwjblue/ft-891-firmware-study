import { PresetCat } from "./preset_cat.js";
import { registry, slots } from "./preset_data.js";
import { actions, readPreset } from "./preset_model.js";

function wire({ type, id }) {
  if (type === "menu") return `MENU:${id.replace("-", "")}`;
  if (type === "function") return `FUNC:${String(registry.stock.functions[id]).padStart(2, "0")}`;
  return `${type.toUpperCase()}:${id}`;
}

const known = new Map(actions.filter(action => !action.excluded).map(({ type, id }) => [wire({ type, id }), { type, id }]));
export const bindingFor = value => known.get(value);

const unsupported = "No usable FK v1 Favorites interface right now. Check idle receive and TX Watch. Stock and older builds can’t connect; you can still edit offline.";
const invalid = () => new Error("Unexpected or malformed FK reply.");
class Rejected extends Error {}

async function fk(cat, command) {
  const frame = await cat.request(`FK01${command};`);
  if (frame === "?;") throw new Error(command === "C,00" ? unsupported : "CAT rejected the request (?;).");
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
    if (reply === `C,${cursor},END`) {
      const available = slots.filter((_, bit) => masks.get("FAV") & (1 << bit));
      if (!available.length) throw new Error(unsupported);
      return available;
    }
    const row = /^C,(\d{2}),([A-Z][A-Z0-9]{0,7}),([0-9A-F]{3}),(\d{2})$/.exec(reply);
    if (!row || row[1] !== cursor || Number(row[4]) !== index + 1 || masks.has(row[2]) || row[3] === "000") throw invalid();
    masks.set(row[2], parseInt(row[3], 16));
  }
  throw invalid();
}

async function idle(cat) {
  // FK v1 requires AI off. Never toggle it, even temporarily.
  if (await cat.request("AI;") !== "AI0;") throw new Error("Expected AI0. Turn off Auto Information and close other CAT clients first.");
  if (await cat.request("TX;") !== "TX0;") throw new Error("Return to idle receive with TX Watch off.");
}

async function readSlot(cat, slot) {
  const reply = await fk(cat, `R,FAV,${slot}`);
  const row = /^V,FAV,([ABC]),(MENU:\d{4}|FUNC:\d{2}|(?:PAGE|TOOL):[A-Z][A-Z0-9]{0,17})$/.exec(reply);
  if (!row || row[1] !== slot) throw invalid();
  return row[2];
}

function report(results) {
  return ["Verified", "Rejected", "Unconfirmed", "Untouched"].map(state => {
    const keys = slots.filter(slot => results[slot] === state).map(slot => `F+${slot}`);
    return `${state}: ${keys.join(", ") || "none"}.`;
  }).join(" ");
}

export class FavoritesRadio {
  constructor(onFailure, timeoutMs) {
    this.cat = new PresetCat(onFailure, timeoutMs);
  }

  get disconnected() {
    return Boolean(this.cat.stopped);
  }

  async run(action) {
    if (this.busy) throw new Error("CAT request in progress.");
    this.busy = true;
    this.plan = null;
    try {
      const result = await action();
      if (this.cat.stopped) throw this.cat.stopped;
      return result;
    } catch (error) {
      await this.close();
      throw error;
    } finally {
      this.busy = false;
    }
  }

  close() {
    this.plan = null;
    return this.cat.close();
  }

  async snapshot() {
    const current = {};
    for (const slot of this.available) current[slot] = await readSlot(this.cat, slot);
    return current;
  }

  connect(baudRate) {
    return this.run(async () => {
      await this.cat.open(baudRate);
      await idle(this.cat);
      if (await this.cat.request("ID;") !== "ID0650;") throw new Error("Expected an FT-891 on the Enhanced USB CAT port.");
      this.available = await discover(this.cat);
      return this.snapshot();
    });
  }

  read() {
    return this.run(async () => {
      await idle(this.cat);
      return this.snapshot();
    });
  }

  async preview(preset) {
    this.plan = null;
    const { configuration } = readPreset(new TextEncoder().encode(JSON.stringify(preset)));
    const { favorites, ...others } = configuration;
    if (Object.keys(others).length) throw new Error("Only Favorites can be applied. This preset also requests other banks; nothing will be written.");
    const requested = slots.filter(slot => favorites[slot]);
    for (const slot of requested) {
      if (!this.available.includes(slot)) throw new Error(`F+${slot} isn’t available. Nothing will be written.`);
    }
    const result = await this.run(async () => {
      await idle(this.cat);
      const desired = {};
      for (const slot of requested) {
        desired[slot] = wire(favorites[slot]);
        const query = `Q,FAV,${slot},${desired[slot]}`;
        const reply = await fk(this.cat, query);
        // A matching denial invalidates the preview, not the serial session.
        if (reply === `${query},N`) return { denial: `F+${slot} can’t accept ${desired[slot]}. No writes sent.` };
        if (reply !== `${query},Y`) throw invalid();
      }
      const current = await this.snapshot();
      const changed = requested.filter(slot => desired[slot] !== current[slot]);
      this.plan = Object.freeze({
        current: Object.freeze(current), desired: Object.freeze(desired), changed: Object.freeze(changed),
      });
      return { plan: this.plan };
    });
    if (result.denial) throw new Error(result.denial);
    return result.plan;
  }

  async apply(plan) {
    if (!plan || plan !== this.plan) throw new Error("Preview the preset again before applying.");
    const results = Object.fromEntries(slots.map(slot => [slot, "Untouched"]));
    const current = { ...plan.current };
    try {
      await this.run(async () => {
        await idle(this.cat);
        // The panel can still edit a key while the preview is open. Check all
        // requested keys before starting and each later change again in turn.
        const check = async slot => {
          if (await readSlot(this.cat, slot) !== current[slot]) throw new Error(`F+${slot} changed since preview.`);
        };
        for (const slot of Object.keys(plan.desired)) await check(slot);
        for (const [index, slot] of plan.changed.entries()) {
          if (index) await check(slot);
          const target = `FAV,${slot},${plan.desired[slot]}`;
          results[slot] = "Unconfirmed";
          try {
            if (await fk(this.cat, `W,${target}`) !== `V,${target}`) throw invalid();
          } catch (error) {
            if (error instanceof Rejected) results[slot] = "Rejected";
            throw error;
          }
          current[slot] = await readSlot(this.cat, slot);
          if (current[slot] !== plan.desired[slot]) throw new Error(`Verification failed for F+${slot}.`);
          results[slot] = "Verified";
        }
      });
    } catch (error) {
      throw new Error(`${error.message} ${report(results)} No retry or rollback. Reconnect and preview again.`);
    }
    return { current, message: report(results) };
  }
}
