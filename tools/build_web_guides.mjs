// Only publish the operator guides. Technical references stay on GitHub.
const repo = "https://github.com/rwjblue/ft-891-firmware-study/blob/main/";
const site = "https://ft891.n1rwj.com/";
export const guides = {
  recovery: "Recovery",
  "how-the-radio-works": "How the radio works",
  "how-we-studied-it": "How we studied it",
};

function guideLink(href) {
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

export function renderArticle(markdown) {
  const html = Bun.markdown.html(markdown, {
    headings: { ids: true },
    noHtmlBlocks: true,
    noHtmlSpans: true,
    tables: true,
  });
  return new HTMLRewriter().on("a[href]", {
    element(el) {
      el.setAttribute("href", guideLink(el.getAttribute("href")));
    },
  }).transform(html);
}

export async function buildGuides() {
  const articles = [];
  for (const [slug, title] of Object.entries(guides)) {
    const source = await Bun.file(`docs/${slug}.md`).text();
    const article = renderArticle(source);
    articles.push({ slug, title, article });
  }
  return articles;
}
