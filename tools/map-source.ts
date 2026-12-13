import { realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { unescape as unquote } from "node:querystring";

// Preserve the study diagnostics' quoting, including paths with apostrophes.
export function quoted(value: string): string {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  const escaped = value.replaceAll("\\", "\\\\").replaceAll(quote, `\\${quote}`)
    .replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("\t", "\\t")
    .replace(/(?! )[\p{C}\p{Z}]/gu, char => {
      const hex = char.codePointAt(0)!.toString(16);
      if (hex.length <= 2) return `\\x${hex.padStart(2, "0")}`;
      if (hex.length <= 4) return `\\u${hex.padStart(4, "0")}`;
      return `\\U${hex.padStart(8, "0")}`;
    });
  return quote + escaped + quote;
}

function repositoryPath(root: string, source: string): boolean {
  if (!source || isAbsolute(source)) return false;
  try {
    // Resolve symlinks *before* consuming any '..' that follows them.
    const path = relative(root, realpathSync.native(`${root}${sep}${source}`));
    return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
  } catch {
    return false;
  }
}

function pinned(host: string, path: string, query: URLSearchParams): boolean {
  const repo = "/[^/]+/[^/]+/";
  const sha = "[0-9a-fA-F]{40}";
  if (host === "api.github.com" && new RegExp(`^/repos${repo}contents(?:/|$)`).test(path)) {
    const refs = query.getAll("ref");
    return refs.length === 1 && new RegExp(`^${sha}$`).test(refs[0]);
  }
  let prefix: string;
  switch (host.replace(/^www\./, "")) {
    case "github.com": prefix = `${repo}(?:blob|tree|commit|raw)/`; break;
    case "raw.githubusercontent.com": prefix = repo; break;
    case "api.github.com": prefix = `/repos${repo}(?:commits|git/(?:commits|trees))/`; break;
    default: return false;
  }
  return new RegExp(`^${prefix}${sha}(?:/|$)`).test(path);
}

export function checkSource(root: string, source: string): void {
  if (!source.includes("://")) {
    if (!repositoryPath(root, source)) {
      throw new Error(`source ${quoted(source)} must be a repository path or an https URL`);
    }
    return;
  }

  // URL.pathname normalizes dot segments, losing evidence of a pin escape.
  // Keep the original path for both traversal checks and the commit position.
  const match = /^https:\/\/([^/?#\\]+)([^?#]*)/i.exec(source);
  const invalid = `invalid https source ${quoted(source)}`;
  if (!match || match[2].startsWith("\\") || /[\p{White_Space}\x1c-\x1f]/u.test(source)) {
    throw new Error(invalid);
  }
  const [, authority, path] = match;
  const port = /:([^:\]]+)$/.exec(authority.slice(authority.lastIndexOf("@") + 1))?.[1];
  if (port && !/^[0-9]+$/.test(port)) {
    throw new Error(`${invalid}: Port could not be cast to integer value as ${quoted(port)}`);
  }
  if (port && Number(port) > 65535) throw new Error(`${invalid}: Port out of range 0-65535`);
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    throw new Error(invalid);
  }
  const host = url.hostname.replace(/\.$/, "");
  if (host === "github.com" || host.endsWith(".github.com") || host.endsWith(".githubusercontent.com")) {
    const segments = unquote(path).split(/[/\\]/);
    if (segments.some(segment => segment === "." || segment === "..")) {
      throw new Error("GitHub source path must not use dot segments");
    }
    if (!pinned(host, path, url.searchParams)) {
      throw new Error("GitHub source must pin a 40-character commit");
    }
  }
}
