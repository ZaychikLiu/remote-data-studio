# Format Support Index

This index maps the formats found in the local OpenEnvision video, 3D,
robotics, autonomous-driving, and human-motion dataset inventories to the
preview path used by Data Studio Visualizer.

Status meanings:

- **Visual**: directly rendered in the VS Code editor.
- **Inspect**: bounded rows, schema, hierarchy, statistics, or metadata.
- **Adapter**: available when the listed external package or tool is present.
- **Opaque**: intentionally not decoded because the format is executable,
  proprietary, or unsafe to deserialize.

Use **Data Studio: Set Up Environment** to install a selected-file,
recommended, or complete adapter profile. See [ENVIRONMENT.md](ENVIRONMENT.md)
for exact Python, Remote SSH, FFmpeg, Blender, proxy, and offline requirements.

## Images, annotations, and spatial data

| Family | Extensions / schemas | Status | Preview |
| --- | --- | --- | --- |
| Raster images | PNG, JPG/JPEG, GIF, WebP, BMP, TIFF, AVIF, HEIC | Visual | Image plus dimensions; TIFF gets a bounded PNG preview |
| Scientific images | EXR, HDR, PFM | Adapter | Numeric heatmap and channel statistics (`imageio`, `numpy`) |
| Depth and flow | 16-bit PNG, TIFF, EXR, PFM, FLO | Visual / Adapter | Image or bounded depth/flow-magnitude heatmap |
| Detection | COCO, YOLO, Pascal VOC, LabelMe, CVAT, MOTChallenge, KITTI | Visual | Boxes, labels, scores, tracks, class filters |
| Segmentation and pose | COCO polygons/keypoints, YOLO segmentation, LabelMe/CVAT polygons | Visual | Polygon and keypoint overlay |
| Geographic data | GeoJSON, GPX, KML, OSM | Visual | Offline points, routes, and polygon extent |

Sidecar lookup covers same-stem files and common `images/labels`,
`JPEGImages/Annotations`, KITTI `image_2/label_2`, and MOT `img1/gt` layouts.

## Tables, arrays, stores, and training shards

| Family | Extensions / schemas | Status | Preview |
| --- | --- | --- | --- |
| Tables | CSV, TSV, JSONL, NDJSON | Visual | Sample table and numeric trend |
| Columnar | Parquet/PQ, Arrow, Feather | Adapter | Schema, row groups, sample table (`pyarrow`) |
| Spreadsheets | XLSX, XLSM | Adapter | Sheet inventory and sample table (`openpyxl`) |
| Arrays | NPY, NPZ | Adapter | Shape/dtype plus bounded 2D heatmap (`numpy`) |
| MATLAB | MAT, including v7.3 | Adapter | Variable inventory (`scipy` or `h5py`) |
| Stores | H5/HDF5, Zarr directory, Zarr ZIP | Inspect / Adapter | Dataset/array hierarchy and chunk metadata |
| Databases | SQLite, SQLite3, DB, ROS 2 DB3 | Inspect | Read-only schema; ROS topics/message counts |
| Key-value stores | LMDB/MDB | Adapter | Read-only key and value-size sample (`lmdb`) |
| TensorFlow | TFRecord, TFRecords, RECORD, TFRecord.GZ | Inspect | Record offsets and payload sizes without TensorFlow |
| Model tensors | Safetensors | Inspect | Tensor names, shape, dtype, byte ranges |
| WebDataset | TAR, TAR.GZ, TAR.ZST shards | Inspect / Adapter | Members, modalities, same-key sample grouping (`zstandard` for TAR.ZST) |
| Archives | ZIP, TAR, TGZ, GZ, BZ2, XZ, 7Z, RAR | Inspect / Adapter | Member inventory (`py7zr` / `rarfile` when needed) |

Large COCO/GeoJSON/JSON arrays can be sampled without loading the full file
when `ijson` is installed.

## Video, audio, robotics, and driving logs

