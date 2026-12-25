import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseJs, type Expression, type ObjectExpression, type Property } from "acorn";
import { parseToml } from "./toml.ts";

const repoRoot = join(import.meta.dirname, "..");
const defaultCatalog = join(repoRoot, "site/web/catalog.js");
const upstreamFlashRepo = "rwjblue/891flash";
const legacyPreV2BundleRevision = "967e252d96a0a0040f6e74b0156662c04ce94417";
const sha40Re = /^[0-9a-f]{40}$/;
const sha64Re = /^[0-9a-f]{64}$/;
const upstreamPatchIdRe = /^[a-z0-9_-]+$/;
const upstreamPatchFileRe = /^ft891_[a-z0-9_-]+\.patch\.json$/;
const upstreamPatchVersionRe = /^\d+\.\d+(?:\.\d+)?$/;

export interface UpstreamFlashPatchEntry {
  file: string;
  version: string;
  sha256: string;
}

export type UpstreamFlashPin =
  | {
      schema: "v2";
      repo: string;
      revision: string;
      recommended: string[];
      patches: Record<string, UpstreamFlashPatchEntry>;
    }
  | {
      schema: "legacy";
      repo: string;
      revision: string;
      recommendedSha256: Record<string, string>;
    };

export interface CatalogRemotePatch {
  id: string;
  name?: string;
  file: string;
  version: string;
  sha256: string;
}

export interface CatalogUpstreamPins {
  patchesRepoPin: string | null;
  patchesRef: string | null;
  engineRef: string | null;
  legacyRef: boolean;
  remotePatches: CatalogRemotePatch[];
}

function readUtf8(path: string): string {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
    .decode(readFileSync(path))
    .replace(/\r\n?/g, "\n");
}

function propKeyName(prop: Property): string | null {
  if (prop.computed) return null;
  if (prop.key.type === "Identifier") return prop.key.name;
  if (prop.key.type === "Literal" && typeof prop.key.value === "string") return prop.key.value;
  return null;
}

function objectProps(obj: ObjectExpression): Map<string, Expression> {
  const map = new Map<string, Expression>();
  for (const prop of obj.properties) {
    if (prop.type !== "Property") continue;
    const key = propKeyName(prop);
    if (key !== null) map.set(key, prop.value);
  }
  return map;
}

function stringLiteral(expr: Expression | undefined): string | null {
  return expr?.type === "Literal" && typeof expr.value === "string" ? expr.value : null;
}

function remoteFileFromUrlExpr(expr: Expression | undefined): string | null {
  if (!expr) return null;
  if (expr.type === "TemplateLiteral" && expr.expressions.length === 1 &&
      expr.expressions[0].type === "Identifier" && expr.expressions[0].name === "FLASH_891_RAW_BASE" &&
      expr.quasis[0].value.cooked === "") {
    const tail = expr.quasis[1].value.cooked;
    if (tail?.startsWith("/")) {
      const file = tail.slice(1);
      return upstreamPatchFileRe.test(file) ? file : null;
    }
  }
  if (expr.type === "Literal" && typeof expr.value === "string") {
    const slash = expr.value.lastIndexOf("/");
    if (slash >= 0) {
      const file = expr.value.slice(slash + 1);
      return upstreamPatchFileRe.test(file) ? file : null;
    }
  }
  return null;
}

