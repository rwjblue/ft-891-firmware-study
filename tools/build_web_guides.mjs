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

export function renderGuide(slug, markdown) {
  return guidePage(slug, renderArticle(markdown));
}

function guidePage(slug, article) {
  const links = Object.entries(guides).map(([key, label]) =>
    `<a href="./${key}.html"${key === slug ? ' aria-current="page"' : ''}>${label}</a>`
  ).join(" ");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${guides[slug]} — FT-891 Open Firmware</title>
  <link rel="canonical" href="${site}${slug}.html" />
  <link rel="icon" href="./favicon.svg" />
  <meta name="color-scheme" content="light dark" />
  <script src="./site_theme.js"></script>
  <link rel="stylesheet" href="./style.css" />
</head>
<body>
  <nav class="site-nav" aria-label="Primary">
    <div class="nav-inner">
      <a href="./index.html" class="brand">FT-891 <strong>Open Firmware</strong></a>
      <div class="nav-links">
        <a href="./mods.html">Mods</a>
        <a href="./flash.html">Web Flasher</a>
        <a href="./decoder.html">Version Decoder</a>
        <a href="./simulator.html">Simulator</a>
      </div>
    </div>
  </nav>
  <main class="guide container">
    <nav aria-label="Guides">${links}</nav>
    <article>${article}</article>
    <footer><a href="${repo}docs/${slug}.md">View this guide on GitHub ↗</a></footer>
  </main>
</body>
</html>
`;
}

// Both producers consume exactly the same escaped, link-rewritten article.
export async function buildGuides() {
  const articles = [];
  for (const [slug, title] of Object.entries(guides)) {
    const source = await Bun.file(`docs/${slug}.md`).text();
    const article = renderArticle(source);
    await Bun.write(`sim/web/${slug}.html`, guidePage(slug, article));
    articles.push({ slug, title, article });
  }
  return articles;
}

if (import.meta.main) await buildGuides();
