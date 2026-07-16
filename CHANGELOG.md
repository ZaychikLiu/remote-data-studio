# Changelog

## 0.5.0

- Added image/video overlays for COCO, YOLO, Pascal VOC, LabelMe, CVAT,
  MOTChallenge, and KITTI annotations, including polygons and keypoints.
- Added KITTI/SemanticKITTI point clouds and labels, calibrated 3D boxes,
  LAS/LAZ/XYZ/SPLAT previews, and GeoJSON/GPX/KML/OSM spatial views.
- Added safe Blender, OpenUSD, and Alembic conversion plus direct FBX, DAE,
  3DS, USDZ, and animated BVH rendering.
- Added bounded adapters for MAT, Zarr, WebDataset, LMDB, ROS/MCAP/PCAP,
  C3D/AMC/ASF, EXR/HDR/PFM/FLO, KTX2, 7Z, RAR, and compressed TFRecord.
- Added a format index mapping recent OpenEnvision dataset families to their
  corresponding preview paths and optional dependencies.

## 0.4.0

- Replaced the integrated workspace with native, read-only VS Code custom
  editors that open when supported data files are clicked.
- Removed the HTTP router, source profiles, directory index, embedded file
  browser, and terminal launchers.
- Made the extension run in the local or Remote SSH workspace so server files
  are inspected in place.
- Added bounded NumPy heatmaps, TFRecord framing metadata, and safe Safetensors
  tensor inventories.
- Kept checkpoint and pickle formats metadata-only with no deserialization.
- Added lazy-loaded Three.js previews and same-stem video/JSONL action tracks.

## 0.3.0

- Added the original full-editor data workspace and multi-format Python probe.

## 0.2.0

- Added local, SSH, and RCA profiles, indexes, and remote previews.