export function parseCatalogUpstreamPins(
  catalogText: string,
  sourceLabel = "site/web/catalog.js",
  { allowLegacyRef = false }: { allowLegacyRef?: boolean } = {},
): CatalogUpstreamPins {
  const ast = parseJs(catalogText, { sourceType: "module", ecmaVersion: "latest" });
  let patchesRepoPin: string | null = null;
  let patchesRepoPinCount = 0;
  let patchesRef: string | null = null;
  let patchesRefCount = 0;
  let legacyFlashRef: string | null = null;
  let legacyFlashRefCount = 0;
  let engineRef: string | null = null;
  let engineRefCount = 0;
  const sourceArrays: Expression[] = [];

  for (const stmt of ast.body) {
    if (stmt.type !== "ExportNamedDeclaration" || stmt.declaration?.type !== "VariableDeclaration") continue;
    for (const decl of stmt.declaration.declarations) {
      if (decl.id.type !== "Identifier" || !decl.init) continue;
      const name = decl.id.name;
      if (name === "PATCHES_REPO_BASE") {
        patchesRepoPinCount++;
        const raw = stringLiteral(decl.init);
        const match = raw?.match(/^https:\/\/github\.com\/rwjblue\/ft-891-patches\/blob\/([0-9a-f]{40})$/);
        patchesRepoPin = match?.[1] ?? null;
      } else if (name === "FLASH_891_PATCHES_REF") {
        patchesRefCount++;
        const raw = stringLiteral(decl.init);
        if (!raw || !sha40Re.test(raw)) {
          throw new Error(`${sourceLabel}: FLASH_891_PATCHES_REF must be a 40-char lowercase hex SHA`);
        }
        patchesRef = raw;
      } else if (name === "FLASH_891_REF" && allowLegacyRef) {
        legacyFlashRefCount++;
        const raw = stringLiteral(decl.init);
        if (!raw || !sha40Re.test(raw)) {
          throw new Error(`${sourceLabel}: FLASH_891_REF must be a 40-char lowercase hex SHA`);
        }
        legacyFlashRef = raw;
      } else if (name === "FLASH_891_ENGINE_REF") {
        engineRefCount++;
        const raw = stringLiteral(decl.init);
        if (!raw || !sha40Re.test(raw)) {
          throw new Error(`${sourceLabel}: FLASH_891_ENGINE_REF must be a 40-char lowercase hex SHA`);
        }
        engineRef = raw;
      } else if (name === "PATCH_CATALOG" || name === "GRID_PROVIDERS") {
        sourceArrays.push(decl.init);
      }
    }
  }
  if (patchesRepoPinCount > 1) throw new Error(`${sourceLabel}: duplicate PATCHES_REPO_BASE`);
  if (patchesRefCount > 1) throw new Error(`${sourceLabel}: duplicate FLASH_891_PATCHES_REF`);
  if (legacyFlashRefCount > 1) throw new Error(`${sourceLabel}: duplicate FLASH_891_REF`);
  if (engineRefCount > 1) throw new Error(`${sourceLabel}: duplicate FLASH_891_ENGINE_REF`);
  const legacyRef = allowLegacyRef && patchesRef === null && legacyFlashRef !== null;
  if (legacyRef) patchesRef = legacyFlashRef;

  const remotePatches: CatalogRemotePatch[] = [];
  const seen = new Set<string>();
  for (const sourceArray of sourceArrays) {
    let arr: Expression | null = sourceArray;
    if (arr.type === "CallExpression" && arr.arguments.length === 1 &&
        arr.arguments[0].type !== "SpreadElement") {
      arr = arr.arguments[0];
    }
    while (arr?.type === "CallExpression" && arr.callee.type === "MemberExpression" &&
        arr.callee.object.type !== "Super") {
      arr = arr.callee.object;
    }
    if (arr?.type === "ArrayExpression") {
      for (const el of arr.elements) {
        if (!el || el.type !== "ObjectExpression") continue;
        const props = objectProps(el);
        const sourceExpr = props.get("source");
        if (!sourceExpr || sourceExpr.type !== "ObjectExpression") continue;
        const srcProps = objectProps(sourceExpr);
        if (stringLiteral(srcProps.get("type")) !== "remote") continue;
        const id = stringLiteral(props.get("id"));
        const version = stringLiteral(props.get("version"));
        const file = remoteFileFromUrlExpr(srcProps.get("url"));
        const sha = stringLiteral(srcProps.get("sha256"));
        if (!id || !upstreamPatchIdRe.test(id) || seen.has(id)) {
          throw new Error(`${sourceLabel}: invalid or duplicate remote patch ID ${JSON.stringify(id)}`);
        }
        if (!version || !upstreamPatchVersionRe.test(version)) {
          throw new Error(`${sourceLabel}: invalid remote patch version for ${id}`);
        }
        if (!file) {
          throw new Error(`${sourceLabel}: invalid remote patch URL for ${id}`);
        }
        if (!sha || !sha64Re.test(sha)) {
          throw new Error(`${sourceLabel}: invalid remote patch sha256 for ${id}`);
        }
        seen.add(id);
        const displayName = stringLiteral(props.get("name")) ?? stringLiteral(props.get("shortName")) ?? undefined;
        remotePatches.push({ id, name: displayName, file, version, sha256: sha });
      }
    }
  }
  if (remotePatches.length > 0 && !patchesRef) {
    throw new Error(`${sourceLabel}: remote catalog entries require FLASH_891_PATCHES_REF`);
  }
  if (patchesRef && remotePatches.length === 0) {
    throw new Error(`${sourceLabel}: FLASH_891_PATCHES_REF set without any remote catalog entries`);
  }
  return { patchesRepoPin, patchesRef, engineRef, legacyRef, remotePatches };
}

