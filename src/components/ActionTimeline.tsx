import { useMemo } from "react";

interface Props {
  records: unknown[];
}

interface Channel {
  key: string;
  values: Array<number | null>;
  maxMagnitude: number;
}

function flattenNumeric(value: unknown, prefix = "", result: Record<string, number> = {}, depth = 0): Record<string, number> {
  if (depth > 4 || value === null || typeof value !== "object") return result;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const next = prefix ? `${prefix}.${key}` : key;
    if (typeof child === "number" && Number.isFinite(child)) result[next] = child;
    else if (typeof child === "boolean") result[next] = child ? 1 : 0;
    else if (child && typeof child === "object" && !Array.isArray(child)) flattenNumeric(child, next, result, depth + 1);
  }
  return result;
}

function buildChannels(records: unknown[]): Channel[] {
  const frames = records.slice(0, 160).map((record) => {
    const row = record && typeof record === "object" ? record as Record<string, unknown> : {};
    const action = row.action ?? row.actions ?? row.control ?? row.controls ?? row;
    return flattenNumeric(action);
  });
  const ignored = /(^|\.)(step|frame|index|time|timestamp|reward|done)$/i;
  const keys = Array.from(new Set(frames.flatMap((frame) => Object.keys(frame))))
    .filter((key) => !ignored.test(key))
    .filter((key) => frames.reduce((count, frame) => count + (Number.isFinite(frame[key]) ? 1 : 0), 0) >= 2)
    .slice(0, 10);
  return keys.map((key) => {
    const values = frames.map((frame) => Number.isFinite(frame[key]) ? frame[key] : null);
    return {
      key,
      values,
      maxMagnitude: Math.max(...values.map((value) => Math.abs(value || 0)), 1),
    };
  });
}

export default function ActionTimeline({ records }: Props) {
  const channels = useMemo(() => buildChannels(records), [records]);
  if (channels.length === 0) return null;

  return (
    <section className="action-timeline" aria-labelledby="action-timeline-title">
      <div className="preview-section-heading">
        <strong id="action-timeline-title">动作轨迹</strong>
        <span>{channels[0]?.values.length || 0} steps</span>
      </div>
      <div className="timeline-grid">
        {channels.map((channel) => (
          <div className="timeline-row" key={channel.key}>
            <span title={channel.key}>{channel.key.replace(/^action\./, "")}</span>
            <div className="timeline-cells">
              {channel.values.map((value, index) => {
                const strength = value === null ? 0 : Math.min(Math.abs(value) / channel.maxMagnitude, 1);
                const direction = (value || 0) < 0 ? "negative" : "positive";
                const alpha = (0.12 + strength * 0.88).toFixed(3);
                return (
                  <i
                    className={direction}
                    key={index}
                    style={{ backgroundColor: direction === "negative" ? `rgba(195, 74, 66, ${alpha})` : `rgba(43, 138, 97, ${alpha})` }}
                    title={`step ${index}: ${value ?? "-"}`}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
