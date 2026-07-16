import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import {
  Box,
  ExternalLink,
  FileSearch,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import { inspect, preparePreview } from "../lib/api";
import { compactValue, extensionOf, formatBytes, formatDate } from "../lib/format";
import { canPrepareBinaryPreview } from "../lib/view-state";
import type { InspectResponse, PreviewResponse, RemoteEntry } from "../types";
import ActionTimeline from "./ActionTimeline";
import EntryIcon from "./EntryIcon";
import TablePreview from "./TablePreview";

const ModelPreview = lazy(() => import("./ModelPreview"));

interface Props {
  entry: RemoteEntry | null;
  profileId: string;
  onOpenFolder: (path: string) => void;
  onSelectRelated?: (path: string) => void;
}

function Summary({ values }: { values?: Record<string, unknown> }) {
  if (!values || Object.keys(values).length === 0) return null;
  return (
    <dl className="inspect-summary">
      {Object.entries(values).map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd title={compactValue(value)}>{compactValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function PreviewPanel({ entry, profileId, onOpenFolder, onSelectRelated }: Props) {
  const [inspection, setInspection] = useState<InspectResponse | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [companion, setCompanion] = useState<InspectResponse | null>(null);
  const [loadingInspection, setLoadingInspection] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  useEffect(() => {
    setInspection(null);
    setPreview(null);
    setCompanion(null);
    setError(null);
    setPreviewError(null);
    if (!entry || entry.kind === "directory") return undefined;
    const controller = new AbortController();
    setLoadingInspection(true);
    inspect(profileId, entry.path, controller.signal)
      .then(setInspection)
      .catch((requestError) => {
        if (!controller.signal.aborted) setError(requestError instanceof Error ? requestError.message : String(requestError));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingInspection(false);
      });
    return () => controller.abort();
  }, [entry, profileId]);

  useEffect(() => {
    if (!entry || !canPrepareBinaryPreview(entry.name)) return undefined;
    const controller = new AbortController();
    setLoadingPreview(true);
    preparePreview(profileId, entry.path, controller.signal)
      .then(setPreview)
      .catch((requestError) => {
        if (!controller.signal.aborted) setPreviewError(requestError instanceof Error ? requestError.message : String(requestError));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingPreview(false);
      });
    return () => controller.abort();
  }, [entry, profileId]);

  const companionPath = useMemo(
    () => inspection?.related?.find((related) => extensionOf(related.name) === "jsonl")?.path,
    [inspection],
  );

  useEffect(() => {
    if (!companionPath) return undefined;
    const controller = new AbortController();
    inspect(profileId, companionPath, controller.signal).then(setCompanion).catch(() => undefined);
    return () => controller.abort();
  }, [companionPath, profileId]);

  if (!entry) {
    return (
      <div className="preview-placeholder">
        <FileSearch size={28} />
        <strong>选择一个文件或目录</strong>
      </div>
    );
  }

  if (entry.kind === "directory") {
    return (
      <div className="preview-panel">
        <div className="preview-header">
          <EntryIcon entry={entry} size={20} />
          <div><strong>{entry.name}</strong><span>{entry.path}</span></div>
        </div>
        <div className="folder-inspector">
          <FolderOpen size={34} />
          <strong>文件夹</strong>
          <span>修改于 {formatDate(entry.modifiedAt)}</span>
          <button className="primary-command" onClick={() => onOpenFolder(entry.path)} type="button">
            <ExternalLink size={15} />打开目录
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="preview-panel">
      <div className="preview-header">
        <EntryIcon entry={entry} size={20} />
        <div><strong title={entry.name}>{entry.name}</strong><span title={entry.path}>{entry.path}</span></div>
      </div>

      <div className="preview-meta">
        <span>{formatBytes(entry.size)}</span>
        <span>{entry.mode || "file"}</span>
        <span>{formatDate(entry.modifiedAt)}</span>
      </div>

      {(loadingPreview || preview) && (
        <section className="binary-preview">
          {loadingPreview && !preview && <div className="preview-loading"><LoaderCircle className="spinning" size={20} /><span>正在准备预览</span></div>}
          {preview?.kind === "video" && <video controls playsInline preload="metadata" src={preview.url} />}
          {preview?.kind === "image" && <img alt={entry.name} src={preview.url} />}
          {preview?.kind === "audio" && <audio controls preload="metadata" src={preview.url} />}
          {preview?.kind === "3d" && (
            <Suspense fallback={<div className="preview-loading"><LoaderCircle className="spinning" size={20} /></div>}>
              <ModelPreview name={entry.name} url={preview.url} />
            </Suspense>
          )}
          {preview && <div className="preview-source-state">{preview.generated ? "短预览" : "原始文件"} · {preview.cached ? "本地缓存" : "刚刚获取"}</div>}
        </section>
      )}

      {previewError && (
        <div className="inline-warning">
          <Box size={16} /><span>{previewError}</span>
        </div>
      )}

      {loadingInspection && <div className="preview-loading"><LoaderCircle className="spinning" size={20} /><span>正在采样结构</span></div>}
      {error && <div className="inline-error"><span>{error}</span></div>}
      {inspection?.error && <div className="inline-error"><span>{inspection.error}</span></div>}

      {inspection && (
        <>
          <section className="inspect-section">
            <div className="preview-section-heading"><strong>结构检查</strong><span>{inspection.kind}</span></div>
            <Summary values={inspection.summary} />
          </section>

          {inspection.kind === "table" && <TablePreview columns={inspection.columns} records={inspection.records || []} />}
          {(inspection.kind === "archive" || inspection.kind === "numpy") && <TablePreview columns={inspection.columns} records={inspection.records || []} />}
          {inspection.kind === "text" && <pre className="text-preview">{inspection.text}</pre>}
          {inspection.kind === "json" && <pre className="text-preview json">{JSON.stringify(inspection.json, null, 2)}</pre>}

          {companion?.records && <ActionTimeline records={companion.records} />}

          {inspection.related && inspection.related.length > 0 && (
            <section className="related-section">
              <div className="preview-section-heading"><strong>关联文件</strong><span>{inspection.related.length}</span></div>
              <div className="related-list">
                {inspection.related.map((related) => (
                  <button key={related.path} onClick={() => onSelectRelated?.(related.path)} title={related.path} type="button">
                    <EntryIcon entry={related} size={15} /><span>{related.name}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {inspection.kind === "binary" && !preview && !previewError && (
            <div className="preview-empty"><RefreshCw size={18} /><span>此格式仅显示文件元数据</span></div>
          )}
        </>
      )}
    </div>
  );
}
