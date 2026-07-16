import io
import json
import struct
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from scripts import data_probe


class DataProbeTest(unittest.TestCase):
    def test_extension_manifest_registers_dataset_inventory_formats(self) -> None:
        package = json.loads((Path(__file__).parents[1] / "package.json").read_text(encoding="utf-8"))
        selectors = {
            item["filenamePattern"]
            for editor in package["contributes"]["customEditors"]
            for item in editor["selector"]
        }
        required = {
            "*.png", "*.parquet", "*.zarr.zip", "*.tfrecord", "*.mcap", "*.bin", "*.label",
            "*.las", "*.blend", "*.usd", "*.abc", "*.fbx", "*.bvh", "*.flo", "*.geojson",
            "instances*.json", "**/labels/**/*.txt",
        }
        self.assertFalse(required - selectors, f"Missing custom-editor selectors: {sorted(required - selectors)}")
        commands = {item["command"] for item in package["contributes"]["commands"]}
        self.assertIn("remoteDataStudio.checkEnvironment", commands)
        self.assertIn("remoteDataStudio.setupEnvironment", commands)
        self.assertIn("onCommand:remoteDataStudio.setupEnvironment", package["activationEvents"])

    def test_json_samples_nested_values_instead_of_returning_whole_file(self) -> None:
        payload = [
            {"id": index, "values": list(range(250)), "note": "x" * 5_000}
            for index in range(150)
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "large.json"
            path.write_text(json.dumps(payload), encoding="utf-8")
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "table")
        self.assertNotIn("json", result)
        self.assertEqual(len(result["records"]), data_probe.MAX_ROWS)
        self.assertEqual(len(result["records"][0]["values"]), data_probe.MAX_JSON_ITEMS + 1)
        self.assertIn("<truncated>", result["records"][0]["note"])

    def test_csv_caps_columns_and_long_cells(self) -> None:
        columns = [f"column_{index}" for index in range(250)]
        values = ["x" * 5_000, *[str(index) for index in range(249)]]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "wide.csv"
            path.write_text(",".join(columns) + "\n" + ",".join(values), encoding="utf-8")
            result = data_probe.inspect(path)
        self.assertEqual(len(result["columns"]), data_probe.MAX_COLUMNS)
        self.assertEqual(result["summary"]["columns"], 250)
        self.assertIn("<truncated>", result["records"][0]["column_0"])

    def test_numpy_produces_bounded_heatmap_when_available(self) -> None:
        try:
            import numpy as np
        except ImportError:
            self.skipTest("NumPy is optional")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "array.npy"
            np.save(path, np.arange(80 * 70, dtype=np.float32).reshape(80, 70))
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "numpy")
        self.assertEqual(len(result["array_preview"]), 64)
        self.assertEqual(len(result["array_preview"][0]), 64)

    def test_tfrecord_reports_bounded_record_sizes(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "sample.tfrecord"
            with path.open("wb") as handle:
                for payload in (b"first", b"second-record"):
                    handle.write(struct.pack("<Q", len(payload)))
                    handle.write(b"\0" * 4)
                    handle.write(payload)
                    handle.write(b"\0" * 4)
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "tfrecord")
        self.assertEqual([record["payload_bytes"] for record in result["records"]], [5, 13])
        self.assertEqual(result["summary"]["sampled_records"], 2)

    def test_safetensors_reads_header_without_tensor_payload(self) -> None:
        header = {
            "weight": {"dtype": "F32", "shape": [2, 3], "data_offsets": [0, 24]},
            "__metadata__": {"framework": "pt"},
        }
        encoded = json.dumps(header, separators=(",", ":")).encode("utf-8")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "model.safetensors"
            path.write_bytes(struct.pack("<Q", len(encoded)) + encoded + b"\0" * 24)
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "safetensors")
        self.assertEqual(result["records"][0]["shape"], [2, 3])
        self.assertEqual(result["records"][0]["elements"], 6)
        self.assertEqual(result["summary"]["metadata"], {"framework": "pt"})

    def test_checkpoint_is_not_deserialized(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "unsafe.pkl"
            path.write_bytes(b"not a pickle and never loaded")
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "opaque")
        self.assertIn("untrusted code", result["warnings"][0])

    def test_coco_annotation_selects_one_image_and_preserves_xywh(self) -> None:
        payload = {
            "images": [{"id": 7, "file_name": "images/frame.jpg", "width": 640, "height": 480}],
            "categories": [{"id": 2, "name": "car"}],
            "annotations": [{"id": 9, "image_id": 7, "category_id": 2, "bbox": [10, 20, 30, 40]}],
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "instances.json"
            path.write_text(json.dumps(payload), encoding="utf-8")
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "annotation")
        self.assertEqual(result["annotation"]["format"], "COCO")
        self.assertEqual(result["annotation"]["boxes"][0]["label"], "car")
        self.assertEqual(result["annotation"]["boxes"][0]["width"], 30.0)

    def test_yolo_annotation_is_detected_as_normalized_center_xywh(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "frame.txt"
            path.write_text("3 0.5 0.4 0.2 0.1\n", encoding="utf-8")
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "annotation")
        self.assertEqual(result["annotation"]["format"], "YOLO")
        self.assertEqual(result["annotation"]["coordinate_mode"], "normalized_cxcywh")

    def test_pascal_voc_annotation_parses_image_and_box(self) -> None:
        xml = """<annotation><filename>frame.jpg</filename><size><width>320</width><height>240</height></size><object><name>hand</name><bndbox><xmin>4</xmin><ymin>5</ymin><xmax>14</xmax><ymax>25</ymax></bndbox></object></annotation>"""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "frame.xml"
            path.write_text(xml, encoding="utf-8")
            result = data_probe.inspect(path)
        self.assertEqual(result["annotation"]["format"], "Pascal VOC")
        self.assertEqual(result["annotation"]["image"]["file_name"], "frame.jpg")
        self.assertEqual(result["annotation"]["boxes"][0]["height"], 20.0)

    def test_geojson_returns_bounded_spatial_geometry(self) -> None:
        payload = {
            "type": "FeatureCollection",
            "features": [{"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[1, 2], [3, 4]]}}],
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "route.geojson"
            path.write_text(json.dumps(payload), encoding="utf-8")
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "spatial")
        self.assertEqual(result["spatial"]["lines"][0], [[1, 2], [3, 4]])

    def test_kitti_bin_returns_point_preview_without_loading_whole_file(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "000001.bin"
            path.write_bytes(struct.pack("<ffffffff", 1, 2, 3, 0.5, -1, -2, -3, 0.75))
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "pointcloud")
        self.assertEqual(result["summary"]["points"], 2)
        self.assertEqual(result["point_preview"][0], [1.0, 2.0, 3.0, 0.5])

    def test_semantic_kitti_label_counts_lower_16_bits(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "000001.label"
            path.write_bytes(struct.pack("<III", 10, (12 << 16) | 10, 30))
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "labels")
        self.assertEqual(result["records"][0], {"semantic_id": 10, "sampled_points": 2})

    def test_kitti_3d_boxes_use_matching_calibration_when_available(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "training"
            label_directory = root / "label_2"
            calibration_directory = root / "calib"
            label_directory.mkdir(parents=True)
            calibration_directory.mkdir(parents=True)
            label_path = label_directory / "000001.txt"
            label_path.write_text("Car 0 0 0 10 20 30 40 1.5 1.6 4.0 1 2 3 0\n", encoding="utf-8")
            (calibration_directory / "000001.txt").write_text(
                "R0_rect: 1 0 0 0 1 0 0 0 1\nTr_velo_to_cam: 1 0 0 1 0 1 0 2 0 0 1 3\n",
                encoding="utf-8",
            )
            result = data_probe.inspect(label_path)
        box = result["annotation"]["boxes_3d"][0]
        self.assertEqual(box["coordinate_system"], "velodyne")
        self.assertEqual(len(box["corners"]), 8)
        for actual, expected in zip(box["corners"][0], [2.0, 0.0, 0.8]):
            self.assertAlmostEqual(actual, expected)
        self.assertIn("transformed", result["summary"]["calibration"])

    def test_bvh_reports_joint_and_timing_metadata(self) -> None:
        bvh = """HIERARCHY\nROOT Hips\n{\n OFFSET 0 0 0\n CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation\n JOINT Knee\n {\n  OFFSET 0 -1 0\n  CHANNELS 3 Zrotation Xrotation Yrotation\n  End Site\n  { OFFSET 0 -1 0 }\n }\n}\nMOTION\nFrames: 2\nFrame Time: 0.04\n0 0 0 0 0 0 0 0 0\n0 0 0 0 0 0 0 0 0\n"""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "walk.bvh"
            path.write_text(bvh, encoding="utf-8")
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "motion")
        self.assertEqual(result["summary"]["joints"], 2)
        self.assertEqual(result["summary"]["fps"], 25.0)

    def test_blend_header_is_read_without_deserializing_scene(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "scene.blend"
            path.write_bytes(b"BLENDER-v510" + b"ignored")
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "scene")
        self.assertEqual(result["summary"]["blender_version"], "510")
        self.assertEqual(result["summary"]["pointer_size"], "64-bit")

    def test_zstandard_compressed_blend_is_recognized(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "compressed.blend"
            path.write_bytes(b"\x28\xb5\x2f\xfd" + b"compressed-scene")
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "scene")
        self.assertEqual(result["summary"]["compression"], "Zstandard")

    def test_webdataset_tar_reports_grouped_sample_members(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "shard.tar"
            with tarfile.open(path, "w") as archive:
                for name, payload in (("000001.jpg", b"image"), ("000001.json", b"{}"), ("000002.jpg", b"image")):
                    info = tarfile.TarInfo(name)
                    info.size = len(payload)
                    archive.addfile(info, io.BytesIO(payload))
            result = data_probe.inspect(path)
        self.assertEqual(result["summary"]["dataset_family"], "WebDataset-like shard")
        self.assertEqual(result["summary"]["webdataset_sample_groups"], 1)

    def test_zarr_zip_reads_array_metadata_without_loading_chunks(self) -> None:
        metadata = {"shape": [100, 20], "dtype": "<f4", "chunks": [10, 20], "compressor": None}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "depth.zarr.zip"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("depth/.zarray", json.dumps(metadata))
                archive.writestr("depth/0.0", b"not-read")
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "zarr")
        self.assertEqual(result["records"][0]["shape"], [100, 20])

    def test_middlebury_flow_returns_magnitude_heatmap(self) -> None:
        try:
            import numpy as np
        except ImportError:
            self.skipTest("NumPy is optional")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "flow.flo"
            vectors = np.asarray([[[3.0, 4.0], [0.0, 2.0]]], dtype="<f4")
            path.write_bytes(b"PIEH" + struct.pack("<ii", 2, 1) + vectors.tobytes())
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "scientific_image")
        self.assertEqual(result["array_preview"], [[5.0, 2.0]])

    def test_osm_streams_nodes_and_way_geometry(self) -> None:
        osm = """<osm><node id="1" lat="39.9" lon="116.3"/><node id="2" lat="39.91" lon="116.31"/><way id="8"><nd ref="1"/><nd ref="2"/></way></osm>"""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "map.osm"
            path.write_text(osm, encoding="utf-8")
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "spatial")
        self.assertEqual(result["spatial"]["lines"][0], [[116.3, 39.9], [116.31, 39.91]])

    def test_pcap_reports_bounded_packet_timeline(self) -> None:
        global_header = b"\xd4\xc3\xb2\xa1" + struct.pack("<HHiIII", 2, 4, 0, 0, 65535, 1)
        packet = b"abcd"
        packet_header = struct.pack("<IIII", 100, 500000, len(packet), len(packet))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "sensor.pcap"
            path.write_bytes(global_header + packet_header + packet)
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "log")
        self.assertEqual(result["summary"]["sampled_packets"], 1)
        self.assertEqual(result["summary"]["first_timestamp"], 100.5)

    def test_ktx2_header_reports_texture_dimensions(self) -> None:
        header = b"\xabKTX 20\xbb\r\n\x1a\n" + struct.pack("<9I", 37, 1, 1024, 512, 0, 0, 1, 8, 0)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "albedo.ktx2"
            path.write_bytes(header)
            result = data_probe.inspect(path)
        self.assertEqual(result["kind"], "texture")
        self.assertEqual(result["summary"]["width"], 1024)
        self.assertEqual(result["summary"]["levels"], 8)

    def test_media_probe_uses_the_configured_ffprobe_path(self) -> None:
        process = mock.Mock(returncode=0, stdout='{"format": {"duration": "1.5"}, "streams": []}', stderr="")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "clip.mp4"
            path.write_bytes(b"not-decoded")
            with mock.patch("scripts.data_probe.shutil.which", return_value="/tools/ffprobe") as which:
                with mock.patch("scripts.data_probe.subprocess.run", return_value=process) as run:
                    result = data_probe.inspect(path, ffprobe_path="/tools/ffprobe")
        which.assert_called_once_with("/tools/ffprobe")
        self.assertEqual(run.call_args.args[0][0], "/tools/ffprobe")
        self.assertEqual(result["kind"], "media")


if __name__ == "__main__":
    unittest.main()
