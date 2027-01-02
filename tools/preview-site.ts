// Serve one verified build, not the source tree or a development server.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const types = new Map([
  [".html", "text/html"], [".css", "text/css"], [".js", "text/javascript"], [".mjs", "text/javascript"],
  [".json", "application/json"], [".xml", "application/atom+xml; charset=utf-8"], [".wasm", "application/wasm"], [".svg", "image/svg+xml"],
  [".png", "image/png"], [".jpg", "image/jpeg"], [".mp3", "audio/mpeg"], [".mp4", "video/mp4"], [".webm", "video/webm"],
  [".sh", "application/x-sh"], [".c", "text/x-c"],
]);

// The whole artifact is a few MiB. Snapshot it before binding so request paths
// never reach the filesystem, even if a rebuild replaces files with links.
function snapshot() {
  const files = new Map<string, { bytes: Buffer; modified: string }>();
  function visit(directory: string, prefix: string) {
    for (const name of readdirSync(directory)) {
      if (name.startsWith(".")) continue;
      const path = join(directory, name);
      const url = `${prefix}/${name}`;
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        visit(path, url);
        continue;
      }
      if (!stat.isFile() || stat.nlink !== 1) throw new Error(`Not a standalone file: ${path}`);
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const opened = fstatSync(fd);
        if (opened.dev !== stat.dev || opened.ino !== stat.ino || realpathSync.native(path) !== resolve(path)) {
          throw new Error(`Build changed while opening ${path}`);
        }
        files.set(url, { bytes: readFileSync(fd), modified: opened.mtime.toUTCString() });
      } finally {
        closeSync(fd);
      }
    }
  }
  for (const directory of ["site", "site/dist"]) {
    if (!lstatSync(directory).isDirectory()) throw new Error(`Not a directory: ${directory}`);
  }
  visit("site/dist", "");
  if (!files.has("/index.html")) throw new Error("Missing site/dist/index.html");
  return files;
}

function preview(port: number) {
  const files = snapshot();
  const server = createServer((request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return response.writeHead(405, { Allow: "GET, HEAD" }).end();
    }
    // Strip the query before decoding, without URL dot-segment normalization.
    const rawUrl = request.url ?? "";
    const queryIdx = rawUrl.indexOf("?");
    const rawQuery = queryIdx >= 0 ? rawUrl.slice(queryIdx).split("#", 1)[0] : "";
    let path: string;
    try {
      path = decodeURIComponent(rawUrl.split(/[?#]/, 1)[0]);
    } catch {
      return response.writeHead(400).end();
    }
    if (path === "/") {
      path = "/index.html";
    } else if (path.endsWith("/") && files.has(`${path}index.html`)) {
      path = `${path}index.html`;
    } else if (!path.endsWith("/") && !files.has(path) && files.has(`${path}/index.html`)) {
      response.writeHead(301, { Location: `${path}/${rawQuery}` });
      return response.end();
    }
    const file = files.get(path);
    if (!file) return response.writeHead(404).end();
    const since = request.headers["if-modified-since"];
    if (since && !("if-none-match" in request.headers) && Date.parse(since) >= Date.parse(file.modified)) {
      return response.writeHead(304).end();
    }
    response.writeHead(200, {
      "Content-Type": types.get(extname(path)) ?? "application/octet-stream",
      "Content-Length": file.bytes.length,
      "Last-Modified": file.modified,
    });
    response.end(request.method === "HEAD" ? undefined : file.bytes);
  });
  server.on("error", error => {
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a loopback address");
    const stop = () => {
      server.close();
      server.closeAllConnections();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    console.log(`Serving FT-891 WebAssembly simulator at http://${address.address}:${address.port}/ (Ctrl-C to stop)`);
  });
}

const usage = `usage: node tools/preview-site.ts [--port 8892]

Serve site/dist on 127.0.0.1 after running mise run build-site.
Use --port 0 for an available port. Restart to preview a new build.`;

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: {
      port: { type: "string", default: "8892" }, help: { type: "boolean", short: "h" },
    } });
    if (values.help) console.log(usage);
    else if (!/^\d+$/.test(values.port) || Number(values.port) > 65535) {
      console.error("error: --port must be an integer from 0 to 65535");
      process.exitCode = 2;
    } else preview(Number(values.port));
  } catch (error) {
    const invalid = error instanceof TypeError && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS_");
    if (invalid) console.error(usage);
    console.error(`error: ${error instanceof Error ? error.message : error}`);
    process.exitCode = invalid ? 2 : 1;
  }
}
