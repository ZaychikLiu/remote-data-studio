# Environment and automatic setup

Data Studio is a VS Code workspace extension. It runs on the machine that owns
the open workspace: on your Mac for a local window, and on the Linux host for a
Remote SSH window. Dependencies must therefore exist on that same machine.

## Runtime requirements

| Component | Requirement | What needs it |
| --- | --- | --- |
| VS Code | 1.96 or newer, desktop build | The custom editor and Remote SSH extension host |
| Operating system | macOS or Linux | Tested by CI; x64 and arm64 Python wheels depend on each package publisher |
| Python | CPython 3.10 or newer | Read-only file probing and all Python adapters |
| Disk space | A project-local environment plus package caches; allow roughly 2 GB for the full profile | Automatic Python setup |
| Network | HTTPS access to the configured Python package index during setup only | Automatic adapter downloads |
| Node.js | 22 or newer, development only | Building the VSIX from source; not needed after installation |

CSV, TSV, JSON/JSONL, XML annotations, SQLite, TFRecord framing, Safetensors,
KITTI BIN/LABEL, BVH, PCAP, and common ZIP/TAR inspection use only Python's
standard library. Direct image, media, and portable 3D rendering is packaged in
the extension. Optional packages add richer metadata and specialized formats.

## One-click setup

Run **Data Studio: Set Up Environment** from the Command Palette, or click
**Set up** when a preview reports a missing adapter. The choices are:

- **Selected file**: installs only the packages needed by the active file.
- **Recommended adapters**: tables, arrays, HDF5/MAT, spreadsheets, images,
  scientific images, YAML, and bounded large-JSON streaming.
- **Every Python adapter**: adds LAS/LAZ, LMDB, MCAP, C3D, 7Z/RAR, and Zstandard
  WebDataset support.
- **Python 3.10+**: offers a host package-manager install when no suitable base
  interpreter is available.
- **FFmpeg / ffprobe** or **Blender**: detects Homebrew, apt, dnf, or pacman and
  asks before running a host-level install.

Python packages are installed without `sudo` into:

```text
<workspace>/.data-studio/venv
```

The selected interpreter is remembered in VS Code workspace state, so setup
does not rewrite repository settings or global VS Code settings. Set
`remoteDataStudio.managedEnvironmentPath` to choose another location. To use a
pre-existing conda/venv instead, set `remoteDataStudio.pythonPath` and disable
`remoteDataStudio.useManagedEnvironment`.

Downloads never start merely because a file was opened. The setup action
requires an explicit click and VS Code Workspace Trust. Base Python, FFmpeg,
and Blender installs require a second modal confirmation because they change
the host package environment.

## Adapter profiles

The same profiles are available for manual or automated provisioning:

```bash
python3 -m venv .data-studio/venv
.data-studio/venv/bin/python -m pip install -r requirements/recommended.txt
.data-studio/venv/bin/python -m pip install -r requirements/specialized.txt
```

| Profile | Packages | Main formats |
| --- | --- | --- |
| Recommended | NumPy, PyArrow, h5py, openpyxl, Pillow, imageio, SciPy, PyYAML, ijson, tomli on Python 3.10 | NPY/NPZ, Parquet/Arrow, HDF5/MAT, XLSX, TIFF/scientific images, YAML, large JSON |
| Specialized | laspy with lazrs, lmdb, mcap, zstandard, py7zr, rarfile, ezc3d | LAS/LAZ, LMDB, MCAP, TAR.ZST, 7Z/RAR, C3D |

Package installation inherits standard `HTTPS_PROXY`, `HTTP_PROXY`,
`PIP_INDEX_URL`, and pip configuration from the VS Code extension host. For an
offline host, build the environment from a wheelhouse and then set
`remoteDataStudio.pythonPath` to its Python executable.

## FFmpeg and Blender

`ffprobe` is optional. Video and audio can still use VS Code's native player
without it, but stream, codec, frame-rate, and duration metadata may be absent.
Set `remoteDataStudio.ffprobePath` when the executable is outside `PATH`.

Blender is optional and is used only to convert BLEND, unpacked USD, and
Alembic scenes into a cached GLB preview. Portable GLB/glTF, OBJ, PLY, STL, PCD,
FBX, DAE, 3DS, USDZ, and BVH previews do not require Blender. Set
`remoteDataStudio.blenderPath` when needed.

Typical manual installation commands are:

```bash
# macOS with Homebrew
brew install python ffmpeg
brew install --cask blender

# Debian or Ubuntu
sudo apt-get install python3 python3-venv python3-pip ffmpeg blender
```

The native installer intentionally does not run `apt-get update`, alter a
shared base Python environment, or bypass administrator policy. On managed
servers, ask the administrator for FFmpeg/Blender or configure an existing
project-local executable instead.

## Local versus Remote SSH

| VS Code window | Extension location | Python, ffprobe, and Blender location |
| --- | --- | --- |
| Local folder | Mac extension host | Mac |
| Remote SSH folder | Remote VS Code Server | SSH server |
| Dev Container / Codespace | Container/remote extension host | Container/remote environment |

Installing Python packages on the Mac does not make them available to a Remote
SSH preview. Connect to the host, make sure Data Studio is installed in that
remote target, and run **Data Studio: Set Up Environment** there.

## Diagnose

Run **Data Studio: Check Environment**. The Data Studio output channel reports:

- local or remote host, OS, architecture, and Workspace Trust;
- effective Python executable and version;
- managed-environment path and missing adapter packages;
- FFmpeg/ffprobe and Blender availability;
- requirements for the currently selected file.

Common failures:

- **Python is too old**: install Python 3.10+ or point `pythonPath` to it.
- **`venv` is unavailable**: install the OS package such as `python3-venv`.
- **pip cannot connect**: configure the host's proxy/index or use a wheelhouse.
- **A managed environment is incomplete**: remove or rename only that
  workspace's `.data-studio/venv`, then rerun setup.
- **Native tool found locally but not remotely**: configure/install it on the
  Remote SSH host, not on the Mac.
