import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { copyFile, mkdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { LOCAL_CACHE_ROOT, PROJECT_ROOT } from "./config.mjs";

export { LOCAL_CACHE_ROOT, PROJECT_ROOT } from "./config.mjs";

const textExtensions = new Set([
  ".md", ".txt", ".log", ".yaml", ".yml", ".toml", ".ini", ".cfg",
  ".py", ".js", ".mjs", ".ts", ".tsx", ".sh", ".env", ".sdf", ".mtl",
]);
const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff"]);
const videoExtensions = new Set([".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"]);
const audioExtensions = new Set([".mp3", ".wav", ".flac", ".m4a", ".ogg"]);
const modelExtensions = new Set([".glb", ".gltf", ".obj", ".ply", ".stl", ".pcd"]);
const MAX_DIRECT_PREVIEW_BYTES = 48 * 1024 * 1024;

export function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

function pathApi(profile) {
  return profile.type === "local" ? path : path.posix;
}

function insideRoot(root, candidate, api) {
  if (candidate === root) return true;
  const prefix = root === api.sep ? root : `${root}${api.sep}`;
  return candidate.startsWith(prefix);
}

export function validateSourcePath(profile, input) {
  if (typeof input !== "string" || /[\0\r\n]/.test(input)) throw new Error("Invalid source path");
  const api = pathApi(profile);
  const candidate = input || profile.root;
  const normalized = api.isAbsolute(candidate)
    ? api.normalize(candidate)
    : api.resolve(profile.root, candidate);
  if (!insideRoot(profile.root, normalized, api)) {
    throw new Error(`Path must stay inside configured root: ${profile.root}`);
  }
  const relative = api.relative(profile.root, normalized).split(api.sep).filter(Boolean);
  const relativePath = relative.join("/");
  for (const blocked of profile.sensitiveSegments) {
    if (relative.includes(blocked) || relativePath === blocked || relativePath.startsWith(`${blocked}/`)) {
      throw new Error(`Path is blocked by the security policy: ${blocked}`);
    }
  }
  return normalized;
}

export function resolveProfilePath(profile, input) {
  return validateSourcePath(profile, input || profile.root);
}

function cleanRcaOutput(stdout) {
  return stdout
    .split(/\r?\n/)
    .filter((line) => !/^\[exit:-?\d+\s/.test(line.trim()))
    .join("\n")
    .trim();
}

function runProcess(command, args, { timeoutMs = 130_000, cwd = PROJECT_ROOT } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      if (!settled) {
        settled = true;
        reject(new Error(`${command} exceeded ${Math.ceil(timeoutMs / 1000)} seconds`));
      }
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (code !== 0) {
        reject(new Error((stderr || stdout || `${command} exited ${code}`).trim()));
        return;
      }
      resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

async function streamProcessToFile(command, args, localPath, { timeoutMs = 180_000 } = {}) {
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        cwd: PROJECT_ROOT,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const output = createWriteStream(localPath);
      let stderr = "";
      let childDone = false;
      let outputDone = false;
      let settled = false;
      const finish = () => {
        if (!settled && childDone && outputDone) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      };
      const fail = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill("SIGTERM");
        output.destroy();
        reject(error);
      };
      const timer = setTimeout(() => fail(new Error(`${command} transfer exceeded ${Math.ceil(timeoutMs / 1000)} seconds`)), timeoutMs);

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.on("error", fail);
      child.on("close", (code) => {
        if (code !== 0) {
          fail(new Error((stderr || `${command} exited ${code}`).trim()));
          return;
        }
        childDone = true;
        finish();
      });
      output.on("error", fail);
      output.on("finish", () => {
        outputDone = true;
        finish();
      });
      child.stdout.pipe(output);
    });
  } catch (error) {
    await unlink(localPath).catch(() => undefined);
    throw error;
  }
}

