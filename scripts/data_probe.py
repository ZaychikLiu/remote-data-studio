#!/usr/bin/env python3
"""Read-only metadata and sample probe for common research data files."""

from __future__ import annotations

import argparse
import base64
import collections
import csv
import datetime as dt
import gzip
import io
import json
import math
import shutil
import sqlite3
import struct
import subprocess
import tarfile
import zipfile
import xml.etree.ElementTree as ET
from itertools import islice
from pathlib import Path
from typing import Any
from urllib.parse import quote


MAX_ROWS = 20
MAX_MEMBERS = 100
MAX_TEXT_BYTES = 256_000
MAX_COLUMNS = 200
MAX_JSON_ITEMS = 100
MAX_JSON_DEPTH = 5
MAX_STRING_CHARS = 4_000
MAX_ANNOTATIONS = 500
MAX_POINT_PREVIEW = 12_000
MAX_SPATIAL_COORDINATES = 8_000


def compound_extension(path: Path) -> str:
    name = path.name.lower()
    for extension in (".tar.gz", ".tar.zst", ".nii.gz", ".tfrecord.gz", ".zarr.zip"):
        if name.endswith(extension):
            return extension
    return path.suffix.lower()


def json_value(value: Any, depth: int = 0) -> Any:
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return value if len(value) <= MAX_STRING_CHARS else f"{value[:MAX_STRING_CHARS]}... <truncated>"
    if isinstance(value, bytes):
        return f"<bytes: {len(value)}>"
    if hasattr(value, "item"):
        try:
            return json_value(value.item(), depth)
        except (TypeError, ValueError):
            pass
    if depth >= MAX_JSON_DEPTH:
        return f"<{type(value).__name__}: nested value>"
    if isinstance(value, (list, tuple)):
        sample = [json_value(item, depth + 1) for item in value[:MAX_JSON_ITEMS]]
        if len(value) > MAX_JSON_ITEMS:
            sample.append(f"... {len(value) - MAX_JSON_ITEMS} more items")
        return sample
    if isinstance(value, dict):
        items = list(islice(value.items(), MAX_JSON_ITEMS))
        sample = {str(key): json_value(item, depth + 1) for key, item in items}
        if len(value) > MAX_JSON_ITEMS:
            sample["__truncated__"] = f"{len(value) - MAX_JSON_ITEMS} more keys"
        return sample
    return str(value)


def base_result(path: Path) -> dict[str, Any]:
    stat = path.stat()
    return {
        "path": str(path.resolve()),
        "name": path.name,
        "extension": compound_extension(path).lstrip("."),
        "bytes": stat.st_size,
        "modified_at": dt.datetime.fromtimestamp(stat.st_mtime, dt.timezone.utc).isoformat(),
        "kind": "directory" if path.is_dir() else "file",
        "summary": {},
        "suggested_visualizations": [],
        "warnings": [],
    }


def text_sample(path: Path, limit: int = MAX_TEXT_BYTES) -> str:
    with path.open("rb") as handle:
        return handle.read(limit).decode("utf-8", errors="replace")


def inspect_directory(path: Path, result: dict[str, Any]) -> None:
    children = []
    for child in sorted(path.iterdir(), key=lambda item: (not item.is_dir(), item.name.lower()))[:MAX_MEMBERS]:
        try:
            info = child.stat()
            children.append({"name": child.name, "kind": "directory" if child.is_dir() else "file", "bytes": info.st_size})
        except OSError as error:
            children.append({"name": child.name, "error": str(error)})
    result.update(kind="directory", columns=["name", "kind", "bytes"], records=children)
    result["summary"] = {"sampled_entries": len(children), "truncated": len(children) == MAX_MEMBERS}
    names = {child.name for child in path.iterdir()}
    if "dataset_info.json" in names or "features.json" in names:
        result["summary"]["dataset_family"] = "TFDS / RLDS"
        result["suggested_visualizations"] = ["episode schema", "split inventory", "TFRecord shards"]
    elif "meta" in names and "data" in names and "videos" in names:
        result["summary"]["dataset_family"] = "LeRobot"
        result["suggested_visualizations"] = ["episode inventory", "video/action timeline", "Parquet shards"]
    elif "metadata.yaml" in names and any(name.endswith(".db3") for name in names):
        result["summary"]["dataset_family"] = "ROS 2 bag"
        result["suggested_visualizations"] = ["topic inventory", "message timeline", "sensor streams"]


def inspect_delimited(path: Path, result: dict[str, Any], delimiter: str) -> None:
    with path.open("r", encoding="utf-8-sig", errors="replace", newline="") as handle:
        reader = csv.reader(handle, delimiter=delimiter)
        header = next(reader, [])
        all_columns = [value or f"column_{index + 1}" for index, value in enumerate(header)]
        columns = all_columns[:MAX_COLUMNS]
        records = []
        for row in reader:
            records.append({columns[index]: json_value(value) for index, value in enumerate(row[:len(columns)])})
            if len(records) >= MAX_ROWS:
                break
    result.update(kind="table", columns=columns, records=records)
    result["summary"] = {
        "columns": len(all_columns),
        "sampled_columns": len(columns),
        "sampled_rows": len(records),
        "delimiter": delimiter,
    }
    result["suggested_visualizations"] = ["table", "line chart", "histogram", "scatter plot"]


def annotation_box(
    x: float,
    y: float,
    width: float,
    height: float,
    label: Any = None,
    **extra: Any,
) -> dict[str, Any]:
    box = {
        "x": float(x),
        "y": float(y),
        "width": float(width),
        "height": float(height),
    }
    if label is not None:
        box["label"] = str(label)
    for key, value in extra.items():
        if value is not None:
            box[key] = json_value(value)
    return box


def finish_annotation(
    result: dict[str, Any],
    format_name: str,
    boxes: list[dict[str, Any]],
    coordinate_mode: str,
    image: dict[str, Any] | None = None,
    polygons: list[dict[str, Any]] | None = None,
    keypoints: list[dict[str, Any]] | None = None,
    boxes_3d: list[dict[str, Any]] | None = None,
    total_boxes: int | None = None,
) -> None:
    annotation = {
        "format": format_name,
        "coordinate_mode": coordinate_mode,
        "boxes": boxes[:MAX_ANNOTATIONS],
    }
    if image:
        annotation["image"] = json_value(image)
    if polygons:
        annotation["polygons"] = json_value(polygons[:MAX_ANNOTATIONS])
    if keypoints:
        annotation["keypoints"] = json_value(keypoints[:MAX_ANNOTATIONS])
    if boxes_3d:
        annotation["boxes_3d"] = json_value(boxes_3d[:MAX_ANNOTATIONS])
    count = total_boxes if total_boxes is not None else len(boxes)
    result.update(
        kind="annotation",
        annotation=annotation,
        columns=["label", "x", "y", "width", "height", "score", "track_id", "frame"],
        records=json_value(boxes[:MAX_ROWS]),
    )
    result["summary"] = {
        "format": format_name,
        "boxes": count,
        "sampled_boxes": min(len(boxes), MAX_ANNOTATIONS),
        "polygons": len(polygons or []),
        "keypoint_sets": len(keypoints or []),
        "boxes_3d": len(boxes_3d or []),
    }
    result["suggested_visualizations"] = ["image overlay", "class filter", "bounding-box table"]


def inspect_coco(value: dict[str, Any], result: dict[str, Any]) -> bool:
    images_value = value.get("images")
    annotations_value = value.get("annotations")
    if not isinstance(images_value, list) or not isinstance(annotations_value, list):
        return False
    if not any(isinstance(item, dict) and "bbox" in item for item in annotations_value[:MAX_JSON_ITEMS]):
        return False
    images = {item.get("id"): item for item in images_value if isinstance(item, dict)}
    categories = {
        item.get("id"): item.get("name", item.get("id"))
        for item in value.get("categories", [])
        if isinstance(item, dict)
    }
    selected_id = next(
        (item.get("image_id") for item in annotations_value if isinstance(item, dict) and item.get("image_id") in images),
        next(iter(images), None),
    )
    image_record = images.get(selected_id, {})
    boxes = []
    polygons = []
    keypoints = []
    selected_count = 0
    for item in annotations_value:
        if not isinstance(item, dict) or item.get("image_id") != selected_id:
            continue
        bbox = item.get("bbox")
        if not isinstance(bbox, (list, tuple)) or len(bbox) < 4:
            continue
        selected_count += 1
        if len(boxes) < MAX_ANNOTATIONS:
            boxes.append(annotation_box(
                bbox[0], bbox[1], bbox[2], bbox[3],
                categories.get(item.get("category_id"), item.get("category_id")),
                id=item.get("id"),
                score=item.get("score"),
                iscrowd=item.get("iscrowd"),
            ))
        segmentation = item.get("segmentation")
        if isinstance(segmentation, list) and segmentation and len(polygons) < MAX_ANNOTATIONS:
            rings = segmentation if isinstance(segmentation[0], list) else [segmentation]
            for ring in rings[:10]:
                if isinstance(ring, list) and len(ring) >= 6:
                    polygons.append({
                        "label": str(categories.get(item.get("category_id"), item.get("category_id"))),
                        "points": [[ring[index], ring[index + 1]] for index in range(0, len(ring) - 1, 2)][:MAX_SPATIAL_COORDINATES],
                    })
        raw_keypoints = item.get("keypoints")
        if isinstance(raw_keypoints, list) and len(raw_keypoints) >= 3 and len(keypoints) < MAX_ANNOTATIONS:
            keypoints.append({
                "label": str(categories.get(item.get("category_id"), item.get("category_id"))),
                "points": [[raw_keypoints[index], raw_keypoints[index + 1], raw_keypoints[index + 2]] for index in range(0, len(raw_keypoints) - 2, 3)],
            })
    finish_annotation(
        result,
        "COCO",
        boxes,
        "absolute_xywh",
        image={
            "file_name": image_record.get("file_name"),
            "width": image_record.get("width"),
            "height": image_record.get("height"),
            "image_id": selected_id,
            "images": len(images),
        },
        polygons=polygons,
        keypoints=keypoints,
        total_boxes=selected_count,
    )
    result["summary"].update(images=len(images), annotations=len(annotations_value), selected_image_id=selected_id)
    return True


