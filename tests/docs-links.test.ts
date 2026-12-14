import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { isIPv6 } from "node:net";
import { dirname, extname, isAbsolute, join } from "node:path";
import { unescape } from "node:querystring";
import { test } from "node:test";
import { documents, readDocument, root } from "./docs.ts";

function headings(text: string) {
  const anchors = new Set<string>();
  for (const line of text.split(/\r\n?|\n/)) {
    const title = /^#+ (.+)$/s.exec(line)?.[1];
    if (title) anchors.add(title.toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, "").replaceAll(" ", "-"));
  }
  return anchors;
}

// Decode byte runs only: malformed escapes must not corrupt adjacent Unicode text.
function unquote(value: string) {
  return value.replace(/(?:%[\da-f]{2})+/gi, unescape);
}

// urlsplit rejects malformed authorities before skipping external links. Don't
// use WHATWG URL here: it also normalizes local paths and validates ports.
function checkAuthority(authority: string) {
  const normalized = authority.replace(/[@:]/g, "").normalize("NFKC");
  assert.doesNotMatch(normalized, /[/?#@:]/, `Invalid URL authority: ${authority}`);
  if (!/[\[\]]/.test(authority)) return;
  const hostPort = authority.slice(authority.lastIndexOf("@") + 1);
  const host = /^\[([^\]]+)\](?=:|$)/.exec(hostPort)?.[1] ?? "";
  const [address, scope, extra] = host.split("%");
  const ipv6 = isIPv6(address) && scope !== "" && extra === undefined;
  assert.ok(ipv6 || /^v[\da-f]+\..+$/i.test(host), `Invalid bracketed host: ${authority}`);
}

function* localLinks(page: string, text: string) {
  for (const [, href] of text.matchAll(/\]\(([^)\p{White_Space}\x1c-\x1f]+)\)/gu)) {
    const url = href.replace(/^[\x00-\x20]+/, "");
    const [prefix, scheme, authority] = /^([a-z][a-z\d+.-]*:)?(?:\/\/([^/?#]*))?/i.exec(url)!;
    if (authority) checkAuthority(authority);
    if (scheme || authority) continue;
    const [location, fragment = ""] = url.slice(prefix.length).split(/#(.*)/s, 2);
    const path = unquote(location.split("?")[0]);
    // Leave .. for the filesystem: a missing directory before it must still fail.
    const target = !path ? page : isAbsolute(path) ? path : `${dirname(page)}/${path}`;
    yield { href, target: target.replace(/(?:\/\.?)+$/, "") || "/", fragment: unquote(fragment) };
  }
}

test("local Markdown links point to existing targets and headings", async t => {
  for (const page of documents()) {
    await t.test(page, () => {
      const path = join(root, page);
      for (const { href, target, fragment } of localLinks(path, readDocument(path))) {
        assert.ok(existsSync(target), `Missing local link target: ${href}`);
        if (fragment && extname(target) === ".md") {
          assert.ok(headings(readDocument(target)).has(fragment), `Missing heading: ${href}`);
        }
      }
    });
  }
});

test("local links split query and fragment before decoding and preserve Unicode anchors", () => {
  const text = "[page](caf%C3%A9%23.md?x#%C3%A9--a_2) [here](#here) [web](//example.org) [mail](mailto:a@b)";
  assert.deepEqual([...localLinks("docs/page.md", text)], [
    { href: "caf%C3%A9%23.md?x#%C3%A9--a_2", target: "docs/café#.md", fragment: "é--a_2" },
    { href: "#here", target: "docs/page.md", fragment: "here" },
  ]);
  assert.deepEqual(headings("## É & `A_2`\r\n#Here"), new Set(["é--a_2"]));
});

test("malformed authorities fail before external links are skipped", () => {
  assert.deepEqual([...localLinks("page.md", "[](//[::1]:bad) [](https://[v1.test]/)")], []);
  assert.throws(() => [...localLinks("page.md", "[](https://[bad/path)")], /Invalid bracketed host/);
  assert.throws(() => [...localLinks("page.md", "[](//example.org／path)")], /Invalid URL authority/);
});