export async function runSourceCommand(profile, command, { timeoutSeconds = 120 } = {}) {
  let result;
  if (profile.type === "local") {
    result = await runProcess("/bin/sh", ["-lc", command], { timeoutMs: (timeoutSeconds + 2) * 1000 });
    return result.stdout;
  }
  if (profile.type === "ssh") {
    result = await runProcess(
      "ssh",
      [...profile.sshArgs, profile.host, command],
      { timeoutMs: (timeoutSeconds + 5) * 1000 },
    );
    return result.stdout;
  }
  result = await runProcess(
    profile.rcaCommand,
    ["exec", "-s", "-t", String(timeoutSeconds), "-n", profile.node, command],
    { timeoutMs: (timeoutSeconds + 10) * 1000 },
  );
  const status = result.stdout.match(/^\[exit:(-?\d+)\s[^\]]*\]$/m);
  const output = cleanRcaOutput(result.stdout);
  if (status && Number(status[1]) !== 0) throw new Error(output || `Remote command exited ${status[1]}`);
  return output;
}

export async function runSourcePython(profile, source, args = [], options = {}) {
  if (profile.type === "local") {
    const result = await runProcess(profile.python, ["-c", source, ...args], {
      timeoutMs: ((options.timeoutSeconds || 120) + 2) * 1000,
    });
    return result.stdout;
  }
  const encoded = Buffer.from(source, "utf8").toString("base64");
  const launcher = `import base64;exec(base64.b64decode(${JSON.stringify(encoded)}))`;
  const command = [profile.python, "-c", shellQuote(launcher), ...args.map(shellQuote)].join(" ");
  return runSourceCommand(profile, command, options);
}

const listScript = String.raw`
import json, os, stat, sys
target = sys.argv[1]
configured_root = sys.argv[2]
root_real = os.path.realpath(configured_root)
target_real = os.path.realpath(target)
if os.path.commonpath([root_real, target_real]) != root_real:
    raise PermissionError("Resolved path escapes configured root")
items = []
with os.scandir(target) as scan:
    for entry in scan:
        try:
            info = entry.stat(follow_symlinks=False)
            if entry.is_dir(follow_symlinks=False): kind = "directory"
            elif entry.is_symlink(): kind = "symlink"
            else: kind = "file"
            items.append({
                "name": entry.name,
                "path": entry.path,
                "kind": kind,
                "size": int(info.st_size),
                "modifiedAt": info.st_mtime,
                "mode": stat.filemode(info.st_mode),
            })
        except OSError as exc:
            items.append({"name": entry.name, "path": entry.path, "kind": "unknown", "error": str(exc), "size": 0, "modifiedAt": 0})
print(json.dumps({"path": target, "entries": items}, ensure_ascii=False))
`;

export async function listDirectory(profile, sourcePath, { showHidden = false } = {}) {
  const safePath = validateSourcePath(profile, sourcePath);
  const raw = await runSourcePython(profile, listScript, [safePath, profile.root]);
  const parsed = JSON.parse(raw);
  const blockedNames = new Set(profile.sensitiveSegments.filter((item) => !item.includes("/")));
  const entries = parsed.entries
    .filter((entry) => showHidden || !entry.name.startsWith("."))
    .filter((entry) => !blockedNames.has(entry.name))
    .sort((a, b) => {
      if (a.kind === "directory" && b.kind !== "directory") return -1;
      if (a.kind !== "directory" && b.kind === "directory") return 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    });
  return { path: safePath, entries };
}

const statScript = String.raw`
import json, os, stat, sys
target = sys.argv[1]
configured_root = sys.argv[2]
root_real = os.path.realpath(configured_root)
target_real = os.path.realpath(target)
if os.path.commonpath([root_real, target_real]) != root_real:
    raise PermissionError("Resolved path escapes configured root")
info = os.stat(target, follow_symlinks=False)
mode = info.st_mode
kind = "directory" if stat.S_ISDIR(mode) else "symlink" if stat.S_ISLNK(mode) else "file"
print(json.dumps({
    "path": target,
    "name": os.path.basename(target) or target,
    "kind": kind,
    "size": int(info.st_size),
    "modifiedAt": info.st_mtime,
    "mode": stat.filemode(mode),
}, ensure_ascii=False))
`;

export async function statSource(profile, sourcePath) {
  const safePath = validateSourcePath(profile, sourcePath);
  return JSON.parse(await runSourcePython(profile, statScript, [safePath, profile.root]));
}

