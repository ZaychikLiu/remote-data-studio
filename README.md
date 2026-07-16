# Data Studio Visualizer for VS Code

Open common research data files directly in VS Code. There is no separate data
browser, dashboard, local web server, source configuration, or index to manage:
use the normal Explorer and click a file.

![CSV visualization opened as a VS Code editor](docs/screenshot.jpg)

## How it works

- Local VS Code window: the extension inspects local files in place.
- Remote SSH window: install the extension on the SSH host and it inspects
  server files there, without first copying them to your Mac.
- Supported data files open in the visualizer by default.
- JSON keeps VS Code's text editor as its default. Right-click it and choose
  **Data Studio: Visualize File** when a structured view is more useful.
- The file icon in the visualizer returns to VS Code's default editor; the
  refresh icon samples the current file again.

The extension is intentionally a workspace extension. VS Code remains
responsible for Explorer, search, Git, Remote SSH, terminals, notebooks, Codex,
and Claude CLI sessions.

## Built-in formats

| Family | Extensions | Visualization |
| --- | --- | --- |
| Images | PNG, JPEG, WebP, TIFF, EXR, HDR, PFM | Image or bounded scientific heatmap |
| Annotations | COCO, YOLO, VOC, LabelMe, CVAT, MOT, KITTI | Boxes, polygons, keypoints, tracks, class filters |
| Tables | CSV, TSV, JSONL, NDJSON, Parquet, Arrow, Feather, XLSX | Numeric trend and sampled table |
| Arrays | NPY, NPZ, MAT, FLO | Shape/dtype metadata and a bounded 2D heatmap |
| Stores | HDF5, Zarr, SQLite, LMDB | Dataset, chunk, key, or schema inventory |
| Records | TFRecord, WebDataset, ROS BAG/DB3, MCAP | Safe record, shard, topic, and channel inventory |
| Models | Safetensors | Tensor names, shapes, dtypes, and sizes |
| Checkpoints | PT, PTH, CKPT, PKL, Pickle | Safe metadata only; never deserialized |
| Archives | ZIP, TAR, TAR.GZ/ZST, TGZ, 7Z, RAR | Member inventory and file sizes |
| Media | MP4, MOV, MKV, WebM, AVI, MP3, WAV, FLAC, M4A, OGG | Native player and media metadata |
| Point clouds | KITTI BIN, PCD, PLY, LAS/LAZ, XYZ, SPLAT | Interactive intensity/color preview and calibrated 3D boxes |
| 3D scenes | GLB, GLTF, OBJ, PLY, STL, FBX, DAE, 3DS, USDZ | Lazy-loaded interactive Three.js viewer |
| Blender/USD | BLEND, USD/USDA/USDC, Alembic | Safe background conversion to a cached GLB preview |
| Motion | BVH, C3D, AMC/ASF | Animated skeleton or bounded marker/joint inventory |
| Spatial | GeoJSON, GPX, KML, OSM | Offline point, route, and polygon preview |

A video with a same-stem JSONL file also shows sampled MineRL-style action
channels below the player.

See [FORMAT_SUPPORT.md](FORMAT_SUPPORT.md) for the complete extension and
dataset-family index, including DROID/OXE, LeRobot, KITTI/SemanticKITTI,
nuScenes, Waymo, AMASS/CMU Mocap, Objaverse, and 3D WM package mappings.

## Install

Requirements: VS Code 1.96+, Python 3.10+, and macOS or Linux. Download the
latest VSIX from [GitHub Releases](https://github.com/ZaychikLiu/remote-data-studio/releases/latest),
then run **Extensions: Install from VSIX...** in the local or Remote SSH window
where the data lives.

Node.js is not required at runtime. Node.js 22+ is only needed when building
the extension from source:

```bash
git clone https://github.com/ZaychikLiu/remote-data-studio.git
cd remote-data-studio
npm ci
npm run vscode:package
code --install-extension artifacts/remote-data-studio.vsix --force
```

After installing, open any folder and click a supported file. For Remote SSH,
connect to the host first and use the Extensions view to install the VSIX in
that SSH target.

## Automatic environment setup

Run **Data Studio: Set Up Environment**. The extension can install adapters for
the selected file, the recommended format set, or every Python-backed format.
It creates an isolated environment at `.data-studio/venv` in the workspace and
remembers it without changing global Python or global VS Code settings.
If Python 3.10+ itself is missing, the same command can use the detected host
package manager after a separate confirmation.
Set `remoteDataStudio.useManagedEnvironment` to `false` when an explicitly
configured conda/venv from `remoteDataStudio.pythonPath` should be used instead.

When a clicked file needs a missing adapter, Data Studio offers the same setup
action automatically. It never downloads packages until you click the action,
and setup is disabled in an untrusted workspace.

Run **Data Studio: Check Environment** to see the effective local/remote host,
Python version and path, missing adapters, and FFmpeg/Blender status.

## Python adapters

CSV, JSON/JSONL, XML annotations, archives, SQLite, TFRecord, Safetensors,
KITTI BIN/LABEL, BVH, PCAP, and opaque checkpoint metadata use Python's standard
library. Common research adapters become available when their packages are
installed in the environment where VS Code is running the extension:

```bash
python3 -m pip install -r requirements/recommended.txt
```

Specialized stores and sensors can additionally use:

```bash
python3 -m pip install -r requirements/specialized.txt
```

Native `.blend`, unpacked USD, and Alembic previews require Blender. The
extension runs Blender with factory settings and automatic script execution
disabled, writes only to its preview cache, and never modifies the source.

Set `remoteDataStudio.pythonPath` if that environment uses another Python
executable. Missing optional packages produce a visible warning while keeping
basic file metadata available.

See [ENVIRONMENT.md](ENVIRONMENT.md) for the complete macOS/Linux, Remote SSH,
proxy, offline, disk-space, native-tool, and troubleshooting requirements.

## Commands

- `Data Studio: Visualize File`
- `Data Studio: Probe File in Terminal`
- `Data Studio: Check Environment`
- `Data Studio: Set Up Environment`

The second command prints the same bounded, read-only probe result in VS Code's
integrated terminal. It is useful when developing a new format adapter.

## Development

```bash
npm run verify
npm run vscode:package
```

Open `remote-data-studio.code-workspace` and press `F5` to launch an Extension
Development Host. The CI workflow verifies macOS and Linux and publishes a VSIX
as a workflow artifact. Probe tests run against Python 3.10 and 3.13.

See [SECURITY.md](SECURITY.md) for the read-only and untrusted-file model. This
project is licensed under the [MIT License](LICENSE).

## 中文说明

这个插件没有独立的集成式 UI。直接用 VS Code 自带的文件树浏览本机或 Remote
SSH 服务器，点击 CSV、Parquet、NumPy、HDF5、SQLite、TFRecord、媒体或 3D
文件就会在主编辑区可视化。插件只负责只读抽样和渲染；终端、Codex、Claude、
Jupyter、搜索与 Git 都继续由 VS Code 负责。

首次遇到缺少适配器的文件时，点击提示里的 **Set up** 即可。Python 依赖会自动
安装到当前工作区的 `.data-studio/venv`，不会污染系统 Python；也可以在命令面板
运行 **Data Studio: Set Up Environment** 一次装推荐项或全部适配器。Remote SSH
窗口里的插件和依赖都运行在服务器端，本机已经安装的 Python 包不会自动带到服务器。
Python 本体、FFmpeg 和 Blender 的系统级安装都会在执行前单独确认。
