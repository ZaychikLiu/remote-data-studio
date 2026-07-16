import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import AnnotationPreview from "./AnnotationPreview";

describe("AnnotationPreview", () => {
  it("converts normalized YOLO center boxes to image coordinates", () => {
    render(
      <AnnotationPreview
        annotation={{
          format: "YOLO",
          coordinate_mode: "normalized_cxcywh",
          image: { file_name: "frame.jpg", width: 640, height: 480 },
          boxes: [{ label: "car", x: 0.5, y: 0.5, width: 0.25, height: 0.5 }],
        }}
        imageUrl="frame.jpg"
      />,
    );
    const overlay = screen.getByRole("img", { name: "YOLO annotation overlay" });
    const box = overlay.querySelector("g rect");
    expect(box).toHaveAttribute("x", "240");
    expect(box).toHaveAttribute("y", "120");
    expect(box).toHaveAttribute("width", "160");
    expect(box).toHaveAttribute("height", "240");
  });

  it("filters a class without resizing the annotation stage", async () => {
    const user = userEvent.setup();
    render(
      <AnnotationPreview
        annotation={{
          format: "COCO",
          coordinate_mode: "absolute_xywh",
          image: { width: 100, height: 100 },
          boxes: [
            { label: "car", x: 1, y: 2, width: 30, height: 40 },
            { label: "person", x: 50, y: 10, width: 20, height: 70 },
          ],
        }}
        imageUrl="frame.jpg"
      />,
    );
    expect(screen.getByText("2 visible boxes")).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: /car/i }));
    expect(screen.getByText("1 visible boxes")).toBeInTheDocument();
  });
});
