import { useMemo, useRef, useState } from "react";
import { Boxes, Eye, EyeOff } from "lucide-react";

export interface AnnotationBox {
  x: number;
  y: number;
  width: number;
  height: number;
  label?: string;
  score?: number;
  frame?: number;
  timestamp?: number;
  track_id?: string | number;
}

export interface AnnotationPolygon {
  label?: string;
  points: number[][];
}

export interface AnnotationKeypoints {
  label?: string;
  points: number[][];
}

export interface AnnotationBox3D {
  label?: string;
  corners?: number[][];
  [key: string]: unknown;
}

export interface AnnotationData {
  format: string;
  coordinate_mode: "absolute_xywh" | "normalized_xywh" | "normalized_cxcywh" | string;
  image?: {
    file_name?: string;
    width?: number;
    height?: number;
  };
  boxes?: AnnotationBox[];
  polygons?: AnnotationPolygon[];
  keypoints?: AnnotationKeypoints[];
  boxes_3d?: AnnotationBox3D[];
}

interface Props {
  annotation: AnnotationData;
  imageUrl?: string;
  videoUrl?: string;
  fps?: number;
}

function colorFor(label: string): string {
  let hash = 0;
  for (const character of label) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  const palette = ["#e34f4f", "#167aa6", "#2f9b69", "#cc7a18", "#8a5fc7", "#c64183", "#168f92", "#7b8744"];
  return palette[hash % palette.length];
}

function normalizedBox(box: AnnotationBox, mode: string, width: number, height: number): AnnotationBox {
  if (mode === "normalized_cxcywh") {
    return {
      ...box,
      x: (box.x - box.width / 2) * width,
      y: (box.y - box.height / 2) * height,
      width: box.width * width,
      height: box.height * height,
    };
  }
  if (mode === "normalized_xywh") {
    return { ...box, x: box.x * width, y: box.y * height, width: box.width * width, height: box.height * height };
  }
  return box;
}

function scoreLabel(box: AnnotationBox): string {
  const label = box.label || "object";
  return typeof box.score === "number" ? `${label} ${(box.score * 100).toFixed(0)}%` : label;
}

function annotationPoint(point: number[], mode: string, width: number, height: number): number[] {
  return mode.startsWith("normalized") ? [point[0] * width, point[1] * height, ...point.slice(2)] : point;
}