def inspect_labelme(value: dict[str, Any], result: dict[str, Any]) -> bool:
    shapes = value.get("shapes")
    if not isinstance(shapes, list) or not any(isinstance(item, dict) and "points" in item for item in shapes):
        return False
    boxes = []
    polygons = []
    for item in shapes[:MAX_ANNOTATIONS]:
        if not isinstance(item, dict):
            continue
        points = item.get("points")
        if not isinstance(points, list) or len(points) < 2:
            continue
        label = item.get("label")
        shape_type = item.get("shape_type", "polygon")
        if shape_type in {"rectangle", "bbox"} and len(points) >= 2:
            x_values = [float(point[0]) for point in points if isinstance(point, (list, tuple)) and len(point) >= 2]
            y_values = [float(point[1]) for point in points if isinstance(point, (list, tuple)) and len(point) >= 2]
            if x_values and y_values:
                boxes.append(annotation_box(min(x_values), min(y_values), max(x_values) - min(x_values), max(y_values) - min(y_values), label))
        else:
            polygons.append({"label": str(label), "points": json_value(points)})
    finish_annotation(
        result,
        "LabelMe",
        boxes,
        "absolute_xywh",
        image={"file_name": value.get("imagePath"), "width": value.get("imageWidth"), "height": value.get("imageHeight")},
        polygons=polygons,
    )
    result["summary"]["shapes"] = len(shapes)
    return True


def generic_bbox_from_record(record: dict[str, Any], index: int) -> list[dict[str, Any]]:
    values = record.get("boxes", record.get("bboxes", record.get("bbox")))
    if values is None:
        return []
    candidates = values if isinstance(values, list) and values and isinstance(values[0], (list, dict)) else [values]
    boxes = []
    for candidate in candidates[:MAX_ANNOTATIONS]:
        if isinstance(candidate, dict):
            coords = candidate.get("bbox", candidate.get("box", candidate.get("xywh", candidate.get("xyxy"))))
            label = candidate.get("label", candidate.get("category", candidate.get("class", record.get("label"))))
            score = candidate.get("score", candidate.get("confidence"))
        else:
            coords = candidate
            label = record.get("label", record.get("category", record.get("class")))
            score = record.get("score", record.get("confidence"))
        if not isinstance(coords, (list, tuple)) or len(coords) < 4:
            continue
        mode = str(record.get("bbox_format", record.get("box_format", "xywh"))).lower()
        x, y, third, fourth = map(float, coords[:4])
        width, height = (third - x, fourth - y) if "xyxy" in mode else (third, fourth)
        boxes.append(annotation_box(
            x, y, width, height, label,
            score=score,
            frame=record.get("frame", record.get("frame_id", record.get("image_id", index))),
            timestamp=record.get("timestamp", record.get("time")),
            track_id=record.get("track_id", record.get("id")),
        ))
    return boxes


def inspect_generic_bbox_records(records: list[Any], result: dict[str, Any], format_name: str) -> bool:
    boxes = []
    for index, record in enumerate(records[:MAX_JSON_ITEMS]):
        if isinstance(record, dict):
            boxes.extend(generic_bbox_from_record(record, index))
        if len(boxes) >= MAX_ANNOTATIONS:
            break
    if not boxes:
        return False
    numeric = [abs(value) for box in boxes for value in (box["x"], box["y"], box["width"], box["height"])]
    coordinate_mode = "normalized_xywh" if numeric and max(numeric) <= 1.001 else "absolute_xywh"
    finish_annotation(result, format_name, boxes, coordinate_mode)
    return True


def spatial_geometry(value: Any, output: dict[str, list[Any]]) -> None:
    if not isinstance(value, dict):
        return
    geometry_type = value.get("type")
    coordinates = value.get("coordinates")
    if geometry_type == "Point" and isinstance(coordinates, list):
        output["points"].append(coordinates[:3])
    elif geometry_type == "MultiPoint" and isinstance(coordinates, list):
        output["points"].extend(point[:3] for point in coordinates[:MAX_SPATIAL_COORDINATES] if isinstance(point, list))
    elif geometry_type == "LineString" and isinstance(coordinates, list):
        output["lines"].append(coordinates[:MAX_SPATIAL_COORDINATES])
    elif geometry_type == "MultiLineString" and isinstance(coordinates, list):
        output["lines"].extend(line[:MAX_SPATIAL_COORDINATES] for line in coordinates[:MAX_JSON_ITEMS] if isinstance(line, list))
    elif geometry_type == "Polygon" and isinstance(coordinates, list):
        output["polygons"].extend(ring[:MAX_SPATIAL_COORDINATES] for ring in coordinates[:MAX_JSON_ITEMS] if isinstance(ring, list))
    elif geometry_type == "MultiPolygon" and isinstance(coordinates, list):
        for polygon in coordinates[:MAX_JSON_ITEMS]:
            if isinstance(polygon, list):
                output["polygons"].extend(ring[:MAX_SPATIAL_COORDINATES] for ring in polygon[:MAX_JSON_ITEMS] if isinstance(ring, list))


def inspect_geojson(value: dict[str, Any], result: dict[str, Any]) -> bool:
    if value.get("type") not in {"FeatureCollection", "Feature", "Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon"}:
        return False
    spatial = {"points": [], "lines": [], "polygons": []}
    features = value.get("features", []) if value.get("type") == "FeatureCollection" else [value]
    for feature in features[:MAX_JSON_ITEMS]:
        if not isinstance(feature, dict):
            continue
        geometry = feature.get("geometry", feature)
        spatial_geometry(geometry, spatial)
    if not any(spatial.values()):
        return False
    result.update(kind="spatial", spatial=json_value(spatial))
    result["summary"] = {
        "format": "GeoJSON",
        "features": len(features),
        "points": len(spatial["points"]),
        "lines": len(spatial["lines"]),
        "polygons": len(spatial["polygons"]),
    }
    result["suggested_visualizations"] = ["spatial extent", "trajectory", "geometry table"]
    return True