export function computeUpstreamPatchesSha256(
  repo: string,
  revision: string,
  entries: readonly { id: string; file: string; version: string; sha256: string }[],
): string {
  if (repo !== upstreamFlashRepo) throw new Error(`invalid upstream 891flash repo: ${repo}`);
  if (!sha40Re.test(revision)) throw new Error(`invalid upstream 891flash revision: ${revision}`);
  if (!entries.length) throw new Error("expected at least one upstream patch entry");
  const sorted = [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const seen = new Set<string>();
  const lines = [`repo ${repo}\n`, `revision ${revision}\n`];
  for (const entry of sorted) {
    if (seen.has(entry.id)) throw new Error(`duplicate upstream patch ID: ${entry.id}`);
    seen.add(entry.id);
    lines.push(`${entry.id} ${entry.file} ${entry.version} ${entry.sha256}\n`);
  }
  return createHash("sha256").update(lines.join(""), "utf8").digest("hex");
}

export function catalogUpstreamPatchesSha256(catalogPath = defaultCatalog): string | null {
  const { patchesRef, remotePatches } = parseCatalogUpstreamPins(readUtf8(catalogPath), catalogPath);
  if (!patchesRef || !remotePatches.length) return null;
  return computeUpstreamPatchesSha256(upstreamFlashRepo, patchesRef, remotePatches);
}

export function parseUpstreamFlashPin(
  tomlText: string,
  sourceLabel: string,
  { allowLegacyRevision }: { allowLegacyRevision?: string } = {},
): UpstreamFlashPin {
  let raw: Record<string, unknown>;
  try {
    raw = parseToml(tomlText);
  } catch (error) {
    throw new Error(`${sourceLabel}: ${error instanceof Error ? error.message : error}`);
  }
  if (!Object.hasOwn(raw, "patches") && Object.hasOwn(raw, "recommended_sha256")) {
    if (allowLegacyRevision !== legacyPreV2BundleRevision) {
      throw new Error(`${sourceLabel}: legacy [recommended_sha256] schema is not supported; expand data/891flash.toml to [patches.*]`);
    }
    const revision = raw.revision;
    if (typeof revision !== "string" || !sha40Re.test(revision)) {
      throw new Error(`${sourceLabel}: invalid legacy 891flash revision`);
    }
    const rec = raw.recommended_sha256;
    if (!rec || typeof rec !== "object" || Array.isArray(rec)) {
      throw new Error(`${sourceLabel}: invalid legacy [recommended_sha256] table`);
    }
    const recommendedSha256: Record<string, string> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (typeof v !== "string" || !sha64Re.test(v)) {
        throw new Error(`${sourceLabel}: invalid legacy SHA-256 for ${k}`);
      }
      recommendedSha256[k] = v;
    }
    return { schema: "legacy", repo: upstreamFlashRepo, revision, recommendedSha256 };
  }

  const allowedTop = new Set(["repo", "revision", "recommended", "patches"]);
  for (const key of allowedTop) {
    if (!Object.hasOwn(raw, key)) throw new Error(`${sourceLabel}: missing required key ${key}`);
  }
  for (const key of Object.keys(raw)) {
    if (!allowedTop.has(key)) throw new Error(`${sourceLabel}: unexpected key ${key}`);
  }
  if (raw.repo !== upstreamFlashRepo) {
    throw new Error(`${sourceLabel}: repo must be ${upstreamFlashRepo}, got ${String(raw.repo)}`);
  }
  if (typeof raw.revision !== "string" || !sha40Re.test(raw.revision)) {
    throw new Error(`${sourceLabel}: revision must be 40 lowercase hex chars`);
  }
  const patchesRaw = raw.patches;
  if (!patchesRaw || typeof patchesRaw !== "object" || Array.isArray(patchesRaw) || !Object.keys(patchesRaw).length) {
    throw new Error(`${sourceLabel}: [patches] must be a non-empty table`);
  }
  const patches: Record<string, UpstreamFlashPatchEntry> = {};
  const seenFiles = new Set<string>();
  const allowedEntryKeys = new Set(["file", "version", "sha256"]);
  for (const [id, entryRaw] of Object.entries(patchesRaw)) {
    if (!upstreamPatchIdRe.test(id) || id.startsWith("ft891_")) {
      throw new Error(`${sourceLabel}: invalid patch ID ${id}`);
    }
    if (!entryRaw || typeof entryRaw !== "object" || Array.isArray(entryRaw)) {
      throw new Error(`${sourceLabel}: [patches.${id}] must be a table`);
    }
    const entryObj = entryRaw as Record<string, unknown>;
    for (const key of allowedEntryKeys) {
      if (!Object.hasOwn(entryObj, key)) throw new Error(`${sourceLabel}: [patches.${id}] missing ${key}`);
    }
    for (const key of Object.keys(entryObj)) {
      if (!allowedEntryKeys.has(key)) throw new Error(`${sourceLabel}: [patches.${id}] unexpected key ${key}`);
    }
    const { file, version, sha256: digest } = entryObj;
    if (typeof file !== "string" || !upstreamPatchFileRe.test(file) || seenFiles.has(file)) {
      throw new Error(`${sourceLabel}: [patches.${id}].file is invalid or duplicated`);
    }
    seenFiles.add(file);
    if (typeof version !== "string" || !upstreamPatchVersionRe.test(version)) {
      throw new Error(`${sourceLabel}: [patches.${id}].version is invalid`);
    }
    if (typeof digest !== "string" || !sha64Re.test(digest)) {
      throw new Error(`${sourceLabel}: [patches.${id}].sha256 must be 64 lowercase hex chars`);
    }
    patches[id] = { file, version, sha256: digest };
  }
  const recommendedRaw = raw.recommended;
  if (!Array.isArray(recommendedRaw) || !recommendedRaw.length) {
    throw new Error(`${sourceLabel}: recommended must be a non-empty array`);
  }
  const seenRec = new Set<string>();
  const recommended: string[] = [];
  for (const item of recommendedRaw) {
    if (typeof item !== "string" || !Object.hasOwn(patches, item) || seenRec.has(item)) {
      throw new Error(`${sourceLabel}: invalid or duplicate recommended entry ${String(item)}`);
    }
    seenRec.add(item);
    recommended.push(item);
  }
  return { schema: "v2", repo: upstreamFlashRepo, revision: raw.revision, recommended, patches };
}

