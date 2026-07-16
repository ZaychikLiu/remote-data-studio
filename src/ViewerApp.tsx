import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Box,
  Braces,
  Database,
  FileCode2,
  FileType2,
  LoaderCircle,
  RefreshCw,
  Volume2,
} from "lucide-react";
import ActionTimeline from "./components/ActionTimeline";
import AnnotationPreview, { type AnnotationData } from "./components/AnnotationPreview";
import SpatialPreview, { type SpatialData } from "./components/SpatialPreview";
import TablePreview from "./components/TablePreview";
import { compactValue, formatBytes } from "./lib/format";

const ModelPreview = lazy(() => import("./components/ModelPreview"));

export interface ProbeResult {
  path?: string;
  name?: string;
  extension?: string;
  bytes?: number;
  modified_at?: string;
  kind?: string;
  summary?: Record<string, unknown>;
  suggested_visualizations?: string[];
  warnings?: string[];
  columns?: string[];
  records?: unknown[];
  json?: unknown;
  text?: string;
  array_preview?: number[][];
  image_preview?: string;
  point_preview?: number[][];
  annotation?: AnnotationData;
  spatial?: SpatialData;
}

export interface ViewerPayload {
  uri: string;
  path?: string;
  name: string;
  previewName?: string;
  scheme?: string;
  kind?: string;
  bytes?: number;
  mediaUrl?: string;
  annotationMediaUrl?: string;
  annotationMediaName?: string;
  probe?: ProbeResult;
  companion?: {
    uri: string;
    name: string;
    probe: ProbeResult;
  };
  error?: string;
}

