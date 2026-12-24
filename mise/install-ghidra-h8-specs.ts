/** Register alternate H8SX defaults in the dedicated Ghidra install only. */
// Runs in mise.toml postinstall before npm ci: Node 24 built-in modules ONLY.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface XmlElement {
  tag: string;
  attrs: [string, string][];
  children: (XmlElement | string)[];
}

function decodeXmlEntities(text: string): string {
  return text.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_match, entity: string) => {
    if (entity === "lt") return "<";
    if (entity === "gt") return ">";
    if (entity === "amp") return "&";
    if (entity === "quot") return '"';
    if (entity === "apos") return "'";
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
  });
}

function encodeXmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function encodeXmlAttr(text: string): string {
  return encodeXmlText(text).replace(/"/g, "&quot;");
}

function parseXml(input: string): XmlElement {
  let pos = 0;
  const len = input.length;

  function skipIgnored(): void {
    while (pos < len) {
      if (/\s/.test(input[pos])) {
        pos++;
      } else if (input.startsWith("<!--", pos)) {
        const end = input.indexOf("-->", pos + 4);
        if (end === -1) throw new Error("unterminated XML comment");
        pos = end + 3;
      } else if (input.startsWith("<?", pos)) {
        const end = input.indexOf("?>", pos + 2);
        if (end === -1) throw new Error("unterminated XML processing instruction");
        pos = end + 2;
      } else {
        break;
      }
    }
  }

  function readName(): string {
    const start = pos;
    while (pos < len && /[A-Za-z0-9_.:-]/.test(input[pos])) pos++;
    if (pos === start) throw new Error(`expected XML name at offset ${pos}`);
    return input.slice(start, pos);
  }

  function skipWs(): void {
    while (pos < len && /\s/.test(input[pos])) pos++;
  }

  function parseElement(): XmlElement {
    if (input[pos] !== "<") throw new Error(`expected '<' at offset ${pos}`);
    pos++;
    const tag = readName();
    const attrs: [string, string][] = [];
    for (;;) {
      skipWs();
      if (input.startsWith("/>", pos)) {
        pos += 2;
        return { tag, attrs, children: [] };
      }
      if (input[pos] === ">") {
        pos++;
        break;
      }
      const attrName = readName();
      skipWs();
      if (input[pos] !== "=") throw new Error(`expected '=' after attribute ${attrName}`);
      pos++;
      skipWs();
      const quote = input[pos];
      if (quote !== '"' && quote !== "'") {
        throw new Error(`expected quoted attribute value for ${attrName}`);
      }
      pos++;
      const valueStart = pos;
      const valueEnd = input.indexOf(quote, pos);
      if (valueEnd === -1) throw new Error(`unterminated attribute value for ${attrName}`);
      attrs.push([attrName, decodeXmlEntities(input.slice(valueStart, valueEnd))]);
      pos = valueEnd + 1;
    }

    const children: (XmlElement | string)[] = [];
    for (;;) {
      if (pos >= len) throw new Error(`unclosed XML element <${tag}>`);
      if (input.startsWith("<!--", pos)) {
        const end = input.indexOf("-->", pos + 4);
        if (end === -1) throw new Error("unterminated XML comment");
        pos = end + 3;
        continue;
      }
      if (input.startsWith("</", pos)) {
        pos += 2;
        const closeTag = readName();
        skipWs();
        if (closeTag !== tag || input[pos] !== ">") {
          throw new Error(`mismatched XML closing tag </${closeTag}> for <${tag}>`);
        }
        pos++;
        return { tag, attrs, children };
      }
      if (input[pos] === "<") {
        children.push(parseElement());
      } else {
        const textStart = pos;
        while (pos < len && input[pos] !== "<") pos++;
        const raw = input.slice(textStart, pos);
        if (raw.trim().length > 0) {
          children.push(decodeXmlEntities(raw));
        }
      }
    }
  }

  skipIgnored();
  const root = parseElement();
  skipIgnored();
  if (pos !== len) throw new Error(`unexpected trailing XML content at offset ${pos}`);
  return root;
}

function serializeElement(node: XmlElement, depth: number): string {
  const indent = "  ".repeat(depth);
  const attrs = node.attrs.map(([k, v]) => ` ${k}="${encodeXmlAttr(v)}"`).join("");
  if (node.children.length === 0) {
    return `${indent}<${node.tag}${attrs} />`;
  }
  const hasElementChild = node.children.some(child => typeof child !== "string");
  if (!hasElementChild) {
    const text = node.children.map(child => encodeXmlText(child as string)).join("");
    return `${indent}<${node.tag}${attrs}>${text}</${node.tag}>`;
  }
  const inner = node.children
    .map(child =>
      typeof child === "string"
        ? `${"  ".repeat(depth + 1)}${encodeXmlText(child)}`
        : serializeElement(child, depth + 1),
    )
    .join("\n");
  return `${indent}<${node.tag}${attrs}>\n${inner}\n${indent}</${node.tag}>`;
}

function serializeXml(root: XmlElement): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n${serializeElement(root, 0)}\n`;
}

function getAttr(node: XmlElement, name: string): string | undefined {
  return node.attrs.find(([k]) => k === name)?.[1];
}

function childElements(node: XmlElement): XmlElement[] {
  return node.children.filter((child): child is XmlElement => typeof child !== "string");
}

function findChild(node: XmlElement, tag: string, attrName?: string, attrValue?: string): XmlElement {
  const found = childElements(node).find(
    child =>
      child.tag === tag &&
      (attrName === undefined || getAttr(child, attrName) === attrValue),
  );
  if (!found) {
    const desc = attrName !== undefined ? `<${tag} ${attrName}="${attrValue}">` : `<${tag}>`;
    throw new Error(`missing expected XML element ${desc} under <${node.tag}>`);
  }
  return found;
}

export function installH8Specs(languages: string): void {
  const ldefs = join(languages, "h8.ldefs");
  const definitions = parseXml(readFileSync(ldefs, "utf8"));
  const language = findChild(definitions, "language", "id", "h8sx:BE:32:advanced");
  const gcc = findChild(language, "compiler", "id", "default");
  const specName = getAttr(gcc, "spec");
  if (!specName) {
    throw new Error("missing spec attribute on default H8SX compiler");
  }
  const original = join(languages, specName);

  // The default belongs to the compiler spec, not to the program's options.
  // Promote the module's existing prototypes without duplicating their ABI rules.
  const index = language.children.indexOf(gcc);
  const conventions = ["__regparam2", "__regparam3"] as const;
  for (let i = 0; i < conventions.length; i++) {
    const name = conventions[i];
    const specRoot = parseXml(readFileSync(original, "utf8"));
    const defaultProto = findChild(specRoot, "default_proto");
    const defaultChildren = childElements(defaultProto);
    if (defaultChildren.length === 0) {
      throw new Error(`missing child prototype inside <default_proto> in ${original}`);
    }
    const existingDefault = defaultChildren[0];
    const prototype = findChild(specRoot, "prototype", "name", name);
    const protoIdx = specRoot.children.indexOf(prototype);
    specRoot.children.splice(protoIdx, 1);
    const defaultIdx = specRoot.children.indexOf(defaultProto);
    specRoot.children.splice(defaultIdx + 1, 0, existingDefault);
    defaultProto.children = [prototype];

    const filename = `ft891_h8_${name.replace(/^__/, "")}.cspec`;
    writeFileSync(join(languages, filename), serializeXml(specRoot), "utf8");
    language.children.splice(index + i + 1, 0, {
      tag: "compiler",
      attrs: [
        ["name", `Renesas ${name}`],
        ["spec", filename],
        ["id", name],
      ],
      children: [],
    });
  }

  writeFileSync(ldefs, serializeXml(definitions), "utf8");
}

if (import.meta.main) {
  const target = process.argv[2];
  if (!target) {
    console.error("usage: node mise/install-ghidra-h8-specs.ts <H8/data/languages>");
    process.exitCode = 2;
  } else {
    installH8Specs(target);
  }
}
