import json
import struct
import tempfile
import unittest
from pathlib import Path

from scripts import data_probe


class DataProbeTest(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
