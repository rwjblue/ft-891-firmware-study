"""Check a prepared document root without starting a server or fetching any assets."""

import argparse
import hashlib
import json
import re
import subprocess
from html.parser import HTMLParser
from itertools import zip_longest
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from xml.etree.ElementTree import TreeBuilder

from tools import build_changelog_index as changelog
from tools.fetch_web_flasher import load_manifest
from tools.sync_web_patches import BUNDLED_PATCH_IDS

REPO = Path(__file__).resolve().parents[1]
WEB = REPO / "sim/web"
OFFLINE = REPO / "site/.check"
SITE = "https://ft891.n1rwj.com/"
ENTRIES = {
    "index.html": "home.js",
    "mods.html": "mods.js",
    "simulator.html": "app.js",
    "flash.html": "flash_ui.js",
    "decoder.html": "decoder.js",
}
GUIDES = {"recovery.html", "how-the-radio-works.html", "how-we-studied-it.html"}
ROUTES = ENTRIES.keys() | GUIDES
# Preserve these three historically published source files. Don't expand this to a glob.
COMPATIBILITY = {"build_wasm.sh", "wasm_api.c", "test_wasm.mjs"}
ASSETS = {
    "style.css",
    "favicon.svg",
    "og-card.png",
    "demo-walkthrough.mp4",
    "demo-walkthrough.webm",
    "demo-walkthrough-poster.jpg",
    "ft891sim.wasm",
    "build_id.js",
    "catalog.js",
    "controls_meta.js",
    "decoder_changes.js",
    "fram_backup.js",
    "fw_cache.js",
    "mod_previews.js",
    "patch_evidence.js",
    "patcher.js",
    "radio_lock.js",
    "sfl_zip.js",
    "sha256.js",
    "sim_helpers.js",
    "site_theme.js",
    "supersession.js",
    "version_report.js",
    "walkthrough.js",
    *ENTRIES.values(),
    *COMPATIBILITY,
    *(f"patches/{name}.patch.json" for name in BUNDLED_PATCH_IDS),
}
INDEX = "changelog_index.json"
VENDOR = "vendor/891flash/"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inventory(root):
    require(root.is_dir() and not root.is_symlink(), f"not a site directory: {root}")
    files = set()
    for path in root.rglob("*"):
        require(not path.is_symlink(), f"symlink: {path}")
        if not path.is_dir():
            require(path.is_file(), f"not a regular file: {path}")
            files.add(path.relative_to(root).as_posix())
    return files


def check_writer(root, pin):
    meta = json.loads((root / VENDOR / "meta.json").read_text())
    require(
        meta.get("unpinned") is False
        and meta == {**pin, "unpinned": False, "source": "remote"},
        "writer metadata mismatch",
    )
    hashes = {}
    for name, digest in pin["files_sha256"].items():
        require(
            sha256(root / VENDOR / name) == digest, f"writer SHA-256 mismatch: {name}"
        )
        hashes[VENDOR + name] = digest
    return hashes


def asset_paths(full):
    paths = ASSETS | {INDEX}
    if full:
        paths.update(VENDOR + name for name in load_manifest()["files_sha256"])
        paths.add(VENDOR + "meta.json")
    return paths


def check_assets(root, published_patches, pin):
    expected = asset_paths(bool(published_patches)) | ROUTES
    actual = inventory(root)
    require(
        actual == expected,
        f"missing {sorted(expected - actual)}, extra {sorted(actual - expected)}",
    )
    hashes = {name: sha256(root / name) for name in sorted(ASSETS)}
    for name, digest in hashes.items():
        require(digest == sha256(WEB / name), f"SHA-256 mismatch: {name}")
    require((root / "ft891sim.wasm").read_bytes().startswith(b"\0asm"), "invalid WASM")
    revision = changelog.published_revision(web_dir=root)
    sources = [("ft-891-firmware-study", REPO / "CHANGELOG.md")]
    if published_patches:
        sources.append(
            ("ft-891-patches", changelog.published_archive(published_patches, revision))
        )
        hashes.update(check_writer(root, pin))
    # Recompute from the same inputs, not from a previous deployment's dates/counts.
    index = json.loads((root / INDEX).read_text())
    expected_index = changelog.build_changelog_index(sources)
    if published_patches:
        require(
            set(expected_index["repoVersions"]) == set(expected_index["sources"]),
            "missing source revision",
        )
    for field, value in expected_index.items():
        require(index.get(field) == value, f"{INDEX}: stale or missing {field}")
    require(index.keys() == expected_index.keys(), f"{INDEX}: unexpected fields")
    return hashes


