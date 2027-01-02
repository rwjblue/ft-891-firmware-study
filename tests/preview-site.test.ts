import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request, type IncomingMessage } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";

const tool = join(import.meta.dirname, "../tools/preview-site.ts");
const env = { ...process.env, PATH: "" };
const index = Buffer.from("<title>Preview</title>\n");

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "ft891-preview-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dist = join(cwd, "site/dist");
  mkdirSync(join(dist, "patches"), { recursive: true });
  writeFileSync(join(dist, "index.html"), index);
  writeFileSync(join(cwd, "outside"), "not public");
  function run(...args: string[]) {
    return spawnSync(process.execPath, [tool, ...args], { cwd, env, encoding: "utf8", timeout: 5000 });
  }
  return { cwd, dist, run };
}

async function start(t: TestContext, cwd: string) {
  const child = spawn(process.execPath, [tool, "--port", "0"], { cwd, env, timeout: 15000, killSignal: "SIGKILL" });
  const closed = once(child, "close");
  t.after(async () => {
    child.kill("SIGKILL");
    await closed;
  });
  let errors = "";
  child.stderr.on("data", chunk => { errors += chunk; });
  const lines = createInterface({ input: child.stdout });
  const { value } = await lines[Symbol.asyncIterator]().next();
  const match = value?.match(/^Serving FT-891 WebAssembly simulator at http:\/\/127\.0\.0\.1:(\d+)\/ \(Ctrl-C to stop\)$/);
  assert.ok(match && Number(match[1]) > 0, errors || String(value));
  const port = Number(match[1]);
  // Use the raw request target: fetch would normalize traversal attempts.
  async function send(path: string, method = "GET", headers: Record<string, string> = {}) {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path, method, headers, agent: false }, resolve);
      req.on("error", reject).end();
    });
    const chunks: Buffer[] = [];
    for await (const chunk of response) chunks.push(chunk);
    return { status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) };
  }
  async function stop(signal: NodeJS.Signals) {
    child.kill(signal);
    assert.deepEqual(await closed, [0, null], errors);
    assert.equal(errors, "");
  }
  return { port, send, stop };
}

test("sim-web starts the preview only after a successful full build and forwards the port", t => {
  const { cwd } = fixture(t); // A previous site/dist must not be served if the build fails.
  const task = join(import.meta.dirname, "../mise/tasks/sim-web");
  mkdirSync(join(cwd, "mise/tasks"), { recursive: true });
  writeFileSync(join(cwd, "mise/tasks/build-site"),
    '#!/bin/sh\nprintf "%s\\n" build "$@" >> calls\nexit "$BUILD_STATUS"\n', { mode: 0o755 });
  writeFileSync(join(cwd, "node"), '#!/bin/sh\nprintf "%s\\n" node "$@" >> calls\n', { mode: 0o755 });
  const calls = join(cwd, "calls");
  for (const [args, flags, port] of [
    [[], [], "8892"],
    [["--port", "9001", "--build"], ["--force"], "9001"],
  ] as const) {
    for (const status of [0, 17]) {
      writeFileSync(calls, "");
      const result = spawnSync(task, args, {
        cwd, env: { PATH: `${cwd}:/usr/bin:/bin`, BUILD_STATUS: String(status) }, encoding: "utf8", timeout: 5000,
      });
      assert.equal(result.status, status, result.stderr);
      const server = status === 0 ? ["node", "tools/preview-site.ts", "--port", port] : [];
      assert.deepEqual(readFileSync(calls, "utf8").split("\n"), ["build", ...flags, ...server, ""]);
    }
  }
});

test("preview-site serves exact paths and bytes, GET/HEAD MIME and validators", async t => {
  const { cwd, dist } = fixture(t);
  const types = {
    "flash.html": "text/html", "style.css": "text/css", "catalog.js": "text/javascript",
    "test_wasm.mjs": "text/javascript", "ft891sim.wasm": "application/wasm", "patches/a.patch.json": "application/json",
    "demo.mp4": "video/mp4", "demo.webm": "video/webm", "poster.jpg": "image/jpeg", "card.png": "image/png",
    "favicon.svg": "image/svg+xml", "build_wasm.sh": "application/x-sh", "wasm_api.c": "text/x-c",
    "100% + #?.unknown": "application/octet-stream",
  };
  const bytes = Buffer.from([0, 255, 13, 10, 128]);
  for (const name of Object.keys(types)) writeFileSync(join(dist, name), bytes);
  const { send, stop } = await start(t, cwd);
  for (const path of ["/", "/index.html", "/%69ndex.html?ref=a%26b", "/?v=%"]) {
    assert.deepEqual((await send(path)).body, index);
  }
  for (const [name, type] of Object.entries(types)) {
    const path = `/${name.split("/").map(encodeURIComponent).join("/")}?v=abc&ref=def`;
    for (const method of ["GET", "HEAD"]) {
      const result = await send(path, method);
      assert.equal(result.status, 200, path);
      assert.equal(result.headers["content-type"], type);
      assert.equal(result.headers["content-length"], String(bytes.length));
      assert.deepEqual(result.body, method === "GET" ? bytes : Buffer.alloc(0));
    }
  }
  const modified = (await send("/")).headers["last-modified"];
  assert.ok(modified);
  const conditional = await send("/", "GET", { "If-Modified-Since": modified });
  assert.equal(conditional.status, 304);
  assert.equal(conditional.body.length, 0);
  assert.equal((await send("/", "GET", { "If-Modified-Since": "not a date" })).status, 200);
  await stop("SIGINT");
});

