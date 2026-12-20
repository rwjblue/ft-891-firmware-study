import { schemaUrls, validateV1, validateV2 } from "./preset_data.js";
import { parsePreset } from "./preset_json.js";
import { menuRegistry, validMenuPresetValue, validStoredMenuPresetValue } from "./preset_menu_registry.js";
import { buttonConfiguration, describe } from "./preset_model.js";

export function readPreset(bytes, supportedVersions = [1, 2], options = {}) {
  const preset = parsePreset(bytes, supportedVersions);
  const validate = preset.protocolVersion === 1 ? validateV1 : validateV2;
  if (!validate(preset)) {
    const { instancePath, message } = validate.errors[0];
    throw new Error(`Invalid FT-891 v${preset.protocolVersion} preset: ${instancePath || "document"} ${message}.`);
  }
  for (const [bank, bindings] of Object.entries(buttonConfiguration(preset))) {
    for (const binding of Object.values(bindings)) {
      const action = describe(binding);
      if (bank === "favorites" && action.excluded) throw new Error(`${action.id} needs a key release and cannot be a Favorite.`);
    }
  }
  const modIds = options?.modIds;
  for (const [id, value] of Object.entries(menuSettings(preset))) {
    const valid = modIds !== undefined
      ? validMenuPresetValue(id, value, modIds)
      : validStoredMenuPresetValue(id, value);
    if (!valid) {
      const allowed = menuRegistry[id]?.status === "read-candidate";
      throw new Error(allowed ? `Invalid value for Menu ${id}.` : `Menu ${id} is not available in presets.`);
    }
  }
  return preset;
}

export function serializePreset(preset) {
  const { $schema = schemaUrls[preset.protocolVersion], ...body } = preset;
  const text = JSON.stringify({ $schema, ...body }, null, 2) + "\n";
  readPreset(new TextEncoder().encode(text));
  return text;
}

export const menuSettings = preset => preset.protocolVersion === 2 ? preset.configuration.menuSettings ?? {} : {};

// Explicit inclusion can promote a draft, never silently drop a v1 binding.
export function withMenuSetting(preset, id, value) {
  const buttons = buttonConfiguration(preset);
  if (preset.protocolVersion === 1 && buttons.multi?.NORMAL) {
    throw new Error("Plain MULTI is only supported in v1 presets.");
  }
  const settings = { ...menuSettings(preset) };
  if (value === undefined) delete settings[id];
  else settings[id] = value;
  const configuration = {};
  if (Object.keys(buttons).length) configuration.buttons = buttons;
  if (Object.keys(settings).length) configuration.menuSettings = settings;
  return { ...preset, $schema: schemaUrls[2], protocolVersion: 2, configuration };
}