def generated_inputs(root):
    # Re-render articles and scan the candidate's actual modules in memory.
    # Never use the emitted HTML as its own oracle or execute its scripts.
    result = subprocess.run(
        [
            "bun",
            "-e",
            """
          import { guides, renderArticle } from './tools/build_web_guides.mjs';
          import { moduleScripts } from './tools/sync_web_modules.mjs';
          const [, root, entries] = process.argv;
          const scripts = {};
          for (const [page, file] of Object.entries(JSON.parse(entries))) {
            scripts[page] = moduleScripts(root, file.slice(0, -3));
          }
          const pages = {};
          for (const slug of Object.keys(guides)) {
            pages[slug + '.html'] = renderArticle(await Bun.file(`docs/${slug}.md`).text());
          }
          console.log(JSON.stringify({pages, scripts}));
        """,
            str(root.resolve()),
            json.dumps(ENTRIES),
        ],
        cwd=REPO,
        check=True,
        capture_output=True,
        text=True,
    )
    data = json.loads(result.stdout)
    require(data["pages"].keys() == GUIDES, "unexpected guide routes")
    return data["pages"], data["scripts"]


class Document(HTMLParser):
    """Build the tree of the site's explicitly closed tags; no browser repair."""

    void = set("area base br col embed hr img input link meta source track wbr".split())

    def __init__(self, html):
        super().__init__()
        self.tree = TreeBuilder()
        self.stack = []
        self.declarations = []
        self.feed(html)
        self.close()
        require(self.declarations == ["doctype html"], "expected HTML5 doctype")
        require(not self.stack, f"unclosed tags: {self.stack}")
        self.doc = self.tree.close()

    def handle_decl(self, decl):
        self.declarations.append(decl.lower())

    def handle_starttag(self, tag, attrs):
        require(len(dict(attrs)) == len(attrs), f"duplicate attribute on {tag}")
        self.tree.start(tag, {k: v or "" for k, v in attrs})
        if tag in self.void:
            self.tree.end(tag)
        else:
            self.stack.append(tag)

    def handle_startendtag(self, tag, attrs):
        # Browsers ignore the slash on non-void HTML tags like <script src=.../>.
        if tag in self.void:
            self.handle_starttag(tag, attrs)
        else:
            require(tag == "svg" or "svg" in self.stack, f"self-closing {tag}")
            super().handle_startendtag(tag, attrs)

    def handle_endtag(self, tag):
        require(self.stack and self.stack[-1] == tag, f"unexpected </{tag}>")
        self.stack.pop()
        self.tree.end(tag)

    def handle_data(self, data):
        self.tree.data(data)


def semantics(node, literal=False):
    """Compare markup ignoring comments, indentation and attribute order."""
    literal = literal or node.tag in ("pre", "textarea")
    yield node.tag, node.attrib
    if node.get("type") == "importmap":
        yield json.loads(node.text)
    elif node.text and (literal or node.text.strip()):
        yield node.text if literal else " ".join(node.text.split())
    for child in node:
        yield from semantics(child, literal)
        if child.tail and (literal or child.tail.strip()):
            yield child.tail if literal else " ".join(child.tail.split())
    yield "/" + node.tag


def check_scripts(page, doc, root, generated):
    scripts = list(doc.iter("script"))
    theme = doc.find("head/script")
    require(
        theme is not None and theme.attrib == {"src": "./site_theme.js"},
        "blocking theme script",
    )
    styles = doc.findall('head/link[@rel="stylesheet"]')
    head = list(doc.find("head"))
    query = {
        "mods.html": "?ui=274",
        "flash.html": "?ui=274",
        "decoder.html": "?ui=274",
        "simulator.html": "?ui=275",
    }.get(page, "")
    require(
        styles
        and styles[-1].get("href") == "./style.css" + query
        and head.index(theme) < head.index(styles[0]),
        "expected theme before CSS and exact stylesheet URL",
    )
    if page in GUIDES:
        require(scripts == [theme], "guide script")
        return

    entry = ENTRIES[page]
    require(
        [s.get("type") for s in scripts] == [None, "importmap", "module"],
        "script order",
    )
    require(
        doc.find('.//link[@rel="modulepreload"]') is None, "unexpected module preload"
    )
    expected = Document(f"<!doctype html><html>{generated[page]}</html>").doc
    require(
        list(semantics(scripts[1])) == list(semantics(expected[0])), "stale import map"
    )
    require(
        list(semantics(scripts[2])) == list(semantics(expected[1])),
        "stale module entry",
    )
    lookups = re.findall(
        r"""(?:\$|document\.getElementById)\(\s*["']([\w-]+)["']\s*\)""",
        (root / entry).read_text(),
    )
    ids = {el.get("id") for el in doc.iter()}
    require(
        lookups and not set(lookups) - ids,
        f"{entry}: missing DOM IDs {sorted(set(lookups) - ids)}",
    )