test("preview-site resolves directory index.html routes and 301-redirects slashless directory routes", async t => {
  const { cwd, dist } = fixture(t);
  const modDir = join(dist, "features/spectral-dnr");
  mkdirSync(modDir, { recursive: true });
  const modHtml = Buffer.from("<title>Spectral DNR</title>\n");
  writeFileSync(join(modDir, "index.html"), modHtml);
  const { send, stop } = await start(t, cwd);

  const dirResp = await send("/features/spectral-dnr/");
  assert.equal(dirResp.status, 200);
  assert.equal(dirResp.headers["content-type"], "text/html");
  assert.deepEqual(dirResp.body, modHtml);

  const headResp = await send("/features/spectral-dnr/", "HEAD");
  assert.equal(headResp.status, 200);
  assert.equal(headResp.headers["content-length"], String(modHtml.length));
  assert.equal(headResp.body.length, 0);

  const redirectResp = await send("/features/spectral-dnr");
  assert.equal(redirectResp.status, 301);
  assert.equal(redirectResp.headers.location, "/features/spectral-dnr/");

  const redirectQueryResp = await send("/features/spectral-dnr?mods=spectral-dnr");
  assert.equal(redirectQueryResp.status, 301);
  assert.equal(redirectQueryResp.headers.location, "/features/spectral-dnr/?mods=spectral-dnr");

  // Directories without index.html remain 404.
  assert.equal((await send("/patches")).status, 404);
  assert.equal((await send("/patches/")).status, 404);
  await stop("SIGINT");
});

test("preview-site has no traversal, listings, source, SPA fallback or mutable paths", async t => {
  const { cwd, dist } = fixture(t);
  writeFileSync(join(dist, ".hidden"), "hidden");
  const { send } = await start(t, cwd);
  renameSync(dist, `${dist}-old`);
  symlinkSync(cwd, dist);
  assert.deepEqual((await send("/")).body, index);
  for (const path of [
    "/outside", "/.hidden", "/patches", "/patches/", "/missing.html", "/index", "/index.html/", "/INDEX.HTML",
    "//index.html", "/./index.html", "/../index.html", "/patches/%2e%2e/index.html", "/..%2F..%2Foutside",
    "/%252e%252e/index.html", "/..%5coutside", "/index.html%00", "/%2569ndex.html", "http://elsewhere/index.html",
  ]) {
    const result = await send(path);
    assert.equal(result.status, 404, path);
    assert.equal(result.body.length, 0);
  }
  for (const path of ["/%", "/%ZZ", "/%c0%af"]) assert.equal((await send(path)).status, 400);
  assert.equal((await send("/missing", "HEAD")).status, 404);
  const post = await send("/", "POST");
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, "GET, HEAD");
});

test("preview-site rejects unsafe roots, linked files and directories before binding", t => {
  const { cwd, dist, run } = fixture(t);
  function refused() {
    const result = run("--port", "0");
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /^error:/);
    assert.equal(result.stdout, "");
  }
  const link = join(dist, "patches/link");
  symlinkSync(join(cwd, "outside"), link);
  refused();
  rmSync(link);
  linkSync(join(cwd, "outside"), link);
  refused();
  rmSync(link);
  symlinkSync(cwd, link);
  refused();
  rmSync(link);
  rmSync(join(dist, "index.html"));
  refused();
  writeFileSync(join(dist, "index.html"), index);
  for (const dir of [dist, join(cwd, "site")]) {
    renameSync(dir, `${dir}-old`);
    symlinkSync(`${dir}-old`, dir);
    refused();
    rmSync(dir);
    renameSync(`${dir}-old`, dir);
  }
});

test("preview-site validates ports, reports bind failure and stops with an open connection", async t => {
  const { cwd, run } = fixture(t);
  assert.match(run("--help").stdout, /--port 8892/);
  const invalidPorts = ["", "-1", "1.1", "65536", "0x20"].map(port => ["--port", port]);
  for (const args of [["--host", "0.0.0.0"], ["--port"], ...invalidPorts]) {
    const result = run(...args);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /error:/);
  }
  const { port, stop } = await start(t, cwd);
  const conflict = run("--port", String(port));
  assert.equal(conflict.status, 1);
  assert.equal(conflict.stdout, "");
  assert.match(conflict.stderr, /EADDRINUSE/);
  const socket = connect(port, "127.0.0.1");
  t.after(() => { socket.destroy(); });
  await once(socket, "connect");
  const closed = once(socket, "close");
  await stop("SIGTERM");
  await closed;
});
