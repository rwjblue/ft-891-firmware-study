import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync, linkSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "@ltd/j-toml";
import { fetchWebFlasher, loadManifest } from "../tools/fetch-web-flasher.ts";
import {
  files_sha256, first, flasherFixture as fixture, hash, last, manifest, ref, repo, snapshot,
} from "./website-fixtures.ts";

function expectedManifest(source: string) {
  const { files_sha256: hashes, ...fields } = parse[1.0](source);
  assert(hashes && typeof hashes === "object");
  const files_sha256 = Object.fromEntries(Object.entries(hashes).map(([name, digest]) => {
    assert.equal(typeof digest, "string");
    assert.match(digest.trim(), /^[\da-f]{64}$/i);
    return [name, digest.trim().toLowerCase()];
  }));
  return { ...fields, files_sha256 };
}

test("published pin matches the catalog and both controller digests", () => {
  const pin = loadManifest();
  const source = readFileSync(join(import.meta.dirname, "../data/891flash-web.toml"), "utf8");
  assert.deepEqual(pin, expectedManifest(source));
  assert.equal(pin.repo, "rwjblue/891flash");
  assert.match(pin.ref, /^[a-f0-9]{40}$/);
  assert.deepEqual(Object.keys(pin.files_sha256).sort(), ["flash.js", "patch.js", "transport.js", "util.js"]);
  const web = join(import.meta.dirname, "../site/web");
  const catalog = readFileSync(join(web, "catalog.js"), "utf8");
  const ui = readFileSync(join(web, "flash_ui.js"), "utf8");
  assert.ok(catalog.includes(`export const FLASH_891_ENGINE_REF = "${pin.ref}";`));
  assert.ok(ui.includes(`PANEL_ENGINE_SHA256 = "${pin.files_sha256["flash.js"]}"`));
  assert.ok(ui.includes(`PANEL_TRANSPORT_SHA256 = "${pin.files_sha256["transport.js"]}"`));
});

test("writer pins accept uppercase SHA-256 without changing the digest", t => {
  const { manifestPath } = fixture(t);
  const expected = expectedManifest(readFileSync(manifestPath, "utf8"));
  assert.deepEqual(expected, { files_sha256, ref, repo });
  assert.deepEqual(loadManifest(manifestPath), expected);
  assert.throws(() => expectedManifest(manifest.replace(hash(last), "g".repeat(64))), /match/);
});

test("reject unsafe manifest paths, malformed tables, duplicate keys and bad SHA-256", t => {
  const { manifestPath } = fixture(t);
  assert.deepEqual(loadManifest(manifestPath), { files_sha256, ref, repo });
  for (const bad of ["example", "../demo", "example/..", "a/b/c", "https://host/path", "user@host/repo"]) {
    writeFileSync(manifestPath, manifest.replace(repo, bad));
    assert.throws(() => loadManifest(manifestPath), /invalid repo/);
  }
  for (const bad of ["", "../other", "x..y", "x/./y", "/absolute", "-option", "x?y", "x#fragment"]) {
    writeFileSync(manifestPath, manifest.replace(ref, bad));
    assert.throws(() => loadManifest(manifestPath), /invalid ref/);
  }
  for (const bad of ["", ".", "..", "../x", "a/b", "a\\b", "/x", "meta.json"]) {
    writeFileSync(manifestPath, manifest.replace('"z.js"', JSON.stringify(bad)));
    assert.throws(() => loadManifest(manifestPath), /unsafe filename/);
  }
  for (const bad of ["a".repeat(63), "a".repeat(65), "g".repeat(64), ""]) {
    writeFileSync(manifestPath, manifest.replace(hash(last), bad));
    assert.throws(() => loadManifest(manifestPath), /invalid SHA-256/);
  }
  for (const bad of ["", "[files_sha256]", "files_sha256 = []", "files_sha256 = false"]) {
    writeFileSync(manifestPath, manifest.split("[files_sha256]")[0] + bad);
    assert.throws(() => loadManifest(manifestPath), /missing \[files_sha256\]/);
  }
  writeFileSync(manifestPath, manifest + `"a.js" = "${hash(first)}"\n`);
  assert.throws(() => loadManifest(manifestPath));
  writeFileSync(manifestPath, "\ufeff" + manifest);
  assert.throws(() => loadManifest(manifestPath), /BOM/);
  writeFileSync(manifestPath, Buffer.concat([Buffer.from(manifest + "#"), Buffer.from([0xff])]));
  assert.throws(() => loadManifest(manifestPath));
});