def check_attribution(page, doc, nav, meta):
    def text(el):
        return " ".join(" ".join(el.itertext()).split())

    owner = "https://github.com/rwjblue"
    upstream = "https://github.com/fventuri"
    badge = nav.find('.//a[@class="collab-badge"]')
    badges = [el for el in doc.iter() if "collab-badge" in el.get("class", "").split()]
    require(
        badges == [badge]
        and text(badge) == "N1RWJ"
        and badge.get("href") == owner
        and badge.get("title") == "Built by Robert Jackson (N1RWJ)"
        and badge.get("target") == "_blank"
        and "noopener" in badge.get("rel", "").split(),
        "single N1RWJ nav badge",
    )
    footer = doc.find("body/footer")
    credits = [
        owner + "/ft-891-firmware-study",
        owner + "/ft-891-patches",
        upstream + "/891flash",
        upstream + "/ft891-internals",
        owner,
        upstream,
    ]
    links = [a.get("href") for a in footer.iter("a")]
    require([url for url in links if url in credits] == credits, "footer credit order")
    if page == "index.html":
        byline = doc.find('.//p[@class="hero-byline"]')
        require(
            text(byline) == "By Robert Jackson N1RWJ"
            and byline.find("a").get("href") == owner,
            "Overview byline",
        )
    if page == "flash.html":
        eyebrow = doc.find('.//span[@class="section-tag"]')
        require(
            "Built on 891flash (K4VZ)" in text(eyebrow)
            and eyebrow.find("a").get("href") == upstream + "/891flash",
            "Flash engine credit",
        )
    # Decoder ships a smaller set of social tags, without either alt field.
    if page != "decoder.html":
        alt = meta.get("og:image:alt")
        require(
            alt and alt == meta.get("twitter:image:alt") and "K4VZ × N1RWJ" not in alt,
            "social alt text",
        )


def check_shell(page, doc):
    canonical = SITE if page == "index.html" else SITE + page
    require(doc.get("lang") == "en" and doc.findtext("head/title"), "language or title")
    require(
        doc.find('head/link[@rel="icon"][@href="./favicon.svg"]') is not None, "favicon"
    )
    require(
        doc.find('head/meta[@name="color-scheme"][@content="light dark"]') is not None,
        "theme choices",
    )
    require(doc.find(".//base") is None, "relative URL base")
    require(
        [el.get("href") for el in doc.findall('head/link[@rel="canonical"]')]
        == [canonical],
        "canonical URL",
    )
    body_class = {
        "mods.html": "mods-page",
        "simulator.html": "sim-page",
        "flash.html": "flash-page",
    }.get(page)
    require(doc.find("body").get("class") == body_class, "body class")
    nav = doc.find('body/nav[@aria-label="Primary"]')
    require(
        nav is not None and nav.find('./div[@class="nav-inner"]') is not None,
        "theme mount",
    )
    active = [a.get("href") for a in doc.findall('.//a[@aria-current="page"]')]
    require(active == ["./" + page], "active route")
    sections = [nav, doc.find("body/footer")] if page in ENTRIES else [nav]
    for section in sections:
        links = {
            a.get("href") for a in section.iter("a") if "".join(a.itertext()).strip()
        }
        require(
            all("./" + name in links for name in ENTRIES), "navigation links or names"
        )
    if page in ENTRIES:
        meta = {
            el.get("property") or el.get("name"): el.get("content")
            for el in doc.findall("head/meta")
        }
        require(
            meta.get("og:url") == canonical
            and meta.get("twitter:card") == "summary_large_image"
            and meta.get("og:image")
            == meta.get("twitter:image")
            == SITE + "og-card.png",
            "social metadata",
        )
        check_attribution(page, doc, nav, meta)


