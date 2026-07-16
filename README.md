# Remote Data Studio

A local-first file browser and visualization workspace for macOS folders and
Unix servers reachable over SSH. One UI can inspect media, structured data,
archives, NumPy arrays, TFRecord shards, and common 3D formats without mounting
or downloading an entire dataset.

> The app runs on your Mac. Remote data is read on demand through your existing
> OpenSSH configuration. An optional RCA adapter is included for managed
> cluster environments.

![Remote Data Studio showing a local CSV preview and loss chart](docs/screenshot.jpg)

## Highlights

- Multiple switchable `local`, `ssh`, and optional `rca` profiles
- Root-confined, read-only directory browsing with sensitive-path blocking
- Image, video, audio, table, archive, NumPy, TFRecord, and 3D previews
- CSV, TSV, JSON, JSONL, and Parquet sampling with lightweight charts
- GLB, GLTF, OBJ, PLY, STL, and PCD rendering through Three.js
- Short FFmpeg previews for large remote media instead of full downloads
- Evidence-aware top-level size indexes with Markdown and JSON artifacts
- Responsive three-pane UI and ready-made VS Code tasks

## Quick start

Requirements: Node.js 20+, Python 3, and macOS or Linux. SSH profiles require
key-based or agent-based OpenSSH access. FFmpeg, NumPy, and PyArrow are optional
and only needed for their corresponding preview features.

```bash
git clone https://github.com/ZaychikLiu/remote-data-studio.git
cd remote-data-studio
npm install
cp data-studio.config.example.json data-studio.config.json
npm run dev
```

Open <http://127.0.0.1:4399>.

Without a config file, the app starts with one local profile rooted at the
project directory. A one-off profile can also be supplied with environment
variables:

```bash
DATA_STUDIO_TYPE=local DATA_STUDIO_ROOT="$HOME/Downloads" npm run dev

DATA_STUDIO_TYPE=ssh \
DATA_STUDIO_SSH_HOST=gpu-server \
DATA_STUDIO_ROOT=/data \
npm run dev
```

## Configuration

`data-studio.config.json` is intentionally ignored by Git. Each browser request
references a profile id; hosts, roots, and command options stay on the local
backend.

```json
{
  "appName": "Remote Data Studio",
  "defaultProfile": "lab-server",
  "profiles": [
    {
      "id": "lab-server",
      "label": "Lab server",
      "type": "ssh",
      "host": "lab-gpu",
      "root": "/data",
      "indexGroups": [
        { "id": "datasets", "label": "Datasets", "path": "datasets" },
        { "id": "outputs", "label": "Outputs", "path": "outputs" }
      ]
    }
  ]
}
```

`host` can be any alias from `~/.ssh/config`. The default SSH options use
`BatchMode=yes`, so a missing key fails quickly instead of hanging the UI.

Useful optional fields:

| Field | Applies to | Purpose |
| --- | --- | --- |
| `python` | all | Python executable, default `python3` |
| `ffmpeg` | all | FFmpeg executable or absolute remote path |
| `sshArgs` | SSH | Additional OpenSSH arguments |
| `remoteCacheRoot` | SSH/RCA | Location for derived large-media previews |
| `sensitiveSegments` | all | Extra paths to block below the configured root |
| `indexGroups` | all | Directories whose immediate children become indexed assets |

## Preview support

| Data shape | Behavior |
| --- | --- |
| Images, video, audio | Small originals are cached on demand; large media gets a short FFmpeg derivative |
| CSV, TSV, JSON, JSONL, Parquet | Columns, sample rows, nested values, and the first numeric series chart |
| MineRL-style MP4 + JSONL | Same-stem discovery and action-channel timeline |
| GLB, GLTF, OBJ, PLY, STL, PCD | Lazy-loaded interactive Three.js scene |
| ZIP, TAR, split archives | Read-only member or segment inspection |
| NPY, NPZ | Shape, dtype, and sampled statistics when NumPy is available |
| TFRecord | Shard metadata; schema-specific decoding needs an adapter |

## Indexing

Use the refresh button in the UI or run:

```bash
npm run refresh:index -- lab-server
```

Generated indexes live in `.cache/indexes/<profile>.json` and `.md`. A timed-out
size scan remains visibly marked as stale or unknown; directory presence is not
treated as proof that a dataset is complete.

## VS Code

Run `Tasks: Run Task` and choose:

- `Remote Data Studio: Start`
- `Remote Data Studio: Refresh Index`
- `Remote Data Studio: Verify`

The workspace also recommends Data Wrangler and dedicated mesh/point-cloud
viewers for deeper format-specific work.

## Security model

The HTTP server binds to `127.0.0.1` by default. Paths cannot leave the profile
root, sensitive credential directories are blocked, and symlinks are not opened
as regular files. See [SECURITY.md](SECURITY.md) before changing the bind host or
deploying behind a proxy.

## Development

```bash
npm test
npm run check
npm run build
```

The project is licensed under the [MIT License](LICENSE).

## 中文说明

Remote Data Studio 是一个运行在 Mac 本地的通用数据浏览与可视化窗口。
通过配置文件可以同时连接本机目录、标准 SSH 服务器和可选 RCA 集群节点，
在不挂载远端磁盘、不下载整批数据的情况下预览常见媒体、表格、归档、NumPy、
TFRecord 与 3D 文件。复制示例配置后，将 `host`、`root` 和 `indexGroups`
改成自己的环境即可使用。