export default function AnnotationPreview({ annotation, imageUrl, videoUrl, fps = 30 }: Props) {
  const [intrinsic, setIntrinsic] = useState({ width: annotation.image?.width || 0, height: annotation.image?.height || 0 });
  const [hiddenLabels, setHiddenLabels] = useState<Set<string>>(new Set());
  const [currentTime, setCurrentTime] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const labels = useMemo(() => Array.from(new Set((annotation.boxes || []).map((box) => box.label || "object"))).sort(), [annotation.boxes]);
  const width = annotation.image?.width || intrinsic.width || 1;
  const height = annotation.image?.height || intrinsic.height || 1;
  const currentFrame = Math.round(currentTime * fps);
  const hasTimedBoxes = (annotation.boxes || []).some((box) => box.frame !== undefined || box.timestamp !== undefined);
  const boxes = (annotation.boxes || []).filter((box) => {
    if (hiddenLabels.has(box.label || "object")) return false;
    if (!videoUrl || !hasTimedBoxes) return true;
    if (typeof box.timestamp === "number") return Math.abs(box.timestamp - currentTime) <= Math.max(1 / fps, 0.04);
    return typeof box.frame !== "number" || Math.abs(box.frame - currentFrame) <= 0;
  }).map((box) => normalizedBox(box, annotation.coordinate_mode, width, height));

  function toggleLabel(label: string) {
    setHiddenLabels((current) => {
      const next = new Set(current);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  }

  if (!imageUrl && !videoUrl) {
    return (
      <div className="annotation-missing">
        <Boxes aria-hidden="true" size={30} />
        <strong>{annotation.format} annotation detected</strong>
        <span>No referenced image was found beside this annotation file.</span>
      </div>
    );
  }

  const strokeWidth = Math.max(width, height) / 480;
  return (
    <div className="annotation-preview">
      {labels.length > 0 && (
        <div className="annotation-toolbar" aria-label="Annotation class filters" role="toolbar">
          {labels.slice(0, 24).map((label) => {
            const visible = !hiddenLabels.has(label);
            return (
              <label key={label} style={{ "--label-color": colorFor(label) } as React.CSSProperties}>
                <input checked={visible} onChange={() => toggleLabel(label)} type="checkbox" />
                {visible ? <Eye aria-hidden="true" size={13} /> : <EyeOff aria-hidden="true" size={13} />}
                <span>{label}</span>
              </label>
            );
          })}
        </div>
      )}
      <div className="annotation-canvas" style={{ aspectRatio: `${width} / ${height}` }}>
        {imageUrl && (
          <img
            alt={annotation.image?.file_name || "Annotated dataset sample"}
            onLoad={(event) => setIntrinsic({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
            src={imageUrl}
          />
        )}
        {videoUrl && (
          <video
            controls
            onLoadedMetadata={(event) => setIntrinsic({ width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight })}
            onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
            preload="metadata"
            ref={videoRef}
            src={videoUrl}
          />
        )}
        <svg aria-label={`${annotation.format} annotation overlay`} preserveAspectRatio="xMidYMid meet" role="img" viewBox={`0 0 ${width} ${height}`}>
          {(annotation.polygons || []).filter((item) => !hiddenLabels.has(item.label || "object")).map((polygon, index) => (
            <polygon
              fill={`${colorFor(polygon.label || "object")}33`}
              key={`polygon-${index}`}
              points={polygon.points.map((point) => annotationPoint(point, annotation.coordinate_mode, width, height).slice(0, 2).join(",")).join(" ")}
              stroke={colorFor(polygon.label || "object")}
              strokeWidth={strokeWidth}
            />
          ))}
          {boxes.map((box, index) => {
            const label = box.label || "object";
            const color = colorFor(label);
            const text = scoreLabel(box);
            const labelHeight = Math.max(height / 28, 16);
            const labelWidth = Math.min(Math.max(text.length * labelHeight * 0.52, labelHeight * 2.5), width - Math.max(box.x, 0));
            return (
              <g key={`${box.track_id ?? index}-${box.frame ?? "static"}`}>
                <rect fill="transparent" height={Math.max(box.height, 0)} stroke={color} strokeWidth={strokeWidth * 1.5} width={Math.max(box.width, 0)} x={box.x} y={box.y} />
                <rect fill={color} height={labelHeight} width={labelWidth} x={box.x} y={Math.max(0, box.y - labelHeight)} />
                <text fill="#ffffff" fontSize={labelHeight * 0.62} x={box.x + labelHeight * 0.22} y={Math.max(labelHeight * 0.72, box.y - labelHeight * 0.28)}>{text}</text>
              </g>
            );
          })}
          {(annotation.keypoints || []).filter((item) => !hiddenLabels.has(item.label || "object")).flatMap((group, groupIndex) => group.points.map((point, pointIndex) => {
            const projected = annotationPoint(point, annotation.coordinate_mode, width, height);
            return (
            <circle
              cx={projected[0]}
              cy={projected[1]}
              fill={colorFor(group.label || "object")}
              key={`keypoint-${groupIndex}-${pointIndex}`}
              opacity={projected[2] === 0 ? 0.25 : 1}
              r={strokeWidth * 2.2}
            />
            );
          }))}
        </svg>
      </div>
      <div className="annotation-status">
        <span>{annotation.format}</span>
        <span>{boxes.length} visible boxes</span>
        {videoUrl && <span>frame {currentFrame}</span>}
      </div>
    </div>
  );
}