const inspectScript = String.raw`
import csv, datetime, io, json, os, re, sys, tarfile, zipfile

target = sys.argv[1]
name = os.path.basename(target)
lower = name.lower()
ext = os.path.splitext(lower)[1]
result = {"path": target, "name": name, "kind": "binary", "columns": [], "records": [], "summary": {}}

def json_safe(value):
    if isinstance(value, (str, int, float, bool)) or value is None: return value
    if isinstance(value, bytes): return f"<{len(value)} bytes>"
    if isinstance(value, (datetime.date, datetime.datetime)): return value.isoformat()
    if isinstance(value, dict): return {str(k): json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)): return [json_safe(v) for v in value]
    return str(value)

def read_text(limit=524288):
    with open(target, "rb") as handle:
        return handle.read(limit).decode("utf-8", errors="replace")

try:
    if lower.endswith((".tar", ".tar.gz", ".tgz", ".tar.bz2", ".tar.xz")):
        result["kind"] = "archive"
        with tarfile.open(target, "r:*") as archive:
            members = archive.getmembers()
            result["records"] = [{"name": m.name, "size": int(m.size), "kind": "directory" if m.isdir() else "file"} for m in members[:300]]
            result["summary"] = {"entryCount": len(members), "truncated": len(members) > 300}
    elif lower.endswith(".zip"):
        result["kind"] = "archive"
        with zipfile.ZipFile(target) as archive:
            members = archive.infolist()
            result["records"] = [{"name": m.filename, "size": int(m.file_size), "compressedSize": int(m.compress_size), "kind": "directory" if m.is_dir() else "file"} for m in members[:300]]
            result["summary"] = {"entryCount": len(members), "truncated": len(members) > 300}
    elif ".tar.split." in lower or re.search(r"\.tar\.gz\.\d+$", lower):
        result["kind"] = "split-archive"
        result["summary"] = {"message": "Multi-part archive segment; inspect sibling sequence before assembly."}
    elif ext in (".csv", ".tsv"):
        result["kind"] = "table"
        text = read_text(2097152)
        delimiter = "\t" if ext == ".tsv" else ","
        try: delimiter = csv.Sniffer().sniff(text[:8192]).delimiter
        except Exception: pass
        reader = csv.DictReader(io.StringIO(text), delimiter=delimiter)
        rows = [dict(row) for _, row in zip(range(200), reader)]
        result["columns"] = reader.fieldnames or []
        result["records"] = rows
        result["summary"] = {"sampleRows": len(rows), "delimiter": delimiter}
    elif lower.endswith(".jsonl"):
        result["kind"] = "table"
        rows = []
        with open(target, "r", encoding="utf-8", errors="replace") as handle:
            for _, line in zip(range(400), handle):
                try: rows.append(json.loads(line))
                except Exception: rows.append({"raw": line.rstrip()})
        columns = []
        for row in rows:
            if isinstance(row, dict):
                for key in row:
                    if key not in columns: columns.append(key)
        result["columns"] = columns[:80]
        result["records"] = rows
        result["summary"] = {"sampleRows": len(rows), "format": "JSON Lines"}
    elif ext == ".json":
        text = read_text(2097152)
        try:
            value = json.loads(text)
            if isinstance(value, list):
                rows = value[:200]
                result["kind"] = "table" if all(isinstance(row, dict) for row in rows) else "json"
                result["records"] = rows
                result["columns"] = list(dict.fromkeys(key for row in rows if isinstance(row, dict) for key in row.keys()))[:80]
                result["summary"] = {"sampleRows": len(rows), "rootType": "array"}
            elif isinstance(value, dict):
                result["kind"] = "json"
                result["json"] = value
                result["summary"] = {"rootType": "object", "keyCount": len(value)}
            else:
                result["kind"] = "json"
                result["json"] = value
        except Exception as exc:
            result["kind"] = "text"
            result["text"] = text
            result["summary"] = {"warning": f"Partial JSON sample: {exc}"}
    elif ext in (".npy", ".npz"):
        result["kind"] = "numpy"
        try:
            import numpy as np
            value = np.load(target, mmap_mode="r", allow_pickle=False)
            arrays = {"array": value} if ext == ".npy" else {key: value[key] for key in value.files[:24]}
            shapes = []
            for key, array in arrays.items():
                item = {"name": key, "shape": list(array.shape), "dtype": str(array.dtype), "size": int(array.size)}
                if array.size and np.issubdtype(array.dtype, np.number):
                    sample = np.asarray(array).reshape(-1)[:100000]
                    item.update({"min": float(np.nanmin(sample)), "max": float(np.nanmax(sample)), "mean": float(np.nanmean(sample))})
                shapes.append(item)
            result["records"] = shapes
            result["columns"] = ["name", "shape", "dtype", "size", "min", "max", "mean"]
            result["summary"] = {"arrayCount": len(shapes)}
        except Exception as exc:
            result["summary"] = {"error": f"NumPy inspection unavailable: {exc}"}
    elif ext in (".parquet", ".pq"):
        result["kind"] = "table"
        try:
            import pyarrow.parquet as pq
            parquet = pq.ParquetFile(target)
            result["columns"] = parquet.schema.names
            first_batch = next(parquet.iter_batches(batch_size=100, row_groups=[0]), None)
            result["records"] = [json_safe(row) for row in (first_batch.to_pylist() if first_batch else [])]
            result["summary"] = {"rowGroups": parquet.num_row_groups, "rows": parquet.metadata.num_rows, "schema": str(parquet.schema)}
        except Exception as exc:
            result["summary"] = {"error": f"Parquet sampler unavailable: {exc}", "recommendedTool": "Data Wrangler / DuckDB"}
    elif ".tfrecord" in lower:
        match = re.search(r"-(\d+)-of-(\d+)", lower)
        result["kind"] = "tfrecord"
        result["summary"] = {"shard": int(match.group(1)) if match else None, "shardCount": int(match.group(2)) if match else None, "message": "Schema-aware episode decoding requires a dataset adapter."}
    elif ext in (".md", ".txt", ".log", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".py", ".js", ".mjs", ".ts", ".tsx", ".sh", ".env", ".sdf", ".mtl"):
        result["kind"] = "text"
        result["text"] = read_text()
        result["summary"] = {"truncatedAtBytes": 524288}
    else:
        result["summary"] = {"message": "Metadata is available; no safe generic decoder is configured for this format."}
except Exception as exc:
    result["error"] = str(exc)

print(json.dumps(json_safe(result), ensure_ascii=False))
`;