test("writer metadata orders filenames by code point and escapes non-ASCII bytes", async t => {
  const options = fixture(t);
  const names = ["2", "10", "__proto__", "📻.js", "\ue000.js"];
  for (const name of names) writeFileSync(join(options.fromLocal, name), first);
  writeFileSync(options.manifestPath, manifest + names.map(name => `"${name}" = "${hash(first)}"`).join("\n"));
  await fetchWebFlasher(options);
  const digest = "6375a1044d294c4efc761ce86b9c48d451d11bcf9ef4b586f56d833edb18f6da";
  const expected = String.raw`{
  "files_sha256": {
    "10": "${digest}",
    "2": "${digest}",
    "__proto__": "${digest}",
    "a.js": "d3941dbd9c2c754f3b60d0a94300e6f7df263cfcada94ca6944bbe641eef5574",
    "z.js": "${digest}",
    "\ue000.js": "${digest}",
    "\ud83d\udcfb.js": "${digest}"
  },
  "ref": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "repo": "example/demo",
  "source": "local",
  "unpinned": false
}
`;
  assert.deepEqual(readFileSync(join(options.destDir, "meta.json")), Buffer.from(expected));

  // Exercise the actual CLI with a relative destination and a warm cache. A
  // rejected force must leave every previous file intact, with no part files.
  const { destDir, manifestPath, fromLocal } = options;
  const vendor = join(destDir, "vendor");
  const ready = `Ready: 7 891flash web files in vendor (${repo}@${ref}, source=local)\n`;
  const run = (status: number, stderr: string, ...flags: string[]) => {
    const args = ["--manifest", manifestPath, "--from-local", fromLocal, "--dest-dir", "vendor", "--force", ...flags];
    const result = spawnSync(process.execPath, [join(import.meta.dirname, "../tools/fetch-web-flasher.ts"), ...args], {
      cwd: destDir, env: { ...process.env, PATH: "" },
    });
    assert.equal(result.status, status, result.error?.message ?? result.stderr.toString());
    assert.deepEqual(result.stdout, Buffer.from(status === 0 ? ready : ""));
    assert.deepEqual(result.stderr, Buffer.from(stderr));
    return snapshot(vendor);
  };
  const files = Object.fromEntries([...names, "z.js"].map(name => [name, first]));
  const pinned = { ...files, "a.js": last, "meta.json": Buffer.from(expected) };
  assert.deepEqual(run(0, ""), pinned);
  const changed = join(fromLocal, "a.js");
  writeFileSync(changed, first);
  assert.deepEqual(run(1, `error: SHA-256 mismatch for a.js from ${changed}: expected ${hash(last)}, got ${digest}\n`), pinned);
  const unpinned = expected.replace(hash(last), digest).replace('"unpinned": false', '"unpinned": true');
  assert.deepEqual(run(0, "", "--allow-unpinned"), { ...files, "a.js": first, "meta.json": Buffer.from(unpinned) });
});

