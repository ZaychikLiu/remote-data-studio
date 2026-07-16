import { useMemo } from "react";
import { compactValue } from "../lib/format";

interface Props {
  columns?: string[];
  records: unknown[];
}

function flatten(value: unknown, prefix = "", output: Record<string, unknown> = {}, depth = 0): Record<string, unknown> {
  if (depth > 2 || value === null || typeof value !== "object" || Array.isArray(value)) {
    if (prefix) output[prefix] = value;
    return output;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const next = prefix ? `${prefix}.${key}` : key;
    if (child !== null && typeof child === "object" && !Array.isArray(child) && depth < 2) {
      flatten(child, next, output, depth + 1);
    } else {
      output[next] = child;
    }
  }
  return output;
}

function numericSeries(rows: Record<string, unknown>[], keys: string[]) {
  const axisLike = /(^|\.)(step|index|frame|id)$/i;
  const orderedKeys = [
    ...keys.filter((key) => !axisLike.test(key)),
    ...keys.filter((key) => axisLike.test(key)),
  ];
  for (const key of orderedKeys) {
    const points = rows
      .map((row, index) => {
        const raw = row[key];
        const value = typeof raw === "number"
          ? raw
          : typeof raw === "string" && raw.trim() !== ""
            ? Number(raw)
            : Number.NaN;
        return { index, value };
      })
      .filter((point) => Number.isFinite(point.value));
    if (points.length >= 3) return { key, points };
  }
  return null;
}

export default function TablePreview({ columns = [], records }: Props) {
  const rows = useMemo(
    () => records.slice(0, 200).map((record) => flatten(record)),
    [records],
  );
  const keys = useMemo(() => {
    const available = Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
    const preferred = columns.filter((column) => available.includes(column));
    return [...preferred, ...available.filter((column) => !preferred.includes(column))].slice(0, 16);
  }, [columns, rows]);
  const series = useMemo(() => numericSeries(rows, keys), [keys, rows]);

  let line = "";
  let minimum = 0;
  let maximum = 0;
  if (series) {
    minimum = Math.min(...series.points.map((point) => point.value));
    maximum = Math.max(...series.points.map((point) => point.value));
    const span = maximum - minimum || 1;
    line = series.points.map((point, index) => {
      const x = (point.index / Math.max(rows.length - 1, 1)) * 344 + 8;
      const y = 100 - ((point.value - minimum) / span) * 82 + 8;
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
    }).join(" ");
  }

  return (
    <div className="table-preview">
      {series && (
        <figure className="mini-line-chart">
          <figcaption>
            <strong>{series.key}</strong>
            <span>{minimum.toPrecision(4)} – {maximum.toPrecision(4)}</span>
          </figcaption>
          <svg aria-label={`${series.key} 数值趋势`} preserveAspectRatio="none" role="img" viewBox="0 0 360 116">
            <line className="chart-grid-line" x1="8" x2="352" y1="16" y2="16" />
            <line className="chart-grid-line" x1="8" x2="352" y1="58" y2="58" />
            <line className="chart-grid-line" x1="8" x2="352" y1="100" y2="100" />
            <path className="chart-line" d={line} fill="none" />
          </svg>
        </figure>
      )}
      <div className="sample-table-wrap">
        <table className="sample-table">
          <thead>
            <tr>
              <th>#</th>
              {keys.map((key) => <th key={key} title={key}>{key}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                <td>{index + 1}</td>
                {keys.map((key) => <td key={key} title={compactValue(row[key])}>{compactValue(row[key])}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <div className="preview-empty">无可显示样本</div>}
      </div>
    </div>
  );
}