export function verifyUpstreamFlashPinMatchesCatalog(
  tomlText: string,
  sourceLabel: string,
  catalogPath = defaultCatalog,
  { bundleRevision, expectedDigest }: { bundleRevision?: string; expectedDigest?: string } = {},
): void {
  const catalog = parseCatalogUpstreamPins(readUtf8(catalogPath), catalogPath);
  if (!catalog.remotePatches.length || !catalog.patchesRef) return;
  const pin = parseUpstreamFlashPin(tomlText, sourceLabel, { allowLegacyRevision: bundleRevision });
  if (pin.revision !== catalog.patchesRef) {
    throw new Error(
      `${catalogPath}: FLASH_891_PATCHES_REF (${catalog.patchesRef}) does not match ${sourceLabel} revision (${pin.revision})`,
    );
  }
  const catalogDigest = computeUpstreamPatchesSha256(upstreamFlashRepo, catalog.patchesRef, catalog.remotePatches);
  if (expectedDigest !== undefined && expectedDigest !== catalogDigest) {
    throw new Error(`${catalogPath}: upstream_patches_sha256 mismatch (expected ${expectedDigest}, catalog has ${catalogDigest})`);
  }
  if (pin.schema === "v2") {
    for (const remote of catalog.remotePatches) {
      const pinned = pin.patches[remote.id];
      if (!pinned) {
        throw new Error(`${catalogPath}: remote patch ${remote.id} is missing from ${sourceLabel}`);
      }
      if (pinned.file !== remote.file) {
        throw new Error(`${catalogPath}: remote patch ${remote.id} file (${remote.file}) differs from ${sourceLabel} (${pinned.file})`);
      }
      if (pinned.version !== remote.version) {
        throw new Error(`${catalogPath}: remote patch ${remote.id} version (${remote.version}) differs from ${sourceLabel} (${pinned.version})`);
      }
      if (pinned.sha256 !== remote.sha256) {
        throw new Error(`${catalogPath}: remote patch ${remote.id} sha256 differs from ${sourceLabel}`);
      }
    }
    const pinDigest = computeUpstreamPatchesSha256(
      pin.repo,
      pin.revision,
      catalog.remotePatches.map(remote => ({ id: remote.id, ...pin.patches[remote.id] })),
    );
    if (pinDigest !== catalogDigest) {
      throw new Error(`${catalogPath}: canonical upstream patch digest differs from ${sourceLabel}`);
    }
  } else {
    const byId = new Map(catalog.remotePatches.map(remote => [remote.id, remote]));
    for (const [stem, digest] of Object.entries(pin.recommendedSha256)) {
      const id = stem.replace(/^ft891_/, "");
      const remote = byId.get(id);
      if (!remote || remote.sha256 !== digest) {
        throw new Error(`${catalogPath}: remote patch ${id} sha256 differs from legacy ${sourceLabel}`);
      }
    }
  }
}
