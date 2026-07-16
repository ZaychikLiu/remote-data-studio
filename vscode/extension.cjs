const childProcess = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");

const VIEW_TYPE = "remoteDataStudio.visualizer";
const SUPPORTED_EXTENSIONS = new Set([
  ".3ds", ".7z", ".aac", ".abc", ".alembic", ".amc", ".arrow", ".asf", ".avif", ".avi", ".bag", ".bin", ".blend", ".bmp", ".bvh",
  ".c3d", ".ckpt", ".csv", ".dae", ".db", ".db3", ".exr", ".fbx", ".feather", ".flac", ".flo", ".geojson", ".gif", ".gpx",
  ".glb", ".gltf", ".h5", ".hdf5", ".hdr", ".heic", ".heif", ".jpg", ".jpeg", ".json", ".jsonl", ".kml", ".ksplat", ".ktx2",
  ".label", ".las", ".laz", ".lmdb", ".m2ts", ".m4a", ".m4v", ".mat", ".mcap", ".mdb", ".mkv", ".mov",
  ".mp3", ".mp4", ".mpeg", ".mpg", ".mtlx", ".mts", ".ndjson", ".npy", ".npz", ".obj", ".ogg", ".osm", ".parquet", ".pb", ".pcap", ".pcapng", ".pcd", ".pfm",
  ".pickle", ".pkl", ".ply", ".png", ".pq", ".protobuf", ".pt", ".pth", ".pts", ".rar", ".record", ".safetensors", ".splat", ".spz",
  ".sqlite", ".sqlite3", ".stl", ".tar", ".tar.gz", ".tar.zst", ".tfrecord", ".tfrecord.gz", ".tfrecords", ".tgz", ".tif", ".tiff",
  ".toml", ".tsv", ".txt", ".uasset", ".umap", ".usd", ".usda", ".usdc", ".usdz", ".wav", ".webm", ".xlsm",
  ".webp", ".xlsx", ".xml", ".xyz", ".xyzrgb", ".yaml", ".yml", ".zarr", ".zarr.zip", ".zip",
]);

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff", ".avif", ".heic", ".heif"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".mpg", ".mpeg", ".mts", ".m2ts"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".flac", ".m4a", ".ogg", ".aac"]);
const MODEL_EXTENSIONS = new Set([".glb", ".gltf", ".obj", ".ply", ".stl", ".pcd", ".fbx", ".dae", ".3ds", ".usdz", ".bvh"]);
const CONVERTIBLE_SCENE_EXTENSIONS = new Set([".blend", ".abc", ".alembic", ".usd", ".usda", ".usdc"]);

let output;

class DataDocument {
  constructor(uri) {
    this.uri = uri;
  }

  dispose() {}
}

function extensionOf(uri) {
  const lower = path.posix.basename(uri.path).toLowerCase();
  for (const extension of [".tar.gz", ".tar.zst", ".nii.gz", ".tfrecord.gz", ".zarr.zip"]) {
    if (lower.endsWith(extension)) return extension;
  }
  return path.posix.extname(lower);
}

function visualizationKind(uri) {
  const extension = extensionOf(uri);
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (MODEL_EXTENSIONS.has(extension) || CONVERTIBLE_SCENE_EXTENSIONS.has(extension)) return "3d";
  if ([".csv", ".tsv", ".jsonl", ".ndjson", ".parquet", ".pq", ".arrow", ".feather", ".xlsx", ".xlsm"].includes(extension)) return "table";
  if ([".npy", ".npz"].includes(extension)) return "numpy";
  if ([".h5", ".hdf5"].includes(extension)) return "hdf5";
  if ([".sqlite", ".sqlite3", ".db"].includes(extension)) return "database";
  if ([".zip", ".7z", ".rar", ".tar", ".tar.gz", ".tar.zst", ".tgz"].includes(extension)) return "archive";
  if ([".bin", ".las", ".laz", ".xyz", ".xyzrgb", ".pts", ".splat"].includes(extension)) return "pointcloud";
  if ([".geojson", ".gpx", ".kml", ".osm"].includes(extension)) return "spatial";
  if (extension === ".json") return "json";
  return "metadata";
}

function probeVisualizationKind(probe, fallback) {
  if (probe?.kind === "motion" || probe?.kind === "scene") return fallback === "3d" ? "3d" : "metadata";
  const mappings = {
    annotation: "annotation",
    image: "image",
    pointcloud: "pointcloud",
    scientific_image: "scientific-image",
    spatial: "spatial",
  };
  return mappings[probe?.kind] || fallback;
}