def check_links(page, pages):
    doc = pages[page]
    ids = [el.get("id") for el in doc.iter() if "id" in el.attrib]
    require(len(ids) == len(set(ids)), "duplicate IDs")
    anchors = {
        "index.html": {"ecosystem"},
        "mods.html": {"controls-guide"},
        "recovery.html": {
            "before-changing-firmware",
            "if-programming-fails",
            "why-main-and-panel-differ",
        },
        "how-the-radio-works.html": {"three-processors-two-paths"},
    }
    missing = anchors.get(page, set()) - set(ids)
    require(not missing, f"missing deep links: {sorted(missing)}")
    for el in doc.iter():
        for attr in ("for", "aria-labelledby", "aria-controls", "aria-describedby"):
            for label in el.get(attr, "").split():
                require(label in ids, f"{attr} references missing {label}")
        for attr in ("href", "src", "poster"):
            if attr not in el.attrib:
                continue
            url = urlsplit(urljoin(SITE + page, el.get(attr)))
            if url.netloc != urlsplit(SITE).netloc:
                continue
            path = url.path[1:] or "index.html"
            require(path in ROUTES | ASSETS, f"bad local target: {path}")
            handled_by_js = path == "flash.html" and url.fragment in {
                "backup",
                "fram",
                "decode",
                "decoder",
            }
            if url.fragment and not handled_by_js:
                require(
                    path in pages
                    and any(x.get("id") == url.fragment for x in pages[path].iter()),
                    f"bad anchor: {url.fragment}",
                )


def check_controls(page, doc, ref):
    if page == "flash.html":
        require(
            doc.find('.//*[@id="panel-verification"]').get("data-ref") == ref,
            "engine ref",
        )
        require(
            doc.find('body//button[@id="btn-run-flash"][@disabled]') is not None,
            "disabled Flash action",
        )
        require(
            "Flashing firmware carries risk; keep verified radio backups and unmodified stock firmware on hand."
            in " ".join(" ".join(doc.find("body/footer").itertext()).split()),
            "Flash risk notice",
        )
        for name in ("chk-dry-run", "chk-skip-cat", "chk-confirm-erase"):
            box = doc.find(f'.//*[@id="{name}"]')
            require(
                box.tag == "input"
                and box.get("type") == "checkbox"
                and ("checked" in box.attrib) == (name == "chk-dry-run")
                and box.get("autocomplete") == "off"
                and "disabled" in box.attrib,
                name,
            )
    if page == "mods.html":
        require(
            doc.find('body/div[@id="mod-detail-modal"]') is not None,
            "dialog must be a body child",
        )


def parse_page(name, html):
    try:
        return Document(html).doc
    except (AssertionError, ValueError) as exc:
        raise ValueError(f"{name}: invalid HTML ({exc})") from exc


def check_guide(name, doc, article):
    main = doc.find("body/main[@class='guide container']")
    require(main is not None, "guide container")
    links = main.findall("nav[@aria-label='Guides']/a")
    require(
        {a.get("href") for a in links} == {"./" + page for page in GUIDES},
        "guide links",
    )
    source = (
        "https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/"
        + Path(name).stem
        + ".md"
    )
    require(main.find(f"footer/a[@href='{source}']") is not None, "guide source")
    articles = main.findall("article")
    require(len(articles) == 1, "one guide article")
    expected = parse_page(name, f"<!doctype html><article>{article}</article>")
    for before, after in zip_longest(semantics(expected), semantics(articles[0])):
        require(before == after, f"guide article: expected {before!r}, got {after!r}")


def check_site(root, published_patches=None):
    pin = load_manifest()
    hashes = check_assets(root, published_patches, pin)
    articles, generated = generated_inputs(root)
    pages = {
        name: parse_page(name, (root / name).read_text()) for name in sorted(ROUTES)
    }
    for name, page in pages.items():
        try:
            check_shell(name, page)
            check_links(name, pages)
            check_controls(name, page, pin["ref"])
            check_scripts(name, page, root, generated)
            if name in GUIDES:
                check_guide(name, page, articles[name])
        except (ValueError, KeyError, AttributeError, TypeError) as exc:
            raise ValueError(f"{name}: {exc}") from exc
    return hashes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--root",
        type=Path,
        default=OFFLINE,
        help="prepared document root (default site/.check)",
    )
    parser.add_argument(
        "--published-patches",
        type=Path,
        help="require full writer and two-source index using this pinned notes checkout",
    )
    parser.add_argument(
        "--manifest", action="store_true", help="print copied asset digests"
    )
    args = parser.parse_args()
    try:
        hashes = check_site(args.root, args.published_patches)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    if args.manifest:
        for path, digest in sorted(hashes.items()):
            print(digest, path, sep="  ")
    else:
        print(
            f"{len(ROUTES)} routes, {len(hashes)} byte-matched assets and generated metadata passed"
        )


if __name__ == "__main__":
    main()