export async function inspectSource(profile, sourcePath) {
  const safePath = validateSourcePath(profile, sourcePath);
  const info = await statSource(profile, safePath);
  if (info.kind !== "file") throw new Error("Only regular files can be inspected");
  const result = JSON.parse(await runSourcePython(profile, inspectScript, [safePath], { timeoutSeconds: 120 }));
  const api = pathApi(profile);
  const parent = api.dirname(safePath);
  const stem = api.basename(safePath).replace(/(\.ffprobe\.json|\.[^.]+)$/i, "");
  try {
    const listing = await listDirectory(profile, parent);
    result.related = listing.entries.filter((entry) => {
      const siblingStem = entry.name.replace(/(\.ffprobe\.json|\.[^.]+)$/i, "");
      return entry.path !== safePath && siblingStem === stem;
    });
  } catch {
    result.related = [];
  }
  return result;
}

export function previewKindForPath(sourcePath) {
  const ext = path.posix.extname(sourcePath).toLowerCase();
  if (imageExtensions.has(ext)) return "image";
  if (videoExtensions.has(ext)) return "video";
  if (audioExtensions.has(ext)) return "audio";
  if (modelExtensions.has(ext)) return "3d";
  if (textExtensions.has(ext)) return "text";
  return "unsupported";
}

async function copyFromSource(profile, sourcePath, localPath) {
  if (profile.type === "local") {
    await copyFile(sourcePath, localPath);
    return;
  }
  if (profile.type === "ssh") {
    await streamProcessToFile(
      "ssh",
      [...profile.sshArgs, profile.host, `cat -- ${shellQuote(sourcePath)}`],
      localPath,
      { timeoutMs: 180_000 },
    );
    return;
  }
  await runProcess(profile.rcaCommand, ["cp", `${profile.node}:${sourcePath}`, localPath], { timeoutMs: 180_000 });
}