function uriDirectory(uri) {
  return uri.with({ path: path.posix.dirname(uri.path), query: "", fragment: "" });
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`;
}

function rewriteViewerHtml(context, webview) {
  const htmlPath = path.join(context.extensionPath, "dist", "viewer.html");
  if (!fs.existsSync(htmlPath)) throw new Error("Visualizer assets are missing. Reinstall the extension.");
  let html = fs.readFileSync(htmlPath, "utf8");
  html = html.replace(/(src|href)="\/([^"#?]+)"/g, (_match, attribute, assetPath) => {
    const uri = webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "dist", ...assetPath.split("/")));
    return `${attribute}="${uri}"`;
  });
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource}`,
    `script-src ${webview.cspSource}`,
    `img-src ${webview.cspSource} data: blob:`,
    `media-src ${webview.cspSource} blob:`,
    `connect-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
  ].join("; ");
  return html.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${csp}">`);
}

function fallbackProbe(uri, error, stat) {
  return {
    path: uri.path,
    name: path.posix.basename(uri.path),
    extension: extensionOf(uri).slice(1),
    bytes: stat?.size || 0,
    kind: "metadata",
    summary: { source: uri.scheme, bytes: stat?.size || 0 },
    suggested_visualizations: [],
    warnings: [error instanceof Error ? error.message : String(error)],
  };
}

function runProbe(context, uri) {
  const configuration = vscode.workspace.getConfiguration("remoteDataStudio");
  const python = configuration.get("pythonPath", "python3");
  const timeoutSeconds = configuration.get("probeTimeoutSeconds", 45);
  const script = path.join(context.extensionPath, "scripts", "data_probe.py");
  return new Promise((resolve, reject) => {
    const processHandle = childProcess.spawn(python, [script, uri.fsPath, "--compact"], {
      cwd: path.dirname(uri.fsPath),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    let outputBytes = 0;
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const timer = setTimeout(() => {
      processHandle.kill("SIGTERM");
      finish(reject, new Error(`Probe exceeded ${timeoutSeconds} seconds`));
    }, timeoutSeconds * 1000);
    processHandle.stdout.on("data", (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > 12 * 1024 * 1024) {
        processHandle.kill("SIGTERM");
        finish(reject, new Error("Probe output exceeded 12 MiB"));
        return;
      }
      stdout.push(chunk);
    });
    processHandle.stderr.on("data", (chunk) => stderr.push(chunk));
    processHandle.once("error", (error) => finish(reject, error));
    processHandle.once("exit", (code) => {
      if (settled) return;
      const errorText = Buffer.concat(stderr).toString("utf8").trim();
      if (code !== 0) {
        finish(reject, new Error(errorText || `Probe exited with code ${code}`));
        return;
      }
      try {
        finish(resolve, JSON.parse(Buffer.concat(stdout).toString("utf8")));
      } catch (error) {
        finish(reject, new Error(`Invalid probe output: ${error instanceof Error ? error.message : String(error)}`));
      }
    });
  });
}

function configuredBlenderPath() {
  const configured = vscode.workspace.getConfiguration("remoteDataStudio").get("blenderPath", "blender");
  if (configured !== "blender") return configured;
  const macBundle = "/Applications/Blender.app/Contents/MacOS/Blender";
  return process.platform === "darwin" && fs.existsSync(macBundle) ? macBundle : configured;
}

function runProcess(executable, args, options) {
  return new Promise((resolve, reject) => {
    const handle = childProcess.spawn(executable, args, {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PYTHONNOUSERSITE: "1" },
    });
    const stdout = [];
    const stderr = [];
    let bytes = 0;
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const collect = (target) => (chunk) => {
      bytes += chunk.length;
      if (bytes <= 2 * 1024 * 1024) target.push(chunk);
    };
    const timer = setTimeout(() => {
      handle.kill("SIGTERM");
      finish(reject, new Error(`${path.basename(executable)} exceeded ${options.timeoutSeconds} seconds`));
    }, options.timeoutSeconds * 1000);
    handle.stdout.on("data", collect(stdout));
    handle.stderr.on("data", collect(stderr));
    handle.once("error", (error) => finish(reject, error));
    handle.once("exit", (code) => {
      const output = Buffer.concat(stdout).toString("utf8").trim();
      const errorText = Buffer.concat(stderr).toString("utf8").trim();
      if (code !== 0) {
        finish(reject, new Error(errorText || output || `${path.basename(executable)} exited with code ${code}`));
        return;
      }
      finish(resolve, { output, errorText });
    });
  });
}

