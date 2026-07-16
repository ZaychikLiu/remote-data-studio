const childProcess = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");
const {
  NATIVE_DOWNLOAD_PAGES,
  PACKAGE_IMPORTS,
  RECOMMENDED_PACKAGES,
  SPECIALIZED_PACKAGES,
  importsForPackages,
  meetsMinimumPython,
  nativeInstallPlan,
  packagesForExtension,
  venvPythonPath,
} = require("./environment.cjs");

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
let environmentChanged;
const offeredSetups = new Set();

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
  const configuration = configurationFor(uri);
  const python = configuredPythonPath(context, uri);
  const ffprobe = configuration.get("ffprobePath", "ffprobe");
  const timeoutSeconds = configuration.get("probeTimeoutSeconds", 45);
  const script = path.join(context.extensionPath, "scripts", "data_probe.py");
  const args = [script, uri.fsPath, "--compact"];
  if (typeof ffprobe === "string" && ffprobe.trim()) args.push("--ffprobe", ffprobe.trim());
  return new Promise((resolve, reject) => {
    const processHandle = childProcess.spawn(python, args, {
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

function configuredBlenderPath(resource) {
  const configured = configurationFor(resource).get("blenderPath", "blender");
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
      env: { ...process.env, PYTHONNOUSERSITE: "1", ...(options.env || {}) },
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

const MANAGED_PYTHONS_KEY = "remoteDataStudio.managedPythonPaths";

function configurationFor(resource) {
  return vscode.workspace.getConfiguration("remoteDataStudio", resource);
}

function workspaceKey(resource) {
  const folder = resource ? vscode.workspace.getWorkspaceFolder(resource) : undefined;
  return folder?.uri.toString() || "__window__";
}

function explicitPythonPath(resource) {
  const configuration = configurationFor(resource);
  const inspection = configuration.inspect("pythonPath");
  const hasExplicitValue = inspection && [
    inspection.workspaceFolderLanguageValue,
    inspection.workspaceFolderValue,
    inspection.workspaceLanguageValue,
    inspection.workspaceValue,
    inspection.globalLanguageValue,
    inspection.globalValue,
  ].some((value) => typeof value === "string" && value.trim());
  return hasExplicitValue ? configuration.get("pythonPath", "python3") : undefined;
}

function configuredPythonPath(context, resource) {
  const managed = context.workspaceState.get(MANAGED_PYTHONS_KEY, {});
  const configuration = configurationFor(resource);
  if (configuration.get("useManagedEnvironment", true) && managed[workspaceKey(resource)]) {
    return managed[workspaceKey(resource)];
  }
  return explicitPythonPath(resource) || configuration.get("pythonPath", "python3");
}

async function rememberManagedPython(context, resource, python) {
  const managed = { ...context.workspaceState.get(MANAGED_PYTHONS_KEY, {}) };
  managed[workspaceKey(resource)] = python;
  await context.workspaceState.update(MANAGED_PYTHONS_KEY, managed);
}

function managedEnvironmentDirectory(context, resource) {
  const folder = resource ? vscode.workspace.getWorkspaceFolder(resource) : vscode.workspace.workspaceFolders?.[0];
  const configured = configurationFor(resource).get("managedEnvironmentPath", "").trim();
  if (configured) {
    if (path.isAbsolute(configured)) return configured;
    if (folder) return path.join(folder.uri.fsPath, configured);
  }
  if (folder) return path.join(folder.uri.fsPath, ".data-studio", "venv");
  return path.join(context.globalStorageUri.fsPath, "environment");
}

function pythonDiagnosticSource(moduleNames) {
  return [
    "import importlib.util, json, platform, sys",
    `names = ${JSON.stringify(moduleNames)}`,
    "print(json.dumps({",
    "  'version': list(sys.version_info[:3]),",
    "  'version_text': platform.python_version(),",
    "  'executable': sys.executable,",
    "  'prefix': sys.prefix,",
    "  'base_prefix': sys.base_prefix,",
    "  'modules': {name: importlib.util.find_spec(name) is not None for name in names},",
    "}))",
  ].join("\n");
}

async function diagnosePython(executable, packages = [...RECOMMENDED_PACKAGES, ...SPECIALIZED_PACKAGES]) {
  const moduleNames = [...new Set(["pip", "venv", ...importsForPackages(packages)])];
  const result = await runProcess(executable, ["-c", pythonDiagnosticSource(moduleNames)], {
    cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    timeoutSeconds: 20,
  });
  const line = result.output.split(/\r?\n/).filter(Boolean).at(-1);
  return JSON.parse(line);
}

async function findBasePython(context, resource) {
  const candidates = [...new Set([explicitPythonPath(resource), "python3", "python"].filter(Boolean))];
  let newest;
  for (const candidate of candidates) {
    try {
      const diagnostic = await diagnosePython(candidate, []);
      if (!newest || diagnostic.version[0] > newest.diagnostic.version[0]
        || (diagnostic.version[0] === newest.diagnostic.version[0] && diagnostic.version[1] > newest.diagnostic.version[1])) {
        newest = { executable: candidate, diagnostic };
      }
      if (meetsMinimumPython(diagnostic.version)) return { executable: candidate, diagnostic };
    } catch {
      // Try the next conventional interpreter name.
    }
  }
  if (newest) {
    throw new Error(`Python ${newest.diagnostic.version_text} is too old. Data Studio requires Python 3.10 or newer.`);
  }
  throw new Error("Python 3.10+ was not found on this local or Remote SSH host.");
}

function missingPackages(diagnostic, packages) {
  const requiredImports = new Set(importsForPackages(packages, diagnostic.version));
  return packages.filter((packageName) => {
    const moduleName = PACKAGE_IMPORTS[packageName];
    return requiredImports.has(moduleName) && !diagnostic.modules[moduleName];
  });
}

async function installPythonPackages(context, resource, packages, label) {
  if (!vscode.workspace.isTrusted) {
    throw new Error("Trust this workspace before downloading or installing Data Studio adapters.");
  }
  const requested = [...new Set(packages)];
  if (!requested.length) return;
  const environmentDirectory = managedEnvironmentDirectory(context, resource);
  const environmentPython = venvPythonPath(environmentDirectory);

  await vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification,
    title: `Data Studio: ${label}`,
    cancellable: false,
  }, async (progress) => {
    let diagnostic;
    if (fs.existsSync(environmentPython)) {
      progress.report({ message: "Checking the managed environment" });
      diagnostic = await diagnosePython(environmentPython, requested);
      if (!meetsMinimumPython(diagnostic.version)) {
        throw new Error(`The existing managed environment uses Python ${diagnostic.version_text}; Python 3.10+ is required.`);
      }
    } else {
      if (fs.existsSync(environmentDirectory)) {
        throw new Error(`The managed environment is incomplete: ${environmentDirectory}. Remove or rename it, then run setup again.`);
      }
      const base = await findBasePython(context, resource);
      if (!base.diagnostic.modules.venv) {
        throw new Error("Python's venv module is unavailable. Install python3-venv on this host, then retry.");
      }
      progress.report({ message: `Creating ${environmentDirectory}` });
      await fs.promises.mkdir(path.dirname(environmentDirectory), { recursive: true });
      await runProcess(base.executable, ["-m", "venv", environmentDirectory], {
        cwd: path.dirname(environmentDirectory),
        timeoutSeconds: 180,
      });
      diagnostic = await diagnosePython(environmentPython, requested);
    }

    if (!diagnostic.modules.pip) {
      progress.report({ message: "Bootstrapping pip" });
      await runProcess(environmentPython, ["-m", "ensurepip", "--upgrade"], {
        cwd: environmentDirectory,
        timeoutSeconds: 180,
      });
    }
    const missing = missingPackages(diagnostic, requested);
    if (missing.length) {
      progress.report({ message: `Installing ${missing.join(", ")}` });
      await runProcess(environmentPython, [
        "-m", "pip", "install", "--disable-pip-version-check", "--no-input", ...missing,
      ], {
        cwd: environmentDirectory,
        timeoutSeconds: 1800,
      });
    }
    const verified = await diagnosePython(environmentPython, requested);
    const stillMissing = missingPackages(verified, requested);
    if (stillMissing.length) throw new Error(`Installation finished but these adapters are unavailable: ${stillMissing.join(", ")}`);
    await rememberManagedPython(context, resource, environmentPython);
  });

  environmentChanged?.fire();
  const action = await vscode.window.showInformationMessage(
    `Data Studio installed ${label} in ${environmentDirectory} and refreshed open previews.`,
    "Check environment",
  );
  if (action === "Check environment") await checkEnvironment(context, resource);
}

async function diagnoseExecutable(executable, args = ["--version"]) {
  try {
    const result = await runProcess(executable, args, {
      cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
      timeoutSeconds: 20,
    });
    return { available: true, version: result.output.split(/\r?\n/).find(Boolean) || result.errorText.split(/\r?\n/).find(Boolean) };
  } catch (error) {
    return { available: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function nativeToolsForExtension(extension) {
  if (VIDEO_EXTENSIONS.has(extension) || AUDIO_EXTENSIONS.has(extension)) return ["ffmpeg"];
  if (CONVERTIBLE_SCENE_EXTENSIONS.has(extension)) return ["blender"];
  return [];
}

async function availablePackageManagers() {
  const candidates = process.platform === "darwin" ? ["brew"] : ["apt-get", "dnf", "pacman"];
  const checks = await Promise.all(candidates.map(async (candidate) => [candidate, await diagnoseExecutable(candidate)]));
  return checks.filter(([, diagnostic]) => diagnostic.available).map(([candidate]) => candidate);
}

async function installNativeTool(context, resource, tool) {
  if (!vscode.workspace.isTrusted) {
    throw new Error("Trust this workspace before installing native Data Studio tools.");
  }
  const managers = await availablePackageManagers();
  const plan = nativeInstallPlan(tool, {
    managers,
    isRoot: typeof process.getuid === "function" && process.getuid() === 0,
  });
  const displayName = { python: "Python 3.10+", ffmpeg: "FFmpeg / ffprobe", blender: "Blender" }[tool];
  if (!plan) {
    const actions = ["Open official download page"];
    if (tool !== "python") actions.push("Open settings");
    const action = await vscode.window.showWarningMessage(
      `Data Studio could not find a supported package manager for ${displayName} on this host.`,
      ...actions,
    );
    if (action === "Open official download page") await vscode.env.openExternal(vscode.Uri.parse(NATIVE_DOWNLOAD_PAGES[tool]));
    if (action === "Open settings") await vscode.commands.executeCommand("workbench.action.openSettings", `@ext:zaychikliu.remote-data-studio ${tool === "ffmpeg" ? "ffprobePath" : "blenderPath"}`);
    return;
  }
  const commandText = [plan.executable, ...plan.args].map(shellQuote).join(" ");
  const confirmation = await vscode.window.showWarningMessage(
    `${displayName} is a native application. Run ${commandText} on ${vscode.env.remoteName ? `the ${vscode.env.remoteName} host` : "this Mac/Linux host"}?`,
    { modal: true, detail: "This changes host-level packages. Python adapters remain isolated in the Data Studio managed environment." },
    "Install",
  );
  if (confirmation !== "Install") return;
  if (plan.interactive) {
    const folder = resource ? vscode.workspace.getWorkspaceFolder(resource) : vscode.workspace.workspaceFolders?.[0];
    const terminal = vscode.window.createTerminal({ name: `Data Studio: install ${displayName}`, cwd: folder?.uri });
    terminal.show();
    terminal.sendText(commandText);
    return;
  }
  await vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification,
    title: `Data Studio: installing ${displayName}`,
    cancellable: false,
  }, () => runProcess(plan.executable, plan.args, {
    cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    timeoutSeconds: 1800,
  }));
  environmentChanged?.fire();
  await vscode.window.showInformationMessage(`Data Studio installed ${displayName}.`);
}

async function checkEnvironment(context, resource) {
  const uri = selectedUri(resource);
  const python = configuredPythonPath(context, uri);
  const configuration = configurationFor(uri);
  const ffprobe = configuration.get("ffprobePath", "ffprobe");
  const blender = configuredBlenderPath(uri);
  const allPackages = [...RECOMMENDED_PACKAGES, ...SPECIALIZED_PACKAGES];
  let pythonDiagnostic;
  let pythonError;
  try {
    pythonDiagnostic = await diagnosePython(python, allPackages);
  } catch (error) {
    pythonError = error instanceof Error ? error.message : String(error);
  }
  const [ffprobeDiagnostic, blenderDiagnostic] = await Promise.all([
    diagnoseExecutable(ffprobe),
    diagnoseExecutable(blender),
  ]);
  const missing = pythonDiagnostic ? missingPackages(pythonDiagnostic, allPackages) : allPackages;
  const currentPackages = uri ? packagesForExtension(extensionOf(uri)) : [];
  const currentMissing = pythonDiagnostic ? missingPackages(pythonDiagnostic, currentPackages) : currentPackages;

  output.clear();
  output.appendLine("Data Studio environment report");
  output.appendLine(`Host: ${vscode.env.remoteName ? `remote (${vscode.env.remoteName})` : "local"}`);
  output.appendLine(`Platform: ${process.platform} ${process.arch}`);
  output.appendLine(`Workspace trust: ${vscode.workspace.isTrusted ? "trusted" : "restricted"}`);
  output.appendLine(`Managed environment: ${managedEnvironmentDirectory(context, uri)}`);
  output.appendLine("");
  if (pythonDiagnostic) {
    output.appendLine(`Python: ${pythonDiagnostic.version_text} (${pythonDiagnostic.executable})`);
    output.appendLine(`Python requirement: ${meetsMinimumPython(pythonDiagnostic.version) ? "OK" : "requires 3.10+"}`);
    output.appendLine(`Python adapters: ${allPackages.length - missing.length}/${allPackages.length} available`);
    output.appendLine(`Missing adapters: ${missing.length ? missing.join(", ") : "none"}`);
  } else {
    output.appendLine(`Python: unavailable (${pythonError})`);
  }
  output.appendLine(`FFmpeg: ${ffprobeDiagnostic.available ? ffprobeDiagnostic.version : `unavailable (${ffprobeDiagnostic.error})`}`);
  output.appendLine(`Blender: ${blenderDiagnostic.available ? blenderDiagnostic.version : `unavailable (${blenderDiagnostic.error})`}`);
  if (uri) {
    output.appendLine("");
    output.appendLine(`Selected file: ${uri.fsPath}`);
    output.appendLine(`Python adapters for this file: ${currentPackages.length ? currentPackages.join(", ") : "standard library / native renderer"}`);
    output.appendLine(`Missing for this file: ${currentMissing.length ? currentMissing.join(", ") : "none"}`);
  }
  output.show(true);
  const ready = pythonDiagnostic && meetsMinimumPython(pythonDiagnostic.version) && currentMissing.length === 0;
  await vscode.window.showInformationMessage(ready
    ? "Data Studio environment check passed for the selected file."
    : "Data Studio environment check found missing requirements. See the output panel.");
}

async function setupEnvironment(context, resource) {
  const uri = selectedUri(resource);
  const extension = uri ? extensionOf(uri) : "";
  const currentPackages = packagesForExtension(extension);
  const currentNative = nativeToolsForExtension(extension);
  const picks = [];
  if (uri && (currentPackages.length || currentNative.length)) {
    picks.push({
      label: "$(file) Set up the selected file",
      description: path.posix.basename(uri.path),
      detail: [...currentPackages, ...currentNative].join(", "),
      id: "current",
    });
  }
  picks.push(
    { label: "$(package) Install recommended Python adapters", description: "Recommended", detail: RECOMMENDED_PACKAGES.join(", "), id: "recommended" },
    { label: "$(layers) Install every Python adapter", detail: [...RECOMMENDED_PACKAGES, ...SPECIALIZED_PACKAGES].join(", "), id: "all" },
    { label: "$(terminal) Install Python 3.10+", detail: "Required runtime when Python is not already available", id: "python" },
    { label: "$(device-camera-video) Install FFmpeg / ffprobe", detail: "Optional native media metadata tool", id: "ffmpeg" },
    { label: "$(symbol-class) Install Blender", detail: "Optional native BLEND, USD, and Alembic converter", id: "blender" },
    { label: "$(checklist) Check environment", detail: "No changes", id: "check" },
  );
  const pick = await vscode.window.showQuickPick(picks, {
    title: "Data Studio environment setup",
    placeHolder: "Choose an isolated adapter profile or optional native tool",
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!pick) return;
  try {
    if (pick.id === "check") return await checkEnvironment(context, uri);
    if (pick.id === "recommended") return await installPythonPackages(context, uri, RECOMMENDED_PACKAGES, "recommended adapters");
    if (pick.id === "all") return await installPythonPackages(context, uri, [...RECOMMENDED_PACKAGES, ...SPECIALIZED_PACKAGES], "all Python adapters");
    if (pick.id === "python" || pick.id === "ffmpeg" || pick.id === "blender") return await installNativeTool(context, uri, pick.id);
    if (pick.id === "current") {
      if (currentPackages.length) await installPythonPackages(context, uri, currentPackages, `adapters for ${path.posix.basename(uri.path)}`);
      for (const tool of currentNative) await installNativeTool(context, uri, tool);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine(`Environment setup failed: ${message}`);
    output.show(true);
    const action = await vscode.window.showErrorMessage(
      `Data Studio setup failed: ${message}`,
      ...(/Python .*too old|Python 3\.10\+ was not found/i.test(message) ? ["Install Python"] : []),
    );
    if (action === "Install Python") await installNativeTool(context, uri, "python");
  }
}

async function maybeOfferEnvironmentSetup(context, uri, probe) {
  if (!vscode.workspace.isTrusted || !configurationFor(uri).get("autoOfferSetup", true)) return;
  const warnings = Array.isArray(probe?.warnings) ? probe.warnings.join("\n") : "";
  const packages = warnings.includes("Optional dependency missing") ? packagesForExtension(extensionOf(uri)) : [];
  const nativeTools = [];
  if (/spawn .*python.*ENOENT|Python 3\.10\+ was not found/i.test(warnings)) nativeTools.push("python");
  if (warnings.includes("ffprobe is not installed")) nativeTools.push("ffmpeg");
  if (warnings.includes("Blender preview unavailable") && /ENOENT|not found|spawn blender/i.test(warnings)) nativeTools.push("blender");
  if (!packages.length && !nativeTools.length) return;
  const key = `${uri.toString()}\0${packages.join(",")}\0${nativeTools.join(",")}`;
  if (offeredSetups.has(key)) return;
  offeredSetups.add(key);
  const nativeNames = { python: "Python 3.10+", ffmpeg: "FFmpeg / ffprobe", blender: "Blender" };
  const names = [...packages, ...nativeTools.map((tool) => nativeNames[tool])];
  const action = await vscode.window.showWarningMessage(
    `Data Studio can add the missing ${names.join(", ")} support for ${path.posix.basename(uri.path)}.`,
    "Set up",
    "Check environment",
  );
  if (action === "Check environment") await checkEnvironment(context, uri);
  if (action === "Set up") {
    try {
      if (packages.length) await installPythonPackages(context, uri, packages, `adapters for ${path.posix.basename(uri.path)}`);
      for (const tool of nativeTools) await installNativeTool(context, uri, tool);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      output.appendLine(`Environment setup failed: ${message}`);
      output.show(true);
      await vscode.window.showErrorMessage(`Data Studio setup failed: ${message}`);
    }
  }
}

async function convertScene(context, uri, stat) {
  const extension = extensionOf(uri);
  if (!CONVERTIBLE_SCENE_EXTENSIONS.has(extension)) return undefined;
  const configuration = configurationFor(uri);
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
  await runProcess(configuredBlenderPath(uri), args, {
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
  void maybeOfferEnvironmentSetup(context, uri, probe).catch((error) => {
    output.appendLine(`Environment setup offer failed: ${error instanceof Error ? error.message : String(error)}`);
  });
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
    const environmentSubscription = environmentChanged?.event(() => { void load(); });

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
    panel.onDidDispose(() => {
      disposed = true;
      environmentSubscription?.dispose();
    });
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
  const configuration = configurationFor(uri);
  const python = configuredPythonPath(context, uri);
  const ffprobe = configuration.get("ffprobePath", "ffprobe");
  const script = path.join(context.extensionPath, "scripts", "data_probe.py");
  const terminal = vscode.window.createTerminal({ name: "Data Studio: probe", cwd: uriDirectory(uri) });
  terminal.show();
  const command = [python, script, uri.fsPath];
  if (typeof ffprobe === "string" && ffprobe.trim()) command.push("--ffprobe", ffprobe.trim());
  terminal.sendText(command.map(shellQuote).join(" "));
}

function activate(context) {
  output = vscode.window.createOutputChannel("Data Studio Visualizer");
  environmentChanged = new vscode.EventEmitter();
  const provider = new DataVisualizerProvider(context);
  context.subscriptions.push(output);
  context.subscriptions.push(environmentChanged);
  context.subscriptions.push(vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
    supportsMultipleEditorsPerDocument: true,
    webviewOptions: { retainContextWhenHidden: true },
  }));
  context.subscriptions.push(vscode.commands.registerCommand("remoteDataStudio.openVisualizer", openVisualizer));
  context.subscriptions.push(vscode.commands.registerCommand("remoteDataStudio.probeActiveFile", (resource) => probeActiveFile(context, resource)));
  context.subscriptions.push(vscode.commands.registerCommand("remoteDataStudio.checkEnvironment", (resource) => checkEnvironment(context, resource)));
  context.subscriptions.push(vscode.commands.registerCommand("remoteDataStudio.setupEnvironment", (resource) => setupEnvironment(context, resource)));
  output.appendLine(`Registered ${VIEW_TYPE}`);
}

module.exports = { activate, deactivate() {} };