test("CLI copies raw bytes, emits sorted metadata and preserves help and failure statuses", t => {
  const { fromLocal, destDir, manifestPath } = fixture(t);
  const cli = (...args: string[]) => spawnSync(process.execPath,
    [join(import.meta.dirname, "../tools/fetch-web-flasher.ts"), ...args], { encoding: "utf8" });
  const args = ["--manifest", manifestPath, "--dest-dir", destDir, "--from-local", fromLocal];
  assert.match(cli("-h").stdout, /--from-local/);
  for (const option of ["--unknown", "--from-local", "--force=false", "positional"]) {
    assert.equal(cli(...args, option).status, 2);
  }
  const denied = cli("--manifest", "missing.toml", "--dest-dir", destDir, "--allow-unpinned");
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /--allow-unpinned requires --from-local/);
  assert.equal(existsSync(destDir), false);
  const result = cli(...args, "--force");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `Ready: 2 891flash web files in ${destDir} (${repo}@${ref}, source=local)\n`);
  const meta = { files_sha256, ref, repo, source: "local", unpinned: false };
  const before = snapshot(destDir);
  assert.deepEqual(before, {
    "z.js": first, "a.js": last, "meta.json": Buffer.from(JSON.stringify(meta, null, 2) + "\n"),
  });
  writeFileSync(join(fromLocal, "a.js"), first);
  const rejected = cli(...args, "--force");
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /^error: SHA-256 mismatch for a.js/);
  assert.deepEqual(snapshot(destDir), before);
  assert.equal(cli(...args, "--allow-unpinned").status, 0);
  assert.deepEqual(readFileSync(join(destDir, "a.js")), first);
});

test("checkout takes priority; no remote fallback or partial writes on missing/tampered input", async t => {
  const options = fixture(t);
  const { fromLocal, destDir, manifestPath } = options;
  const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network"));
  const nested = join(fromLocal, "cmd/891flash/web/src");
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, "a.js"), "bad");
  await assert.rejects(fetchWebFlasher(options), /SHA-256 mismatch for a.js/);
  assert.equal(existsSync(destDir), false);
  writeFileSync(join(nested, "a.js"), last);
  await fetchWebFlasher(options);
  writeFileSync(manifestPath, manifest.replace(ref, "b".repeat(40)));
  assert.equal((await fetchWebFlasher(options)).ref, "b".repeat(40));
  const before = snapshot(destDir);
  rmSync(join(nested, "a.js"));
  rmSync(join(fromLocal, "a.js"));
  await fetchWebFlasher(options); // cache hit
  await assert.rejects(fetchWebFlasher({ ...options, force: true }), /could not find a.js/);
  assert.deepEqual(snapshot(destDir), before);
  assert.equal(network.mock.callCount(), 0);
});

test("local opt-out records actual hashes and can neither reuse nor seed a pinned cache", async t => {
  const options = fixture(t);
  await fetchWebFlasher(options);
  writeFileSync(join(options.fromLocal, "a.js"), first);
  const actual = await fetchWebFlasher({ ...options, allowUnpinned: true });
  assert.deepEqual(actual, {
    files_sha256: { ...files_sha256, "a.js": hash(first) }, ref, repo, source: "local", unpinned: true,
  });
  await assert.rejects(fetchWebFlasher(options), /SHA-256 mismatch/);
  writeFileSync(join(options.fromLocal, "a.js"), last);
  await fetchWebFlasher({ ...options, allowUnpinned: true });
  assert.equal((await fetchWebFlasher(options)).unpinned, false);
});