async function convertScene(context, uri, stat) {
  const extension = extensionOf(uri);
  if (!CONVERTIBLE_SCENE_EXTENSIONS.has(extension)) return undefined;
  const configuration = vscode.workspace.getConfiguration("remoteDataStudio");
  if (!configuration.get("enableBlenderConversion", true)) {
    throw new Error("Blender conversion is disabled in Data Studio settings.");
  }
  const maximumBytes = configuration.get("blenderMaxFileMiB", 2048) * 1024 * 1024;
  if (stat.size > maximumBytes) {
    throw new Error(`Scene exceeds the configured Blender conversion limit (${configuration.get("blenderMaxFileMiB", 2048)} MiB).`);
  }
  const cacheDirectory = vscode.Uri.joinPath(context.globalStorageUri, "scene-previews");
  await vscode.workspace.fs.createDirectory(cacheDirectory);
  const cacheKey = crypto.createHash("sha256").update(`${uri.toString()}\0${stat.size}\0${stat.mtime}`).digest("hex").slice(0, 24);
  const outputUri = vscode.Uri.joinPath(cacheDirectory, `${cacheKey}.glb`);
  const manifestUri = vscode.Uri.joinPath(cacheDirectory, `${cacheKey}.json`);
  try {
    const [outputStat, manifestBytes] = await Promise.all([
      vscode.workspace.fs.stat(outputUri),
      vscode.workspace.fs.readFile(manifestUri),
    ]);
    if (outputStat.size > 0) return { uri: outputUri, manifest: JSON.parse(Buffer.from(manifestBytes).toString("utf8")) };
  } catch {
    // A missing or incomplete cache entry is regenerated below.
  }
  const exporter = path.join(context.extensionPath, "scripts", "blender_export.py");
  const args = ["--factory-startup", "--background", "--disable-autoexec", "--python-exit-code", "7"];
  if (extension === ".blend") args.push(uri.fsPath);
  args.push(
    "--python", exporter,
    "--",
    "--input", uri.fsPath,
    "--output", outputUri.fsPath,
    "--manifest", manifestUri.fsPath,
  );
  await runProcess(configuredBlenderPath(), args, {
    cwd: path.dirname(uri.fsPath),
    timeoutSeconds: configuration.get("blenderTimeoutSeconds", 180),
  });
  const manifestBytes = await vscode.workspace.fs.readFile(manifestUri);
  return { uri: outputUri, manifest: JSON.parse(Buffer.from(manifestBytes).toString("utf8")) };
}

function uriWithPath(uri, nextPath) {
  return uri.with({ path: path.posix.normalize(nextPath.replaceAll("\\", "/")), query: "", fragment: "" });
}

async function firstExisting(candidates) {
  const seen = new Set();
  for (const candidate of candidates) {
    const key = candidate.toString();
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const stat = await vscode.workspace.fs.stat(candidate);
      if ((stat.type & vscode.FileType.File) !== 0) return candidate;
    } catch {
      // Continue through the bounded candidate list.
    }
  }
  return undefined;
}

function sidecarCandidates(uri) {
  const stem = uri.path.replace(/\.[^/.]+$/, "");
  const candidates = [".json", ".jsonl", ".xml", ".txt"].map((extension) => uriWithPath(uri, `${stem}${extension}`));
  const basename = path.posix.basename(stem);
  const parent = path.posix.dirname(uri.path);
  const replacements = [
    ["/images/", "/labels/"],
    ["/JPEGImages/", "/Annotations/"],
    ["/image_2/", "/label_2/"],
    ["/image_3/", "/label_3/"],
    ["/velodyne/", "/label_2/"],
  ];
  for (const [source, target] of replacements) {
    if (!uri.path.includes(source)) continue;
    const replaced = stem.replace(source, target);
    candidates.push(uriWithPath(uri, `${replaced}.txt`), uriWithPath(uri, `${replaced}.xml`), uriWithPath(uri, `${replaced}.json`));
  }
  candidates.push(
    uriWithPath(uri, path.posix.join(parent, "labels", `${basename}.txt`)),
    uriWithPath(uri, path.posix.join(path.posix.dirname(parent), "labels", `${basename}.txt`)),
  );
  return candidates;
}

