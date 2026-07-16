import { useMemo } from "react";

export interface SpatialData {
  points?: number[][];
  lines?: number[][][];
  polygons?: number[][][];
}

function validCoordinate(point: number[]): boolean {
  return point.length >= 2 && Number.isFinite(point[0]) && Number.isFinite(point[1]);
}

export default function SpatialPreview({ spatial }: { spatial: SpatialData }) {
  const geometry = useMemo(() => {
    const all = [
      ...(spatial.points || []),
      ...(spatial.lines || []).flat(),
      ...(spatial.polygons || []).flat(),
    ].filter(validCoordinate);
    if (!all.length) return null;
    const minX = Math.min(...all.map((point) => point[0]));
    const maxX = Math.max(...all.map((point) => point[0]));
    const minY = Math.min(...all.map((point) => point[1]));
    const maxY = Math.max(...all.map((point) => point[1]));
    const paddingX = Math.max((maxX - minX) * 0.06, 1e-6);
    const paddingY = Math.max((maxY - minY) * 0.06, 1e-6);
    const project = (point: number[]) => [
      1000 * (point[0] - minX + paddingX) / (maxX - minX + paddingX * 2),
      620 * (maxY - point[1] + paddingY) / (maxY - minY + paddingY * 2),
    ];
    return { minX, maxX, minY, maxY, project };
  }, [spatial]);

  if (!geometry) return <div className="empty-state">No spatial coordinates were returned.</div>;
  return (
    <figure className="spatial-preview">
      <svg aria-label="Spatial geometry preview" preserveAspectRatio="xMidYMid meet" role="img" viewBox="0 0 1000 620">
        <rect fill="var(--vscode-editor-background, #f5f7f8)" height="620" width="1000" />
        <g className="spatial-grid">
          {Array.from({ length: 11 }, (_, index) => <line key={`v-${index}`} x1={index * 100} x2={index * 100} y1="0" y2="620" />)}
          {Array.from({ length: 7 }, (_, index) => <line key={`h-${index}`} x1="0" x2="1000" y1={index * 103.33} y2={index * 103.33} />)}
        </g>
        {(spatial.polygons || []).map((ring, index) => (
          <polygon className="spatial-polygon" key={`polygon-${index}`} points={ring.filter(validCoordinate).map((point) => geometry.project(point).join(",")).join(" ")} />
        ))}
        {(spatial.lines || []).map((line, index) => (
          <polyline className="spatial-line" key={`line-${index}`} points={line.filter(validCoordinate).map((point) => geometry.project(point).join(",")).join(" ")} />
        ))}
        {(spatial.points || []).filter(validCoordinate).map((point, index) => {
          const [x, y] = geometry.project(point);
          return <circle className="spatial-point" cx={x} cy={y} key={`point-${index}`} r="5" />;
        })}
      </svg>
      <figcaption>
        <span>x {geometry.minX.toPrecision(6)} to {geometry.maxX.toPrecision(6)}</span>
        <span>y {geometry.minY.toPrecision(6)} to {geometry.maxY.toPrecision(6)}</span>
      </figcaption>
    </figure>
  );
}
