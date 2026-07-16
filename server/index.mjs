import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { getProfile, publicConfig, studioConfig } from "./config.mjs";
import { buildIndex, readIndex, writeIndexArtifacts } from "./indexer.mjs";
import {
  healthSource,
  inspectSource,
  listDirectory,
  LOCAL_CACHE_ROOT,
  preparePreview,
  PROJECT_ROOT,
} from "./remote.mjs";

const isDev = process.argv.includes("--dev");
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 4399);
const distRoot = path.join(PROJECT_ROOT, "dist");

const healthCache = new Map();
const refreshPromises = new Map();

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".obj": "text/plain",
  ".ply": "application/octet-stream",
  ".stl": "model/stl",
  ".pcd": "application/octet-stream",
};

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error("请求体过大");
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

async function serveFile(request, response, filePath) {
  const info = await stat(filePath);
  if (!info.isFile()) throw new Error("Not a file");
  const type = contentTypes[path.extname(filePath).toLowerCase()] || "application/octet-stream";
  const range = request.headers.range;
  if (range) {
    const match = range.match(/bytes=(\d*)-(\d*)/);
    if (!match) {
      response.writeHead(416);
      response.end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), info.size - 1) : info.size - 1;
    response.writeHead(206, {
      "content-type": type,
      "content-length": end - start + 1,
      "content-range": `bytes ${start}-${end}/${info.size}`,
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=3600",
    });
    createReadStream(filePath, { start, end }).pipe(response);
    return;
  }
  response.writeHead(200, {
    "content-type": type,
    "content-length": info.size,
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=3600",
  });
  createReadStream(filePath).pipe(response);
}

async function apiHandler(request, response, url) {
  try {
    if (request.method === "GET" && url.pathname === "/api/config") {
      sendJson(response, 200, publicConfig());
      return true;
    }
    const profile = getProfile(url.searchParams.get("profile"));
    if (request.method === "GET" && url.pathname === "/api/health") {
      const cached = healthCache.get(profile.id);
      if (!cached || Date.now() - cached.at > 10_000) {
        let value;
        try {
          value = await healthSource(profile);
        } catch (error) {
          value = {
            profileId: profile.id,
            node: profile.target,
            sourceType: profile.type,
            status: "offline",
            error: error instanceof Error ? error.message : String(error),
          };
        }
        healthCache.set(profile.id, { at: Date.now(), value });
      }
      sendJson(response, 200, healthCache.get(profile.id).value);
      return true;
    }
    if (request.method === "GET" && url.pathname === "/api/browse") {
      const result = await listDirectory(profile, url.searchParams.get("path") || profile.root, {
        showHidden: url.searchParams.get("hidden") === "1",
      });
      sendJson(response, 200, result);
      return true;
    }
    if (request.method === "GET" && url.pathname === "/api/index") {
      sendJson(response, 200, await readIndex(profile));
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/index/refresh") {
      if (!refreshPromises.has(profile.id)) {
        const refreshPromise = buildIndex(profile)
          .then(async (index) => ({ index, paths: await writeIndexArtifacts(profile, index) }))
          .finally(() => { refreshPromises.delete(profile.id); });
        refreshPromises.set(profile.id, refreshPromise);
      }
      const result = await refreshPromises.get(profile.id);
      sendJson(response, 200, result);
      return true;
    }
    if (request.method === "GET" && url.pathname === "/api/inspect") {
      const result = await inspectSource(profile, url.searchParams.get("path") || "");
      sendJson(response, 200, result);
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/preview") {
      const body = await readJsonBody(request);
      const result = await preparePreview(profile, body.path);
      sendJson(response, 200, result);
      return true;
    }
    if (request.method === "GET" && url.pathname.startsWith("/api/cache/")) {
      const name = path.basename(decodeURIComponent(url.pathname.slice("/api/cache/".length)));
      if (!name || name.includes("..")) throw new Error("无效缓存文件");
      await serveFile(request, response, path.join(LOCAL_CACHE_ROOT, name));
      return true;
    }
    return false;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendJson(response, /path|security|invalid|unknown data source/i.test(message) ? 400 : 502, { error: message });
    return true;
  }
}

let vite;
if (isDev) {
  const { createServer } = await import("vite");
  vite = await createServer({
    server: {
      middlewareMode: true,
      hmr: { port: Number(process.env.HMR_PORT || port + 1) },
    },
    appType: "spa",
  });
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url || "/", `http://${request.headers.host || `${host}:${port}`}`);
  if (url.pathname.startsWith("/api/")) {
    await apiHandler(request, response, url);
    return;
  }
  if (vite) {
    vite.middlewares(request, response, () => {
      response.writeHead(404);
      response.end("Not found");
    });
    return;
  }
  try {
    const requested = decodeURIComponent(url.pathname);
    const candidate = path.resolve(distRoot, `.${requested}`);
    const filePath = candidate.startsWith(distRoot) && await stat(candidate).then((info) => info.isFile()).catch(() => false)
      ? candidate
      : path.join(distRoot, "index.html");
    await serveFile(request, response, filePath);
  } catch {
    response.writeHead(404);
    response.end("Not found");
  }
});

server.listen(port, host, () => {
  console.log(`${studioConfig.appName} ready at http://${host}:${port}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