interface VsCodeApi {
  postMessage(message: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

const vscodeApi = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : null;

const browserDemo: ViewerPayload = {
  uri: "file:///demo/metrics.csv",
  path: "/demo/metrics.csv",
  name: "metrics.csv",
  scheme: "file",
  kind: "table",
  bytes: 2840,
  probe: {
    kind: "table",
    columns: ["step", "loss", "accuracy"],
    records: [
      { step: 0, loss: 2.42, accuracy: 0.28 },
      { step: 100, loss: 1.84, accuracy: 0.46 },
      { step: 200, loss: 1.31, accuracy: 0.61 },
      { step: 300, loss: 0.92, accuracy: 0.72 },
      { step: 400, loss: 0.68, accuracy: 0.81 },
    ],
    summary: { columns: 3, sampled_rows: 5, delimiter: "," },
    warnings: [],
  },
};

const browserNumpyDemo: ViewerPayload = {
  uri: "file:///demo/features.npy",
  path: "/demo/features.npy",
  name: "features.npy",
  scheme: "file",
  kind: "numpy",
  bytes: 1280,
  probe: {
    kind: "numpy",
    columns: ["shape", "dtype", "dimensions"],
    records: [{ shape: [6, 8], dtype: "float32", dimensions: 2 }],
    array_preview: Array.from({ length: 6 }, (_, row) => (
      Array.from({ length: 8 }, (_, column) => Number((Math.sin(row * 0.8) * Math.cos(column * 0.55)).toFixed(4)))
    )),
    summary: { shape: [6, 8], dtype: "float32", dimensions: 2, min: -0.9422, max: 0.9996 },
    warnings: [],
  },
};

const browser3dDemo: ViewerPayload = {
  uri: "file:///demo/cube.obj",
  path: "/demo/cube.obj",
  name: "cube.obj",
  scheme: "file",
  kind: "3d",
  bytes: 380,
  mediaUrl: "/examples/sample-data/cube.obj",
  probe: {
    kind: "3d",
    summary: { vertices: 8, faces: 12 },
    warnings: [],
  },
};

const browserAnnotationDemo: ViewerPayload = {
  uri: "file:///demo/instances.json",
  path: "/demo/instances.json",
  name: "instances.json",
  scheme: "file",
  kind: "annotation",
  bytes: 8412,
  annotationMediaUrl: "/docs/screenshot.jpg",
  annotationMediaName: "screenshot.jpg",
  probe: {
    kind: "annotation",
    summary: { format: "COCO", boxes: 3, polygons: 1, image: "screenshot.jpg" },
    warnings: [],
    annotation: {
      format: "COCO",
      coordinate_mode: "absolute_xywh",
      image: { file_name: "screenshot.jpg", width: 1280, height: 720 },
      boxes: [
        { label: "chart", x: 20, y: 170, width: 1240, height: 160, score: 0.98 },
        { label: "table", x: 18, y: 336, width: 1244, height: 346, score: 0.97 },
        { label: "toolbar", x: 1100, y: 18, width: 140, height: 42, score: 0.91 },
      ],
      polygons: [{ label: "region", points: [[30, 348], [560, 348], [560, 670], [30, 670]] }],
    },
    columns: ["label", "x", "y", "width", "height"],
    records: [
      { label: "chart", x: 20, y: 170, width: 1240, height: 160 },
      { label: "table", x: 18, y: 336, width: 1244, height: 346 },
    ],
  },
};

const browserPointCloudDemo: ViewerPayload = {
  uri: "file:///demo/000001.bin",
  path: "/demo/000001.bin",
  name: "000001.bin",
  scheme: "file",
  kind: "pointcloud",
  bytes: 128000,
  probe: {
    kind: "pointcloud",
    summary: { format: "KITTI float32 XYZI", points: 8000, sampled_points: 1800 },
    warnings: [],
    point_preview: Array.from({ length: 1800 }, (_, index) => {
      const angle = index * 0.071;
      const radius = 3 + (index % 90) * 0.055;
      return [Math.cos(angle) * radius, Math.sin(angle) * radius, Math.sin(index * 0.13) * 0.65, (index % 100) / 100];
    }),
  },
  companion: {
    uri: "file:///demo/000001.txt",
    name: "000001.txt",
    probe: {
      kind: "annotation",
      summary: { format: "KITTI labels", boxes_3d: 1, calibration: "Velodyne" },
      warnings: [],
      annotation: {
        format: "KITTI labels",
        coordinate_mode: "absolute_xywh",
        boxes: [],
        boxes_3d: [{
          label: "vehicle",
          corners: [[-1.8, -0.9, -0.8], [1.8, -0.9, -0.8], [1.8, 0.9, -0.8], [-1.8, 0.9, -0.8], [-1.8, -0.9, 0.8], [1.8, -0.9, 0.8], [1.8, 0.9, 0.8], [-1.8, 0.9, 0.8]],
        }],
      },
    },
  },
};

const browserSpatialDemo: ViewerPayload = {
  uri: "file:///demo/route.geojson",
  path: "/demo/route.geojson",
  name: "route.geojson",
  scheme: "file",
  kind: "spatial",
  bytes: 4210,
  probe: {
    kind: "spatial",
    summary: { format: "GeoJSON", features: 3, lines: 2, polygons: 1 },
    warnings: [],
    spatial: {
      points: [[116.39, 39.91], [116.42, 39.9]],
      lines: [[[116.35, 39.88], [116.37, 39.9], [116.4, 39.915], [116.44, 39.89]]],
      polygons: [[[116.365, 39.875], [116.405, 39.875], [116.41, 39.895], [116.37, 39.9], [116.365, 39.875]]],
    },
  },
};

function browserPayload(): ViewerPayload {
  const demo = new URLSearchParams(window.location.search).get("demo");
  if (demo === "annotation") return browserAnnotationDemo;
  if (demo === "3d") return browser3dDemo;
  if (demo === "numpy") return browserNumpyDemo;
  if (demo === "pointcloud") return browserPointCloudDemo;
  if (demo === "spatial") return browserSpatialDemo;
  return browserDemo;
}

function kindLabel(payload: ViewerPayload): string {
  const labels: Record<string, string> = {
    "3d": "3D",
    annotation: "Annotation",
    archive: "Archive",
    audio: "Audio",
    database: "Database",
    hdf5: "HDF5",
    json: "JSON",
    metadata: "Metadata",
    numpy: "NumPy",
    image: "Image",
    pointcloud: "Point Cloud",
    "scientific-image": "Scientific Image",
    spatial: "Spatial",
    table: "Table",
    video: "Video",
  };
  return labels[payload.kind || ""] || payload.probe?.kind || "Data";
}

function KindIcon({ kind }: { kind?: string }) {
  if (["3d", "pointcloud"].includes(kind || "")) return <Box aria-hidden="true" size={17} />;
  if (kind === "audio") return <Volume2 aria-hidden="true" size={17} />;
  if (["database", "hdf5", "numpy", "table"].includes(kind || "")) return <Database aria-hidden="true" size={17} />;
  if (kind === "json") return <Braces aria-hidden="true" size={17} />;
  return <FileType2 aria-hidden="true" size={17} />;
}

function Summary({ probe }: { probe?: ProbeResult }) {
  const entries = Object.entries(probe?.summary || {}).slice(0, 12);
  if (entries.length === 0) return null;
  return (
    <dl className="summary-strip">
      {entries.map(([key, value]) => (
        <div key={key}>
          <dt>{key.replaceAll("_", " ")}</dt>
          <dd title={compactValue(value)}>{compactValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function ArrayHeatmap({ values }: { values: number[][] }) {
  const shape = [values.length, Math.max(0, ...values.map((row) => row.length))];
  const numeric = values.flat().filter(Number.isFinite);
  const minimum = numeric.length ? Math.min(...numeric) : 0;
  const maximum = numeric.length ? Math.max(...numeric) : 0;
  const magnitude = Math.max(Math.abs(minimum), Math.abs(maximum), Number.EPSILON);

  return (
    <figure className="array-heatmap">
      <figcaption>
        <strong>{shape[0]} × {shape[1]} sampled slice</strong>
        <span>{minimum.toPrecision(4)} to {maximum.toPrecision(4)}</span>
      </figcaption>
      <div
        aria-label={`Array heatmap, ${shape[0]} rows by ${shape[1]} columns, values ${minimum} to ${maximum}`}
        className="heatmap-grid"
        role="img"
        style={{
          gridTemplateColumns: `repeat(${Math.max(shape[1], 1)}, minmax(5px, 1fr))`,
          width: `min(100%, ${Math.min(Math.max(shape[1], 1) * 28, 920)}px)`,
        }}
      >
        {values.flatMap((row, rowIndex) => row.map((value, columnIndex) => {
          const strength = Math.min(Math.abs(value) / magnitude, 1);
          const alpha = 0.12 + strength * 0.88;
          const backgroundColor = value < 0
            ? `rgba(214, 93, 75, ${alpha.toFixed(3)})`
            : `rgba(22, 122, 166, ${alpha.toFixed(3)})`;
          return <i key={`${rowIndex}:${columnIndex}`} style={{ backgroundColor }} title={`[${rowIndex}, ${columnIndex}] ${value}`} />;
        }))}
      </div>
    </figure>
  );
}

function JsonPreview({ value }: { value: unknown }) {
  return <pre className="structured-preview">{JSON.stringify(value, null, 2)}</pre>;
}

function RecordsView({ probe }: { probe?: ProbeResult }) {
  if (probe?.records) return <TablePreview columns={probe.columns} records={probe.records} />;
  if (probe?.json !== undefined) return <JsonPreview value={probe.json} />;
  if (probe?.text) return <pre className="structured-preview">{probe.text}</pre>;
  return <div className="empty-state">No sample data was returned.</div>;
}

export function annotationForPayload(payload: ViewerPayload) {
  if (payload.kind === "annotation") return payload.probe?.annotation;
  if (payload.kind === "image" || payload.kind === "video") return payload.companion?.probe.annotation;
  return undefined;
}

function MainVisualization({ payload }: { payload: ViewerPayload }) {
  const { kind, mediaUrl, name, previewName, probe } = payload;
  const annotation = annotationForPayload(payload);

  if (annotation) {
    const frameRate = Number(probe?.summary?.frame_rate) || 30;
    return (
      <div className="data-stack">
        <AnnotationPreview
          annotation={annotation}
          fps={frameRate}
          imageUrl={kind === "video" ? undefined : payload.annotationMediaUrl || (kind === "image" ? mediaUrl : undefined)}
          videoUrl={kind === "video" ? mediaUrl : undefined}
        />
        {kind === "annotation" && <RecordsView probe={probe} />}
      </div>
    );
  }

  if (kind === "video" && mediaUrl) {
    const actions = payload.companion?.probe.records || [];
    return (
      <div className="media-layout">
        <video className="media-player video-player" controls preload="metadata" src={mediaUrl} />
        {actions.length > 0 && (
          <div className="companion-panel">
            <button
              className="companion-link"
              onClick={() => vscodeApi?.postMessage({ type: "openCompanion", uri: payload.companion?.uri })}
              type="button"
            >
              <Braces aria-hidden="true" size={14} />
              {payload.companion?.name}
            </button>
            <ActionTimeline records={actions} />
          </div>
        )}
      </div>
    );
  }
  if (kind === "audio" && mediaUrl) {
    return (
      <div className="audio-stage">
        <Volume2 aria-hidden="true" size={38} strokeWidth={1.4} />
        <audio className="media-player" controls preload="metadata" src={mediaUrl} />
      </div>
    );
  }
  if (kind === "image" && (probe?.image_preview || mediaUrl)) {
    return (
      <div className="image-stage">
        <img alt={name} src={probe?.image_preview || mediaUrl} />
      </div>
    );
  }
  if (kind === "3d" && mediaUrl) {
    return (
      <Suspense fallback={<div className="loading-state">Loading 3D renderer</div>}>
        <ModelPreview name={previewName || name} url={mediaUrl} />
      </Suspense>
    );
  }
  if (kind === "pointcloud" && probe?.point_preview?.length) {
    return (
      <Suspense fallback={<div className="loading-state">Loading point-cloud renderer</div>}>
        <ModelPreview name={name} points={probe.point_preview} boxes3d={payload.companion?.probe.annotation?.boxes_3d} />
      </Suspense>
    );
  }
  if (["numpy", "scientific-image"].includes(kind || "") && probe?.array_preview?.length) {
    return (
      <div className="data-stack">
        <ArrayHeatmap values={probe.array_preview} />
        <RecordsView probe={probe} />
      </div>
    );
  }
  if (kind === "spatial" && probe?.spatial) return <SpatialPreview spatial={probe.spatial} />;
  if (kind === "json" && probe?.kind === "json") return <JsonPreview value={probe.json} />;
  return <RecordsView probe={probe} />;
}

export function ViewerContent({ payload }: { payload: ViewerPayload }) {
  const warnings = payload.probe?.warnings || [];
  const subtitle = useMemo(() => [
    kindLabel(payload),
    formatBytes(payload.bytes ?? payload.probe?.bytes),
    payload.scheme === "vscode-remote" ? "Remote SSH" : payload.scheme === "file" ? "Local" : payload.scheme,
  ].filter(Boolean).join(" · "), [payload]);

  return (
    <main className="viewer-shell">
      <header className="viewer-header">
        <div className="file-identity">
          <span className="kind-icon"><KindIcon kind={payload.kind} /></span>
          <div>
            <h1 title={payload.path}>{payload.name}</h1>
            <p>{subtitle}</p>
          </div>
        </div>
        <div className="viewer-actions" role="toolbar" aria-label="Visualizer actions">
          <button onClick={() => vscodeApi?.postMessage({ type: "refresh" })} title="Refresh visualization" type="button">
            <RefreshCw aria-hidden="true" size={16} />
          </button>
          <button onClick={() => vscodeApi?.postMessage({ type: "openDefault" })} title="Open with default editor" type="button">
            <FileCode2 aria-hidden="true" size={16} />
          </button>
        </div>
      </header>

      {payload.error ? (
        <section className="error-state"><AlertTriangle aria-hidden="true" size={18} />{payload.error}</section>
      ) : (
        <>
          <Summary probe={payload.probe} />
          {warnings.length > 0 && (
            <section className="warning-band">
              <AlertTriangle aria-hidden="true" size={16} />
              <div>{warnings.map((warning) => <p key={warning}>{warning}</p>)}</div>
            </section>
          )}
          <section className={`visualization-stage visualization-${payload.kind || "data"}`}>
            <MainVisualization payload={payload} />
          </section>
        </>
      )}
    </main>
  );
}

export default function ViewerApp() {
  const [payload, setPayload] = useState<ViewerPayload | null>(vscodeApi ? null : browserPayload());
  const [loadingName, setLoadingName] = useState("");

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.data?.type === "loading") {
        setLoadingName(event.data.name || "data");
        setPayload(null);
      }
      if (event.data?.type === "data") {
        setPayload(event.data.payload);
        setLoadingName("");
      }
    };
    window.addEventListener("message", receive);
    vscodeApi?.postMessage({ type: "ready" });
    return () => window.removeEventListener("message", receive);
  }, []);

  if (!payload) {
    return (
      <div className="loading-state" role="status">
        <LoaderCircle aria-hidden="true" className="loading-spinner" size={20} />
        Loading {loadingName || "visualization"}
      </div>
    );
  }
  return <ViewerContent payload={payload} />;
}