async function fileExists(localPath) {
  try {
    const info = await stat(localPath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

function ffmpegArguments(kind, sourcePath, outputPath) {
  const common = ["-nostdin", "-hide_banner", "-loglevel", "error", "-y"];
  if (kind === "video") {
    return [...common, "-ss", "0", "-i", sourcePath, "-t", "12", "-vf", "scale=min(960\\,iw):-2", "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-movflags", "+faststart", outputPath];
  }
  if (kind === "image") {
    return [...common, "-i", sourcePath, "-vf", "scale=min(1600\\,iw):-2", "-frames:v", "1", outputPath];
  }
  return [...common, "-i", sourcePath, "-t", "30", "-c:a", "aac", "-b:a", "128k", outputPath];
}

export async function preparePreview(profile, sourcePath) {
  const safePath = validateSourcePath(profile, sourcePath);
  const info = await statSource(profile, safePath);
  if (info.kind !== "file") throw new Error("Only regular files can be previewed");
  const kind = previewKindForPath(safePath);
  if (kind === "unsupported" || kind === "text") {
    throw new Error("This format uses the structure inspector and has no binary preview");
  }

  await mkdir(LOCAL_CACHE_ROOT, { recursive: true });
  const sourceExt = path.posix.extname(safePath).toLowerCase();
  const needsTransform = info.size > MAX_DIRECT_PREVIEW_BYTES && kind !== "3d";
  const digest = createHash("sha256")
    .update(`${profile.id}:${safePath}:${info.size}:${info.modifiedAt}`)
    .digest("hex")
    .slice(0, 24);
  let outputExt = sourceExt || ".bin";
  if (info.size > MAX_DIRECT_PREVIEW_BYTES && kind === "video") outputExt = ".mp4";
  if (info.size > MAX_DIRECT_PREVIEW_BYTES && kind === "image") outputExt = ".jpg";
  if (info.size > MAX_DIRECT_PREVIEW_BYTES && kind === "audio") outputExt = ".m4a";
  const cacheName = `${digest}${outputExt}`;
  const localPath = path.join(LOCAL_CACHE_ROOT, cacheName);
  if (await fileExists(localPath)) {
    return { kind, url: `/api/cache/${cacheName}`, generated: needsTransform, cached: true, source: info };
  }

  if (info.size <= MAX_DIRECT_PREVIEW_BYTES) {
    await copyFromSource(profile, safePath, localPath);
  } else if (kind === "3d") {
    throw new Error("3D files over 48 MB require a simplified copy or a dedicated mesh/point-cloud viewer");
  } else if (profile.type === "local") {
    await runProcess(profile.ffmpeg, ffmpegArguments(kind, safePath, localPath), { timeoutMs: 190_000 });
  } else {
    const remoteOutput = `${profile.remoteCacheRoot}/${cacheName}`;
    await runSourceCommand(profile, `mkdir -p ${shellQuote(profile.remoteCacheRoot)}`);
    const command = [profile.ffmpeg, ...ffmpegArguments(kind, safePath, remoteOutput)]
      .map(shellQuote)
      .join(" ");
    await runSourceCommand(profile, command, { timeoutSeconds: 180 });
    await copyFromSource(profile, remoteOutput, localPath);
  }

  return { kind, url: `/api/cache/${cacheName}`, generated: needsTransform, cached: false, source: info };
}

const duScript = String.raw`
import json, os, stat, sys
target = sys.argv[1]
configured_root = sys.argv[2]
root_real = os.path.realpath(configured_root)
target_real = os.path.realpath(target)
if os.path.commonpath([root_real, target_real]) != root_real:
    raise PermissionError("Resolved path escapes configured root")
total = 0
if os.path.isfile(target):
    total = os.path.getsize(target)
else:
    for root, dirs, files in os.walk(target, followlinks=False):
        dirs[:] = [name for name in dirs if not os.path.islink(os.path.join(root, name))]
        for name in files:
            item = os.path.join(root, name)
            try:
                info = os.lstat(item)
                if stat.S_ISREG(info.st_mode): total += info.st_size
            except OSError:
                pass
print(json.dumps({"bytes": total}))
`;

export async function duSource(profile, sourcePath, { timeoutSeconds = 45 } = {}) {
  const safePath = validateSourcePath(profile, sourcePath);
  const output = await runSourcePython(profile, duScript, [safePath, profile.root], { timeoutSeconds });
  return Number(JSON.parse(output).bytes);
}

export async function healthSource(profile) {
  const startedAt = Date.now();
  await statSource(profile, profile.root);
  return {
    profileId: profile.id,
    node: profile.target,
    sourceType: profile.type,
    status: "live",
    latencyMs: Date.now() - startedAt,
  };
}
