import {
  ChevronRight,
  Database,
  FolderTree,
  RefreshCw,
  Server,
} from "lucide-react";
import { formatIndexDate } from "../lib/format";
import { parentSourcePath, pathSegments } from "../lib/view-state";
import type { HealthResponse, IndexSnapshot, SourceProfile, WorkspaceView } from "../types";

interface Props {
  activeProfile: SourceProfile;
  appName: string;
  currentPath: string;
  health: HealthResponse;
  index: IndexSnapshot;
  profiles: SourceProfile[];
  refreshingIndex: boolean;
  view: WorkspaceView;
  onNavigate: (path: string) => void;
  onProfileChange: (profileId: string) => void;
  onRefreshIndex: () => void;
  onViewChange: (view: WorkspaceView) => void;
}

export default function TopBar({
  activeProfile,
  appName,
  currentPath,
  health,
  index,
  profiles,
  refreshingIndex,
  view,
  onNavigate,
  onProfileChange,
  onRefreshIndex,
  onViewChange,
}: Props) {
  const segments = pathSegments(currentPath, activeProfile.root);
  const statusLabel = health.status === "live" ? "实时" : health.status === "partial" ? "部分可用" : "离线";

  return (
    <header className="top-bar">
      <div className="brand-block">
        <div className="brand-mark" aria-hidden="true"><Database size={19} /></div>
        <div>
          <strong>{appName}</strong>
          <span>{activeProfile.label}</span>
        </div>
      </div>

      <div className="path-bar" aria-label="当前路径">
        <button
          className="icon-button"
          disabled={segments.length === 1}
          onClick={() => onNavigate(parentSourcePath(currentPath, activeProfile.root))}
          title="上一级目录"
          type="button"
        >
          <FolderTree size={17} />
        </button>
        <div className="breadcrumbs">
          {segments.map((segment, indexValue) => (
            <span className="breadcrumb-part" key={segment.path}>
              {indexValue > 0 && <ChevronRight aria-hidden="true" size={14} />}
              <button onClick={() => onNavigate(segment.path)} type="button">{segment.name}</button>
            </span>
          ))}
        </div>
      </div>

      <div className="top-actions">
        <label className="source-switch" title={`${activeProfile.type}: ${activeProfile.target}`}>
          <Server aria-hidden="true" size={15} />
          <select aria-label="数据源" onChange={(event) => onProfileChange(event.target.value)} value={activeProfile.id}>
            {profiles.map((profile) => (
              <option key={profile.id} value={profile.id}>{profile.label}</option>
            ))}
          </select>
        </label>
        <div className="view-switch" role="group" aria-label="工作区视图">
          <button className={view === "browse" ? "active" : ""} onClick={() => onViewChange("browse")} type="button">
            <FolderTree size={15} />浏览
          </button>
          <button className={view === "index" ? "active" : ""} onClick={() => onViewChange("index")} type="button">
            <Database size={15} />索引
          </button>
        </div>
        <button
          className="icon-button"
          disabled={refreshingIndex}
          onClick={onRefreshIndex}
          title={`刷新索引，上次：${formatIndexDate(index.generatedAt)}`}
          type="button"
        >
          <RefreshCw className={refreshingIndex ? "spinning" : ""} size={17} />
        </button>
        <div className={`connection-state ${health.status}`} title={health.error || `${health.latencyMs || 0} ms`}>
          <Server size={15} />
          <span>{statusLabel}</span>
        </div>
      </div>
    </header>
  );
}
