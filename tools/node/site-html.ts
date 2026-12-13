import assert from "node:assert/strict";
import { Tokenizer, TokenizerMode, type Token } from "parse5";

const voidTags = new Set("area base br col embed hr img input link meta source track wbr".split(" "));
const rawText = new Set(["script", "style", "xmp", "iframe", "noembed", "noframes"]);

export interface SiteElement {
  tag: string;
  attrs: Record<string, string | undefined>;
  children: SiteElement[];
  text: string;
  tail: string;
}

// Use tokens, not a browser DOM: implicit closes, inserted elements and silently
// dropped duplicate attributes would hide differences between the two builds.
export function parsePage(name: string, html: string): SiteElement {
  const stack: SiteElement[] = [];
  const roots: SiteElement[] = [];
  const declarations: string[] = [];

  function data({ chars }: Token.CharacterToken) {
    const parent = stack.at(-1);
    if (!parent) return;
    const child = parent.children.at(-1);
    if (child) child.tail += chars;
    else parent.text += chars;
  }

  const tokenizer = new Tokenizer({ sourceCodeLocationInfo: true }, {
    onDoctype({ location }) {
      assert(location);
      declarations.push(html.slice(location.startOffset, location.endOffset).toLowerCase());
    },
    onStartTag({ tagName: tag, attrs, selfClosing }) {
      const node: SiteElement = {
        tag, attrs: Object.fromEntries(attrs.map(({ name, value }) => [name, value])),
        children: [], text: "", tail: "",
      };
      (stack.at(-1)?.children ?? roots).push(node);
      if (voidTags.has(tag)) return;
      if (selfClosing) {
        assert(tag === "svg" || stack.some(el => el.tag === "svg"), `self-closing ${tag}`);
        return;
      }
      stack.push(node);
      if (rawText.has(tag)) tokenizer.state = TokenizerMode.RAWTEXT;
      if (tag === "textarea" || tag === "title") tokenizer.state = TokenizerMode.RCDATA;
      if (tag === "plaintext") tokenizer.state = TokenizerMode.PLAINTEXT;
    },
    onEndTag({ tagName }) {
      assert(stack.pop()?.tag === tagName, `unexpected </${tagName}>`);
    },
    onCharacter: data,
    onWhitespaceCharacter: data,
    onNullCharacter: data,
    onParseError(error) {
      // Generated artifacts must not depend on lexical error recovery either.
      throw new Error(`${error.code} at ${error.startLine}:${error.startCol}`);
    },
    onComment() {},
    onEof() {},
  });
  try {
    tokenizer.write(html, true);
    assert(declarations.length === 1 && declarations[0] === "<!doctype html>", "expected HTML5 doctype");
    assert(!stack.length, `unclosed tags: ${stack.map(el => el.tag).join(", ")}`);
    assert(roots.length === 1, "expected one document element");
    return roots[0];
  } catch (error) {
    throw new Error(`${name}: invalid HTML (${error instanceof Error ? error.message : error})`);
  }
}

function* walk(node: SiteElement): Generator<SiteElement> {
  yield node;
  for (const child of node.children) yield* walk(child);
}

export function elements(node: SiteElement, tag?: string) {
  return [...walk(node)].filter(el => !tag || el.tag === tag);
}

function* textParts(node: SiteElement): Generator<string> {
  if (node.text) yield node.text;
  for (const child of node.children) {
    yield* textParts(child);
    if (child.tail) yield child.tail;
  }
}

export function words(text = "") {
  // Match str.split() in the reference checker, not JS's BOM-trimming \s.
  return text.split(/[\p{White_Space}\u001c-\u001f]+/u).filter(Boolean);
}

export function text(node: SiteElement) {
  return words([...textParts(node)].join(" ")).join(" ");
}

// Compare structure and content, ignoring comments, layout and attribute order.
// Text after a child belongs to its parent for whitespace preservation.
export function* semantics(node: SiteElement, literal = false): Generator<unknown> {
  literal ||= node.tag === "pre" || node.tag === "textarea";
  yield [node.tag, node.attrs];
  const content = literal ? node.text : words(node.text).join(" ");
  if (node.attrs.type === "importmap") yield JSON.parse(node.text);
  else if (content) yield content;
  for (const child of node.children) {
    yield* semantics(child, literal);
    const tail = literal ? child.tail : words(child.tail).join(" ");
    if (tail) yield tail;
  }
  yield `/${node.tag}`;
}
