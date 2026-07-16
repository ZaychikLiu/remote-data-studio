const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");

const VIEW_TYPE = "remoteDataStudio.visualizer";
const SUPPORTED_EXTENSIONS = new Set([
  ".arrow", ".avi", ".ckpt", ".csv", ".db", ".feather", ".flac", ".glb", ".gltf",
  ".h5", ".hdf5", ".json", ".jsonl", ".m4a", ".mkv", ".mov", ".mp3", ".ndjson",
  ".npy", ".npz", ".obj", ".ogg", ".parquet", ".pcd", ".pickle", ".pkl", ".ply", ".pq", ".pt", ".pth",
  ".record", ".safetensors", ".sqlite", ".sqlite3", ".stl", ".tar", ".tfrecord", ".tfrecords", ".tgz", ".tsv",
  ".wav", ".webm", ".xlsm", ".xlsx", ".zip", ".mp4",
]);

let output;

class DataDocument {
  constructor(uri) {
    this.uri = uri;
  }

  dispose() {}
}

function extensionOf(uri) {
  const lower = path.posix.basename(uri.path).toLowerCase();
  if (lower.endsWith(".tar.gz")) return ".tar.gz";
  return path.posix.extname(lower);
}

function visualizationKind(uri) {
  const extension = extensionOf(uri);
  if ([".mp4", ".mov", ".mkv", ".webm", ".avi"].includes(extension)) return "video";
  if ([".mp3", ".wav", ".flac", ".m4a", ".ogg"].includes(extension)) return "audio";
  if ([".glb", ".gltf", ".obj", ".ply", ".stl", ".pcd"].includes(extension)) return "3d";
  if ([".csv", ".tsv", ".jsonl", ".ndjson", ".parquet", ".pq", ".arrow", ".feather", ".xlsx", ".xlsm"].includes(extension)) return "table";
  if ([".npy", ".npz"].includes(extension)) return "numpy";
  if ([".h5", ".hdf5"].includes(extension)) return "hdf5";
  if ([".sqlite", ".sqlite3", ".db"].includes(extension)) return "database";
  if ([".zip", ".tar", ".tar.gz", ".tgz"].includes(extension)) return "archive";
  if (extension === ".json") return "json";
  return "metadata";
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

async function companionProbe(context, uri) {
  if (visualizationKind(uri) !== "video") return undefined;
  const stem = uri.path.replace(/\.[^/.]+$/, "");
  const candidate = uri.with({ path: `${stem}.jsonl`, query: "", fragment: "" });
  try {
    await vscode.workspace.fs.stat(candidate);
    return {
      uri: candidate.toString(),
      name: path.posix.basename(candidate.path),
      probe: await runProbe(context, candidate),
    };
  } catch {
    return undefined;
  }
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
  const kind = visualizationKind(uri);
  const needsResource = ["video", "audio", "3d"].includes(kind);
  return {
    uri: uri.toString(),
    path: uri.path,
    name: path.posix.basename(uri.path),
    scheme: uri.scheme,
    kind,
    bytes: stat.size,
    mediaUrl: needsResource ? webview.asWebviewUri(uri).toString() : undefined,
    probe,
    companion: await companionProbe(context, uri),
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
        uriDirectory(document.uri),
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
