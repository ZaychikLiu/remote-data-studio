import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import TablePreview from "./TablePreview";

describe("TablePreview", () => {
  it("renders nested records and a numeric chart", () => {
    render(
      <TablePreview
        records={[
          { step: 0, action: { forward: 0 } },
          { step: 1, action: { forward: 1 } },
          { step: 2, action: { forward: 0.5 } },
        ]}
      />,
    );
    expect(screen.getByRole("img", { name: /action\.forward 数值趋势/ })).toBeInTheDocument();
    expect(screen.getByText("0.5")).toBeInTheDocument();
  });

  it("charts numeric CSV strings and prefers a metric over the step column", () => {
    render(
      <TablePreview
        columns={["step", "loss"]}
        records={[
          { step: "0", loss: "2.4" },
          { step: "1", loss: "1.6" },
          { step: "2", loss: "0.9" },
        ]}
      />,
    );
    expect(screen.getByRole("img", { name: /loss 数值趋势/ })).toBeInTheDocument();
  });
});