| Family | Extensions / schemas | Status | Preview |
| --- | --- | --- | --- |
| Video | MP4, MOV, MKV, WebM, AVI, M4V, MPG/MPEG, MTS/M2TS | Visual | Native player plus `ffprobe` stream metadata |
| Audio | MP3, WAV, FLAC, M4A, OGG, AAC | Visual | Native player plus stream metadata |
| RLDS / TFDS | Dataset directory, dataset_info.json, TFRecord shards | Inspect | Dataset family, split files, record framing |
| LeRobot | MP4 plus Parquet/JSON metadata | Visual / Inspect | Video, action/state table, episode metadata |
| ROS 1 / ROS 2 | BAG, DB3 | Inspect | Bag identity or SQLite topic/message inventory |
| MCAP | MCAP | Adapter | Schemas, channels, topics, time range (`mcap`) |
| Packet capture | PCAP, PCAPNG | Inspect | Packet count/time range or container metadata |
| KITTI LiDAR | BIN float32 XYZI | Visual | Sampled intensity-colored point cloud |
| SemanticKITTI | LABEL uint32 | Inspect | Semantic-class distribution |
| KITTI 3D boxes | label_2 TXT plus calib TXT | Visual | Calibrated 3D wire boxes over Velodyne points |
| General point clouds | PCD, PLY, XYZ, XYZRGB, PTS, LAS, LAZ | Visual / Adapter | Interactive point cloud (`laspy` for LAS/LAZ) |

## 3D, Blender, materials, and motion

| Family | Extensions / schemas | Status | Preview |
| --- | --- | --- | --- |
| Portable 3D | GLB, glTF, OBJ, PLY, STL, PCD | Visual | Interactive Three.js scene |
| Additional exchange | FBX, DAE, 3DS, USDZ | Visual | Lazy-loaded format-specific Three.js loader |
| Blender | BLEND, including Zstandard-compressed Blender 5 files | Adapter | Safe background conversion to cached GLB (`blender`) |
| OpenUSD | USD, USDA, USDC | Adapter | Safe Blender conversion to cached GLB |
| Geometry cache | ABC, Alembic | Adapter | Safe Blender conversion to cached GLB |
| Motion capture | BVH | Visual | Animated skeleton |
| Motion metadata | C3D, AMC, ASF | Adapter / Inspect | Marker/joint/frame inventory (`ezc3d` for C3D) |
| Gaussian splats | common 32-byte SPLAT, PLY | Visual | Position/color point preview; PLY splats render as points |
| Materials/textures | MaterialX/MTLX, KTX2, PNG, TIFF, EXR, HDR | Inspect / Visual | Element or texture metadata and image preview |

Blender runs with factory startup and automatic script execution disabled. The
source scene is never modified; generated GLB files live in VS Code extension
storage and are keyed by source URI, size, and modification time.

## Intentionally metadata-only

- PT, PTH, CKPT, PKL, and Pickle are never deserialized.
- UASSET and UMAP need an Unreal-specific exporter.
- KSPLAT and SPZ need version-specific Gaussian-splat decoders.
- PB/Protobuf needs its matching schema.
- Encrypted, licensed, or application-owned containers are not bypassed.

These files still show bounded file metadata and an explicit reason instead of
silently failing.

## Dataset-family mapping

| Inventory family | Main paths covered |
| --- | --- |
| DAVIS / SA-V / segmentation corpora | Images, video, masks, COCO/YOLO/VOC/CVAT annotations |
| OpenVid / FineVideo / video benchmarks | Video, CSV/Parquet/JSON metadata, ZIP/TAR shards |
| DROID / OXE / BridgeData / AgiBot | RLDS/TFRecord, LeRobot Parquet+MP4, HDF5/Zarr, ROS/MCAP |
| KITTI / SemanticKITTI / nuScenes / Waymo | BIN/LABEL/calibration, JSON, TFRecord, camera media, maps/logs |
| AMASS / CMU Mocap / AIST++ / HumanML3D | NPZ, BVH, FBX, C3D, AMC/ASF, MAT, audio/video |
| Objaverse / GSO / Behavior-1K / 3D WM packages | GLB/glTF, PLY/PCD, BLEND, USD, Alembic, HDF5/Zarr, Parquet |