def inspect_json(path: Path, result: dict[str, Any], lines: bool) -> None:
    if lines:
        records = []
        with path.open("r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                if not line.strip():
                    continue
                records.append(json.loads(line))
                if len(records) >= MAX_ROWS:
                    break
        if inspect_generic_bbox_records(records, result, "JSON Lines bounding boxes"):
            result["summary"]["sampled_rows"] = len(records)
            return
        columns = sorted({str(key) for row in records if isinstance(row, dict) for key in row})
        result.update(kind="table", columns=columns, records=json_value(records))
        result["summary"] = {"sampled_rows": len(records), "columns": len(columns), "format": "JSON Lines"}
        result["suggested_visualizations"] = ["table", "timeline", "line chart"]
        return
    if path.stat().st_size > 32 * 1024 * 1024:
        inspect_large_json(path, result)
        return
    with path.open("r", encoding="utf-8", errors="replace") as handle:
        value = json.load(handle)
    if isinstance(value, list):
        if inspect_generic_bbox_records(value, result, "JSON bounding boxes"):
            result["summary"]["items"] = len(value)
            return
        result["summary"] = {"root_type": "array", "items": len(value)}
        if value and isinstance(value[0], dict):
            records = value[:MAX_ROWS]
            columns = sorted({str(key) for row in records if isinstance(row, dict) for key in row})
            result.update(kind="table", columns=columns, records=json_value(records))
            result["suggested_visualizations"] = ["table", "line chart", "histogram"]
        else:
            result.update(kind="json", json=json_value(value))
    elif isinstance(value, dict):
        if inspect_coco(value, result) or inspect_labelme(value, result) or inspect_geojson(value, result):
            return
        nested_records = value.get("annotations", value.get("objects", value.get("frames")))
        if isinstance(nested_records, list) and inspect_generic_bbox_records(nested_records, result, "JSON bounding boxes"):
            return
        result.update(kind="json", json=json_value(value))
        result["summary"] = {"root_type": "object", "keys": len(value)}
    else:
        result.update(kind="json", json=json_value(value), summary={"root_type": type(value).__name__})


def inspect_large_json(path: Path, result: dict[str, Any]) -> None:
    try:
        import ijson
    except ImportError:
        result.update(kind="text", text=text_sample(path))
        result["warnings"].append("JSON exceeds 32 MiB; install ijson for bounded streaming inspection.")
        return
    with path.open("rb") as handle:
        first_event = next(ijson.parse(handle), (None, None, None))[1]
    if first_event == "start_array":
        with path.open("rb") as handle:
            records = list(islice(ijson.items(handle, "item"), MAX_ROWS))
        if inspect_generic_bbox_records(records, result, "streamed JSON bounding boxes"):
            return
        if records and all(isinstance(item, dict) for item in records):
            columns = sorted({str(key) for row in records for key in row})
            result.update(kind="table", columns=columns, records=json_value(records))
            result["summary"] = {"format": "streamed JSON array", "sampled_rows": len(records), "total_items": "not scanned"}
        else:
            result.update(kind="json", json=json_value(records), summary={"format": "streamed JSON array", "sampled_items": len(records)})
        result["warnings"].append("Large JSON was streamed; total item counts were not scanned.")
        return
    if first_event == "start_map":
        with path.open("rb") as handle:
            annotations = list(islice(ijson.items(handle, "annotations.item"), MAX_ANNOTATIONS))
        if annotations and any(isinstance(item, dict) and "bbox" in item for item in annotations):
            selected_id = next((item.get("image_id") for item in annotations if isinstance(item, dict) and "image_id" in item), None)
            selected_image = None
            with path.open("rb") as handle:
                for image in ijson.items(handle, "images.item"):
                    if isinstance(image, dict) and image.get("id") == selected_id:
                        selected_image = image
                        break
            categories = []
            with path.open("rb") as handle:
                categories = list(islice(ijson.items(handle, "categories.item"), MAX_JSON_ITEMS))
            inspect_coco({"images": [selected_image] if selected_image else [{"id": selected_id}], "annotations": annotations, "categories": categories}, result)
            result["summary"]["streamed"] = True
            result["warnings"].append("Large COCO JSON was streamed; counts reflect the bounded annotation sample.")
            return
        with path.open("rb") as handle:
            features = list(islice(ijson.items(handle, "features.item"), MAX_JSON_ITEMS))
        if features and inspect_geojson({"type": "FeatureCollection", "features": features}, result):
            result["warnings"].append("Large GeoJSON was streamed; only the first features were sampled.")
            return
    result.update(kind="text", text=text_sample(path))
    result["warnings"].append("Large JSON schema was not recognized; only a text prefix was read.")


def inspect_xml(path: Path, result: dict[str, Any]) -> None:
    root = ET.parse(path).getroot()
    root_name = root.tag.rsplit("}", 1)[-1].lower()
    if root_name == "annotation" and root.find("object") is not None:
        size = root.find("size")
        image = {
            "file_name": root.findtext("filename") or root.findtext("path"),
            "width": int(size.findtext("width", "0")) if size is not None else None,
            "height": int(size.findtext("height", "0")) if size is not None else None,
        }
        boxes = []
        for item in root.findall("object")[:MAX_ANNOTATIONS]:
            bounds = item.find("bndbox")
            if bounds is None:
                continue
            xmin = float(bounds.findtext("xmin", "0"))
            ymin = float(bounds.findtext("ymin", "0"))
            xmax = float(bounds.findtext("xmax", str(xmin)))
            ymax = float(bounds.findtext("ymax", str(ymin)))
            boxes.append(annotation_box(xmin, ymin, xmax - xmin, ymax - ymin, item.findtext("name"), difficult=item.findtext("difficult")))
        finish_annotation(result, "Pascal VOC", boxes, "absolute_xywh", image=image)
        return
    if root_name == "annotations":
        boxes = []
        polygons = []
        selected_image: dict[str, Any] | None = None
        images = root.findall("image")
        if images:
            image = images[0]
            selected_image = {
                "file_name": image.get("name"),
                "width": int(image.get("width", "0")),
                "height": int(image.get("height", "0")),
                "image_id": image.get("id"),
            }
            for item in image.findall("box")[:MAX_ANNOTATIONS]:
                xtl, ytl = float(item.get("xtl", "0")), float(item.get("ytl", "0"))
                xbr, ybr = float(item.get("xbr", str(xtl))), float(item.get("ybr", str(ytl)))
                boxes.append(annotation_box(xtl, ytl, xbr - xtl, ybr - ytl, item.get("label"), occluded=item.get("occluded")))
            for item in image.findall("polygon")[:MAX_ANNOTATIONS]:
                points = []
                for pair in item.get("points", "").split(";"):
                    try:
                        x_value, y_value = pair.split(",", 1)
                        points.append([float(x_value), float(y_value)])
                    except ValueError:
                        continue
                if points:
                    polygons.append({"label": item.get("label"), "points": points})
        else:
            for track in root.findall("track")[:MAX_JSON_ITEMS]:
                for item in track.findall("box"):
                    if len(boxes) >= MAX_ANNOTATIONS:
                        break
                    xtl, ytl = float(item.get("xtl", "0")), float(item.get("ytl", "0"))
                    xbr, ybr = float(item.get("xbr", str(xtl))), float(item.get("ybr", str(ytl)))
                    boxes.append(annotation_box(
                        xtl, ytl, xbr - xtl, ybr - ytl, track.get("label"),
                        frame=int(item.get("frame", "0")), track_id=track.get("id"), outside=item.get("outside"),
                    ))
        if boxes or polygons:
            finish_annotation(result, "CVAT", boxes, "absolute_xywh", image=selected_image, polygons=polygons)
            result["summary"]["images"] = len(images)
            return
    records = []
    for item in islice(root.iter(), MAX_MEMBERS):
        records.append({
            "tag": item.tag.rsplit("}", 1)[-1],
            "attributes": json_value(item.attrib),
            "text": json_value((item.text or "").strip()),
        })
    result.update(kind="xml", columns=["tag", "attributes", "text"], records=records)
    result["summary"] = {"root": root.tag.rsplit("}", 1)[-1], "sampled_elements": len(records)}
    result["suggested_visualizations"] = ["element tree", "attribute table"]


def inspect_geo_xml(path: Path, result: dict[str, Any], format_name: str) -> None:
    spatial: dict[str, list[Any]] = {"points": [], "lines": [], "polygons": []}
    if format_name == "OSM":
        nodes: dict[str, list[float]] = {}
        pending_ways: list[list[str]] = []
        for _event, item in ET.iterparse(path, events=("end",)):
            tag = item.tag.rsplit("}", 1)[-1]
            if tag == "node" and len(nodes) < 200_000:
                try:
                    nodes[str(item.get("id"))] = [float(item.get("lon", "nan")), float(item.get("lat", "nan"))]
                except ValueError:
                    pass
            elif tag == "way" and len(pending_ways) < MAX_JSON_ITEMS:
                pending_ways.append([str(child.get("ref")) for child in item if child.tag.rsplit("}", 1)[-1] == "nd"])
            if tag in {"node", "way"}:
                item.clear()
        for references in pending_ways:
            line = [nodes[reference] for reference in references if reference in nodes][:MAX_SPATIAL_COORDINATES]
            if len(line) >= 2:
                spatial["lines"].append(line)
        spatial["points"] = list(nodes.values())[:MAX_SPATIAL_COORDINATES]
    elif format_name == "GPX":
        current_line = []
        for event, item in ET.iterparse(path, events=("start", "end")):
            tag = item.tag.rsplit("}", 1)[-1]
            if event == "start" and tag in {"trkseg", "rte"}:
                current_line = []
            elif event == "end" and tag in {"trkpt", "rtept", "wpt"}:
                try:
                    point = [float(item.get("lon", "nan")), float(item.get("lat", "nan"))]
                except ValueError:
                    point = []
                if point:
                    if tag == "wpt":
                        spatial["points"].append(point)
                    elif len(current_line) < MAX_SPATIAL_COORDINATES:
                        current_line.append(point)
                item.clear()
            elif event == "end" and tag in {"trkseg", "rte"}:
                if len(current_line) >= 2:
                    spatial["lines"].append(current_line)
                item.clear()
    else:
        for _event, item in ET.iterparse(path, events=("end",)):
            if item.tag.rsplit("}", 1)[-1] == "coordinates" and item.text:
                points = []
                for coordinate in item.text.split():
                    try:
                        values = [float(value) for value in coordinate.split(",")[:3]]
                    except ValueError:
                        continue
                    if len(values) >= 2:
                        points.append(values)
                if len(points) == 1:
                    spatial["points"].append(points[0])
                elif len(points) >= 2:
                    spatial["lines"].append(points[:MAX_SPATIAL_COORDINATES])
            item.clear()
            if sum(len(values) for values in spatial.values()) >= MAX_JSON_ITEMS:
                break
    if not any(spatial.values()):
        raise ValueError(f"no {format_name} coordinates found")
    result.update(kind="spatial", spatial=json_value(spatial))
    result["summary"] = {
        "format": format_name,
        "points": len(spatial["points"]),
        "lines": len(spatial["lines"]),
        "polygons": len(spatial["polygons"]),
    }
    result["suggested_visualizations"] = ["spatial extent", "trajectory", "geometry table"]


def inspect_text_annotation(path: Path, result: dict[str, Any]) -> bool:
    lines = [line.strip() for line in text_sample(path).splitlines() if line.strip() and not line.lstrip().startswith("#")]
    if not lines:
        return False
    comma_rows = [line.split(",") for line in lines[:MAX_ANNOTATIONS]]
    if all(len(row) >= 6 for row in comma_rows):
        try:
            boxes = [
                annotation_box(
                    float(row[2]), float(row[3]), float(row[4]), float(row[5]),
                    track_id=int(float(row[1])), frame=int(float(row[0])), score=float(row[6]) if len(row) > 6 else None,
                )
                for row in comma_rows
            ]
        except ValueError:
            boxes = []
        if boxes:
            finish_annotation(result, "MOTChallenge", boxes, "absolute_xywh")
            return True
    whitespace_rows = [line.split() for line in lines[:MAX_ANNOTATIONS]]
    yolo_values = []
    try:
        yolo_values = [[float(value) for value in row[1:]] for row in whitespace_rows if len(row) >= 5]
    except ValueError:
        yolo_values = []
    if len(yolo_values) == len(whitespace_rows) and yolo_values and all(0 <= value <= 1.001 for row in yolo_values for value in row):
        boxes = []
        polygons = []
        center_boxes = all(len(row) == 4 for row in yolo_values)
        for fields, values in zip(whitespace_rows, yolo_values):
            if len(values) == 4:
                boxes.append(annotation_box(values[0], values[1], values[2], values[3], fields[0]))
                continue
            if len(values) >= 6 and len(values) % 2 == 0:
                points = [[values[index], values[index + 1]] for index in range(0, len(values), 2)]
                x_values, y_values = [point[0] for point in points], [point[1] for point in points]
                boxes.append(annotation_box(min(x_values), min(y_values), max(x_values) - min(x_values), max(y_values) - min(y_values), fields[0]))
                polygons.append({"label": fields[0], "points": points})
        if boxes:
            finish_annotation(result, "YOLO", boxes, "normalized_cxcywh" if center_boxes else "normalized_xywh", polygons=polygons)
            return True
    first_tokens_numeric = True
    try:
        for row in whitespace_rows:
            float(row[0])
    except ValueError:
        first_tokens_numeric = False
    if not first_tokens_numeric and all(len(row) >= 15 for row in whitespace_rows):
        try:
            boxes = []
            boxes_3d = []
            for row in whitespace_rows:
                x1, y1, x2, y2 = map(float, row[4:8])
                boxes.append(annotation_box(x1, y1, x2 - x1, y2 - y1, row[0], score=float(row[15]) if len(row) > 15 else None))
                boxes_3d.append({
                    "label": row[0],
                    "height": float(row[8]), "width": float(row[9]), "length": float(row[10]),
                    "x": float(row[11]), "y": float(row[12]), "z": float(row[13]), "rotation_y": float(row[14]),
                })
        except ValueError:
            boxes, boxes_3d = [], []
        if boxes:
            enrich_kitti_boxes(path, boxes_3d)
            finish_annotation(result, "KITTI labels", boxes, "absolute_xywh", boxes_3d=boxes_3d)
            if any("corners" in box for box in boxes_3d):
                result["summary"]["calibration"] = "camera boxes transformed to Velodyne coordinates"
            else:
                result["warnings"].append("KITTI 3D boxes remain in camera coordinates because a matching calibration file was not found.")
            return True
    return False


def enrich_kitti_boxes(path: Path, boxes: list[dict[str, Any]]) -> None:
    candidates = [path.with_suffix(".txt")]
    normalized = str(path).replace("\\", "/")
    if "/label_2/" in normalized:
        candidates.append(Path(normalized.replace("/label_2/", "/calib/")))
    candidates.append(path.parent.parent / "calib" / path.name)
    calibration_path = next((candidate for candidate in candidates if candidate != path and candidate.exists()), None)
    if calibration_path is None:
        return
    calibration: dict[str, list[float]] = {}
    for line in calibration_path.read_text(encoding="utf-8", errors="replace").splitlines():
        if ":" not in line:
            continue
        key, values = line.split(":", 1)
        try:
            calibration[key.strip()] = [float(value) for value in values.split()]
        except ValueError:
            continue
    transform_values = calibration.get("Tr_velo_to_cam") or calibration.get("Tr_velo_cam")
    rectification_values = calibration.get("R0_rect") or calibration.get("R_rect")
    if not transform_values or len(transform_values) != 12:
        return
    transform_rotation = [transform_values[index:index + 3] for index in (0, 4, 8)]
    transform_translation = [transform_values[3], transform_values[7], transform_values[11]]
    rectification = [
        rectification_values[index:index + 3] for index in range(0, 9, 3)
    ] if rectification_values and len(rectification_values) == 9 else [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]

    def inverse_rotation(vector: list[float], rotation_matrix: list[list[float]]) -> list[float]:
        return [sum(rotation_matrix[row][column] * vector[row] for row in range(3)) for column in range(3)]

    for box in boxes:
        height, width, length = float(box["height"]), float(box["width"]), float(box["length"])
        rotation = float(box["rotation_y"])
        cos_value, sin_value = math.cos(rotation), math.sin(rotation)
        rotation_y = [[cos_value, 0.0, sin_value], [0.0, 1.0, 0.0], [-sin_value, 0.0, cos_value]]
        local_corners = [
            [length / 2, 0, width / 2], [length / 2, 0, -width / 2],
            [-length / 2, 0, -width / 2], [-length / 2, 0, width / 2],
            [length / 2, -height, width / 2], [length / 2, -height, -width / 2],
            [-length / 2, -height, -width / 2], [-length / 2, -height, width / 2],
        ]
        velodyne = []
        for corner in local_corners:
            camera_rect = [
                sum(rotation_y[row][column] * corner[column] for column in range(3)) + float(box[axis])
                for row, axis in enumerate(("x", "y", "z"))
            ]
            camera = inverse_rotation(camera_rect, rectification)
            camera_without_translation = [camera[index] - transform_translation[index] for index in range(3)]
            velodyne.append(inverse_rotation(camera_without_translation, transform_rotation))
        box["corners"] = json_value(velodyne)
        box["coordinate_system"] = "velodyne"


def inspect_structured_text(path: Path, result: dict[str, Any], format_name: str) -> None:
    if path.stat().st_size > 32 * 1024 * 1024:
        result.update(kind="text", text=text_sample(path))
        result["warnings"].append(f"{format_name} exceeds 32 MiB; only a text prefix was read.")
        return
    with path.open("rb") as handle:
        if format_name == "TOML":
            try:
                import tomllib
            except ImportError:
                import tomli as tomllib  # type: ignore[no-redef]
            value = tomllib.load(handle)
        else:
            import yaml

            value = yaml.safe_load(handle)
    result.update(kind="json", json=json_value(value))
    result["summary"] = {"format": format_name, "root_type": type(value).__name__}
    result["suggested_visualizations"] = ["structured tree", "key inventory"]


def inspect_mat(path: Path, result: dict[str, Any]) -> None:
    try:
        import scipy.io

        records = [{"name": name, "shape": list(shape), "dtype": dtype} for name, shape, dtype in scipy.io.whosmat(path)[:MAX_MEMBERS]]
        format_name = "MATLAB MAT"
    except (ImportError, NotImplementedError, ValueError):
        import h5py

        records = []
        with h5py.File(path, "r") as handle:
            def visitor(name: str, item: Any) -> None:
                if len(records) < MAX_MEMBERS and isinstance(item, h5py.Dataset):
                    records.append({"name": name, "shape": list(item.shape), "dtype": str(item.dtype)})
            handle.visititems(visitor)
        format_name = "MATLAB v7.3 / HDF5"
    result.update(kind="mat", columns=["name", "shape", "dtype"], records=records)
    result["summary"] = {"format": format_name, "variables": len(records)}
    result["suggested_visualizations"] = ["variable inventory", "array slice", "heatmap"]


def inspect_parquet(path: Path, result: dict[str, Any]) -> None:
    import pyarrow.parquet as parquet

    source = parquet.ParquetFile(path)
    batches = source.iter_batches(batch_size=MAX_ROWS)
    first = next(batches, None)
    result.update(
        kind="table",
        columns=source.schema.names,
        records=json_value(first.to_pylist() if first is not None else []),
    )
    result["summary"] = {
        "rows": source.metadata.num_rows,
        "columns": source.metadata.num_columns,
        "row_groups": source.metadata.num_row_groups,
        "schema": str(source.schema_arrow),
    }
    result["suggested_visualizations"] = ["table", "histogram", "scatter plot", "correlation matrix"]


def inspect_arrow(path: Path, result: dict[str, Any]) -> None:
    import pyarrow.feather as feather

    table = feather.read_table(path, memory_map=True)
    sample = table.slice(0, MAX_ROWS)
    result.update(kind="table", columns=table.column_names, records=json_value(sample.to_pylist()))
    result["summary"] = {"rows": table.num_rows, "columns": table.num_columns, "schema": str(table.schema)}
    result["suggested_visualizations"] = ["table", "histogram", "scatter plot"]


def numpy_stats(array: Any) -> dict[str, Any]:
    summary = {"shape": list(array.shape), "dtype": str(array.dtype), "dimensions": array.ndim}
    if array.size and getattr(array.dtype, "kind", "") in "biufc":
        sample = array.reshape(-1)[:10_000]
        summary.update(min=json_value(sample.min()), max=json_value(sample.max()), mean=json_value(sample.mean()))
    return summary


def inspect_numpy(path: Path, result: dict[str, Any]) -> None:
    import numpy as np

    if path.suffix.lower() == ".npy":
        array = np.load(path, mmap_mode="r", allow_pickle=False)
        result["summary"] = numpy_stats(array)
        result["records"] = [result["summary"]]
        sample = array
        while sample.ndim > 2:
            sample = sample[0]
        if sample.ndim == 0:
            sample = sample.reshape(1, 1)
        elif sample.ndim == 1:
            sample = sample[:64].reshape(1, -1)
        else:
            sample = sample[:64, :64]
        if getattr(sample.dtype, "kind", "") in "biuf":
            result["array_preview"] = json_value(sample.tolist())
        elif getattr(sample.dtype, "kind", "") == "c":
            result["array_preview"] = json_value(np.abs(sample).tolist())
            result["warnings"].append("Complex array preview shows magnitudes.")
    else:
        records = []
        with zipfile.ZipFile(path) as archive:
            for member in archive.namelist()[:MAX_MEMBERS]:
                if not member.endswith(".npy"):
                    continue
                with archive.open(member) as handle:
                    version = np.lib.format.read_magic(handle)
                    reader = np.lib.format.read_array_header_1_0 if version == (1, 0) else np.lib.format.read_array_header_2_0
                    shape, fortran_order, dtype = reader(handle)
                records.append({"name": member[:-4], "shape": list(shape), "dtype": str(dtype), "fortran_order": fortran_order})
        result["records"] = records
        result["summary"] = {"arrays": len(records)}
    result.update(kind="numpy", columns=list(result["records"][0]) if result.get("records") else [])
    result["suggested_visualizations"] = ["array slice", "heatmap", "histogram"]


def finite_point(values: tuple[float, ...] | list[float]) -> bool:
    return len(values) >= 3 and all(math.isfinite(float(value)) for value in values[:3])


def finish_pointcloud(result: dict[str, Any], points: list[list[float]], format_name: str, total_points: int | None = None) -> None:
    if not points:
        raise ValueError(f"no valid {format_name} points found")
    xyz = [point[:3] for point in points]
    bounds = {
        "min": [min(point[index] for point in xyz) for index in range(3)],
        "max": [max(point[index] for point in xyz) for index in range(3)],
    }
    result.update(kind="pointcloud", point_preview=json_value(points[:MAX_POINT_PREVIEW]))
    result["summary"] = {
        "format": format_name,
        "points": total_points if total_points is not None else len(points),
        "sampled_points": min(len(points), MAX_POINT_PREVIEW),
        "bounds": json_value(bounds),
    }
    result["suggested_visualizations"] = ["interactive point cloud", "intensity coloring", "3D bounding boxes"]


def inspect_kitti_bin(path: Path, result: dict[str, Any]) -> None:
    if path.stat().st_size % 16 != 0:
        result.update(kind="opaque", summary={"format": "binary", "bytes_per_record": "unknown"})
        result["warnings"].append("The .bin file is not a KITTI-style float32 XYZI point cloud.")
        return
    total = path.stat().st_size // 16
    points = []
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(16), b""):
            if len(chunk) < 16 or len(points) >= MAX_POINT_PREVIEW:
                break
            point = struct.unpack("<ffff", chunk)
            if finite_point(point):
                points.append([point[0], point[1], point[2], point[3]])
    finish_pointcloud(result, points, "KITTI float32 XYZI", total)