test("remote cache verifies exact source, metadata and disk bytes before skipping immutable URLs", async t => {
  const local = fixture(t);
  const { manifestPath, destDir } = local;
  const options = { manifestPath, destDir };
  await fetchWebFlasher(local);
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    urls.push(url);
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(new Headers(init.headers).get("User-Agent"), "ft-891-firmware-study/fetch-web-flasher");
    return new Response(url.endsWith("z.js") ? first : last);
  });
  const expected = { files_sha256, ref, repo, source: "remote", unpinned: false };
  assert.deepEqual(await fetchWebFlasher(options), expected);
  assert.deepEqual(urls, ["z.js", "a.js"].map(name =>
    `https://raw.githubusercontent.com/${repo}/${ref}/cmd/891flash/web/src/${name}`));
  await fetchWebFlasher(options);
  assert.equal(urls.length, 2);
  const path = join(destDir, "meta.json");
  const good = readFileSync(path, "utf8");
  for (const invalid of [
    "not JSON", good.replace(ref, "b".repeat(40)), good.replace(repo, "other/test"),
    good.replace('"remote"', '"local"'), good.replace("false", "true"), good.replace(hash(last), hash(first)),
    good.replace('"ref"', '"extra": 1, "ref"'), good.replace('"unpinned": false', '"unpinned": 0'),
  ]) {
    writeFileSync(path, invalid);
    const count: number = urls.length;
    await fetchWebFlasher(options);
    assert.equal(urls.length, count + 2);
    assert.equal(readFileSync(path, "utf8"), good);
  }
  writeFileSync(join(destDir, "z.js"), Buffer.alloc(first.length));
  await fetchWebFlasher(options);
  assert.deepEqual(readFileSync(join(destDir, "z.js")), first);
  rmSync(join(destDir, "a.js"));
  await fetchWebFlasher(options);
  assert.deepEqual(readFileSync(join(destDir, "a.js")), last);
  const beforeForce = urls.length;
  await fetchWebFlasher({ ...options, force: true });
  assert.equal(urls.length, beforeForce + 2);
  assert.equal((await fetchWebFlasher(local)).source, "local");
});

test("custom branch URLs encode file names and HTTP failures never publish a partial update", async t => {
  const { manifestPath, destDir } = fixture(t);
  writeFileSync(manifestPath, manifest.replace(ref, "topic/fix").replace("z.js", "z?#.js"));
  mkdirSync(destDir);
  writeFileSync(join(destDir, "z?#.js"), "previous");
  writeFileSync(join(destDir, "meta.json"), "previous metadata");
  const before = snapshot(destDir);
  const base = `https://raw.githubusercontent.com/${repo}/refs/heads/topic/fix/cmd/891flash/web/src`;
  for (const [response, error] of [
    [() => new Response(null, { status: 404 }), /HTTP 404/],
    [() => new Response(last, { status: 206 }), /HTTP 206/],
    [() => new Response(last, { headers: { "Content-Length": "200" } }), /Size mismatch/],
    [() => new Response(first), /SHA-256 mismatch/],
    [() => { throw new Error("timeout"); }, /timeout/],
  ] as const) {
    const network = t.mock.method(globalThis, "fetch", async (url: string) => {
      if (url === `${base}/z%3F%23.js`) return new Response(first);
      assert.equal(url, `${base}/a.js`);
      return response();
    });
    await assert.rejects(fetchWebFlasher({ manifestPath, destDir, force: true }), error);
    assert.equal(network.mock.callCount(), 2);
    assert.deepEqual(snapshot(destDir), before);
    network.mock.restore();
  }
});

test("reject input and output links and non-files without changing outside bytes", async t => {
  const options = fixture(t);
  const { fromLocal, destDir } = options;
  const target = join(fromLocal, "a.js");
  symlinkSync(fromLocal, destDir, "dir");
  await assert.rejects(fetchWebFlasher({ ...options, destDir: `${destDir}/` }), /Not a directory/);
  rmSync(destDir);
  mkdirSync(destDir);
  for (const name of ["z.js", "meta.json"]) {
    const path = join(destDir, name);
    symlinkSync(target, path);
    await assert.rejects(fetchWebFlasher({ ...options, force: true }), /Not a regular file/);
    rmSync(path);
  }
  mkdirSync(join(destDir, "meta.json"));
  await assert.rejects(fetchWebFlasher(options), /Not a regular file/);
  rmSync(join(destDir, "meta.json"), { recursive: true });
  symlinkSync(destDir, join(fromLocal, "cmd"), "dir");
  await assert.rejects(fetchWebFlasher(options), /Not a directory/);
  rmSync(join(fromLocal, "cmd"));
  linkSync(target, join(destDir, "z.js"));
  await fetchWebFlasher(options);
  assert.deepEqual(readFileSync(target), last);
  assert.deepEqual(readFileSync(join(destDir, "z.js")), first);
  rmSync(target);
  symlinkSync(join(destDir, "a.js"), target);
  await assert.rejects(fetchWebFlasher({ ...options, force: true }), /Not a regular file/);
});