function annotationImageCandidates(uri, probe) {
  const candidates = [];
  const parent = path.posix.dirname(uri.path);
  const parentParent = path.posix.dirname(parent);
  const imageName = probe?.annotation?.image?.file_name;
  if (typeof imageName === "string" && imageName.trim()) {
    const normalized = imageName.replaceAll("\\", "/");
    if (normalized.startsWith("/")) candidates.push(uriWithPath(uri, normalized));
    candidates.push(
      uriWithPath(uri, path.posix.join(parent, normalized)),
      uriWithPath(uri, path.posix.join(parentParent, normalized)),
      uriWithPath(uri, path.posix.join(parent, "images", path.posix.basename(normalized))),
      uriWithPath(uri, path.posix.join(parentParent, "images", path.posix.basename(normalized))),
      uriWithPath(uri, path.posix.join(parentParent, "JPEGImages", path.posix.basename(normalized))),
      uriWithPath(uri, path.posix.join(parentParent, "img1", path.posix.basename(normalized))),
    );
  }
  const stem = uri.path.replace(/\.[^/.]+$/, "");
  for (const extension of IMAGE_EXTENSIONS) candidates.push(uriWithPath(uri, `${stem}${extension}`));
  const replacements = [
    ["/labels/", "/images/"],
    ["/Annotations/", "/JPEGImages/"],
    ["/label_2/", "/image_2/"],
    ["/label_3/", "/image_3/"],
    ["/gt/", "/img1/"],
  ];
  for (const [source, target] of replacements) {
    if (!stem.includes(source)) continue;
    const replaced = stem.replace(source, target);
    for (const extension of IMAGE_EXTENSIONS) candidates.push(uriWithPath(uri, `${replaced}${extension}`));
  }
  return candidates;
}

async function companionProbe(context, uri, kind) {
  if (!["video", "image", "pointcloud"].includes(kind)) return undefined;
  for (const candidate of sidecarCandidates(uri)) {
    try {
      await vscode.workspace.fs.stat(candidate);
      const probe = await runProbe(context, candidate);
      if (probe.kind !== "annotation" && !(kind === "video" && probe.kind === "table")) continue;
      return { uri: candidate.toString(), name: path.posix.basename(candidate.path), probe };
    } catch {
      // Sidecars are optional.
    }
  }
  return undefined;
}

async function buildPayload(context, webview, uri) {
  let stat;
  try {
    stat = await vscode.workspace.fs.stat(uri);
  } catch (error) {
    return { uri: uri.toString(), name: path.posix.basename(uri.path), error: String(error) };
  }
  let probe;
  try {
    probe = await runProbe(context, uri);
  } catch (error) {
    probe = fallbackProbe(uri, error, stat);
  }
  const kind = probeVisualizationKind(probe, visualizationKind(uri));
  let resourceUri = uri;
  let previewName = path.posix.basename(uri.path);
  if (CONVERTIBLE_SCENE_EXTENSIONS.has(extensionOf(uri))) {
    try {
      const conversion = await convertScene(context, uri, stat);
      if (conversion) {
        resourceUri = conversion.uri;
        previewName = `${path.posix.basename(uri.path)}.glb`;
        probe.summary = { ...probe.summary, ...conversion.manifest, preview_format: "GLB" };
        probe.warnings = (probe.warnings || []).filter((warning) => !warning.includes("converter or native loader"));
      }
    } catch (error) {
      probe.warnings = [...(probe.warnings || []), `Blender preview unavailable: ${error instanceof Error ? error.message : String(error)}`];
    }
  }
  const directResource = kind !== "3d" || !CONVERTIBLE_SCENE_EXTENSIONS.has(extensionOf(uri)) || resourceUri !== uri;
  const needsResource = ["video", "audio", "image", "3d"].includes(kind) && directResource;
  const companion = await companionProbe(context, uri, kind);
  let annotationResource;
  const annotationProbe = kind === "annotation" ? probe : companion?.probe?.kind === "annotation" ? companion.probe : undefined;
  if (annotationProbe) {
    const annotationUri = kind === "annotation" ? uri : vscode.Uri.parse(companion.uri, true);
    annotationResource = kind === "image" ? uri : await firstExisting(annotationImageCandidates(annotationUri, annotationProbe));
  }
  return {
    uri: uri.toString(),
    path: uri.path,
    name: path.posix.basename(uri.path),
    previewName,
    scheme: uri.scheme,
    kind,
    bytes: stat.size,
    mediaUrl: needsResource ? webview.asWebviewUri(resourceUri).toString() : undefined,
    annotationMediaUrl: annotationResource ? webview.asWebviewUri(annotationResource).toString() : undefined,
    annotationMediaName: annotationResource ? path.posix.basename(annotationResource.path) : undefined,
    probe,
    companion,
  };
}

