import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { annotationForPayload, ViewerContent, type ViewerPayload } from "./ViewerApp";

describe("ViewerContent", () => {
  it("renders a table sample with file metadata", () => {
    const payload: ViewerPayload = {
      uri: "file:///tmp/metrics.csv",
      name: "metrics.csv",
      scheme: "file",
      kind: "table",
      bytes: 1200,
      probe: {
        summary: { sampled_rows: 3 },
        columns: ["step", "loss"],
        records: [
          { step: 0, loss: 2.2 },
          { step: 1, loss: 1.4 },
          { step: 2, loss: 0.8 },
        ],
      },
    };
    render(<ViewerContent payload={payload} />);
    expect(screen.getByRole("heading", { name: "metrics.csv" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /loss 数值趋势/ })).toBeInTheDocument();
    expect(screen.getByText(/Table · 1\.20 KB · Local/)).toBeInTheDocument();
  });

  it("renders NumPy samples as an accessible heatmap", () => {
    const payload: ViewerPayload = {
      uri: "file:///tmp/features.npy",
      name: "features.npy",
      kind: "numpy",
      probe: {
        summary: { shape: [2, 3], dtype: "float32" },
        records: [{ shape: [2, 3], dtype: "float32" }],
        array_preview: [[-1, 0, 1], [0.25, 0.5, 0.75]],
      },
    };
    render(<ViewerContent payload={payload} />);
    expect(screen.getByRole("img", { name: /Array heatmap, 2 rows by 3 columns/ })).toBeInTheDocument();
    expect(screen.getByText("2 × 3 sampled slice")).toBeInTheDocument();
  });

  it("keeps KITTI labels in the point-cloud renderer", () => {
    const annotation = {
      format: "KITTI labels",
      coordinate_mode: "absolute_xywh" as const,
      boxes: [],
      boxes_3d: [{ label: "car", corners: Array.from({ length: 8 }, () => [0, 0, 0]) }],
    };
    const payload: ViewerPayload = {
      uri: "file:///tmp/000001.bin",
      name: "000001.bin",
      kind: "pointcloud",
      probe: { point_preview: [[0, 0, 0, 0.5]] },
      companion: {
        uri: "file:///tmp/000001.txt",
        name: "000001.txt",
        probe: { kind: "annotation", annotation },
      },
    };

    expect(annotationForPayload(payload)).toBeUndefined();
    expect(payload.companion?.probe.annotation?.boxes_3d).toHaveLength(1);
  });
});
