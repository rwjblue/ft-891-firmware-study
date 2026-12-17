import { readFileSync } from "node:fs";
import MarkdownIt from "markdown-it";

// Only publish the operator guides. Technical references stay on GitHub.
const repo = "https://github.com/rwjblue/ft-891-firmware-study/blob/main/";
const site = "https://ft891.n1rwj.com/";
export const guides: Readonly<Record<string, string>> = {
  faq: "FAQ",
  recovery: "Recovery",
  "how-the-radio-works": "How the radio works",
  "how-we-studied-it": "How we studied it",
};

function guideLink(href: string): string {
  if (href.startsWith("#")) return href;
  const target = new URL(href, repo + "docs/");
  if (target.protocol !== "https:" && target.protocol !== "http:") {
    throw new Error(`Unsupported guide link: ${href}`);
  }
  for (const slug of Object.keys(guides)) {
    if (target.href.split("#")[0] === repo + "docs/" + slug + ".md") {
      return "./" + slug + ".html" + target.hash;
    }
  }
  return target.href.startsWith(site) ? "./" + target.href.slice(site.length) : target.href;
}

export function renderArticle(markdown: string): string {
  const md = new MarkdownIt({ html: false, xhtmlOut: true }).disable("autolink");
  // Reject unsafe destinations during parsing, before an invalid link can
  // silently turn into text. Rewrite only anchors and let the renderer escape.
  md.validateLink = href => {
    guideLink(href);
    return true;
  };
  md.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
    const link = tokens[index];
    const href = link.attrGet("href");
    if (typeof href !== "string") throw new Error("Missing guide link destination");
    link.attrSet("href", guideLink(href));
    return renderer.renderToken(tokens, index, options);
  };

  // Published fragments use lower-case ASCII from inline text (including
  // code), with a per-article suffix for repeated headings.
  const counts = new Map<string, number>();
  md.renderer.rules.heading_open = (tokens, index, options, _env, renderer) => {
    const title = tokens[index + 1].children!.map(token => token.content).join("");
    const id = title.replace(/[^A-Za-z0-9 -]/g, "").toLowerCase().replace(/[ -]+/g, "-").replace(/^-|-$/g, "");
    const count = counts.get(id) ?? 0;
    counts.set(id, count + 1);
    tokens[index].attrSet("id", count ? `${id}-${count}` : id);
    return renderer.renderToken(tokens, index, options);
  };

  // Match the existing one-line table rows without changing cell contents.
  for (const rule of ["tr_open", "th_close", "td_close"]) {
    md.renderer.rules[rule] = (tokens, index, options, _env, renderer) =>
      renderer.renderToken(tokens, index, options).trimEnd();
  }
  return md.render(markdown);
}

export function buildGuides() {
  return Object.entries(guides).map(([slug, title]) => {
    const source = readFileSync(`docs/${slug}.md`, "utf8");
    const article = renderArticle(source);
    return { slug, title, article };
  });
}