class DataVisualizerProvider {
  constructor(context) {
    this.context = context;
  }

  openCustomDocument(uri) {
    return new DataDocument(uri);
  }

  async resolveCustomEditor(document, panel) {
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "dist"),
        this.context.globalStorageUri,
        uriDirectory(document.uri),
        ...(vscode.workspace.workspaceFolders || []).map((folder) => folder.uri),
      ],
    };
    panel.webview.html = rewriteViewerHtml(this.context, panel.webview);
    let disposed = false;
    let revision = 0;

    const load = async () => {
      const currentRevision = ++revision;
      await panel.webview.postMessage({ type: "loading", name: path.posix.basename(document.uri.path) });
      const payload = await buildPayload(this.context, panel.webview, document.uri);
      if (!disposed && currentRevision === revision) {
        await panel.webview.postMessage({ type: "data", payload });
      }
    };

    panel.webview.onDidReceiveMessage(async (message) => {
      if (!message || typeof message.type !== "string") return;
      if (message.type === "ready" || message.type === "refresh") await load();
      if (message.type === "openDefault") {
        await vscode.commands.executeCommand("vscode.openWith", document.uri, "default");
      }
      if (message.type === "openCompanion" && typeof message.uri === "string") {
        await vscode.commands.executeCommand("vscode.open", vscode.Uri.parse(message.uri, true));
      }
    });
    panel.onDidDispose(() => { disposed = true; });
  }
}

function selectedUri(resource) {
  if (resource instanceof vscode.Uri) return resource;
  const textEditorUri = vscode.window.activeTextEditor?.document.uri;
  if (textEditorUri) return textEditorUri;
  const activeInput = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  return activeInput?.uri instanceof vscode.Uri ? activeInput.uri : undefined;
}

async function openVisualizer(resource) {
  const uri = selectedUri(resource);
  if (!uri) {
    vscode.window.showWarningMessage("Data Studio: select a supported file first.");
    return;
  }
  if (!SUPPORTED_EXTENSIONS.has(extensionOf(uri)) && extensionOf(uri) !== ".tar.gz") {
    vscode.window.showWarningMessage(`Data Studio: ${extensionOf(uri) || "this file type"} has no visualizer yet.`);
    return;
  }
  await vscode.commands.executeCommand("vscode.openWith", uri, VIEW_TYPE);
}

function probeActiveFile(context, resource) {
  const uri = selectedUri(resource);
  if (!uri) {
    vscode.window.showWarningMessage("Data Studio: select a file before running the probe.");
    return;
  }
  const python = vscode.workspace.getConfiguration("remoteDataStudio").get("pythonPath", "python3");
  const script = path.join(context.extensionPath, "scripts", "data_probe.py");
  const terminal = vscode.window.createTerminal({ name: "Data Studio: probe", cwd: uriDirectory(uri) });
  terminal.show();
  terminal.sendText(`${shellQuote(python)} ${shellQuote(script)} ${shellQuote(uri.fsPath)}`);
}

function activate(context) {
  output = vscode.window.createOutputChannel("Data Studio Visualizer");
  const provider = new DataVisualizerProvider(context);
  context.subscriptions.push(output);
  context.subscriptions.push(vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
    supportsMultipleEditorsPerDocument: true,
    webviewOptions: { retainContextWhenHidden: true },
  }));
  context.subscriptions.push(vscode.commands.registerCommand("remoteDataStudio.openVisualizer", openVisualizer));
  context.subscriptions.push(vscode.commands.registerCommand("remoteDataStudio.probeActiveFile", (resource) => probeActiveFile(context, resource)));
  output.appendLine(`Registered ${VIEW_TYPE}`);
}

module.exports = { activate, deactivate() {} };
