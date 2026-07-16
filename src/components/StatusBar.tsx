import { Circle, Database, FileSearch } from "lucide-react";
import { formatBytes, formatIndexDate } from "../lib/format";
import type { HealthResponse, IndexSnapshot, RemoteEntry, SourceProfile } from "../types";

interface Props {
  currentPath: string;
  health: HealthResponse;
  index: IndexSnapshot;
  profile: SourceProfile;
  selected: RemoteEntry | null;
  visibleCount: number;
}

export default function StatusBar({ currentPath, health, index, profile, selected, visibleCount }: Props) {
  return (
    <footer className="status-bar">
      <span className={`status-connection ${health.status}`}>
        <Circle fill="currentColor" size={8} />{health.node || profile.target} · {profile.type}
      </span>
      <span className="status-path" title={currentPath}>{currentPath}</span>
      <span><FileSearch size={13} />{visibleCount} 项</span>
      {selected && <span title={selected.path}>{selected.name} · {selected.kind === "directory" ? "目录" : formatBytes(selected.size)}</span>}
      <span title={formatIndexDate(index.generatedAt)}><Database size={13} />索引 {index.status}</span>
    </footer>
  );
}