def inspect_semantic_label(path: Path, result: dict[str, Any]) -> None:
    if path.stat().st_size % 4 != 0:
        raise ValueError("SemanticKITTI labels must be uint32 values")
    counts: collections.Counter[int] = collections.Counter()
    sampled = 0
    with path.open("rb") as handle:
        while sampled < 1_000_000:
            chunk = handle.read(min(4 * 65_536, (1_000_000 - sampled) * 4))
            if not chunk:
                break
            values = struct.iter_unpack("<I", chunk[:len(chunk) - len(chunk) % 4])
            for (value,) in values:
                counts[value & 0xFFFF] += 1
                sampled += 1
    records = [{"semantic_id": key, "sampled_points": count} for key, count in counts.most_common(MAX_MEMBERS)]
    result.update(kind="labels", columns=["semantic_id", "sampled_points"], records=records)
    result["summary"] = {
        "format": "SemanticKITTI uint32 labels",
        "points": path.stat().st_size // 4,
        "sampled_points": sampled,
        "semantic_classes_in_sample": len(counts),
    }
    result["suggested_visualizations"] = ["class distribution", "point-cloud label overlay"]


def inspect_xyz(path: Path, result: dict[str, Any]) -> None:
    points = []
    with path.open("r", encoding="utf-8", errors="replace") as handle:
        for line in handle:
            values = line.replace(",", " ").split()
            if len(values) < 3:
                continue
            try:
                point = [float(value) for value in values[:6]]
            except ValueError:
                continue
            if finite_point(point):
                points.append(point)
            if len(points) >= MAX_POINT_PREVIEW:
                break
    finish_pointcloud(result, points, "XYZ/PTS text")


