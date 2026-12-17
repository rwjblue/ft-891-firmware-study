export class VersionError extends RangeError {}

export const PRESET_MAX_BYTES = 16384;

// Parse only the version-independent envelope. The caller picks a bundled
// validator by version, never by the URL in the file.
export function parsePreset(bytes, supportedVersions = [1]) {
  if (bytes.byteLength > PRESET_MAX_BYTES) throw new RangeError("oversized preset");
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const doc = JSON.parse(text);

  // Native parsing has already checked syntax. Every colon outside a string
  // introduced one member. If fewer survived, a duplicate was overwritten,
  // including aliases like "id" and "\u0069d" or a whole shadowed subtree.
  let members = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === "\\") i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ":") members++;
  }
  const stack = [doc];
  while (stack.length) {
    const value = stack.pop();
    if (typeof value === "string" && !value.isWellFormed()) throw new SyntaxError("invalid Unicode");
    if (!value || typeof value !== "object") continue;
    if (!Array.isArray(value)) {
      const keys = Object.keys(value);
      members -= keys.length;
      stack.push(...keys);
    }
    stack.push(...Object.values(value));
  }
  if (members !== 0) throw new SyntaxError("duplicate preset key");
  if (!doc || !Object.hasOwn(doc, "protocolVersion") || !supportedVersions.includes(doc.protocolVersion)) {
    throw new VersionError("unsupported protocolVersion");
  }
  return doc;
}
