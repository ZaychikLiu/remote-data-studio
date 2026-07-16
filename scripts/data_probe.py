#!/usr/bin/env python3
"""Read-only metadata and sample probe for common research data files."""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import shutil
import sqlite3
import struct
import subprocess
import tarfile
import zipfile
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
        "extension": path.suffix.lower().lstrip("."),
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
        columns = sorted({str(key) for row in records if isinstance(row, dict) for key in row})
        result.update(kind="table", columns=columns, records=json_value(records))
        result["summary"] = {"sampled_rows": len(records), "columns": len(columns), "format": "JSON Lines"}
        result["suggested_visualizations"] = ["table", "timeline", "line chart"]
        return
    if path.stat().st_size > 32 * 1024 * 1024:
        result.update(kind="text", text=text_sample(path))
        result["warnings"].append("JSON exceeds 32 MiB; only a text prefix was read.")
        return
    with path.open("r", encoding="utf-8", errors="replace") as handle:
        value = json.load(handle)
    if isinstance(value, list):
        result["summary"] = {"root_type": "array", "items": len(value)}
        if value and isinstance(value[0], dict):
            records = value[:MAX_ROWS]
            columns = sorted({str(key) for row in records if isinstance(row, dict) for key in row})
            result.update(kind="table", columns=columns, records=json_value(records))
            result["suggested_visualizations"] = ["table", "line chart", "histogram"]
        else:
            result.update(kind="json", json=json_value(value))
    elif isinstance(value, dict):
        result.update(kind="json", json=json_value(value))
        result["summary"] = {"root_type": "object", "keys": len(value)}
    else:
        result.update(kind="json", json=json_value(value), summary={"root_type": type(value).__name__})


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


def inspect_tfrecord(path: Path, result: dict[str, Any]) -> None:
    records = []
    with path.open("rb") as handle:
        while len(records) < MAX_MEMBERS:
            offset = handle.tell()
            length_bytes = handle.read(8)
            if not length_bytes:
                break
            if len(length_bytes) != 8:
                raise ValueError("truncated TFRecord length header")
            payload_bytes = struct.unpack("<Q", length_bytes)[0]
            if payload_bytes > path.stat().st_size:
                raise ValueError("TFRecord payload length exceeds file size")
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
    else:
        with tarfile.open(path, "r:*") as archive:
            members = archive.getmembers()
            records = [{"name": item.name, "bytes": item.size, "kind": "directory" if item.isdir() else "file"} for item in members[:MAX_MEMBERS]]
            total = len(members)
            archive_type = "tar"
    result.update(kind="archive", columns=list(records[0]) if records else [], records=records)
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
        result["suggested_visualizations"] = ["schema table", "SQL query results"]
    finally:
        connection.close()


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


def inspect_media(path: Path, result: dict[str, Any]) -> bool:
    ffprobe = shutil.which("ffprobe")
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
    result["summary"] = {
        "duration_seconds": metadata.get("format", {}).get("duration"),
        "format": metadata.get("format", {}).get("format_long_name"),
        "streams": len(metadata.get("streams", [])),
    }
    result["suggested_visualizations"] = ["media player", "frame strip", "waveform"]
    return True


def inspect_image(path: Path, result: dict[str, Any]) -> None:
    from PIL import Image

    with Image.open(path) as image:
        result["summary"] = {"width": image.width, "height": image.height, "mode": image.mode, "format": image.format, "frames": getattr(image, "n_frames", 1)}
    result["kind"] = "image"
    result["suggested_visualizations"] = ["image viewer", "channel histogram"]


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


def inspect(path: Path) -> dict[str, Any]:
    result = base_result(path)
    if path.is_dir():
        inspect_directory(path, result)
        return result

    extension = path.suffix.lower()
    try:
        if extension in {".csv", ".tsv"}:
            inspect_delimited(path, result, "\t" if extension == ".tsv" else ",")
        elif extension in {".json", ".jsonl", ".ndjson"}:
            inspect_json(path, result, extension != ".json")
        elif extension in {".parquet", ".pq"}:
            inspect_parquet(path, result)
        elif extension in {".arrow", ".feather"}:
            inspect_arrow(path, result)
        elif extension in {".npy", ".npz"}:
            inspect_numpy(path, result)
        elif extension in {".tfrecord", ".tfrecords", ".record"}:
            inspect_tfrecord(path, result)
        elif extension == ".safetensors":
            inspect_safetensors(path, result)
        elif extension in {".zip", ".tar", ".tgz", ".gz", ".bz2", ".xz"} or tarfile.is_tarfile(path):
            inspect_archive(path, result)
        elif extension in {".sqlite", ".sqlite3", ".db"}:
            inspect_sqlite(path, result)
        elif extension in {".h5", ".hdf5"}:
            inspect_hdf5(path, result)
        elif extension in {".xlsx", ".xlsm"}:
            inspect_excel(path, result)
        elif extension in {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff"}:
            try:
                inspect_image(path, result)
            except ImportError:
                inspect_media(path, result)
        elif extension in {".mp4", ".mov", ".mkv", ".webm", ".avi", ".mp3", ".wav", ".flac", ".m4a", ".ogg"}:
            inspect_media(path, result)
        elif extension in {".obj", ".ply", ".pcd", ".stl", ".glb", ".gltf"}:
            inspect_mesh(path, result)
        elif extension == ".pdf":
            inspect_pdf(path, result)
        elif extension in {".pt", ".pth", ".ckpt", ".pkl", ".pickle"}:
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
    args = parser.parse_args()
    if not args.path.exists():
        parser.error(f"path does not exist: {args.path}")
    print(json.dumps(inspect(args.path), ensure_ascii=False, indent=None if args.compact else 2, default=json_value))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