def inspect_las(path: Path, result: dict[str, Any]) -> None:
    import laspy

    source = laspy.open(path)
    points = []
    for chunk in source.chunk_iterator(MAX_POINT_PREVIEW):
        for index in range(min(len(chunk), MAX_POINT_PREVIEW)):
            point = [float(chunk.x[index]), float(chunk.y[index]), float(chunk.z[index])]
            if hasattr(chunk, "intensity"):
                point.append(float(chunk.intensity[index]))
            points.append(point)
        break
    finish_pointcloud(result, points, f"LAS {source.header.version}", source.header.point_count)
    result["summary"]["point_format"] = str(source.header.point_format)


def inspect_splat(path: Path, result: dict[str, Any]) -> None:
    if path.stat().st_size % 32 != 0:
        result.update(kind="opaque", summary={"format": "Gaussian splat", "records": "unknown"})
        result["warnings"].append("Only the common 32-byte .splat record layout can be previewed.")
        return
    points = []
    with path.open("rb") as handle:
        for _ in range(min(path.stat().st_size // 32, MAX_POINT_PREVIEW)):
            record = handle.read(32)
            x, y, z = struct.unpack("<fff", record[:12])
            if finite_point((x, y, z)):
                points.append([x, y, z, record[24], record[25], record[26], record[27]])
    finish_pointcloud(result, points, "Gaussian splat (position/color preview)", path.stat().st_size // 32)


def inspect_bvh(path: Path, result: dict[str, Any]) -> None:
    joints = []
    frames = None
    frame_time = None
    with path.open("r", encoding="utf-8", errors="replace") as handle:
        for line_index, line in enumerate(handle):
            fields = line.strip().split()
            if fields and fields[0] in {"ROOT", "JOINT"} and len(fields) > 1:
                joints.append(fields[1])
            elif len(fields) >= 2 and fields[0] == "Frames:":
                frames = int(fields[1])
            elif len(fields) >= 3 and fields[:2] == ["Frame", "Time:"]:
                frame_time = float(fields[2])
            if line_index > 200_000 or (frames is not None and frame_time is not None):
                break
    result.update(kind="motion", columns=["joint"], records=[{"joint": name} for name in joints[:MAX_MEMBERS]])
    result["summary"] = {
        "format": "BVH",
        "joints": len(joints),
        "frames": frames,
        "frame_time": frame_time,
        "fps": (1 / frame_time) if frame_time else None,
    }
    result["suggested_visualizations"] = ["animated skeleton", "joint hierarchy", "motion timeline"]


def inspect_c3d(path: Path, result: dict[str, Any]) -> None:
    import ezc3d

    source = ezc3d.c3d(str(path))
    points = source["data"]["points"]
    labels = source["parameters"]["POINT"]["LABELS"]["value"]
    result.update(kind="motion", columns=["marker"], records=[{"marker": str(label)} for label in labels[:MAX_MEMBERS]])
    result["summary"] = {
        "format": "C3D",
        "markers": int(points.shape[1]),
        "frames": int(points.shape[2]),
        "point_rate": source["parameters"]["POINT"]["RATE"]["value"][0],
    }
    result["suggested_visualizations"] = ["marker animation", "trajectory view", "motion timeline"]


def inspect_amc_asf(path: Path, result: dict[str, Any]) -> None:
    extension = path.suffix.lower()
    records = []
    frames = 0
    with path.open("r", encoding="utf-8", errors="replace") as handle:
        for line in handle:
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or stripped.startswith(":"):
                continue
            fields = stripped.split()
            if extension == ".amc" and len(fields) == 1 and fields[0].isdigit():
                frames += 1
            elif fields[0].lower() == "name" and len(fields) > 1:
                records.append({"joint": fields[1]})
            elif extension == ".amc" and len(records) < MAX_MEMBERS and not fields[0].isdigit():
                records.append({"joint": fields[0], "channels": len(fields) - 1})
    unique = []
    seen = set()
    for record in records:
        if record["joint"] in seen:
            continue
        seen.add(record["joint"])
        unique.append(record)
    result.update(kind="motion", columns=["joint", "channels"], records=unique[:MAX_MEMBERS])
    result["summary"] = {"format": "Acclaim Motion Capture" if extension == ".amc" else "Acclaim Skeleton", "frames": frames or None, "joints": len(unique)}
    result["suggested_visualizations"] = ["joint hierarchy", "motion timeline", "skeleton adapter"]


def inspect_pcap(path: Path, result: dict[str, Any]) -> None:
    with path.open("rb") as handle:
        magic = handle.read(4)
        if magic == b"\x0a\x0d\x0d\x0a":
            result.update(kind="log", summary={"format": "PCAP Next Generation", "bytes": path.stat().st_size})
            result["warnings"].append("Packet blocks are not decoded; use Wireshark or a sensor-specific adapter for payloads.")
            result["suggested_visualizations"] = ["packet timeline", "sensor-specific decoder"]
            return
        formats = {
            b"\xd4\xc3\xb2\xa1": ("<", "microseconds"),
            b"\xa1\xb2\xc3\xd4": (">", "microseconds"),
            b"\x4d\x3c\xb2\xa1": ("<", "nanoseconds"),
            b"\xa1\xb2\x3c\x4d": (">", "nanoseconds"),
        }
        if magic not in formats:
            raise ValueError("invalid PCAP header")
        endian, precision = formats[magic]
        global_header = handle.read(20)
        if len(global_header) != 20:
            raise ValueError("truncated PCAP global header")
        _major, _minor, _zone, _sigfigs, snaplen, link_type = struct.unpack(f"{endian}HHiIII", global_header)
        packet_count = 0
        sampled_bytes = 0
        first_timestamp = None
        last_timestamp = None
        while packet_count < 100_000:
            packet_header = handle.read(16)
            if not packet_header:
                break
            if len(packet_header) != 16:
                raise ValueError("truncated PCAP packet header")
            seconds, fraction, included_length, _original_length = struct.unpack(f"{endian}IIII", packet_header)
            if included_length > max(snaplen, 16 * 1024 * 1024):
                raise ValueError("PCAP packet exceeds safety limit")
            handle.seek(included_length, 1)
            timestamp = seconds + fraction / (1_000_000_000 if precision == "nanoseconds" else 1_000_000)
            first_timestamp = timestamp if first_timestamp is None else first_timestamp
            last_timestamp = timestamp
            sampled_bytes += included_length
            packet_count += 1
    result.update(kind="log", summary={
        "format": "PCAP",
        "link_type": link_type,
        "snaplen": snaplen,
        "sampled_packets": packet_count,
        "sampled_payload_bytes": sampled_bytes,
        "first_timestamp": first_timestamp,
        "last_timestamp": last_timestamp,
    })
    result["suggested_visualizations"] = ["packet timeline", "sensor-specific decoder"]


def inspect_scene(path: Path, result: dict[str, Any]) -> None:
    extension = compound_extension(path)
    summary: dict[str, Any] = {"format": extension.lstrip(".").upper()}
    if extension == ".blend":
        header = path.read_bytes()[:12]
        if header.startswith(b"\x28\xb5\x2f\xfd"):
            summary.update(compression="Zstandard", blender_version="available after Blender conversion")
        elif not header.startswith(b"BLENDER"):
            raise ValueError("invalid Blender file header")
        else:
            summary.update(
                blender_version=header[9:12].decode("ascii", errors="replace"),
                pointer_size="64-bit" if header[7:8] == b"-" else "32-bit",
                endianness="little" if header[8:9] == b"v" else "big",
                compression="none",
            )
    elif extension in {".usd", ".usda", ".usdc", ".usdz"}:
        summary["scene_standard"] = "OpenUSD"
    elif extension in {".abc", ".alembic"}:
        summary["scene_standard"] = "Alembic"
    result.update(kind="scene", summary=summary)
    if extension not in {".fbx", ".dae", ".3ds", ".usdz"}:
        result["warnings"].append("A scene converter or native loader is required for geometry preview.")
    result["suggested_visualizations"] = ["scene hierarchy", "interactive 3D viewer", "animation timeline"]


def inspect_tfrecord(path: Path, result: dict[str, Any]) -> None:
    records = []
    opener = gzip.open if compound_extension(path) == ".tfrecord.gz" else Path.open
    with opener(path, "rb") as handle:
        while len(records) < MAX_MEMBERS:
            offset = handle.tell()
            length_bytes = handle.read(8)
            if not length_bytes:
                break
            if len(length_bytes) != 8:
                raise ValueError("truncated TFRecord length header")
            payload_bytes = struct.unpack("<Q", length_bytes)[0]
            if payload_bytes > 4 * 1024 * 1024 * 1024:
                raise ValueError("TFRecord payload length exceeds the 4 GiB safety limit")
            if len(handle.read(4)) != 4:
                raise ValueError("truncated TFRecord length checksum")
            handle.seek(payload_bytes, 1)
            if len(handle.read(4)) != 4:
                raise ValueError("truncated TFRecord payload checksum")
            records.append({
                "record": len(records),
                "offset": offset,
                "payload_bytes": payload_bytes,
            })
    result.update(kind="tfrecord", columns=["record", "offset", "payload_bytes"], records=records)
    result["summary"] = {
        "sampled_records": len(records),
        "sampled_payload_bytes": sum(item["payload_bytes"] for item in records),
        "truncated": len(records) == MAX_MEMBERS,
        "checksums": "not verified",
    }
    result["suggested_visualizations"] = ["record-size table", "schema-specific adapter"]


def inspect_safetensors(path: Path, result: dict[str, Any]) -> None:
    with path.open("rb") as handle:
        header_size_bytes = handle.read(8)
        if len(header_size_bytes) != 8:
            raise ValueError("truncated safetensors header")
        header_size = struct.unpack("<Q", header_size_bytes)[0]
        if header_size > min(path.stat().st_size - 8, 100 * 1024 * 1024):
            raise ValueError("invalid safetensors header length")
        header = json.loads(handle.read(header_size).decode("utf-8"))
    records = []
    metadata = header.get("__metadata__", {}) if isinstance(header, dict) else {}
    for name, tensor in header.items():
        if name == "__metadata__" or not isinstance(tensor, dict):
            continue
        shape = tensor.get("shape", [])
        elements = 1
        for dimension in shape:
            elements *= int(dimension)
        offsets = tensor.get("data_offsets", [])
        records.append({
            "name": name,
            "dtype": tensor.get("dtype"),
            "shape": shape,
            "elements": elements,
            "data_bytes": offsets[1] - offsets[0] if len(offsets) == 2 else None,
        })
        if len(records) >= MAX_MEMBERS:
            break
    tensor_count = sum(1 for key in header if key != "__metadata__") if isinstance(header, dict) else 0
    result.update(kind="safetensors", columns=["name", "dtype", "shape", "elements", "data_bytes"], records=records)
    result["summary"] = {
        "tensors": tensor_count,
        "sampled_tensors": len(records),
        "metadata": json_value(metadata),
    }
    result["suggested_visualizations"] = ["tensor inventory", "shape distribution"]


def inspect_archive(path: Path, result: dict[str, Any]) -> None:
    records = []
    if zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as archive:
            members = archive.infolist()
            records = [{"name": item.filename, "bytes": item.file_size, "compressed_bytes": item.compress_size} for item in members[:MAX_MEMBERS]]
            total = len(members)
            archive_type = "zip"
    elif tarfile.is_tarfile(path):
        with tarfile.open(path, "r:*") as archive:
            members = archive.getmembers()
            records = [{"name": item.name, "bytes": item.size, "kind": "directory" if item.isdir() else "file"} for item in members[:MAX_MEMBERS]]
            total = len(members)
            archive_type = "tar"
    elif compound_extension(path) in {".gz", ".bz2", ".xz"}:
        opener = gzip.open if path.suffix.lower() == ".gz" else None
        if opener is None:
            result.update(kind="archive", summary={"archive_type": path.suffix.lower().lstrip("."), "members": 1})
            result["warnings"].append("Single-file compression metadata only; decompression was not sampled.")
            return
        with opener(path, "rb") as handle:
            sample = handle.read(MAX_TEXT_BYTES)
        result.update(kind="archive", text=sample.decode("utf-8", errors="replace"))
        result["summary"] = {"archive_type": "gzip", "members": 1, "sampled_uncompressed_bytes": len(sample)}
        return
    else:
        raise ValueError("unsupported archive container")
    extension_counts: collections.Counter[str] = collections.Counter()
    sample_members: collections.defaultdict[str, set[str]] = collections.defaultdict(set)
    for item in records:
        member_name = str(item.get("name", ""))
        suffix = Path(member_name).suffix.lower()
        if suffix:
            extension_counts[suffix] += 1
            sample_members[str(Path(member_name).with_suffix(""))].add(suffix)
    webdataset_samples = sum(1 for suffixes in sample_members.values() if len(suffixes) >= 2)
    result.update(kind="archive", columns=list(records[0]) if records else [], records=records)
    result["summary"] = {
        "archive_type": archive_type,
        "members": total,
        "sampled_members": len(records),
        "sampled_extensions": dict(extension_counts.most_common(12)),
        "webdataset_sample_groups": webdataset_samples,
    }
    if webdataset_samples:
        result["summary"]["dataset_family"] = "WebDataset-like shard"
    result["suggested_visualizations"] = ["member table", "file-size distribution"]


def inspect_tar_zst(path: Path, result: dict[str, Any]) -> None:
    try:
        import zstandard
    except ImportError:
        result.update(kind="archive", summary={"archive_type": "tar.zst", "compressed_bytes": path.stat().st_size})
        result["warnings"].append("Install zstandard to list members in .tar.zst shards.")
        result["suggested_visualizations"] = ["WebDataset shard metadata"]
        return
    records = []
    with path.open("rb") as source:
        with zstandard.ZstdDecompressor().stream_reader(source) as reader:
            with tarfile.open(fileobj=reader, mode="r|") as archive:
                for item in archive:
                    records.append({"name": item.name, "bytes": item.size, "kind": "directory" if item.isdir() else "file"})
                    if len(records) >= MAX_MEMBERS:
                        break
    extension_counts = collections.Counter(Path(record["name"]).suffix.lower() for record in records if Path(record["name"]).suffix)
    result.update(kind="archive", columns=["name", "bytes", "kind"], records=records)
    result["summary"] = {"archive_type": "tar.zst", "sampled_members": len(records), "sampled_extensions": dict(extension_counts.most_common(12))}
    result["suggested_visualizations"] = ["member table", "WebDataset sample groups"]


def inspect_7z_or_rar(path: Path, result: dict[str, Any]) -> None:
    records = []
    if path.suffix.lower() == ".7z":
        import py7zr

        with py7zr.SevenZipFile(path, mode="r") as archive:
            members = archive.list()
            records = [{"name": item.filename, "bytes": item.uncompressed, "compressed_bytes": item.compressed} for item in members[:MAX_MEMBERS]]
            total = len(members)
        archive_type = "7z"
    else:
        import rarfile

        with rarfile.RarFile(path) as archive:
            members = archive.infolist()
            records = [{"name": item.filename, "bytes": item.file_size, "compressed_bytes": item.compress_size} for item in members[:MAX_MEMBERS]]
            total = len(members)
        archive_type = "rar"
    result.update(kind="archive", columns=["name", "bytes", "compressed_bytes"], records=records)
    result["summary"] = {"archive_type": archive_type, "members": total, "sampled_members": len(records)}
    result["suggested_visualizations"] = ["member table", "file-size distribution"]


def inspect_sqlite(path: Path, result: dict[str, Any]) -> None:
    uri = f"file:{quote(str(path.resolve()))}?mode=ro"
    connection = sqlite3.connect(uri, uri=True)
    try:
        tables = [row[0] for row in connection.execute("select name from sqlite_master where type='table' order by name")]
        records = []
        for table in tables[:MAX_MEMBERS]:
            escaped = table.replace('"', '""')
            columns = [row[1] for row in connection.execute(f'pragma table_info("{escaped}")')]
            records.append({"table": table, "columns": columns})
        result.update(kind="database", columns=["table", "columns"], records=records)
        result["summary"] = {"tables": len(tables)}
        if {"topics", "messages"}.issubset(tables):
            topic_count = connection.execute("select count(*) from topics").fetchone()[0]
            message_count = connection.execute("select count(*) from messages").fetchone()[0]
            result["summary"].update(dataset_family="ROS 2 bag", topics=topic_count, messages=message_count)
        result["suggested_visualizations"] = ["schema table", "SQL query results"]
    finally:
        connection.close()


def inspect_lmdb(path: Path, result: dict[str, Any]) -> None:
    import lmdb

    directory = path if path.is_dir() else path.parent
    environment = lmdb.open(str(directory), readonly=True, lock=False, readahead=False, max_readers=1)
    records = []
    try:
        with environment.begin(buffers=True) as transaction:
            cursor = transaction.cursor()
            for key, value in islice(cursor, MAX_MEMBERS):
                key_bytes, value_bytes = bytes(key), bytes(value)
                records.append({
                    "key": key_bytes[:256].decode("utf-8", errors="replace"),
                    "value_bytes": len(value_bytes),
                })
        info = environment.info()
        stat = environment.stat()
    finally:
        environment.close()
    result.update(kind="database", columns=["key", "value_bytes"], records=records)
    result["summary"] = {"format": "LMDB", "entries": stat.get("entries"), "map_size": info.get("map_size")}
    result["suggested_visualizations"] = ["key inventory", "value-size distribution"]


def inspect_mcap(path: Path, result: dict[str, Any]) -> None:
    from mcap.reader import make_reader

    records = []
    with path.open("rb") as handle:
        reader = make_reader(handle)
        summary = reader.get_summary()
        if summary:
            for channel_id, channel in list(summary.channels.items())[:MAX_MEMBERS]:
                schema = summary.schemas.get(channel.schema_id)
                records.append({
                    "channel_id": channel_id,
                    "topic": channel.topic,
                    "message_encoding": channel.message_encoding,
                    "schema": schema.name if schema else None,
                })
            statistics = summary.statistics
        else:
            statistics = None
    result.update(kind="log", columns=["channel_id", "topic", "message_encoding", "schema"], records=records)
    result["summary"] = {
        "format": "MCAP",
        "channels": len(records),
        "messages": statistics.message_count if statistics else None,
        "start_time": statistics.message_start_time if statistics else None,
        "end_time": statistics.message_end_time if statistics else None,
    }
    result["suggested_visualizations"] = ["topic inventory", "message timeline", "sensor streams"]


def inspect_rosbag(path: Path, result: dict[str, Any]) -> None:
    with path.open("rb") as handle:
        header = handle.readline(64).decode("ascii", errors="replace").strip()
    if not header.startswith("#ROSBAG"):
        raise ValueError("invalid ROS bag header")
    result.update(kind="log", summary={"format": header})
    result["warnings"].append("Install rosbags for topic-level ROS 1 bag inspection.")
    result["suggested_visualizations"] = ["topic inventory", "message timeline", "sensor streams"]


def inspect_hdf5(path: Path, result: dict[str, Any]) -> None:
    import h5py

    records = []
    with h5py.File(path, "r") as handle:
        def visitor(name: str, item: Any) -> None:
            if len(records) >= MAX_MEMBERS or not isinstance(item, h5py.Dataset):
                return
            records.append({"name": name, "shape": list(item.shape), "dtype": str(item.dtype), "compression": item.compression})
        handle.visititems(visitor)
    result.update(kind="hdf5", columns=["name", "shape", "dtype", "compression"], records=records)
    result["summary"] = {"sampled_datasets": len(records)}
    result["suggested_visualizations"] = ["dataset tree", "array slice", "heatmap"]


def inspect_zarr(path: Path, result: dict[str, Any]) -> None:
    records = []
    if path.is_dir():
        metadata_paths = list(islice(path.rglob(".zarray"), MAX_MEMBERS)) + list(islice(path.rglob("zarr.json"), MAX_MEMBERS))
        for metadata_path in metadata_paths[:MAX_MEMBERS]:
            try:
                metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            records.append({
                "name": str(metadata_path.parent.relative_to(path)) or ".",
                "shape": metadata.get("shape"),
                "dtype": metadata.get("dtype", metadata.get("data_type")),
                "chunks": metadata.get("chunks", metadata.get("chunk_grid")),
                "compressor": metadata.get("compressor", metadata.get("codecs")),
            })
    elif zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as archive:
            for name in archive.namelist():
                if not (name.endswith("/.zarray") or name.endswith("/zarr.json") or name in {".zarray", "zarr.json"}):
                    continue
                try:
                    metadata = json.loads(archive.read(name).decode("utf-8"))
                except (KeyError, UnicodeDecodeError, json.JSONDecodeError):
                    continue
                records.append({
                    "name": str(Path(name).parent),
                    "shape": metadata.get("shape"),
                    "dtype": metadata.get("dtype", metadata.get("data_type")),
                    "chunks": metadata.get("chunks", metadata.get("chunk_grid")),
                    "compressor": metadata.get("compressor", metadata.get("codecs")),
                })
                if len(records) >= MAX_MEMBERS:
                    break
    result.update(kind="zarr", columns=["name", "shape", "dtype", "chunks", "compressor"], records=json_value(records))
    result["summary"] = {"format": "Zarr", "sampled_arrays": len(records), "store": "directory" if path.is_dir() else "zip"}
    result["suggested_visualizations"] = ["array hierarchy", "slice heatmap", "chunk layout"]


def inspect_excel(path: Path, result: dict[str, Any]) -> None:
    import openpyxl

    workbook = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        sheet = workbook[workbook.sheetnames[0]]
        rows = list(sheet.iter_rows(min_row=1, max_row=MAX_ROWS + 1, values_only=True))
        columns = [str(value) if value is not None else f"column_{index + 1}" for index, value in enumerate(rows[0] if rows else [])]
        records = [{columns[index]: json_value(value) for index, value in enumerate(row)} for row in rows[1:]]
        result.update(kind="table", columns=columns, records=records)
        result["summary"] = {"sheets": workbook.sheetnames, "active_sheet": sheet.title, "rows": sheet.max_row, "columns": sheet.max_column}
        result["suggested_visualizations"] = ["table", "line chart", "histogram"]
    finally:
        workbook.close()


def inspect_media(path: Path, result: dict[str, Any], ffprobe_path: str | None = None) -> bool:
    ffprobe = shutil.which(ffprobe_path or "ffprobe")
    if not ffprobe:
        result["warnings"].append("ffprobe is not installed; media metadata is unavailable.")
        return False
    process = subprocess.run(
        [ffprobe, "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)],
        check=False,
        capture_output=True,
        text=True,
        timeout=20,
    )
    if process.returncode:
        result["warnings"].append(process.stderr.strip() or "ffprobe failed")
        return False
    metadata = json.loads(process.stdout)
    result.update(kind="media", json=metadata)
    video_stream = next((stream for stream in metadata.get("streams", []) if stream.get("codec_type") == "video"), {})
    frame_rate = video_stream.get("avg_frame_rate") or video_stream.get("r_frame_rate")
    try:
        numerator, denominator = (float(value) for value in str(frame_rate).split("/", 1))
        numeric_frame_rate = numerator / denominator if denominator else None
    except (TypeError, ValueError):
        numeric_frame_rate = None
    result["summary"] = {
        "duration_seconds": metadata.get("format", {}).get("duration"),
        "format": metadata.get("format", {}).get("format_long_name"),
        "streams": len(metadata.get("streams", [])),
        "width": video_stream.get("width"),
        "height": video_stream.get("height"),
        "frame_rate": numeric_frame_rate,
    }
    result["suggested_visualizations"] = ["media player", "frame strip", "waveform"]
    return True


def inspect_image(path: Path, result: dict[str, Any]) -> None:
    from PIL import Image

    with Image.open(path) as image:
        result["summary"] = {"width": image.width, "height": image.height, "mode": image.mode, "format": image.format, "frames": getattr(image, "n_frames", 1)}
        if path.suffix.lower() in {".tif", ".tiff"}:
            preview = image.copy()
            preview.thumbnail((768, 768))
            if preview.mode not in {"RGB", "RGBA", "L"}:
                preview = preview.convert("RGBA")
            buffer = io.BytesIO()
            preview.save(buffer, format="PNG", optimize=True)
            result["image_preview"] = f"data:image/png;base64,{base64.b64encode(buffer.getvalue()).decode('ascii')}"
    result["kind"] = "image"
    result["suggested_visualizations"] = ["image viewer", "channel histogram"]


def inspect_scientific_image(path: Path, result: dict[str, Any]) -> None:
    import imageio.v3 as imageio
    import numpy as np

    array = imageio.imread(path)
    summary = numpy_stats(array)
    sample = array
    while sample.ndim > 3:
        sample = sample[0]
    if sample.ndim == 3:
        if sample.shape[-1] >= 3:
            sample = 0.2126 * sample[..., 0] + 0.7152 * sample[..., 1] + 0.0722 * sample[..., 2]
        else:
            sample = sample[..., 0]
    if sample.ndim == 1:
        sample = sample.reshape(1, -1)
    row_step = max(1, math.ceil(sample.shape[0] / 64))
    column_step = max(1, math.ceil(sample.shape[1] / 64))
    preview = np.nan_to_num(sample[::row_step, ::column_step][:64, :64], nan=0.0, posinf=0.0, neginf=0.0)
    result.update(kind="scientific_image", summary=summary, array_preview=json_value(preview.tolist()))
    result["suggested_visualizations"] = ["HDR/depth heatmap", "channel statistics", "tone-mapped preview"]


def sampled_float_grid(array: Any) -> list[list[float]]:
    import numpy as np

    sample = np.asarray(array)
    if sample.ndim == 3 and sample.shape[-1] >= 2:
        sample = np.linalg.norm(sample[..., :2], axis=-1)
    while sample.ndim > 2:
        sample = sample[0]
    if sample.ndim == 1:
        sample = sample.reshape(1, -1)
    row_step = max(1, math.ceil(sample.shape[0] / 64))
    column_step = max(1, math.ceil(sample.shape[1] / 64))
    bounded = np.nan_to_num(sample[::row_step, ::column_step][:64, :64], nan=0.0, posinf=0.0, neginf=0.0)
    return json_value(bounded.tolist())


def inspect_flo(path: Path, result: dict[str, Any]) -> None:
    import numpy as np

    with path.open("rb") as handle:
        if handle.read(4) != b"PIEH":
            raise ValueError("invalid Middlebury .flo header")
        width, height = struct.unpack("<ii", handle.read(8))
        offset = handle.tell()
    if width <= 0 or height <= 0 or width * height > 1_000_000_000:
        raise ValueError("invalid optical-flow dimensions")
    expected = offset + width * height * 2 * 4
    if path.stat().st_size < expected:
        raise ValueError("truncated optical-flow payload")
    array = np.memmap(path, mode="r", dtype="<f4", offset=offset, shape=(height, width, 2))
    preview = sampled_float_grid(array)
    numeric = np.asarray(preview)
    result.update(kind="scientific_image", array_preview=preview)
    result["summary"] = {"format": "Middlebury optical flow", "width": width, "height": height, "min_magnitude": float(numeric.min()), "max_magnitude": float(numeric.max())}
    result["suggested_visualizations"] = ["flow magnitude heatmap", "vector field", "channel statistics"]


def inspect_pfm(path: Path, result: dict[str, Any]) -> None:
    import numpy as np

    with path.open("rb") as handle:
        magic = handle.readline().strip()
        if magic not in {b"PF", b"Pf"}:
            raise ValueError("invalid PFM header")
        dimensions = handle.readline().split()
        while dimensions and dimensions[0].startswith(b"#"):
            dimensions = handle.readline().split()
        width, height = map(int, dimensions[:2])
        scale = float(handle.readline().strip())
        offset = handle.tell()
    channels = 3 if magic == b"PF" else 1
    dtype = "<f4" if scale < 0 else ">f4"
    shape = (height, width, channels) if channels == 3 else (height, width)
    array = np.memmap(path, mode="r", dtype=dtype, offset=offset, shape=shape)
    preview = sampled_float_grid(array)
    numeric = np.asarray(preview)
    result.update(kind="scientific_image", array_preview=preview)
    result["summary"] = {"format": "Portable FloatMap", "width": width, "height": height, "channels": channels, "scale": scale, "min": float(numeric.min()), "max": float(numeric.max())}
    result["suggested_visualizations"] = ["depth/HDR heatmap", "channel statistics"]


def inspect_ktx2(path: Path, result: dict[str, Any]) -> None:
    with path.open("rb") as handle:
        identifier = handle.read(12)
        if identifier != b"\xabKTX 20\xbb\r\n\x1a\n":
            raise ValueError("invalid KTX2 identifier")
        fields = struct.unpack("<9I", handle.read(36))
    names = ["vk_format", "type_size", "width", "height", "depth", "layers", "faces", "levels", "supercompression"]
    result.update(kind="texture", summary={"format": "KTX2", **dict(zip(names, fields))})
    result["suggested_visualizations"] = ["texture metadata", "mip/face inventory"]


def inspect_mesh(path: Path, result: dict[str, Any]) -> None:
    extension = path.suffix.lower()
    counts: dict[str, int] = {}
    if extension == ".obj":
        counts = {"vertices": 0, "normals": 0, "texture_coordinates": 0, "faces": 0}
        prefixes = {"v ": "vertices", "vn ": "normals", "vt ": "texture_coordinates", "f ": "faces"}
        with path.open("r", encoding="utf-8", errors="replace") as handle:
            for index, line in enumerate(handle):
                for prefix, key in prefixes.items():
                    if line.startswith(prefix):
                        counts[key] += 1
                        break
                if index >= 2_000_000:
                    result["warnings"].append("OBJ count stopped after 2,000,000 lines.")
                    break
    else:
        header = text_sample(path, 128_000)
        for line in header.splitlines():
            fields = line.strip().split()
            if len(fields) >= 3 and fields[0] == "element":
                try:
                    counts[fields[1]] = int(fields[2])
                except ValueError:
                    pass
            if extension == ".pcd" and fields and fields[0].upper() in {"POINTS", "WIDTH", "HEIGHT", "FIELDS"}:
                counts[fields[0].lower()] = fields[1:] if fields[0].upper() == "FIELDS" else int(fields[1])
            if line.strip() in {"end_header", "DATA ascii", "DATA binary", "DATA binary_compressed"}:
                break
    result.update(kind="3d", summary=counts)
    result["suggested_visualizations"] = ["interactive 3D viewer", "point-cloud viewer"]


def inspect_pdf(path: Path, result: dict[str, Any]) -> None:
    pdfinfo = shutil.which("pdfinfo")
    if not pdfinfo:
        result["warnings"].append("pdfinfo is not installed; PDF metadata is unavailable.")
        return
    process = subprocess.run([pdfinfo, str(path)], check=False, capture_output=True, text=True, timeout=20)
    if process.returncode:
        result["warnings"].append(process.stderr.strip() or "pdfinfo failed")
        return
    metadata = {}
    for line in process.stdout.splitlines():
        if ":" in line:
            key, value = line.split(":", 1)
            metadata[key.strip()] = value.strip()
    result.update(kind="pdf", summary=metadata)
    result["suggested_visualizations"] = ["PDF viewer", "page thumbnails"]


def inspect_text(path: Path, result: dict[str, Any]) -> None:
    result.update(kind="text", text=text_sample(path))
    result["summary"] = {"sample_bytes": min(path.stat().st_size, MAX_TEXT_BYTES)}
    result["suggested_visualizations"] = ["text editor"]


def inspect(path: Path, ffprobe_path: str | None = None) -> dict[str, Any]:
    result = base_result(path)
    if path.is_dir():
        if path.suffix.lower() == ".zarr" or (path / ".zgroup").exists() or (path / "zarr.json").exists():
            try:
                inspect_zarr(path, result)
            except Exception as error:
                result["warnings"].append(f"Probe failed: {type(error).__name__}: {error}")
        elif (path / "data.mdb").exists():
            try:
                inspect_lmdb(path, result)
            except ImportError as error:
                inspect_directory(path, result)
                result["warnings"].append(f"Optional dependency missing: {error.name or error}")
        else:
            inspect_directory(path, result)
        return result

    extension = compound_extension(path)
    try:
        if extension in {".csv", ".tsv"}:
            inspect_delimited(path, result, "\t" if extension == ".tsv" else ",")
        elif extension in {".json", ".jsonl", ".ndjson", ".geojson"}:
            inspect_json(path, result, extension in {".jsonl", ".ndjson"})
        elif extension == ".xml":
            inspect_xml(path, result)
        elif extension in {".osm", ".kml", ".gpx"}:
            inspect_geo_xml(path, result, extension.lstrip(".").upper())
        elif extension == ".mtlx":
            inspect_xml(path, result)
        elif extension in {".yaml", ".yml"}:
            inspect_structured_text(path, result, "YAML")
        elif extension == ".toml":
            inspect_structured_text(path, result, "TOML")
        elif extension == ".txt":
            if not inspect_text_annotation(path, result):
                inspect_text(path, result)
        elif extension in {".parquet", ".pq"}:
            inspect_parquet(path, result)
        elif extension in {".arrow", ".feather"}:
            inspect_arrow(path, result)
        elif extension in {".npy", ".npz"}:
            inspect_numpy(path, result)
        elif extension == ".mat":
            inspect_mat(path, result)
        elif extension in {".tfrecord", ".tfrecords", ".record", ".tfrecord.gz"}:
            inspect_tfrecord(path, result)
        elif extension == ".safetensors":
            inspect_safetensors(path, result)
        elif extension == ".zarr.zip":
            inspect_zarr(path, result)
        elif extension == ".tar.zst":
            inspect_tar_zst(path, result)
        elif extension in {".7z", ".rar"}:
            inspect_7z_or_rar(path, result)
        elif extension in {".zip", ".tar", ".tgz", ".gz", ".bz2", ".xz"} or tarfile.is_tarfile(path):
            inspect_archive(path, result)
        elif extension in {".sqlite", ".sqlite3", ".db", ".db3"}:
            inspect_sqlite(path, result)
        elif extension in {".mdb", ".lmdb"}:
            inspect_lmdb(path, result)
        elif extension == ".mcap":
            inspect_mcap(path, result)
        elif extension == ".bag":
            inspect_rosbag(path, result)
        elif extension in {".h5", ".hdf5"}:
            inspect_hdf5(path, result)
        elif extension in {".xlsx", ".xlsm"}:
            inspect_excel(path, result)
        elif extension in {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff", ".avif", ".heic", ".heif"}:
            try:
                inspect_image(path, result)
            except ImportError:
                inspect_media(path, result, ffprobe_path)
        elif extension in {".exr", ".hdr"}:
            inspect_scientific_image(path, result)
        elif extension == ".flo":
            inspect_flo(path, result)
        elif extension == ".pfm":
            inspect_pfm(path, result)
        elif extension == ".ktx2":
            inspect_ktx2(path, result)
        elif extension in {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".mpg", ".mpeg", ".mts", ".m2ts", ".mp3", ".wav", ".flac", ".m4a", ".ogg", ".aac"}:
            inspect_media(path, result, ffprobe_path)
        elif extension == ".bin":
            inspect_kitti_bin(path, result)
        elif extension == ".label":
            inspect_semantic_label(path, result)
        elif extension in {".xyz", ".pts", ".xyzrgb"}:
            inspect_xyz(path, result)
        elif extension in {".las", ".laz"}:
            inspect_las(path, result)
        elif extension == ".splat":
            inspect_splat(path, result)
        elif extension == ".bvh":
            inspect_bvh(path, result)
        elif extension == ".c3d":
            inspect_c3d(path, result)
        elif extension in {".amc", ".asf"}:
            inspect_amc_asf(path, result)
        elif extension in {".pcap", ".pcapng"}:
            inspect_pcap(path, result)
        elif extension in {".blend", ".usd", ".usda", ".usdc", ".usdz", ".abc", ".alembic", ".fbx", ".dae", ".3ds"}:
            inspect_scene(path, result)
        elif extension in {".obj", ".ply", ".pcd", ".stl", ".glb", ".gltf"}:
            inspect_mesh(path, result)
        elif extension == ".pdf":
            inspect_pdf(path, result)
        elif extension in {".pt", ".pth", ".ckpt", ".pkl", ".pickle", ".uasset", ".umap", ".ksplat", ".spz", ".pb", ".protobuf"}:
            result.update(kind="opaque", summary={"format": extension.lstrip(".")})
            result["warnings"].append("This format was not deserialized because it may execute untrusted code.")
            result["suggested_visualizations"] = ["checkpoint metadata adapter"]
        else:
            inspect_text(path, result)
    except ImportError as error:
        result["warnings"].append(f"Optional dependency missing: {error.name or error}")
    except Exception as error:  # Keep metadata useful even when a format adapter fails.
        result["warnings"].append(f"Probe failed: {type(error).__name__}: {error}")
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path, help="File or directory to inspect")
    parser.add_argument("--compact", action="store_true", help="Emit one-line JSON")
    parser.add_argument("--ffprobe", help="Optional ffprobe executable name or absolute path")
    args = parser.parse_args()
    if not args.path.exists():
        parser.error(f"path does not exist: {args.path}")
    print(json.dumps(inspect(args.path, ffprobe_path=args.ffprobe), ensure_ascii=False, indent=None if args.compact else 2, default=json_value))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
